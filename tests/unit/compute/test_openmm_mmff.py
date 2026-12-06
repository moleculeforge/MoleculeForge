"""MMFF94/MMFF94s as OpenMM forces reproduce RDKit's reference implementation (§7.8 mechanics)."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import openmm
import pytest
from rdkit import Chem
from rdkit.Chem import AllChem

from mfcompute.sim import openmm_mmff

MOLECULES = {
    "ethanol": "CCO",
    "acetonitrile (linear sp)": "CC#N",
    "acetate (anion)": "CC(=O)[O-]",
    "methylammonium (cation)": "C[NH3+]",
    "benzene": "c1ccccc1",
    "aspirin": "CC(=O)Oc1ccccc1C(=O)O",
    "caffeine": "Cn1cnc2c1c(=O)n(C)c(=O)n2C",
    "glycine zwitterion": "[NH3+]CC(=O)[O-]",
    "chloroform": "ClC(Cl)Cl",
    "dimethyl sulfoxide": "CS(C)=O",
}


def _embedded(smiles: str) -> Chem.Mol:
    mol = Chem.AddHs(Chem.MolFromSmiles(smiles))
    assert AllChem.EmbedMolecule(mol, randomSeed=11) == 0
    return mol


@pytest.mark.parametrize("variant", ["MMFF94", "MMFF94s"])
@pytest.mark.parametrize("name", sorted(MOLECULES))
def test_openmm_energy_matches_rdkit(name: str, variant: str) -> None:
    mol = _embedded(MOLECULES[name])
    props = AllChem.MMFFGetMoleculeProperties(mol, mmffVariant=variant)
    reference = AllChem.MMFFGetMoleculeForceField(mol, props).CalcEnergy()
    ours = openmm_mmff.energy_kcal(mol, variant=variant)
    assert ours == pytest.approx(reference, abs=1e-6), f"{name} {variant}: OpenMM {ours} vs RDKit {reference}"


def test_agreement_holds_away_from_the_minimum() -> None:
    """A distorted geometry exercises the anharmonic terms (cubic stretch, quartic bend, torsions)."""
    mol = _embedded("CC(=O)Oc1ccccc1C(=O)O")
    conf = mol.GetConformer()
    for i in range(mol.GetNumAtoms()):
        p = conf.GetAtomPosition(i)
        conf.SetAtomPosition(i, (p.x * 1.04, p.y * 0.97, p.z + 0.05 * (i % 3)))
    props = AllChem.MMFFGetMoleculeProperties(mol)
    reference = AllChem.MMFFGetMoleculeForceField(mol, props).CalcEnergy()
    assert openmm_mmff.energy_kcal(mol) == pytest.approx(reference, abs=1e-6)


@pytest.fixture
def cpu_platform_broken(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """The CPU platform stands in for a GPU platform that is listed but has no usable device."""
    real_context = openmm.Context

    def context(
        system: openmm.System, integrator: openmm.Integrator, platform: openmm.Platform, *args: Any
    ) -> openmm.Context:
        if platform.getName() == "CPU":
            raise openmm.OpenMMException("No compatible OpenCL platform is available")
        return real_context(system, integrator, platform, *args)

    monkeypatch.setattr(openmm, "Context", context)
    openmm_mmff.usable_platforms.cache_clear()
    yield
    openmm_mmff.usable_platforms.cache_clear()


def test_a_listed_platform_that_cannot_open_a_context_is_not_used(cpu_platform_broken: None) -> None:
    listed = [openmm.Platform.getPlatform(i).getName() for i in range(openmm.Platform.getNumPlatforms())]
    assert "CPU" in listed
    assert openmm_mmff.usable_platforms() == ("Reference",)
    mol = _embedded("CCO")
    system, _ = openmm_mmff.build_system(mol)
    context, integrator = openmm_mmff.open_context(system, lambda: openmm.VerletIntegrator(0.001))
    assert context.getPlatform().getName() == "Reference"
    context.setPositions(openmm_mmff.positions_nm(mol))
    integrator.step(1)  # the returned integrator is the one bound to the returned Context


def test_a_platform_that_rejects_the_system_falls_back_to_the_next(monkeypatch: pytest.MonkeyPatch) -> None:
    """A platform that passed the one-particle probe can still fail on a real system's kernels."""
    openmm_mmff.usable_platforms.cache_clear()
    assert openmm_mmff.usable_platforms()[0] == "CPU"
    real_context = openmm.Context
    tried: list[str] = []

    def context(
        system: openmm.System, integrator: openmm.Integrator, platform: openmm.Platform, *args: Any
    ) -> openmm.Context:
        tried.append(platform.getName())
        if platform.getName() == "CPU":
            raise openmm.OpenMMException("Error compiling kernel")
        return real_context(system, integrator, platform, *args)

    monkeypatch.setattr(openmm, "Context", context)
    system, _ = openmm_mmff.build_system(_embedded("CCO"))
    integrators: list[openmm.Integrator] = []

    def make_integrator() -> openmm.Integrator:
        integrators.append(openmm.VerletIntegrator(0.001))
        return integrators[-1]

    context_on_reference, integrator = openmm_mmff.open_context(system, make_integrator)
    assert tried == ["CPU", "Reference"]
    assert context_on_reference.getPlatform().getName() == "Reference"
    assert len(integrators) == 2 and integrator is integrators[1]  # a fresh integrator for the second attempt
