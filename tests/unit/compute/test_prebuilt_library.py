"""§7.6 / §7.4: every shipped prebuilt molecule is valid as stored and physically reasonable."""

from __future__ import annotations

import itertools
import json
import math
from datetime import datetime
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from test_conformers import is_chair, rings, turn
from test_shapes import angle, neighbours, places

from mfcompute.chem import convert, geometry, symmetry, validate
from mfcompute.models import Molecule

ROOT = Path(__file__).resolve().parents[3]
LIBRARY = json.loads((ROOT / "data" / "molecules" / "library.json").read_text(encoding="utf-8"))["molecules"]
CATALOG = json.loads((ROOT / "data" / "molecules" / "catalog.json").read_text(encoding="utf-8"))["molecules"]
MOLECULES = [Molecule.model_validate(entry["molecule"]) for entry in LIBRARY]
NAMED = {m.name: m for m in MOLECULES}

#: Molecules whose shape is known, by the point group of their nuclei.
POINT_GROUPS = {
    "Oh": ["Sulfur hexafluoride", "Uranium hexafluoride"],
    "Td": ["Methane", "Ammonium", "Silane", "Carbon tetrachloride", "Tin(IV) chloride", "Titanium tetrachloride", "Osmium tetroxide", "Phosphate", "Sulfate", "Adamantane"],
    "D6h": ["Benzene"],
    "D3h": ["Boron trifluoride", "Aluminium chloride (monomer)", "Carbonate", "Nitrate", "Sulfur trioxide", "Cyclopropane"],
    "D3d": ["Ethane", "Cyclohexane"],
    "D2h": ["Ethene", "Tetrafluoroethylene", "Naphthalene", "Anthracene"],
    "D2": ["Biphenyl"],
    "C2h": ["Butane", "Hexane", "Octane", "1,3-Butadiene", "1,4-Dioxane", "Terephthalic acid", "Oxalic acid"],
    "C3v": ["Ammonia", "Phosphine", "Hydronium", "Chloroform", "Chloromethane", "Fluoromethane", "Acetonitrile", "Isobutane", "Trimethylamine"],
    "C2v": ["Water", "Hydrogen sulfide", "Sulfur dioxide", "Ozone", "Formaldehyde", "Dichloromethane", "Propane", "Pentane", "Dimethyl ether", "Dimethyl sulfide", "Pyridine",
            "Furan", "Thiophene", "Pyrrole", "Chlorobenzene", "Nitrobenzene", "o-Xylene"],
    "C2": ["Hydrogen peroxide", "Hydrazine", "Cyclohexene", "Tetrahydrofuran"],
}


def test_at_least_one_hundred_molecules_with_complete_metadata() -> None:
    assert len(MOLECULES) >= 100 and [m.name for m in MOLECULES] == [spec["name"] for spec in CATALOG]
    for m in MOLECULES:
        assert m.name and m.formula and m.meta.smiles and m.meta.inchi and m.meta.inchikey and m.meta.category, m.name
        assert datetime.fromisoformat(m.meta.created).tzinfo is not None, f"{m.name}: created must be ISO 8601 (§6.1)"
        assert all(np.isfinite([a.x, a.y, a.z]).all() for a in m.atoms), m.name


def test_an_entry_says_whether_its_isomer_is_known() -> None:
    """The interface shows the wedges of a molecule only where it knows that they were stated. A rebuild of the library had lost
    that: the sketch of L-alanine showed none."""
    states = {spec["name"]: convert.parse("smiles", spec["smiles"], embed3d=False)[0].meta.stereo for spec in CATALOG}
    assert {m.name: m.meta.stereo for m in MOLECULES} == states
    assert {e["molecule"]["name"] for e in LIBRARY if e["wedges"]} == {name for name, state in states.items() if state == "defined"}
    assert states["L-Alanine"] == states["Cholesterol"] == "defined" and "partial" not in states.values()


@pytest.mark.parametrize("molecule", MOLECULES, ids=[m.name for m in MOLECULES])
def test_prebuilt_molecule_validates_with_zero_corrections(molecule: Molecule) -> None:
    result = validate.validate(molecule, [], [], True)
    assert result["status"] == "valid" and not result["fixes"], f"{molecule.name}: {result['message']}"


@pytest.mark.parametrize("molecule", MOLECULES, ids=[m.name for m in MOLECULES])
def test_prebuilt_geometry_has_no_clashes(molecule: Molecule) -> None:
    """§7.4: no two atoms closer than 0.7 Å."""
    if len(molecule.atoms) < 2:
        return
    xyz = np.array([[a.x, a.y, a.z] for a in molecule.atoms])
    distances = np.linalg.norm(xyz[:, None, :] - xyz[None, :, :], axis=-1)
    np.fill_diagonal(distances, np.inf)
    assert distances.min() >= 0.7, f"{molecule.name}: atoms {np.unravel_index(distances.argmin(), distances.shape)} at {distances.min():.3f} Å"


@pytest.mark.parametrize(("group", "name"), [(group, name) for group, names in POINT_GROUPS.items() for name in names])
def test_a_known_molecule_has_its_symmetry(group: str, name: str) -> None:
    """Hydrogen peroxide was flat in the library, hydrazine had its lone pairs opposed and cyclohexane was a twist-boat."""
    molecule = NAMED[name]
    assert symmetry.point_group([a.el for a in molecule.atoms], places(molecule), 0.05) == group


def test_saturated_six_membered_rings_are_chairs() -> None:
    found = {(m.name, ring): is_chair(m, ring) for m in MOLECULES for ring in rings(m)}
    assert len(found) >= 10 and [name for (name, _), chair in found.items() if not chair] == []


def test_lone_pairs_side_by_side_turn_away_from_each_other() -> None:
    """About 112° in hydrogen peroxide and 91° between the lone pairs of hydrazine."""
    peroxide = NAMED["Hydrogen peroxide"]
    (a, b), p = [i for i, atom in enumerate(peroxide.atoms) if atom.el == "O"], places(peroxide)
    ends = [next(n for n in neighbours(peroxide, i) if peroxide.atoms[n].el == "H") for i in (a, b)]
    assert abs(turn(p, ends[0], a, b, ends[1])) == pytest.approx(114, abs=6)
    hydrazine = NAMED["Hydrazine"]
    (a, b), p = [i for i, atom in enumerate(hydrazine.atoms) if atom.el == "N"], places(hydrazine)
    pairs = [2 * p[i] - p[[n for n in neighbours(hydrazine, i) if hydrazine.atoms[n].el == "H"]].mean(axis=0) for i in (a, b)]
    assert abs(turn(np.array([pairs[0], p[a], p[b], pairs[1]]), 0, 1, 2, 3)) == pytest.approx(91, abs=10)


@pytest.mark.parametrize(("name", "length", "between"), [
    ("Hydrogen", 0.7414, None), ("Hydrogen fluoride", 0.9168, None), ("Hydrogen chloride", 1.2746, None), ("Water", 0.9578, 104.5), ("Hydrogen sulfide", 1.3356, 92.1),
    ("Ammonia", 1.0116, 106.7), ("Phosphine", 1.4118, 93.4), ("Methane", 1.0870, 109.5), ("Silane", 1.4737, 109.5), ("Hydronium", 0.9758, 111.3), ("Ammonium", 1.0208, 109.5),
])
def test_small_hydrides_are_as_measured(name: str, length: float, between: float | None) -> None:
    """Equilibrium structures by spectroscopy. The force field's water, 0.969 Å, would pass for the minimum in Repair, which leaves
    a structure alone that is within 0.05 kcal/mol of it."""
    molecule = NAMED[name]
    centre, p = max(range(len(molecule.atoms)), key=lambda i: len(neighbours(molecule, i))), places(molecule)
    around = [p[i] - p[centre] for i in neighbours(molecule, centre)]
    assert [float(np.linalg.norm(v)) for v in around] == pytest.approx([length] * len(around), abs=0.009)
    assert [angle(u, v) for u, v in itertools.combinations(around, 2)] == pytest.approx([between] * math.comb(len(around), 2), abs=1.5)


@pytest.mark.parametrize("spec", [spec for spec in CATALOG if "measured" in spec], ids=lambda spec: spec["name"])
def test_measured_bond_lengths_are_kept(spec: dict[str, Any]) -> None:
    """GFN2-xTB does not know uranium, and is 0.03 to 0.09 Å off for the others."""
    molecule, bond = NAMED[spec["name"]], spec["measured"]["bond"]
    centre, p = max(range(len(molecule.atoms)), key=lambda i: len(neighbours(molecule, i))), places(molecule)
    for i in neighbours(molecule, centre):
        assert np.linalg.norm(p[centre] - p[i]) == pytest.approx(bond[molecule.atoms[i].el] if isinstance(bond, dict) else bond, abs=1e-3)


@pytest.mark.parametrize("molecule", [m for m in MOLECULES if m.bonds], ids=lambda m: m.name)
def test_every_bond_and_angle_is_usual_for_its_kind(molecule: Molecule) -> None:
    """By the table that Repair shows."""
    tables = geometry.geometry_tables(convert.to_rdkit(molecule))
    assert [row["type"] for row in tables["bondTable"] if not row["withinRange"]] == []
    assert [(row["element"], row["class"]) for row in tables["angleTable"] if not row["withinRange"]] == []
