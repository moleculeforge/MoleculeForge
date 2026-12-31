"""Audit loop 57: Repair's check of bond lengths and angles against their usual ranges, and Repair where atoms overlap.

The check marked right structures (nitro groups, carboxylates, five-membered rings, H₂S, PF₅), and Repair crashed for IF₅ and
refused every structure with atoms on top of each other, which is what a repair is for.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from rdkit.Chem import rdMolTransforms
from test_shapes import job, places, read

from mfcompute.chem import convert, geometry, report, validate
from mfcompute.models import Atom, Molecule

ROOT = Path(os.environ.get("MF_RESOURCE_DIR") or Path(__file__).resolve().parents[3])
LIBRARY = json.loads((ROOT / "data/molecules/library.json").read_text(encoding="utf-8"))["molecules"]


def tables(molecule: Molecule) -> dict[str, Any]:
    return geometry.geometry_tables(convert.to_rdkit(molecule))


def marked(found: dict[str, Any]) -> list[str]:
    return [f"{row['type']} {row['min']}-{row['max']}" for row in found["bondTable"] if not row["withinRange"]] + \
           [f"{row['element']} {row['class']} {row['min']}-{row['max']}" for row in found["angleTable"] if not row["withinRange"]]


def moved(molecule: Molecule, places: np.ndarray) -> Molecule:
    atoms = [a.model_copy(update=dict(zip("xyz", map(float, p), strict=True))) for a, p in zip(molecule.atoms, places, strict=True)]
    return molecule.model_copy(update={"atoms": atoms})


def test_no_library_molecule_is_marked() -> None:
    wrong = {entry["molecule"]["name"]: marks for entry in LIBRARY if (marks := marked(tables(Molecule.model_validate(entry["molecule"]))))}
    assert not wrong


@pytest.mark.parametrize("smiles", [
    "C[N+](=O)[O-]", "O=[N+]([O-])c1ccccc1", "CC(=O)[O-]", "CN=[N+]=[N-]", "CN=C=O", "c1cc[nH]c1", "c1ccsc1", "C1CCCC1", "S", "FP(F)(F)(F)F", "F",
    "[O-]Cl(=O)(=O)=O", "O=S(=O)=O", "CC(N)=O", "C1CC1", "C1CCC1", "O=C1CCC1", "C#C", "P", "COC", "CSC", "CS(C)(=O)=O", "OB(O)O", "O=C=O",
])
def test_right_structures_are_not_marked(smiles: str) -> None:
    assert not marked(tables(read(smiles)))


@pytest.mark.parametrize(("name", "smiles"), json.loads((ROOT / "tests/fixtures/shapes.json").read_text(encoding="utf-8"))["unmarked"]["rows"])
def test_nor_are_those_found_in_a_sample_of_pubchem(name: str, smiles: str) -> None:
    """One in 60 molecules was: bonds between unsaturated atoms and where rings meet, nitrogens beside silicon or phosphorus,
    radicals, and angles that rings of five set."""
    assert not marked(tables(read(smiles)))


def test_an_oxygen_beside_silicon_bends_easily() -> None:
    """A siloxane's angle is 150° and an ether's 112°."""
    siloxane, ether = (next(row for row in tables(read(smiles))["angleTable"] if row["element"] == "O") for smiles in ("C[Si](C)(C)O[Si](C)(C)C", "COC"))
    assert siloxane["mean"] > 135 and siloxane["withinRange"] and siloxane["range"][1] == 180
    assert ether["withinRange"] and ether["range"][1] < 130


@pytest.mark.parametrize(("smiles", "bond", "length"), [("Cl[Ti](Cl)(Cl)Cl", "Cl–Ti", 2.17), ("[NH3+][Pt-2]([NH3+])(Cl)Cl", "N–Pt", 2.05), ("[NH3+][Pt-2]([NH3+])(Cl)Cl", "Cl–Pt", 2.33)])
def test_the_usual_length_of_a_metals_bond(smiles: str, bond: str, length: float) -> None:
    """That of its oxidation number and its ligand. The sum of the radii is 2.35 Å for titanium chloride and 1.94 for platinum's ammonia."""
    usual = next(row for row in tables(read(smiles))["bondTable"] if row["type"] == bond)["reference"]["typical"]
    assert usual == pytest.approx(length, abs=0.04)


def test_wrong_structures_are_marked() -> None:
    propane = convert.to_rdkit(read("CCC"))
    conf = propane.GetConformer()
    rdMolTransforms.SetBondLength(conf, 0, 1, 1.85)
    assert [m.split()[0] for m in marked(geometry.geometry_tables(propane))] == ["C–C"]
    rdMolTransforms.SetBondLength(conf, 0, 1, 1.53)
    rdMolTransforms.SetAngleDeg(conf, 0, 1, 2, 75.0)
    assert any(m.startswith("C ") for m in marked(geometry.geometry_tables(propane)))


def test_a_metal_has_no_class_of_angles() -> None:
    """VSEPR's classes are the main group's: cisplatin's platinum is no tetrahedron."""
    found = tables(read("[NH3+][Pt-2]([NH3+])(Cl)Cl"))
    assert {row["element"] for row in found["angleTable"]} == {"N"}
    assert {row["type"] for row in found["bondTable"]} == {"Cl–Pt", "N–Pt", "H–N"}


def test_the_report_shows_the_check() -> None:
    """In a language's own words, a row that is off as such."""
    molecule = read("CCC")
    at = places(molecule)
    at[0] += (at[0] - at[1]) * 0.3
    result = geometry.repair(moved(molecule, at), refine="none", force_field="auto", ctx=job())
    text = str(report.export(result, "markdown")["data"])
    assert "C–C" in text and "C–H" in text


# ---------------------------------------------------------------------------
# Atoms on top of each other
# ---------------------------------------------------------------------------


def repaired(molecule: Molecule) -> Molecule:
    result = geometry.repair(molecule, refine="none", force_field="auto", ctx=job())
    assert result["status"] != "failed", result.get("reason")
    out: Molecule = result["molecule"]
    assert not validate.geometry_issues(out) and not marked(tables(out))
    return out


@pytest.mark.parametrize(("smiles", "together"), [
    ("CCO", (0, 1)), ("CCO", (0, 8)), ("c1ccccc1O", (2, 5)), ("FS(F)(F)(F)(F)F", (0, 2)), ("[NH3+][Pt-2]([NH3+])(Cl)Cl", (3, 4)), ("CC(=O)Oc1ccccc1C(=O)O", (0, 12)),
])
def test_atoms_on_top_of_each_other(smiles: str, together: tuple[int, int]) -> None:
    molecule = read(smiles)
    at = places(molecule)
    at[together[1]] = at[together[0]]
    broken = moved(molecule, at)
    assert {i.code for i in validate.geometry_issues(broken)} & {"ATOMS_OVERLAP", "CLASH"}
    assert repaired(broken).meta.smiles == molecule.meta.smiles


def test_every_atom_in_one_place() -> None:
    """Which hand the stereocentre has, these coordinates do not say. It is given one, and named as that."""
    molecule = read("CC(N)C(=O)O")
    built = repaired(moved(molecule, np.zeros((len(molecule.atoms), 3)) + 0.5))
    assert built.meta.smiles in ("C[C@H](N)C(=O)O", "C[C@@H](N)C(=O)O") and built.meta.smiles == convert.annotate(built).meta.smiles


@pytest.mark.parametrize("smiles", ["FI(F)(F)(F)F", "F[Xe]F", "FS(F)(F)F", "ClP(Cl)(Cl)(Cl)Cl"])
def test_unusual_centres_are_repaired_too(smiles: str) -> None:
    assert repaired(read(smiles)).meta.smiles == read(smiles).meta.smiles


def test_ligands_on_top_of_each_other_are_seen() -> None:
    """Two neighbours of one atom are never "bonded or near by": in an octahedron of UFF's they can lie in one another."""
    molecule = read("FS(F)(F)(F)(F)F")
    at = places(molecule)
    centre = next(i for i, a in enumerate(molecule.atoms) if a.el == "S")
    first, second = [i for i, a in enumerate(molecule.atoms) if a.el == "F"][:2]
    at[second] = at[first] + 0.35
    at[second] = at[centre] + (at[second] - at[centre]) / np.linalg.norm(at[second] - at[centre]) * 1.56
    issues = validate.geometry_issues(moved(molecule, at))
    assert [i.code for i in issues] == ["CLASH"] and set(issues[0].atoms) == {first, second}


def test_an_atom_alone_has_nothing_to_overlap() -> None:
    alone = Molecule(id="x", name="", atoms=[Atom(i=0, el="He", x=0.0, y=0.0, z=0.0)], bonds=[])
    assert not validate.geometry_issues(alone)
