"""Where the real xtb and PySCF end up, for molecules whose shape is known from experiment (through the sidecar, as the app
runs them).

GFN2-xTB twists two C=O groups side by side, which lie flat; it makes square pyramids of SeF₄ and its like, which are
seesaws; its bonds to mercury, thallium, lead and divalent tin are 0.1 to 0.4 Å too long; and an optimisation stops on a saddle
point where symmetry holds a structure there.
"""

from __future__ import annotations

import itertools
import math
from typing import Any

import numpy as np
import pytest


def _places(molecule: dict[str, Any]) -> np.ndarray:
    return np.array([[a["x"], a["y"], a["z"]] for a in molecule["atoms"]])


def _around(molecule: dict[str, Any], centre: int) -> list[int]:
    return [b["b"] if b["a"] == centre else b["a"] for b in molecule["bonds"] if centre in (b["a"], b["b"])]


def _angles(molecule: dict[str, Any], centre: int) -> list[float]:
    """The angles between an atom's bonds, in degrees, smallest first."""
    p = _places(molecule)
    ways = [(p[i] - p[centre]) / np.linalg.norm(p[i] - p[centre]) for i in _around(molecule, centre)]
    return sorted(math.degrees(math.acos(float(np.clip(a @ b, -1, 1)))) for a, b in itertools.combinations(ways, 2))


def _turn(molecule: dict[str, Any], a: int, b: int, c: int, d: int) -> float:
    p = _places(molecule)
    n1, n2 = np.cross(p[b] - p[a], p[c] - p[b]), np.cross(p[c] - p[b], p[d] - p[c])
    return math.degrees(math.acos(float(np.clip(n1 @ n2 / np.linalg.norm(n1) / np.linalg.norm(n2), -1, 1))))


def _dione(molecule: dict[str, Any]) -> float:
    """The angle between the two C=O bonds of an O=C–C=O group, seen along the bond between them."""
    oxygen = {b["b"] if molecule["atoms"][b["a"]]["el"] == "C" else b["a"]: b["a"] if molecule["atoms"][b["a"]]["el"] == "C" else b["b"]
              for b in molecule["bonds"] if b["order"] == "double" and {molecule["atoms"][b[k]]["el"] for k in "ab"} == {"C", "O"}}
    carbon = {c: o for o, c in oxygen.items()}
    a, b = next((b["a"], b["b"]) for b in molecule["bonds"] if b["a"] in carbon and b["b"] in carbon)
    return _turn(molecule, carbon[a], a, b, carbon[b])


def _repair(sidecar: Any, molecule: dict[str, Any]) -> dict[str, Any]:
    return sidecar.call("chem.repairGeometry", {"molecule": molecule})


@pytest.mark.parametrize(("name", "smiles"), [
    ("oxalic acid", "OC(=O)C(=O)O"), ("dimethyl oxalate", "COC(=O)C(=O)OC"), ("biacetyl", "CC(=O)C(C)=O"), ("methyl pyruvate", "CC(=O)C(=O)OC"),
])
def test_two_carbonyl_groups_side_by_side_lie_flat(sidecar: Any, name: str, smiles: str) -> None:
    """Flat with the oxygens on opposite sides, by electron diffraction and in crystals. GFN2-xTB alone turns them by 29° to 91°."""
    first = _repair(sidecar, sidecar.molecule(smiles, name))
    assert _dione(first["molecule"]) > 175
    assert [m["detailsKey"] for m in first["methods"] if m["method"].startswith("GFN2")] == ["heldFlat"]
    assert _repair(sidecar, first["molecule"])["status"] == "already-optimal"


def test_benzil_is_twisted(sidecar: Any) -> None:
    """117° by electron diffraction, 111° in the crystal: its rings are in each other's way."""
    first = _repair(sidecar, sidecar.molecule("O=C(c1ccccc1)C(=O)c1ccccc1", "benzil"))
    assert 85 < _dione(first["molecule"]) < 135
    assert [m["detailsKey"] for m in first["methods"] if m["method"].startswith("GFN2")] == ["cycles"]


def test_flat_oxalic_acid_is_a_minimum_when_held(sidecar: Any) -> None:
    result = sidecar.call("sim.properties", {"molecule": sidecar.molecule("OC(=O)C(=O)O", "oxalic acid"), "level": "standard", "include": []})
    assert _dione(result["geometry"]) > 175 and "heldFlat" in [w["code"] for w in result["warningCodes"]]
    assert result["properties"]["imaginaryFrequencyCount"]["value"] == 0 and min(result["properties"]["vibrationalFrequencies"]["value"]) > 30


@pytest.mark.parametrize(("name", "smiles", "element"), [("selenium tetrafluoride", "F[Se](F)(F)F", "Se"), ("thionyl tetrafluoride", "O=S(F)(F)(F)F", "S")])
def test_shapes_with_five_electron_pairs(sidecar: Any, name: str, smiles: str, element: str) -> None:
    """Two of the ligands are nearly in line with the atom between them (169° in SeF₄, by microwave spectroscopy). GFN2-xTB
    folds these molecules into square pyramids: Repair says so and keeps the geometry from before."""
    report = _repair(sidecar, sidecar.molecule(smiles, name))
    centre = next(a["i"] for a in report["molecule"]["atoms"] if a["el"] == element)
    assert _angles(report["molecule"], centre)[-1] > 165
    entry = next(m for m in report["methods"] if m["method"].startswith("GFN2"))
    assert entry["detailsKey"] == "otherShape" and entry["detailsParams"]["atom"] == f"{element}{centre + 1}"


@pytest.mark.parametrize(("name", "smiles", "metal", "length", "degrees"), [
    ("dimethylmercury", "C[Hg]C", "Hg", 2.083, 180), ("methylmercury chloride", "C[Hg]Cl", "Hg", 2.055, 180),
    ("tetraethyllead", "CC[Pb](CC)(CC)CC", "Pb", 2.23, 109.5), ("trimethylthallium", "C[Tl](C)C", "Tl", 2.206, 120),
])
def test_heavy_metals_keep_their_measured_shape(sidecar: Any, name: str, smiles: str, metal: str, length: float, degrees: float) -> None:
    """By electron diffraction, but for tetraethyllead. GFN2-xTB has 2.35 Å in dimethylmercury: Repair no longer takes that,
    Minimise says so, and Repair puts right what it has made."""
    right = sidecar.molecule(smiles, name)
    wrong = sidecar.call("sim.minimize", {"molecule": right, "method": "GFN2-xTB"})
    assert {w["code"] for w in wrong["warningCodes"]} & {"stretched", "otherShape"}
    for start in (right, wrong["geometry"]):
        report = _repair(sidecar, start)
        centre = next(a["i"] for a in report["molecule"]["atoms"] if a["el"] == metal)
        p = _places(report["molecule"])
        first = next(i for i in _around(report["molecule"], centre) if report["molecule"]["atoms"][i]["el"] == ("C" if "C" in smiles.replace("Cl", "") else smiles[:2]))
        assert np.linalg.norm(p[first] - p[centre]) == pytest.approx(length, abs=0.05)
        assert _angles(report["molecule"], centre) == pytest.approx([degrees] * len(_angles(report["molecule"], centre)), abs=4)
        assert _repair(sidecar, report["molecule"])["status"] == "already-optimal"


@pytest.mark.parametrize(("name", "smiles", "metal", "length", "degrees"), [
    ("lead(II) chloride", "Cl[Pb]Cl", "Pb", 2.444, 98), ("tin(II) bromide", "Br[Sn]Br", "Sn", 2.512, 100),
])
def test_a_divalent_tin_or_lead_halide_comes_out_as_measured(sidecar: Any, name: str, smiles: str, metal: str,
                                                             length: float, degrees: float) -> None:
    """Both are bent singlets: the lone pair of the metal sits where a third ligand would (electron diffraction). While the
    engine took them for triplets, as it did every two-coordinate centre, GFN2-xTB folded lead(II) chloride to 59° and pulled
    its bonds out to 2.69 Å, and Repair had to refuse that geometry. With the state the structure asks for (chem/spin.py)
    the same calculation has 2.48 Å and 101°, and Repair keeps it."""
    out = sidecar.call("sim.minimize", {"molecule": sidecar.molecule(smiles, name), "method": "GFN2-xTB"})
    assert not {w["code"] for w in out["warningCodes"]} & {"stretched", "otherShape"}
    geometry = out["geometry"]
    centre = next(a["i"] for a in geometry["atoms"] if a["el"] == metal)
    places = _places(geometry)
    first = next(i for i in _around(geometry, centre) if i != centre)
    assert np.linalg.norm(places[first] - places[centre]) == pytest.approx(length, abs=0.05)
    assert _angles(geometry, centre) == pytest.approx([degrees], abs=4)
    assert _repair(sidecar, geometry)["status"] == "already-optimal"


def test_acetone_goes_on_from_the_saddle_point(sidecar: Any) -> None:
    """MMFF94's methyl groups stand where GFN2-xTB has a saddle point."""
    first = _repair(sidecar, sidecar.molecule("CC(C)=O", "acetone"))
    assert first["status"] == "repaired" and _repair(sidecar, first["molecule"])["status"] == "already-optimal"


def test_the_amino_groups_of_urea_are_not_flat(sidecar: Any) -> None:
    """Pyramids, on opposite sides (C2), by microwave spectroscopy; the flat form is a saddle point."""
    urea = sidecar.call("sim.minimize", {"molecule": sidecar.molecule("NC(N)=O", "urea"), "method": "GFN2-xTB"})["geometry"]
    for nitrogen in (a["i"] for a in urea["atoms"] if a["el"] == "N"):
        assert sum(_angles(urea, nitrogen)) < 355


def _has_pyscf(sidecar: Any) -> bool:
    return sidecar.call("system.capabilities", {})["engines"]["libraries"].get("pyscf") != "unavailable"


@pytest.mark.parametrize("degrees", [0, 180])
def test_hydrogen_peroxide_drawn_flat_is_twisted(sidecar: Any, degrees: int) -> None:
    """111.5° by infrared spectroscopy, O–O 1.452 Å, O–O–H 99.9°. Both flat forms are saddle points; GFN2-xTB's minimum is one of them."""
    x, y, z = 0.95 * math.sin(math.radians(80)), 0.95 * math.cos(math.radians(80)), math.radians(degrees)
    atoms = [("O", 0.0, 0.0, 0.0), ("O", 0.0, 1.46, 0.0), ("H", x, -y, 0.0), ("H", x * math.cos(z), 1.46 + y, x * math.sin(z))]
    flat = {**sidecar.molecule("OO", "hydrogen peroxide")}
    flat["atoms"] = [{**old, "x": at[1], "y": at[2], "z": at[3]} for old, at in zip(flat["atoms"], atoms, strict=True)]
    report = _repair(sidecar, flat)
    assert report["status"] == "repaired" and 105 < _turn(report["molecule"], 2, 0, 1, 3) < 125
    if _has_pyscf(sidecar):
        assert report["residualEnergy"]["model"] == "B3LYP/def2-TZVPD"
        p = _places(report["molecule"])
        assert np.linalg.norm(p[0] - p[1]) == pytest.approx(1.452, abs=0.02) and _angles(report["molecule"], 0)[0] == pytest.approx(99.9, abs=2)
