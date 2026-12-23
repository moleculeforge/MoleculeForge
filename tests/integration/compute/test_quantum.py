"""The Quantum workspace through the real sidecar: Gaussian-convention results, checked against Gaussian.

Reference values are Gaussian results listed in NIST CCCBDB (Release 22, May 2022,
https://cccbdb.nist.gov/): water at B3LYP/6-31G* (UltraFine grid) has the total energy
-76.408954 Eh at its optimised geometry (O–H 0.9685 Å, H–O–H 103.70°), and there harmonic
frequencies 1712, 3729 and 3852 cm⁻¹ with IR intensities 75.903, 1.708 and 19.517 km/mol, Raman
activities 7.96, 78.82 and 39.03 Å⁴/amu and depolarisation ratios (plane-polarised light) 0.55, 0.18
and 0.75. Frequencies are compared at Gaussian's geometry: CCCBDB rounds them to 1 cm⁻¹, and two
optimisations that stop at slightly different points can differ by another 1 cm⁻¹.

Where PySCF is not installed the workspace reports itself unavailable; these tests then check only that.
"""

from __future__ import annotations

import importlib.util
import itertools
import json
import math
from pathlib import Path
from typing import Any

import pytest
from conftest import RpcFailure

HAVE_PYSCF = importlib.util.find_spec("pyscf") is not None
needs_pyscf = pytest.mark.skipif(not HAVE_PYSCF, reason="PySCF is not available on this platform")

WATER_GAUSSIAN = {
    "energy": -76.408954,
    "modes": [  # frequency cm⁻¹, IR km/mol, Raman Å⁴/amu, depolarisation (plane)
        (1712, 75.903, 7.96, 0.55),
        (3729, 1.708, 78.82, 0.18),
        (3852, 19.517, 39.03, 0.75),
    ],
}


def test_catalog_lists_gaussian_keywords(sidecar: Any) -> None:
    catalog = sidecar.call("qc.catalog", {})
    methods = {m["keyword"]: m for m in catalog["methods"]}
    bases = {b["keyword"]: b for b in catalog["bases"]}
    for keyword in ("HF", "B3LYP", "PBE1PBE", "M062X", "wB97XD", "B2PLYP", "MP2", "CCSD(T)"):
        assert methods[keyword]["validated"] is True, keyword
    assert "6-31G(d)" in bases and "def2-TZVP" in bases and "cc-pVTZ" in bases
    assert catalog["available"] is HAVE_PYSCF


# Gaussian's B3LYP/6-31G* geometry of water (Å), from CCCBDB.
WATER_B3LYP_631GD = [("O", 0.0, 0.0, 0.119662), ("H", 0.0, 0.761641, -0.478648), ("H", 0.0, -0.761641, -0.478648)]


def _molecule(atoms: list[tuple[str, float, float, float]], name: str) -> dict[str, Any]:
    return {"id": name, "name": name, "atoms": [{"i": i, "el": el, "x": x, "y": y, "z": z} for i, (el, x, y, z) in enumerate(atoms)],
            "bonds": [{"a": 0, "b": 1, "order": "single"}, {"a": 0, "b": 2, "order": "single"}]}


@needs_pyscf
def test_water_spectra_match_gaussian(sidecar: Any) -> None:
    result = sidecar.call("qc.run", {
        "molecule": _molecule(WATER_B3LYP_631GD, "water"),
        "settings": {"method": "B3LYP", "basis": "6-31G(d)"},
        "task": {"type": "energy", "frequencies": True, "raman": True},
    }, timeout=1200, job_id="qc-water-freq")
    assert result["energy"]["total"] == pytest.approx(WATER_GAUSSIAN["energy"], abs=2e-6)
    vib = result["vibrations"]
    assert vib["imaginary"] == 0 and len(vib["frequencies"]) == 3
    order = sorted(range(3), key=lambda i: vib["frequencies"][i])
    for i, (freq, ir, raman, depol) in zip(order, WATER_GAUSSIAN["modes"], strict=True):
        assert vib["frequencies"][i] == pytest.approx(freq, abs=0.6)
        assert vib["ir"][i] == pytest.approx(ir, rel=0.01, abs=0.02)
        assert vib["raman"][i] == pytest.approx(raman, rel=0.01, abs=0.02)
        assert vib["depolarPlane"][i] == pytest.approx(depol, abs=0.01)
    # ZPE = ½ Σ hcν over Gaussian's three frequencies (4646.6 cm⁻¹ in total): 0.021170 Eh
    assert result["thermochemistry"]["zeroPointCorrection"] == pytest.approx(0.021170, abs=3e-6)
    assert sidecar.progress_for("qc-water-freq"), "the job streams progress"


@needs_pyscf
def test_water_optimisation_reaches_gaussians_minimum(sidecar: Any) -> None:
    result = sidecar.call("qc.run", {
        "molecule": sidecar.molecule("O", "water"),
        "settings": {"method": "B3LYP", "basis": "6-31G(d)"},
        "task": {"type": "opt", "population": []},
    }, timeout=1200)
    assert result["optimization"]["converged"] is True
    assert result["energy"]["total"] == pytest.approx(WATER_GAUSSIAN["energy"], abs=3e-6)
    xyz = {i: c for i, c in enumerate(result["coordinates"])}
    oh = [math.dist(xyz[0], xyz[j]) for j in (1, 2)] if result["symbols"][0] == "O" else []
    assert oh and all(r == pytest.approx(0.9685, abs=5e-4) for r in oh)


@needs_pyscf
def test_gaussian_input_export(sidecar: Any) -> None:
    water = sidecar.molecule("O", "water")
    out = sidecar.call("qc.exportInput", {
        "molecule": water, "settings": {"method": "B3LYP", "basis": "6-31G(d)", "dispersion": "gd3bj"},
        "task": {"type": "opt", "frequencies": True}, "title": "water", "processors": 4, "memoryMb": 2000,
    })
    route = out["route"].lower()
    for keyword in ("opt", "freq", "b3lyp/6-31g(d)", "empiricaldispersion=gd3bj", "int=ultrafine", "6d 10f"):
        assert keyword in route, (keyword, route)
    assert "%nprocshared=4" in out["text"].lower() and "%mem=2000mb" in out["text"].lower()


def _labelled(atoms: list[tuple[str, float, float, float]], labels: list[int | None], name: str) -> dict[str, Any]:
    molecule = _molecule(atoms, name)
    for atom, label in zip(molecule["atoms"], labels, strict=True):
        atom["isotope"] = label
    return molecule


def _inertia_product(xyz: Any, masses: Any) -> float:
    import numpy as np

    r = xyz - (masses @ xyz) / masses.sum()
    return float(np.linalg.det(sum(m * (np.dot(v, v) * np.eye(3) - np.outer(v, v)) for m, v in zip(masses, r, strict=True))))


@needs_pyscf
def test_heavy_water_frequencies_obey_the_product_rule(sidecar: Any) -> None:
    """D₂O and HDO against H₂O at HF/STO-3G's minimum. The Teller–Redlich rule, Π ν'/ν =
    [Π (m/m')³ · (M'/M)³ · I'a I'b I'c / Ia Ib Ic]^½, holds for exact harmonic frequencies at a stationary point
    whatever the method. Before audit loop 52 the ratio was 1: a labelled atom was weighted as the common isotope."""
    import numpy as np

    settings = {"method": "HF", "basis": "STO-3G"}
    opt = sidecar.call("qc.run", {
        "molecule": _molecule(WATER_B3LYP_631GD, "water"), "settings": settings,
        "task": {"type": "opt", "frequencies": True, "optimization": {"convergence": "verytight"}},
    }, timeout=900)
    xyz = np.array(opt["coordinates"])
    atoms = [(el, *c) for el, c in zip(opt["symbols"], opt["coordinates"], strict=True)]
    h2o = np.sort(opt["vibrations"]["frequencies"])
    light = np.array([15.9949146, 1.0078250, 1.0078250])
    for labels in ([None, 2, 2], [None, 2, None]):
        heavy = np.array([2.0141018 if label else m for m, label in zip(light, labels, strict=True)])
        run = sidecar.call("qc.run", {"molecule": _labelled(atoms, labels, "heavy water"), "settings": settings,
                                      "task": {"type": "energy", "frequencies": True}}, timeout=900)
        assert run["isotopes"] == labels
        ratio = float(np.prod(np.sort(run["vibrations"]["frequencies"]) / h2o))
        rule = math.sqrt(float(np.prod((light / heavy) ** 3)) * (heavy.sum() / light.sum()) ** 3
                         * _inertia_product(xyz, heavy) / _inertia_product(xyz, light))
        assert ratio == pytest.approx(rule, rel=1e-6), labels
        thermo = run["thermochemistry"]
        assert thermo["zeroPointCorrection"] < opt["thermochemistry"]["zeroPointCorrection"]
        assert (thermo["pointGroup"], thermo["symmetryNumber"]) == (("C2v", 2) if labels[2] else ("Cs", 1))
    assert "isotopes" not in opt


@needs_pyscf
def test_reaction_path_in_one_direction(sidecar: Any) -> None:
    """Ammonia's inversion at HF/STO-3G: the planar transition state, then its path forward only, which always failed
    before audit loop 52 (the trajectory file of a one-way path was never read). MaxPoints points follow the transition
    state, Gaussian's 0.1 amu^½·bohr apart."""
    import numpy as np

    r = 1.0
    planar = [("N", 0.0, 0.0, 0.0)] + [("H", r * math.cos(2 * math.pi * k / 3), r * math.sin(2 * math.pi * k / 3), 0.0) for k in range(3)]
    molecule = {"id": "nh3", "name": "ammonia", "atoms": [{"i": i, "el": el, "x": x, "y": y, "z": z} for i, (el, x, y, z) in enumerate(planar)],
                "bonds": [{"a": 0, "b": j, "order": "single"} for j in (1, 2, 3)]}
    settings = {"method": "HF", "basis": "STO-3G"}
    ts = sidecar.call("qc.run", {"molecule": molecule, "settings": settings,
                                 "task": {"type": "ts", "population": [], "optimization": {"calcfc": True}}}, timeout=900)
    assert ts["optimization"]["converged"]
    for atom, xyz in zip(molecule["atoms"], ts["coordinates"], strict=True):
        atom["x"], atom["y"], atom["z"] = xyz
    irc = sidecar.call("qc.run", {"molecule": molecule, "settings": settings,
                                  "task": {"type": "irc", "population": [], "irc": {"direction": "forward", "maxPoints": 3}}},
                       timeout=900)["irc"]
    assert len(irc["energies"]) == 4 and irc["transitionStateIndex"] == 0
    steps = np.diff(irc["reactionCoordinate"])
    assert ((steps > 0.08) & (steps < 0.105)).all(), steps
    assert all(b < a for a, b in itertools.pairwise(irc["energies"]))


@needs_pyscf
def test_gaussian_input_names_isotopes(sidecar: Any) -> None:
    out = sidecar.call("qc.exportInput", {
        "molecule": _labelled(WATER_B3LYP_631GD, [None, 2, 2], "heavy water"),
        "settings": {"method": "B3LYP", "basis": "6-31G(d)"}, "task": {"type": "opt", "frequencies": True},
    })
    atoms = [line.split()[0] for line in out["text"].split("\n\n")[2].splitlines()[1:]]
    assert atoms == ["O", "H(Iso=2)", "H(Iso=2)"]


@needs_pyscf
def test_gaussian_inputs_gaussian_can_run(sidecar: Any) -> None:
    """Audit loop 53, through the engine: a scan's structure starts at the scan's first value (Gaussian's scan has
    none of its own), each charge fit is a job step of its own, and a solvent Gaussian has no keyword for is given
    as Gaussian's seven SMD items, from the same table the workspace's own SMD reads."""
    from pyscf.solvent import _solvent_data

    water = _molecule(WATER_B3LYP_631GD, "water")
    scan = {"type": "scan", "population": [], "scan": {"coordinate": {"type": "distance", "atoms": [1, 2]}, "start": 1.25, "stop": 2.25, "steps": 5}}
    text = sidecar.call("qc.exportInput", {"molecule": water, "settings": {"method": "HF", "basis": "STO-3G"}, "task": scan})["text"]
    atoms = [[float(v) for v in line.split()[1:]] for line in text.split("\n\n")[2].splitlines()[1:]]
    assert math.dist(atoms[0], atoms[1]) == pytest.approx(1.25, abs=1e-7)
    assert math.dist(atoms[0], atoms[2]) == pytest.approx(math.dist(WATER_B3LYP_631GD[0][1:], WATER_B3LYP_631GD[2][1:]), abs=1e-7)
    assert "B 1 2 S 5 0.200000" in text

    out = sidecar.call("qc.exportInput", {"molecule": water, "settings": {"method": "B3LYP", "basis": "6-31G(d)"},
                                          "task": {"type": "energy", "population": ["chelpg", "mk"]}, "title": "water"})
    steps = out["text"].split("--Link1--\n")
    # The stability test the workspace runs first (loop 54), the job on its orbitals, then the second charge fit.
    assert len(steps) == 3 and "Stable=(Opt,Int)" in steps[0] and "Guess=Read" in steps[1] and "Pop=MK" in steps[2]
    assert "Pop=(" not in out["text"] and all(step.startswith("%chk=water.chk\n") for step in steps)
    assert out["route"].splitlines() == [next(line for line in step.splitlines() if line.startswith("#P")) for step in steps]

    name = "1,1,1-trichloroethane"
    n, _n25, alpha, beta, gamma, eps, phi, psi = (float(v) for v in _solvent_data.solvent_db[name])
    text = sidecar.call("qc.exportInput", {"molecule": water, "settings": {"method": "HF", "basis": "STO-3G", "solventModel": "smd", "solvent": name},
                                           "task": {"type": "energy", "population": []}})["text"]
    section = dict(line.split("=") for line in text.rstrip("\n").split("\n\n")[-1].splitlines())
    assert {k: float(v) for k, v in section.items()} == pytest.approx({
        "Eps": eps, "EpsInf": n * n, "HbondAcidity": alpha, "HbondBasicity": beta, "SurfaceTensionAtInterface": gamma,
        "CarbonAromaticity": phi, "ElectronegativeHalogenicity": psi}, abs=6e-5)


@needs_pyscf
def test_unknown_isotope_is_refused(sidecar: Any) -> None:
    for method, params in (("qc.run", {"settings": {"method": "HF", "basis": "STO-3G"}, "task": {"type": "energy"}}),
                           ("qc.exportInput", {"settings": {"method": "HF", "basis": "STO-3G"}, "task": {"type": "energy"}})):
        with pytest.raises(RpcFailure) as err:
            sidecar.call(method, {"molecule": _labelled(WATER_B3LYP_631GD, [99, None, None], "odd"), **params})
        assert err.value.error["data"] == {"code": "UNKNOWN_ISOTOPE", "atom": 1, "element": "O", "isotope": 99}, method


@needs_pyscf
def test_dispersion_comes_from_the_bundled_d3_tables(sidecar: Any) -> None:
    """D3(BJ) through the sidecar: its tables are a data file (qc/data/d3.npz) that the frozen build has
    to carry, so this runs against whichever sidecar is under test. The term must be the one the
    dispersion module computes for the same structure."""
    import numpy as np

    from mfcompute.qc import catalog
    from mfcompute.qc import dispersion as d3

    result = sidecar.call("qc.run", {
        "molecule": _molecule(WATER_B3LYP_631GD, "water"),
        "settings": {"method": "B3LYP", "basis": "STO-3G", "dispersion": "gd3bj"},
        "task": {"type": "energy", "population": []},
    }, timeout=600)
    energy = result["energy"]
    params = d3.for_method("gd3bj", catalog.method("B3LYP").d3, None)
    assert params is not None
    charges = [{"H": 1, "O": 8}[s] for s in result["symbols"]]
    bohr = np.array(result["coordinates"], dtype=float) / 0.52917721092
    expected = d3.energy_gradient(charges, bohr, params)[0]
    assert -1e-2 < energy["dispersion"] < 0
    assert energy["dispersion"] == pytest.approx(expected, abs=1e-10)
    assert energy["total"] == pytest.approx(energy["scf"] + energy["dispersion"], abs=1e-9)
    assert result["dispersion"] == d3.describe(params) and result["dispersion"].startswith("Grimme D3(BJ)")


@needs_pyscf
def test_impossible_spin_state_is_explained(sidecar: Any) -> None:
    water = sidecar.molecule("O", "water")
    with pytest.raises(RpcFailure) as err:
        sidecar.call("qc.run", {"molecule": water, "settings": {"method": "HF", "basis": "STO-3G", "multiplicity": 2}})
    assert "multiplicity" in str(err.value) and "10 electrons" in str(err.value)
    # Refused in the calculation's own process, and relayed with the code and parameters the interface translates.
    assert err.value.error["code"] == -32602
    assert err.value.error["data"] == {"engine": "pyscf", "category": "input", "code": "QC_CHARGE_MULTIPLICITY",
                                       "charge": 0, "multiplicity": 2, "electrons": 10}


def test_unknown_method_is_rejected(sidecar: Any) -> None:
    water = sidecar.molecule("O", "water")
    with pytest.raises(RpcFailure) as err:
        sidecar.call("qc.run", {"molecule": water, "settings": {"method": "NOT-A-METHOD"}})
    assert "NOT-A-METHOD" in str(err.value)


def test_structure_without_3d_coordinates_is_refused(sidecar: Any) -> None:
    flat = _molecule([("O", 0, 0, 0), ("H", 0, 0, 0), ("H", 0, 0, 0)], "sketch")
    for method in ("qc.run", "qc.exportInput"):
        with pytest.raises(RpcFailure) as err:
            sidecar.call(method, {"molecule": flat})
        assert err.value.error["data"]["code"] == "QC_NO_3D", method


def test_overlapping_atoms_are_refused(sidecar: Any) -> None:
    clash = _molecule([("O", 0, 0, 0.1196), ("H", 0, 0.7616, -0.4786), ("H", 0, 0.70, -0.4786)], "clash")
    with pytest.raises(RpcFailure) as err:
        sidecar.call("qc.run", {"molecule": clash, "settings": {"method": "HF", "basis": "STO-3G"}})
    assert err.value.error["data"] == {"code": "QC_ATOMS_OVERLAP", "atoms": [1, 2], "first": 2, "second": 3, "distance": 0.06}
    assert "atoms 2 and 3" in str(err.value)


def test_structure_too_large_is_refused(sidecar: Any) -> None:
    limit = sidecar.call("qc.catalog", {})["maxAtoms"]
    many = _molecule([("He", 2.0 * i, 0.0, 0.5 * (i % 2)) for i in range(limit + 1)], "many")
    for method in ("qc.run", "qc.exportInput"):
        with pytest.raises(RpcFailure) as err:
            sidecar.call(method, {"molecule": many, "settings": {"method": "HF", "basis": "STO-3G"}})
        assert err.value.error["data"] == {"code": "QC_TOO_MANY_ATOMS", "limit": limit, "atomCount": limit + 1}, method


# Answers recorded by scripts/gen_qc_contract.py; tests/unit/ui/qc-contract.test.ts parses them with the
# interface's schemas. Here the same requests are replayed: the sidecar must still answer in those shapes.
CONTRACT = json.loads((Path(__file__).resolve().parents[2] / "fixtures" / "qc-contract.json").read_text(encoding="utf-8"))


def _shape(value: Any) -> Any:
    """A value's structure: keys and kinds, with lists represented by their first element."""
    if isinstance(value, dict):
        return {k: _shape(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_shape(value[0])] if value else []
    if isinstance(value, bool):
        return "bool"
    if isinstance(value, (int, float)):
        return "number"
    return "null" if value is None else type(value).__name__


def _same_shape(recorded: Any, now: Any, path: str = "") -> list[str]:
    if isinstance(recorded, dict) and isinstance(now, dict):
        out = [f"{path}.{k}: no longer sent" for k in recorded if k not in now]
        out += [f"{path}.{k}: new, not in the recorded answer" for k in now if k not in recorded]
        for k in recorded.keys() & now.keys():
            out += _same_shape(recorded[k], now[k], f"{path}.{k}")
        return out
    if isinstance(recorded, list) and isinstance(now, list):
        return _same_shape(recorded[0], now[0], f"{path}[]") if recorded and now else []
    return [] if recorded == now else [f"{path}: {recorded} became {now}"]


@needs_pyscf
def test_imported_output_keeps_the_recorded_shape(sidecar: Any) -> None:
    text = (Path(__file__).resolve().parents[2] / "fixtures" / "gaussian-water.log").read_text(encoding="utf-8")
    now = sidecar.call("qc.importOutput", {"text": text, "name": "water.log"})
    differences = _same_shape(_shape(CONTRACT["imported"]), _shape(now))
    assert not differences, "\n".join(["the answer changed shape; run scripts/gen_qc_contract.py:", *differences])
    molecule = now["molecule"]
    assert [a["el"] for a in molecule["atoms"]] == ["O", "H", "H"] and [b["order"] for b in molecule["bonds"]] == ["single"] * 2
    recorded = CONTRACT["imported"]["molecule"]
    molecule.update(id=recorded["id"], meta=recorded["meta"])  # differ from run to run
    assert now == CONTRACT["imported"]


@needs_pyscf
def test_catalogue_is_the_recorded_one(sidecar: Any) -> None:
    assert sidecar.call("qc.catalog", {}) == CONTRACT["catalog"], "the catalogue changed: run scripts/gen_qc_contract.py"


@needs_pyscf
@pytest.mark.parametrize("name", sorted(CONTRACT["requests"]))
def test_answers_keep_the_recorded_shape(sidecar: Any, name: str) -> None:
    now = sidecar.call("qc.run", CONTRACT["requests"][name], timeout=1800)
    differences = _same_shape(_shape(CONTRACT["results"][name]), _shape(now))
    assert not differences, "\n".join(["the answer changed shape; run scripts/gen_qc_contract.py:", *differences])
