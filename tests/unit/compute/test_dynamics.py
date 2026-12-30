"""Audit loop 57: molecular dynamics (``sim/md.py``), above all for the molecules that go through UFF.

RDKit makes a gradient from the distances that the last energy was made from. The integrator asked for the gradient first, so
its forces were one step late, which feeds energy into every vibration: since 1.0.0 each molecule that MMFF94 does not cover
flew apart within a picosecond (BF₃ was 10³³ Å wide after 0.4 ps), and the run was reported as a success.
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np
import pytest
from rdkit import Chem
from rdkit.Chem import AllChem
from test_shapes import job, places, read

from mfcompute.models import MdParams, Molecule
from mfcompute.rpc import CHEMISTRY_ERROR, RpcError
from mfcompute.sim import forcefield, md, openmm_mmff

UFF = {"boron trifluoride": "FB(F)F", "phenylboronic acid": "OB(O)c1ccccc1", "dimethyl selenide": "C[Se]C", "tetramethylgermane": "C[Ge](C)(C)C", "hydrogen fluoride": "F"}


def simulate(smiles: str, **options: Any) -> dict[str, Any]:
    return md.run(MdParams(**{"molecule": read(smiles), "steps": 4000, "seed": 4, "frictionPerPs": 5.0, "reportEvery": 10, **options}), job())


def value(result: dict[str, Any], name: str) -> float:
    return float(result["properties"][name]["value"])


def stretched(result: dict[str, Any], molecule: Molecule) -> float:
    """The longest a bond became in any frame, over its length at the start."""
    p = places(molecule)
    rest = {(b.a, b.b): float(np.linalg.norm(p[b.a] - p[b.b])) for b in molecule.bonds}
    frames = [np.array(frame) for frame in result["data"]["trajectory"]]
    return max(float(np.linalg.norm(f[a] - f[b])) / length for f in frames for (a, b), length in rest.items())


@pytest.mark.parametrize("name", UFF)
def test_a_molecule_stays_together(name: str) -> None:
    result = simulate(UFF[name])
    assert result["forceField"] == "UFF"
    assert stretched(result, read(UFF[name])) < 1.35


@pytest.mark.parametrize(("smiles", "steps"), [("FB(F)F", 60_000), ("OB(O)c1ccccc1", 25_000), ("C[Se]C", 40_000), ("[AsH3]", 60_000)])
def test_the_thermostat_holds_the_temperature(smiles: str, steps: int) -> None:
    """It read 400 K for BF₃ at 300 K once the molecule stayed together: the random kicks also moved it as a whole, and
    that motion is not among the degrees of freedom counted."""
    result = simulate(smiles, steps=steps)
    assert value(result, "averageTemperature") == pytest.approx(300, abs=4 * 300 / math.sqrt(steps / 1000))
    assert value(result, "averageKineticEnergy") == pytest.approx(value(result, "equipartitionKineticEnergy"), rel=0.12)


def test_a_fast_vibration_is_as_warm_as_the_rest() -> None:
    """In H₂ at 1 fs the speeds at the end of a step are 17% too low in energy, those in its middle are right. The vibration
    is a third of its motion: 283 K for 300. With so much friction the mean is good to 3 K."""
    result = simulate("[H][H]", steps=150_000, frictionPerPs=50.0)
    assert result["forceField"] == "UFF"
    assert value(result, "averageTemperature") == pytest.approx(300, abs=9)


def test_the_molecule_does_not_wander_off() -> None:
    result = simulate("FB(F)F", steps=5000)
    masses = np.array([a.GetMass() for a in Chem.AddHs(Chem.MolFromSmiles("FB(F)F")).GetAtoms()])
    centres = np.array([(np.array(f) * masses[:, None]).sum(axis=0) / masses.sum() for f in result["data"]["trajectory"]])
    assert np.abs(centres - centres[0]).max() < 1e-3


def test_without_friction_energy_is_kept() -> None:
    result = simulate("C[Se]C", steps=4000, timestepFs=0.25, frictionPerPs=1e-9)
    series = result["data"]["timeSeries"]
    total = np.array(series["potential"]) + np.array(series["kinetic"])
    assert total.std() < 0.1 * np.std(series["potential"])


def test_the_forces_are_of_the_positions_asked_for() -> None:
    """RDKit's own order: a gradient uses the distances of the last energy. This is what the integrator has to respect."""
    rd = Chem.AddHs(Chem.MolFromSmiles("C[Se]C"))
    AllChem.EmbedMolecule(rd, randomSeed=1)
    ff = forcefield.build_force_field(rd, "UFF")
    here = rd.GetConformer().GetPositions().ravel()
    there = here + np.random.default_rng(0).normal(0, 0.05, here.size)
    ff.CalcEnergy(there.tolist())
    right = np.array(ff.CalcGrad(there.tolist()))
    ff.CalcEnergy(here.tolist())
    late = np.array(ff.CalcGrad(there.tolist()))
    assert np.linalg.norm(late - right) > 0.1 * np.linalg.norm(right)


@pytest.mark.parametrize(("smiles", "engine"), [("CCO", "OpenMM"), ("OB(O)O", "BAOAB")])
def test_too_long_a_time_step_is_named(smiles: str, engine: str) -> None:
    """OpenMM's own message is English, with a link; the UFF run went on to its end in numbers that are none."""
    assert engine in simulate(smiles, steps=200)["engine"]
    with pytest.raises(RpcError) as error:
        simulate(smiles, timestepFs=4.0)
    assert (error.value.code, error.value.data) == (CHEMISTRY_ERROR, {"code": "MD_UNSTABLE", "timestep": 4.0, "temperature": 300.0})


@pytest.mark.parametrize("smiles", ["CCO", "O", "OB(O)c1ccccc1", "F", "[Cl-].[NH4+]"])
def test_the_hottest_run_the_app_offers(smiles: str) -> None:
    """2000 K, in steps of 1 fs."""
    assert value(simulate(smiles, temperatureK=2000.0, steps=5000), "averageTemperature") == pytest.approx(2000, rel=0.35)


@pytest.mark.parametrize("smiles", ["[Na+]", "[Cs+]"])
def test_one_atom_alone(smiles: str) -> None:
    """All it has is the motion of its centre."""
    assert value(simulate(smiles, steps=20_000), "averageTemperature") == pytest.approx(300, rel=0.5)


def test_the_same_seed_repeats_a_run_to_the_last_digit() -> None:
    """The manual says so. With all cores adding up the forces, two runs of aspirin were 1.4 Å apart after 10 ps."""
    first, again = (simulate("CC(=O)Oc1ccccc1C(=O)O", steps=5000, reportEvery=100) for _ in range(2))
    assert first["engine"] == "OpenMM (Reference)"
    assert first["data"] == again["data"] and first["properties"] == again["properties"]
    assert [(a.x, a.y, a.z) for a in first["geometry"].atoms] == [(a.x, a.y, a.z) for a in again["geometry"].atoms]
    other = simulate("CC(=O)Oc1ccccc1C(=O)O", steps=5000, reportEvery=100, seed=5)
    assert other["data"]["timeSeries"]["potential"] != first["data"]["timeSeries"]["potential"]


def test_a_large_molecule_runs_where_it_is_fastest(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(openmm_mmff, "usable_platforms", lambda: ("CUDA", "CPU", "Reference"))
    assert openmm_mmff.platforms_for_dynamics(100) == ("Reference", "CUDA", "CPU")
    assert openmm_mmff.platforms_for_dynamics(101) == ("CUDA", "CPU", "Reference")
    monkeypatch.setattr(openmm_mmff, "usable_platforms", lambda: ("CPU", "Reference"))
    assert openmm_mmff.platforms_for_dynamics(300) == ("Reference", "CPU")
    assert openmm_mmff.platforms_for_dynamics(301) == ("CPU", "Reference")
