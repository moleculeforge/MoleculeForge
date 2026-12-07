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
import math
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


@needs_pyscf
def test_impossible_spin_state_is_explained(sidecar: Any) -> None:
    water = sidecar.molecule("O", "water")
    with pytest.raises(RpcFailure) as err:
        sidecar.call("qc.run", {"molecule": water, "settings": {"method": "HF", "basis": "STO-3G", "multiplicity": 2}})
    assert "multiplicity" in str(err.value) and "10 electrons" in str(err.value)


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
    assert err.value.error["data"] == {"code": "QC_ATOMS_OVERLAP", "atoms": [1, 2]}
    assert "atoms 2 and 3" in str(err.value)
