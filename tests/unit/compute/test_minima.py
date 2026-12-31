"""Audit loop 57: a minimisation ends at a minimum, as the isomer that came in, and with the shape the atoms have.

The forces on atoms in a plane point along the plane, so biphenyl drawn flat stayed flat; MMFF94 turned cis azo compounds
into the trans ones; UFF folded iron and manganese complexes; and structures that 1.0.x had built wrong (SF₄ as a tetrahedron)
stayed wrong in everything done with them.
"""

from __future__ import annotations

import itertools
import math
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from rdkit import Chem
from rdkit.Chem import AllChem, rdMolTransforms
from test_conformers import table
from test_shapes import (
    OCTAHEDRON,
    SQUARE,
    TETRAHEDRON,
    angle,
    angles,
    flat,
    job,
    neighbours,
    places,
    read,
)

from mfcompute.chem import convert, geometry, shapes, validate
from mfcompute.models import Atom, Bond, MdParams, MinimizeParams, Molecule, PropertiesParams
from mfcompute.rpc import CHEMISTRY_ERROR, INTERNAL_ERROR, RpcError
from mfcompute.sim import forcefield, md, minimize, mmff, properties, xtb


def name_of(molecule: Molecule) -> str:
    return convert.annotate(molecule).meta.smiles


def turned(smiles: str, four: tuple[int, int, int, int], degrees: float) -> Chem.Mol:
    """The molecule at rest but for one torsion angle."""
    rd = Chem.AddHs(Chem.MolFromSmiles(smiles))
    AllChem.EmbedMolecule(rd, randomSeed=3)
    AllChem.MMFFOptimizeMolecule(rd, mmffVariant="MMFF94s", maxIters=5000)
    rdMolTransforms.SetDihedralDeg(rd.GetConformer(), *four, degrees)
    return rd


# ---------------------------------------------------------------------------
# Saddle points
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("smiles", "four", "start", "low", "high"), [
    ("c1ccccc1-c1ccccc1", (4, 5, 6, 7), 0, 30, 60), ("CC", (2, 0, 1, 5), 0, 55, 65), ("CCCC", (0, 1, 2, 3), 0, 60, 180), ("CSSC", (0, 1, 2, 3), 180, 70, 100),
])
def test_a_structure_held_by_symmetry_goes_on(smiles: str, four: tuple[int, int, int, int], start: float, low: float, high: float) -> None:
    """Flat biphenyl, eclipsed ethane: the forces along the torsion are zero there."""
    rd = turned(smiles, four, start)
    result = forcefield.minimize(rd, "MMFF94s", job(), stream=False)
    assert result.converged
    now = abs(rdMolTransforms.GetDihedralDeg(rd.GetConformer(), *four))
    assert low <= (min(now, 180 - now) if "c" in smiles else now) <= high
    again = Chem.Mol(rd)
    forcefield.nudge(again, 0.05)
    assert forcefield.minimize(again, "MMFF94s", job(), stream=False).energy_final == pytest.approx(result.energy_final, abs=0.01)


@pytest.mark.parametrize(("smiles", "at"), [
    ("O", [(0, 0, 0), (0.97, 0, 0), (-0.97, 0, 0)]), ("N", [(0, 0, 0), (1, 0, 0), (-0.5, 0.75**0.5, 0), (-0.5, -(0.75**0.5), 0)]),
], ids=["water in a line", "flat ammonia"])
def test_a_structure_held_exactly_goes_on(smiles: str, at: list[tuple[float, float, float]]) -> None:
    """No force at all leads out of a line or a plane where every coordinate says so to the last digit."""
    rd = convert.to_rdkit(read(smiles))
    rd.GetConformer().SetPositions(np.array(at, dtype=float))
    assert forcefield.minimize(rd, "MMFF94s", job(), stream=False).converged
    assert max(angles(convert.from_rdkit(rd), rd.GetAtomWithIdx(0).GetSymbol())) < 110


def test_a_molecule_at_its_minimum_stays_there() -> None:
    rd = convert.to_rdkit(read("CC(=O)Oc1ccccc1C(=O)O"))
    forcefield.minimize(rd, "MMFF94s", job(), stream=False)
    before = rd.GetConformer().GetPositions()
    forcefield.minimize(rd, "MMFF94s", job(), stream=False)
    assert np.abs(rd.GetConformer().GetPositions() - before).max() < 0.01


# ---------------------------------------------------------------------------
# The isomer that came in
# ---------------------------------------------------------------------------

CROWDED: dict[str, str] = {name: smiles for name, smiles in table("cis")}


@pytest.mark.parametrize("name", CROWDED)
def test_a_crowded_cis_compound_stays_cis(name: str) -> None:
    """Opened, drawn flat and relaxed, minimised, repaired: cis azo compounds became trans on the way, and nothing said so."""
    wanted = Chem.CanonSmiles(CROWDED[name])
    opened = read(CROWDED[name])
    sketch = convert.parse("smiles", CROWDED[name], embed3d=False)[0]
    assert name_of(opened) == wanted
    assert name_of(geometry.quick_relax(sketch, job(), add_hydrogens=True)) == wanted
    assert name_of(geometry.quick_relax(opened, job())) == wanted
    for start in (opened, sketch):
        assert name_of(minimize.run(MinimizeParams(molecule=start), job())["geometry"]) == wanted
        assert name_of(geometry.repair(start, refine="fast", force_field="auto", ctx=job())["molecule"]) == wanted


@pytest.mark.parametrize(("name", "smiles"), table("sides"), ids=[name for name, _ in table("sides")])
def test_a_double_bond_is_built_on_the_side_that_is_stated(name: str, smiles: str) -> None:
    """Two large groups on one side of Si=Si, Si=C or Ge=Ge came out on opposite sides, under the other isomer's name, and
    cis-1,1'-azoadamantane was refused."""
    opened = read(smiles)
    assert name_of(opened) == opened.meta.smiles == Chem.CanonSmiles(smiles)
    mol = convert.to_rdkit(opened)
    a, b, c, d = mol.GetSubstructMatch(Chem.MolFromSmarts("[!#1]~[*]=[*]~[!#1]"))
    turn = abs(rdMolTransforms.GetDihedralDeg(mol.GetConformer(), a, b, c, d))
    assert min(turn, 180 - turn) < 45  # the forces of UFF leave the crowded ones up to 40° from flat


@pytest.mark.parametrize(("name", "smiles"), table("isomers"), ids=[name for name, _ in table("isomers")])
def test_a_strained_isomer_stays_what_it_is(name: str, smiles: str) -> None:
    """trans-Bicyclo[4.1.0]heptane opened as the cis compound under the trans one's name: a chair, tried for its larger ring,
    turned the atom where the rings join over. A drawing with a wedge lost the arrangement of its double bonds, and got one by
    chance. The web edition opened trans-cyclooctene as cis."""
    wanted = Chem.CanonSmiles(smiles)
    opened, drawn = read(smiles), drawn_with_wedges(smiles)
    assert name_of(opened) == name_of(drawn) == opened.meta.smiles == wanted
    assert not [i.code for i in validate.geometry_issues(opened)]
    for start in (opened, drawn):
        assert name_of(geometry.quick_relax(start, job(), add_hydrogens=True)) == wanted
        assert name_of(minimize.run(MinimizeParams(molecule=start), job())["geometry"]) == wanted
        assert name_of(geometry.repair(start, refine="fast", force_field="auto", ctx=job())["molecule"]) == wanted


@pytest.mark.parametrize("smiles", [smiles for _, smiles in table("impossible")])
def test_an_impossible_isomer_is_refused(smiles: str) -> None:
    with pytest.raises(RpcError) as refused:
        read(smiles)
    assert refused.value.data == {"code": "EMBED_STEREO_FAILED"}


def test_what_cannot_be_built_at_all_is_not_blamed_on_its_labels(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(convert._Embedding, "_found", lambda *_, **__: False)
    for smiles in ("C[C@H](N)C(=O)O", "CCO"):
        with pytest.raises(RpcError) as refused:
            read(smiles)
        assert refused.value.data == {"code": "EMBED_FAILED"}


def test_an_isomer_the_force_field_cannot_hold_is_reported(monkeypatch: pytest.MonkeyPatch) -> None:
    """MMFF94 as published has one weak torsion about P=P, and no minimum for this diphosphene: a generated structure of it is
    given, and the result says so."""
    monkeypatch.delitem(mmff.TORSIONS, (0, 0, 75, 75, 0))
    molecule = read(CROWDED["cis-di-tert-butyldiphosphene"])
    result = minimize.run(MinimizeParams(molecule=molecule), job())
    assert [note["code"] for note in result["warningCodes"]] == ["isomerLost"] and not result["converged"]
    assert result["warnings"][0].startswith("MMFF94 cannot hold this isomer")
    assert not [i.code for i in validate.geometry_issues(result["geometry"])]
    ordinary = minimize.run(MinimizeParams(molecule=read(CROWDED["cis-stilbene"])), job())
    assert ordinary["warningCodes"] == [] and ordinary["converged"]


def test_an_isomer_that_cannot_be_generated_stays_as_it_came() -> None:
    """MMFF94 turns a centre of this molecule over, and no form of it can be generated to start over from. The other isomer was
    given for it: Minimise said that it had converged, and Repair that all was well."""
    [[_, smiles, block]] = table("unheld")
    molecule = convert.parse("mol", block)[0]
    assert name_of(molecule) == Chem.CanonSmiles(smiles)
    result = minimize.run(MinimizeParams(molecule=molecule), job())
    assert [note["code"] for note in result["warningCodes"]] == ["isomerLost"] and not result["converged"]
    assert places(result["geometry"]) == pytest.approx(places(molecule), abs=1e-4)
    report = geometry.repair(molecule, refine="fast", force_field="auto", ctx=job())
    assert report["status"] == "repaired"  # not "already optimal"
    assert [m["detailsKey"] for m in report["methods"] if m["stage"] == "minimize"] == ["isomerLost"]
    for kept in (report["molecule"], geometry.quick_relax(molecule, job(), add_hydrogens=True)):
        assert name_of(kept) == name_of(molecule)


def drawn_with_wedges(smiles: str) -> Molecule:
    """The molecule as the 2D canvas holds it, with its wedges."""
    rd = Chem.MolFromSmiles(smiles)
    AllChem.Compute2DCoords(rd)
    rows = [line.split() for line in Chem.MolToMolBlock(rd).splitlines()[4:4 + rd.GetNumAtoms() + rd.GetNumBonds()]]
    atoms = [Atom(i=i, el=row[3], x=float(row[0]), y=float(row[1]), z=0) for i, row in enumerate(rows[:rd.GetNumAtoms()])]
    bonds = [Bond(a=int(a) - 1, b=int(b) - 1, order="double" if order == "2" else "single", stereo={"1": "wedge", "6": "hash"}.get(wedge, "none"))  # type: ignore[arg-type]
             for a, b, order, wedge in rows[rd.GetNumAtoms():]]
    return Molecule(id="drawn", atoms=atoms, bonds=bonds)


def test_stereocentres_of_a_flat_sketch_are_kept() -> None:
    """The added hydrogens and the first push gave every centre of a flat drawing a label by chance, which then counted."""
    for smiles in ("C[C@H](N)C(=O)O", "C[C@@H](O)[C@@H](O)CC", "C[C@H]1CCCC[C@H]1C", "OC[C@H]1O[C@@H](O)[C@H](O)[C@@H](O)[C@@H]1O"):
        drawn = drawn_with_wedges(smiles)
        assert name_of(drawn) == Chem.CanonSmiles(smiles)
        assert name_of(geometry.quick_relax(drawn, job(), add_hydrogens=True)) == Chem.CanonSmiles(smiles)
        assert name_of(minimize.run(MinimizeParams(molecule=drawn), job())["geometry"]) == Chem.CanonSmiles(smiles)
        assert name_of(geometry.repair(drawn, refine="fast", force_field="auto", ctx=job())["molecule"]) == Chem.CanonSmiles(smiles)


def test_starting_over_needs_a_structure_to_start_from(monkeypatch: pytest.MonkeyPatch) -> None:
    before = convert.to_rdkit(read(CROWDED["cis-azobenzene"]))
    at = before.GetConformer().GetPositions() + np.array([5.0, 0.0, 0.0])
    mol = Chem.Mol(before)
    mol.GetConformer().SetPositions(at)
    assert forcefield._start_over(mol, before)
    assert np.linalg.norm(mol.GetConformer().GetPositions().mean(axis=0) - before.GetConformer().GetPositions().mean(axis=0)) < 0.5  # where the old one was
    implicit = Chem.RemoveHs(before)
    assert not forcefield._start_over(Chem.Mol(implicit), implicit)  # the generator would add atoms

    def refuse(*_: Any, **__: Any) -> Chem.Mol:
        raise RpcError(CHEMISTRY_ERROR, "none", {"code": "EMBED_FAILED"})

    monkeypatch.setattr(convert, "embed_3d", refuse)
    mol.GetConformer().SetPositions(at)
    assert not forcefield._start_over(mol, before)
    assert (mol.GetConformer().GetPositions() == at).all()


# ---------------------------------------------------------------------------
# Structures as 1.0.x built them
# ---------------------------------------------------------------------------

#: Each atom's element and place, bonded in a star around the second; that atom's element; the angles it should have.
OLD: dict[str, tuple[list[list[Any]], str, list[float]]] = {name: (atoms, centre, expected) for name, atoms, centre, expected in table("old")}


def star(atoms: list[Any]) -> Molecule:
    return convert.annotate(Molecule(id="old", atoms=[Atom(i=i, el=el, x=x, y=y, z=z) for i, (el, x, y, z) in enumerate(atoms)],
                                     bonds=[Bond(a=1, b=i, order="single") for i in range(len(atoms)) if i != 1]))


@pytest.mark.parametrize("name", OLD)
def test_an_old_file_gets_its_right_shape(name: str) -> None:
    atoms, centre, expected = OLD[name]
    old = star(atoms)
    assert shapes.misshapen(convert.to_rdkit(old))
    for molecule in (geometry.quick_relax(old, job()), geometry.repair(old, refine="fast", force_field="auto", ctx=job())["molecule"]):
        off = [abs(a - b) for a, b in zip(angles(molecule, centre), expected, strict=True)]
        assert max(off) < (22 if name == "SF4" else 6), [round(a) for a in angles(molecule, centre)]  # SF₄'s 120° is 102° in truth, and by GFN2-xTB
        assert not shapes.misshapen(convert.to_rdkit(molecule))


PHENOXYL = [("O", 2.655, 0.235, 0.004), ("C", 1.423, 0.126, 0.002), ("C", 0.763, -1.168, -0.026), ("C", -0.599, -1.27, -0.028), ("C", -1.399, -0.124, -0.002), ("C", -0.813, 1.145, 0.025),
            ("C", 0.546, 1.284, 0.028), ("H", 1.398, -2.041, -0.045), ("H", -1.07, -2.243, -0.049), ("H", -2.474, -0.219, -0.004), ("H", -1.448, 2.019, 0.045), ("H", 1.017, 2.255, 0.049)]


def test_a_flat_molecule_with_odd_lengths_is_no_drawing() -> None:
    """The phenoxyl radical, by GFN2-xTB: its C–O is 0.12 Å shorter than a phenol's, and it is flat."""
    atoms = [Atom(i=i, el=el, x=x, y=y, z=z, hCount=0 if el != "H" else None) for i, (el, x, y, z) in enumerate(PHENOXYL)]
    bonds = [Bond(a=0, b=1, order="single"), *(Bond(a=1 + k, b=1 + (k + 1) % 6, order="aromatic") for k in range(6)), *(Bond(a=2 + k, b=7 + k, order="single") for k in range(5))]
    rd = convert.to_rdkit(Molecule(id="r", atoms=atoms, bonds=bonds))
    assert not shapes.is_drawing(rd) and not shapes.misshapen(rd)


# ---------------------------------------------------------------------------
# What a force field is not used for
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("smiles", "mmff", "uff"), [
    ("F[Si-2](F)(F)(F)(F)F", False, True), ("F[Si-](F)(F)(F)F", False, True), ("C[Si](C)(C)C", True, True), ("FS(F)(F)F", False, False), ("O=S(=O)=O", False, True),
    ("Cl[Fe-](Cl)(Cl)Cl", False, False), ("Cl[Al-](Cl)(Cl)Cl", False, True), ("Cl[Ti](Cl)(Cl)Cl", False, True), ("[OH2+][Mg-4]([OH2+])([OH2+])([OH2+])([OH2+])[OH2+]", False, True),
    ("O=C=[Cr](=C=O)(=C=O)(=C=O)(=C=O)=C=O", False, None), ("c1ccccc1", True, True), ("CC(=O)O", True, True), ("[CH3-]", False, None),
])
def test_which_force_field_describes_which_atoms(smiles: str, mmff: bool, uff: bool | None) -> None:
    """MMFF94 took SiF₆²⁻ for a silane; UFF pulls four chlorines on iron to 90° and 180°."""
    rd = convert.to_rdkit(read(smiles))
    assert forcefield.covers(rd, "MMFF94") == mmff
    if uff is not None:
        assert forcefield.covers(rd, "UFF") == uff


@pytest.mark.parametrize(("centre", "ligand", "charge", "expected"), [("Fe", "Cl", -1, TETRAHEDRON), ("Mn", "Cl", -2, TETRAHEDRON), ("Ti", "Cl", 0, TETRAHEDRON), ("Zn", "Cl", -2, TETRAHEDRON)])
def test_a_metal_keeps_its_tetrahedron(centre: str, ligand: str, charge: int, expected: list[float]) -> None:
    molecule = read(f"{ligand}[{centre}{f'{charge:+d}' if charge else ''}]({ligand})({ligand}){ligand}")
    for result in (geometry.quick_relax(molecule, job()), geometry.quick_relax(flat(centre, ligand, 4, charge=charge), job())):
        assert max(abs(a - b) for a, b in zip(angles(result, centre), expected, strict=True)) < 5


def test_nearly_flat_titanium_chloride_ends_as_a_tetrahedron() -> None:
    """UFF has another minimum near the square, 70 kcal/mol up, which a small push does not lead out of."""
    square = flat("Ti", "Cl", 4, length=2.2)
    atoms = [a.model_copy(update={"z": 0.3 * (-1) ** a.i if a.i else 0.0}) for a in square.atoms]
    rd = convert.to_rdkit(square.model_copy(update={"atoms": atoms}))
    result = forcefield.minimize(rd, "UFF", job(), stream=False)
    assert result.converged
    assert max(abs(a - 109.5) for a in angles(convert.from_rdkit(rd), "Ti")) < 3


def test_bridging_chlorines_stay_apart() -> None:
    """In Al₂Cl₆ each metal has two chlorines of its own and shares two."""
    molecule = read("[Cl][Al-]1([Cl])[Cl+][Al-]([Cl])([Cl])[Cl+]1")
    for result in (molecule, geometry.quick_relax(molecule, job())):
        p = places(result)
        chlorines = [i for i, a in enumerate(result.atoms) if a.el == "Cl"]
        assert min(np.linalg.norm(p[a] - p[b]) for a, b in itertools.combinations(chlorines, 2)) > 2.8
        for i in (i for i, a in enumerate(result.atoms) if a.el == "Al"):
            assert sorted(angle(p[a] - p[i], p[b] - p[i]) for a, b in itertools.combinations(neighbours(result, i), 2))[0] > 75


# ---------------------------------------------------------------------------
# Repair of what cannot be kept
# ---------------------------------------------------------------------------


def moved_to(molecule: Molecule, at: np.ndarray) -> Molecule:
    return molecule.model_copy(update={"atoms": [a.model_copy(update=dict(zip("xyz", map(float, p), strict=True))) for a, p in zip(molecule.atoms, at, strict=True)]})


def test_two_molecules_in_one_place_are_built_anew() -> None:
    """All their bonds and angles are right."""
    pair = read("c1ccccc1.c1ccccc1")
    first, second = Chem.GetMolFrags(convert.to_rdkit(pair))
    at = places(pair)
    at[list(second)] = at[list(first)] + [0.3, 0.3, 0.2]
    result = geometry.repair(moved_to(pair, at), refine="fast", force_field="auto", ctx=job())
    assert "CLASH" in {i.code for i in result["issuesFound"]}
    assert "RDKit ETKDGv3 distance geometry" in [m["method"] for m in result["methods"]]
    assert not validate.geometry_issues(result["molecule"])


def test_a_drawing_with_the_right_lengths_is_a_drawing_whichever_way_it_lies() -> None:
    """Decalin, flat, its bonds 1.53 Å long, tilted in space: pressed out of that plane it became the cis one, 2 kcal/mol higher."""
    drawn = convert.parse("smiles", "C1CCC2CCCCC2C1", embed3d=False)[0]
    at = places(drawn)
    at *= 1.53 / np.mean([np.linalg.norm(at[b.a] - at[b.b]) for b in drawn.bonds])
    tilted = moved_to(drawn, at @ np.linalg.qr(np.array([[1, 2, 0.5], [0.3, 1, 2], [2, 0.1, 1.0]]))[0].T + 1)
    assert convert.is_3d(tilted) and not validate.geometry_issues(tilted)
    result = geometry.repair(tilted, refine="fast", force_field="auto", ctx=job())
    assert result["residualEnergy"]["value"] == pytest.approx(forcefield.energy(convert.to_rdkit(read("C1CCC2CCCCC2C1")), "MMFF94"), abs=0.5)


# ---------------------------------------------------------------------------
# Repair, when GFN2-xTB fails or gives a shape that is not so
# ---------------------------------------------------------------------------


def broken(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(*_: Any, **__: Any) -> Any:
        raise RpcError(INTERNAL_ERROR, "xtb failed: the SCF did not converge", {"code": "ENGINE_FAILED"})

    monkeypatch.setattr(xtb, "available", lambda: True)
    monkeypatch.setattr(xtb, "optimize", fail)


def test_repair_keeps_the_force_fields_geometry_when_xtb_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    broken(monkeypatch)
    ethanol = read("CCO")
    stretched = ethanol.model_copy(update={"atoms": [a.model_copy(update={"x": a.x * 1.4, "y": a.y * 1.4, "z": a.z * 1.4}) for a in ethanol.atoms]})
    result = geometry.repair(stretched, refine="gfn2-xtb", force_field="auto", ctx=job())
    assert result["status"] == "repaired"
    assert [m["detailsKey"] for m in result["methods"] if m["method"].startswith("GFN2")] == ["failed"]
    p = places(result["molecule"])
    assert np.linalg.norm(p[0] - p[1]) == pytest.approx(1.52, abs=0.03) and np.linalg.norm(p[1] - p[2]) == pytest.approx(1.42, abs=0.03)


def test_repair_without_any_other_method(monkeypatch: pytest.MonkeyPatch) -> None:
    """No force field knows xenon. A bent XeF₂, for which GFN2-xTB finds no solution, is built anew, and that stands; from a
    right one there is nothing to give."""
    broken(monkeypatch)
    result = geometry.repair(star(OLD["XeF2"][0]), refine="gfn2-xtb", force_field="auto", ctx=job())
    assert angles(result["molecule"], "Xe") == pytest.approx([180], abs=2)
    assert [m["detailsKey"] for m in result["methods"] if m["method"].startswith("GFN2")] == ["failed"]
    with pytest.raises(RpcError) as error:
        geometry.repair(read("F[Xe]F"), refine="gfn2-xtb", force_field="auto", ctx=job())
    assert error.value.data["code"] == "ENGINE_FAILED"


def square_pyramid(mol: Chem.Mol) -> None:
    """SeF₄ as GFN2-xTB has it: four fluorines at the foot of a pyramid."""
    centre = next(a.GetIdx() for a in mol.GetAtoms() if a.GetDegree() == 4)
    conf = mol.GetConformer()
    conf.SetAtomPosition(centre, [0.0, 0.0, 0.5])
    for k, n in enumerate(mol.GetAtomWithIdx(centre).GetNeighbors()):
        conf.SetAtomPosition(n.GetIdx(), [1.6 * math.cos(k * math.pi / 2), 1.6 * math.sin(k * math.pi / 2), 0.0])


def test_a_shape_that_is_not_so_is_not_taken_from_xtb(monkeypatch: pytest.MonkeyPatch) -> None:
    """SeF₄ is a seesaw (101° and 169°); GFN2-xTB's minimum is a square pyramid, which Repair used to give."""
    def wrong(mol: Chem.Mol, *_: Any, **__: Any) -> xtb.XtbResult:
        square_pyramid(mol)
        return xtb.XtbResult(method="GFN2-xTB", version="6.8.0", converged=True, energy_hartree=-20.0)

    monkeypatch.setattr(xtb, "available", lambda: True)
    monkeypatch.setattr(xtb, "optimize", wrong)
    old = star([("F", 0.2, 1.3, -0.95), ("Se", 0.01, -0.21, -0.01), ("F", 1.7, -0.66, 0.23), ("F", -0.69, 0.6, 1.31), ("F", -1.23, -1.04, -0.58)])
    result = geometry.repair(old, refine="gfn2-xtb", force_field="auto", ctx=job())
    entry = next(m for m in result["methods"] if m["method"].startswith("GFN2"))
    assert entry["detailsKey"] == "otherShape" and entry["detailsParams"] == {"atom": "Se2"}
    assert max(abs(a - b) for a, b in zip(angles(result["molecule"], "Se"), [90.0] * 4 + [120.0, 180.0], strict=True)) < 6
    minimised = minimize.run(MinimizeParams(molecule=read("F[Se](F)(F)F"), method="GFN2-xTB"), job())
    assert [(note["code"], note["params"]["atom"]) for note in minimised["warningCodes"]] == [("otherShape", "Se2")]


def test_without_xtb_and_a_force_field_the_lengths_are_put_right(monkeypatch: pytest.MonkeyPatch) -> None:
    """XeF₄, square and planar as it should be, its bonds 8% too long: Repair said that nothing was to be done."""
    def wrong(mol: Chem.Mol, *_: Any, **__: Any) -> xtb.XtbResult:
        square_pyramid(mol)
        return xtb.XtbResult(method="GFN2-xTB", version="6.8.0", converged=True, energy_hartree=-20.0)

    monkeypatch.setattr(xtb, "available", lambda: True)
    monkeypatch.setattr(xtb, "optimize", wrong)
    fluoride = read("F[Xe](F)(F)F")
    centre = next(a.i for a in fluoride.atoms if a.el == "Xe")
    at = places(fluoride)
    for factor, status in ((1.0, "already-optimal"), (1.08, "repaired")):
        result = geometry.repair(moved_to(fluoride, (at - at[centre]) * factor), refine="gfn2-xtb", force_field="auto", ctx=job())
        assert result["status"] == status
        p = places(result["molecule"])
        assert [float(np.linalg.norm(p[n] - p[centre])) for n in neighbours(fluoride, centre)] == pytest.approx([1.935] * 4, abs=0.02)
        assert angles(result["molecule"], "Xe") == pytest.approx([90] * 4 + [180] * 2, abs=1)


def folded(smiles: str, degrees: float, stretch: float = 1.0) -> Molecule:
    """A molecule X–M–X with its angle at the metal and its bonds' lengths changed, as GFN2-xTB has PbCl₂ (59°, 2.69 Å)."""
    molecule = read(smiles)
    p, metal = places(molecule), next(a.i for a in molecule.atoms if a.el in ("Hg", "Pb", "Sn", "Cd", "Zn"))
    a, b = neighbours(molecule, metal)
    half = math.radians(degrees / 2)
    for end, side in ((a, 1), (b, -1)):
        way = np.array([side * math.sin(half), math.cos(half), 0.0])
        beyond = [end, *(i for i in neighbours(molecule, end) if i != metal)]
        shift = way * float(np.linalg.norm(p[end] - p[metal])) * stretch - (p[end] - p[metal])
        for i in beyond:
            p[i] = p[i] + shift
    p = p - p[metal]
    return molecule.model_copy(update={"atoms": [x.model_copy(update={"x": float(u), "y": float(v), "z": float(w)}) for x, (u, v, w) in zip(molecule.atoms, p, strict=True)]})


@pytest.mark.parametrize(("smiles", "atom", "degrees", "found"), [
    ("Cl[Pb]Cl", "Pb2", 59, True), ("Br[Sn]Br", "Sn2", 74, True), ("Br[Sn]Br", "Sn2", 100, False), ("Br[Sn]Br", "Sn2", 118, False), ("C[Hg]C", "Hg2", 150, True), ("C[Hg]C", "Hg2", 172, False),
    ("Cl[Cd]Cl", "Cd2", 140, True), ("Cl[Zn]Cl", "Zn2", 180, False),
])
def test_metals_folded_together(smiles: str, atom: str, degrees: float, found: bool) -> None:
    """GFN2-xTB brings the ligands of lead(II) and tin(II) together and bends mercury, zinc and cadmium with two ligands,
    which are straight. Bulky ligands may be further apart than usual."""
    assert shapes.strayed(convert.to_rdkit(folded(smiles, degrees))) == ([atom] if found else [])


@pytest.mark.parametrize(("smiles", "stretch", "bond"), [
    ("C[Hg]C", 1.13, "Hg2–C1"), ("C[Hg]C", 1.03, None), ("Cl[Pb]Cl", 1.1, "Pb2–Cl1"), ("Cl[Cd]Cl", 1.1, None),
])
def test_bonds_far_too_long(smiles: str, stretch: float, bond: str | None) -> None:
    rd = convert.to_rdkit(folded(smiles, 180 if "Hg" in smiles or "Cd" in smiles else 98, stretch))
    found = xtb.stretched(rd)
    assert (found.bond if found else None) in ((bond, bond.replace("C1", "C3").replace("Cl1", "Cl3")) if bond else (None,))
    if found:
        assert found.length == pytest.approx(found.usual * stretch, abs=0.03)


def test_carboxylates_may_hold_a_metal_by_both_oxygens() -> None:
    """The bonds of such a chelate are longer than the rule for one bond has them, and its angles are its own."""
    for smiles in ("CC(=O)O[Pb]OC(C)=O", "CC(=O)O[Zn]OC(C)=O", "CC(=O)O[Cu]OC(C)=O"):
        rd = convert.to_rdkit(read(smiles))
        metal = next(a for a in rd.GetAtoms() if a.GetAtomicNum() > 20)
        assert all(shapes.holds_twice(n, metal) for n in metal.GetNeighbors())
        conf = rd.GetConformer()
        for n in metal.GetNeighbors():  # 0.3 Å further out
            away = np.array(conf.GetAtomPosition(n.GetIdx())) - np.array(conf.GetAtomPosition(metal.GetIdx()))
            conf.SetAtomPosition(n.GetIdx(), (np.array(conf.GetAtomPosition(n.GetIdx())) + 0.3 * away / np.linalg.norm(away)).tolist())
        assert xtb.stretched(rd) is None
    phenoxide = convert.to_rdkit(read("C[Hg]Oc1ccccc1"))
    mercury = next(a for a in phenoxide.GetAtoms() if a.GetSymbol() == "Hg")
    assert not any(shapes.holds_twice(n, mercury) for n in mercury.GetNeighbors())


def spoiled(smiles: str, degrees: float, stretch: float) -> Any:
    """Instead of xtb: gives any structure the lengths and the angle GFN2-xTB gives this one."""
    there = places(folded(smiles, degrees, stretch))

    def optimise(mol: Chem.Mol, *_: Any, **__: Any) -> xtb.XtbResult:
        mol.GetConformer().SetPositions(there)
        return xtb.XtbResult(method="GFN2-xTB", version="6.8.0", converged=True, energy_hartree=-20.0)

    return optimise


@pytest.mark.parametrize(("smiles", "element", "bad", "key", "length", "degrees"), [
    ("C[Hg]C", "Hg", (180, 1.13), "stretched", 2.083, 180), ("Cl[Pb]Cl", "Pb", (59, 1.1), "otherShape", 2.444, 98), ("Cl[Sn]Cl", "Sn", (108, 1.06), "stretched", 2.345, 99),
])
def test_repair_does_not_take_what_xtb_makes_of_heavy_metals(
    monkeypatch: pytest.MonkeyPatch, smiles: str, element: str, bad: tuple[float, float], key: str, length: float, degrees: float) -> None:
    """GFN2-xTB makes the bonds of dimethylmercury 2.35 Å long instead of 2.08 and folds PbCl₂ to 59°. Repair gave those,
    from a right structure too. Now it stays at the right one, comes back to it from a distorted one and from what an
    earlier version had made, and says that there is nothing left to do."""
    monkeypatch.setattr(xtb, "available", lambda: True)
    monkeypatch.setattr(xtb, "optimize", spoiled(smiles, *bad))
    right = read(smiles)
    shaken = right.model_copy(update={"atoms": [a.model_copy(update={"x": a.x * 1.06 + 0.05 * (a.i % 2), "y": a.y * 1.06, "z": a.z * 0.95}) for a in right.atoms]})
    for start in (right, shaken, folded(smiles, *bad)):
        result = geometry.repair(start, refine="auto", force_field="auto", ctx=job())
        entry = next(m for m in result["methods"] if m["method"].startswith("GFN2"))
        assert entry["detailsKey"] == key and entry["details"].startswith("not used")
        p, i = places(result["molecule"]), next(a.i for a in result["molecule"].atoms if a.el == element)
        assert [float(np.linalg.norm(p[n] - p[i])) for n in neighbours(result["molecule"], i)] == pytest.approx([length] * 2, abs=0.05)
        assert angles(result["molecule"], element) == pytest.approx([degrees], abs=4)
        assert geometry.repair(result["molecule"], refine="auto", force_field="auto", ctx=job())["status"] == "already-optimal"
    minimised = minimize.run(MinimizeParams(molecule=right, method="GFN2-xTB"), job())
    assert key in [note["code"] for note in minimised["warningCodes"]]


def test_the_stretched_bond_is_named_with_its_lengths(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(xtb, "available", lambda: True)
    monkeypatch.setattr(xtb, "optimize", spoiled("C[Hg]C", 180, 1.13))
    entry = next(m for m in geometry.repair(read("C[Hg]C"), refine="auto", force_field="auto", ctx=job())["methods"] if m["method"].startswith("GFN2"))
    assert entry["detailsParams"]["bond"] in ("Hg2–C1", "Hg2–C3")
    assert entry["detailsParams"]["length"] == pytest.approx(2.35, abs=0.02) and entry["detailsParams"]["usual"] == pytest.approx(2.08, abs=0.02)


def test_which_atoms_have_strayed_from_their_shape() -> None:
    """Only atoms with more than four electron pairs, outside rings and away from metals: VSEPR is sure of no others."""
    for smiles in ("FS(F)(F)F", "FP(F)(F)(F)F", "F[Xe](F)(F)F", "FCl", "Cl[Fe-](Cl)(Cl)Cl", "O=S(F)(F)(F)F"):
        rd = convert.to_rdkit(read(smiles))
        assert shapes.strayed(rd) == []
    rd = convert.to_rdkit(read("F[Se](F)(F)F"))
    square_pyramid(rd)
    assert shapes.strayed(rd) == ["Se2"]


# ---------------------------------------------------------------------------
# xtb's search for the minimum, with a surface whose shape is known
# ---------------------------------------------------------------------------


class Surface:
    """Two atoms on x and y: E = (x² − 1)² + y², a saddle point at x = 0 between two minima, instead of xtb."""

    def __init__(self, noise: float = 0.0) -> None:
        self.calls = 0
        self.noise = noise

    def run(self, mol: Chem.Mol, *_: Any, **__: Any) -> xtb.XtbResult:
        self.calls += 1
        x = float(mol.GetConformer().GetAtomPosition(0).x)
        x = 0.0 if abs(x) < 0.01 else math.copysign(1.0, x)
        curve = 12 * x * x - 4
        result = xtb.XtbResult(method="GFN2-xTB", version="6.8.0", converged=True, cycles=3, energy_hartree=((x * x - 1) ** 2) / 100)
        result.coordinates = [[x, 0.0, 0.0], [5.0, 0.0, 0.0]]
        result.frequencies = [math.copysign(100 * math.sqrt(abs(curve)), curve) if not self.noise else -self.noise]
        result.normal_modes = [[[1.0, 0.0, 0.0], [0.0, 0.0, 0.0]]]
        return result


def two_atoms(x: float) -> Chem.Mol:
    rd = Chem.MolFromSmiles("[He].[He]")
    conf = Chem.Conformer(2)
    conf.SetPositions(np.array([[x, 0.0, 0.0], [5.0, 0.0, 0.0]]))
    rd.AddConformer(conf)
    return rd


def test_the_search_goes_on_from_a_saddle_point(monkeypatch: pytest.MonkeyPatch) -> None:
    surface = Surface()
    monkeypatch.setattr(xtb, "run", surface.run)
    rd = two_atoms(0.0)
    result = xtb.optimize(rd, job())
    assert abs(rd.GetConformer().GetAtomPosition(0).x) == 1.0
    assert surface.calls == 2 and result.cycles == 6 and min(result.frequencies) > 0 and result.from_saddle
    surface.calls = 0
    assert not xtb.optimize(two_atoms(0.9), job()).from_saddle
    assert surface.calls == 1


class Stairs:
    """Two atoms, best 3 Å apart: from a saddle point at 5 the way leads down to another at 4, and on from there to the minimum.
    On the landing the second atom moves the most, so the direction of that vibration is given the other way round."""

    def __init__(self) -> None:
        self.apart: list[float] = []

    def run(self, mol: Chem.Mol, *_: Any, **__: Any) -> xtb.XtbResult:
        first, second = mol.GetConformer().GetPositions()[:, 0]
        apart = float(second - first)
        rest = apart if apart in (5.0, 4.0) else 4.0 if apart > 4 else 3.0
        self.apart.append(rest)
        result = xtb.XtbResult(method="GFN2-xTB", version="6.8.0", converged=True, cycles=1, energy_hartree=0.01 * rest)
        middle = (first + second) / 2
        result.coordinates = [[middle - rest / 2, 0.0, 0.0], [middle + rest / 2, 0.0, 0.0]]
        result.frequencies = [-200.0 if rest > 3 else 100.0]
        result.normal_modes = [[[1.0, 0.0, 0.0], [-0.5, 0.0, 0.0]] if rest > 4 else [[0.5, 0.0, 0.0], [-1.0, 0.0, 0.0]]]
        return result


def test_the_search_goes_on_the_way_it_came(monkeypatch: pytest.MonkeyPatch) -> None:
    """From a second saddle point, not back over the first."""
    surface = Stairs()
    monkeypatch.setattr(xtb, "run", surface.run)
    result = xtb.optimize(two_atoms(0.0), job())
    assert surface.apart == [5.0, 4.0, 3.0]
    assert result.energy_hartree == pytest.approx(0.03) and result.from_saddle


def test_the_search_ends_where_nothing_is_gained(monkeypatch: pytest.MonkeyPatch) -> None:
    """A methyl group that turns freely has a mode of −15 cm⁻¹ wherever it stands."""
    surface = Surface(noise=15.0)
    monkeypatch.setattr(xtb, "run", surface.run)
    rd = two_atoms(1.0)
    result = xtb.optimize(rd, job())
    assert surface.calls <= 3 and rd.GetConformer().GetAtomPosition(0).x == 1.0 and result.energy_hartree == 0.0 and not result.from_saddle


class Slope:
    """Two atoms on a slope too gentle for xtb to move them: a saddle point at x = 0, the lowest place at x = 0.5."""

    def __init__(self) -> None:
        self.calls = 0

    def run(self, mol: Chem.Mol, *_: Any, **__: Any) -> xtb.XtbResult:
        self.calls += 1
        x = float(mol.GetConformer().GetAtomPosition(0).x)
        result = xtb.XtbResult(method="GFN2-xTB", version="6.8.0", converged=True, cycles=1, energy_hartree=1e-4 * abs(x - 0.5))
        result.coordinates = [[x, 0.0, 0.0], [5.0, 0.0, 0.0]]
        result.frequencies = [-25.0 if abs(x) < 0.01 else 15.0]
        result.normal_modes = [[[1.0, 0.0, 0.0], [0.0, 0.0, 0.0]]]
        return result


def test_the_search_goes_on_down_a_gentle_slope(monkeypatch: pytest.MonkeyPatch) -> None:
    """The acetyl group of ethyl acetate turns so freely that it stopped 15° past the saddle point, and a second Repair moved it
    by as much again."""
    surface = Slope()
    monkeypatch.setattr(xtb, "run", surface.run)
    rd = two_atoms(0.0)
    result = xtb.optimize(rd, job())
    assert rd.GetConformer().GetAtomPosition(0).x == result.coordinates[0][0] == 0.5 and result.from_saddle and surface.calls == 4
    surface.calls = 0
    again = xtb.optimize(rd, job())
    assert rd.GetConformer().GetAtomPosition(0).x == 0.5 and not again.from_saddle and surface.calls == 1


def test_a_structure_on_a_saddle_point_is_not_optimal(monkeypatch: pytest.MonkeyPatch) -> None:
    """Acetone with its methyl groups turned to where an imaginary frequency is, 0.02 kcal/mol above the minimum: Repair
    said that nothing was to be gained."""
    def optimised(from_saddle: bool) -> Any:
        return lambda *_, **__: xtb.XtbResult(method="GFN2-xTB", version="6.8.0", converged=True, energy_hartree=-20.00003, from_saddle=from_saddle)

    monkeypatch.setattr(xtb, "available", lambda: True)
    monkeypatch.setattr(xtb, "run", lambda *_, **__: xtb.XtbResult(method="GFN2-xTB", version="6.8.0", energy_hartree=-20.0))
    acetone = read("CC(C)=O")
    for from_saddle, status in ((False, "already-optimal"), (True, "repaired")):
        monkeypatch.setattr(xtb, "optimize", optimised(from_saddle))
        assert geometry.repair(acetone, refine="gfn2-xtb", force_field="auto", ctx=job())["status"] == status


# ---------------------------------------------------------------------------
# Two C=O groups side by side, which GFN2-xTB twists too easily
# ---------------------------------------------------------------------------


# ---------------------------------------------------------------------------
# Results that are another isomer
# ---------------------------------------------------------------------------


def as_mirror_image(mol: Chem.Mol, *_: Any, **__: Any) -> xtb.XtbResult:
    """Instead of xtb: every stereocentre turns over."""
    result = xtb.XtbResult(method="GFN2-xTB", version="6.8.0", converged=True, cycles=4, energy_hartree=-20.0)
    result.coordinates = (mol.GetConformer().GetPositions() * [1, 1, -1]).tolist()
    return result


def test_a_result_is_named_as_what_it_is(monkeypatch: pytest.MonkeyPatch) -> None:
    """GFN2-xTB turned a cyclopropane over that joins two rings trans. The result said "converged" and kept the name of what had
    gone in."""
    monkeypatch.setattr(xtb, "available", lambda: True)
    monkeypatch.setattr(xtb, "run", as_mirror_image)
    alanine = read("C[C@H](N)C(=O)O")
    said = {"code": "isomerChanged", "params": {"method": "GFN2-xTB"}}
    for result in (minimize.run(MinimizeParams(molecule=alanine, method="GFN2-xTB"), job()),
                   properties.run(PropertiesParams(molecule=alanine, level="fast", include=["nocache"]), job())):
        assert result["geometry"].meta.smiles == name_of(result["geometry"]) == "C[C@@H](N)C(=O)O"
        assert result["geometry"].meta.inchikey != alanine.meta.inchikey and said in result["warningCodes"]


def test_repair_leaves_the_isomer_to_the_force_field(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(xtb, "available", lambda: True)
    monkeypatch.setattr(xtb, "run", as_mirror_image)
    alanine = read("C[C@H](N)C(=O)O")
    report = geometry.repair(alanine, refine="gfn2-xtb", force_field="auto", ctx=job())
    assert name_of(report["molecule"]) == alanine.meta.smiles and report["convergence"]["xtb"] is None
    assert [m.get("detailsKey") for m in report["methods"]][-2:] == ["isomerLost", "steps"]
    assert report["residualEnergy"]["kind"] == "potential"  # the force field's


def test_dynamics_name_their_last_structure() -> None:
    """MMFF94 has no minimum for this isomer (test_an_isomer_that_cannot_be_generated_stays_as_it_came): a run leaves it at once."""
    [(_, smiles, block)] = table("unheld")
    molecule = convert.parse("mol", block)[0]
    result = md.run(MdParams(molecule=molecule, steps=500), job())
    assert molecule.meta.smiles == smiles != result["geometry"].meta.smiles == name_of(result["geometry"])
    assert {"code": "isomerChanged", "params": {"method": "MMFF94"}} in result["warningCodes"]


def test_a_result_that_is_the_same_isomer_says_nothing() -> None:
    molecule = read("C[C@H](N)C(=O)O")
    result = md.run(MdParams(molecule=molecule, steps=500), job())
    assert result["geometry"].meta.smiles == molecule.meta.smiles and [w["code"] for w in result["warningCodes"]] == ["mdGasPhase"]


class Diones:
    """Instead of xtb: turns the O=C–C=O groups of a molecule to the given angle, one while it holds them and another
    when not."""

    def __init__(self, held: float, free: float) -> None:
        self.degrees = {True: held, False: free}
        self.asked: list[list[tuple[int, ...]]] = []

    def run(self, mol: Chem.Mol, *_: Any, held: list[tuple[int, ...]], **__: Any) -> xtb.XtbResult:
        self.asked.append(held)
        there = Chem.Mol(mol)
        for four in mol.GetSubstructMatches(xtb.DIONE):
            rdMolTransforms.SetDihedralDeg(there.GetConformer(), *four, self.degrees[bool(held)])
        result = xtb.XtbResult(method="GFN2-xTB", version="6.8.0", converged=True, cycles=4, energy_hartree=-20.0)
        result.coordinates = there.GetConformer().GetPositions().tolist()
        return result


def dione(mol: Chem.Mol) -> float:
    return abs(rdMolTransforms.GetDihedralDeg(mol.GetConformer(), *mol.GetSubstructMatches(xtb.DIONE)[0]))


@pytest.mark.parametrize(("smiles", "bonds"), [
    ("OC(=O)C(=O)O", ["C2–C4"]), ("COC(=O)C(=O)OC", ["C3–C5"]), ("CC(=O)C(C)=O", ["C2–C4"]), ("NC(=O)C(N)=O", ["C2–C4"]),
    ("OC(=O)C(=O)CCC(=O)C(=O)O", ["C2–C4", "C8–C10"]),
    ("O=C(c1ccccc1)C(=O)c1ccccc1", []),  # benzil opens turned, as it is
    ("O=C1CCCCC1=O", []), ("O=C([O-])C(=O)[O-]", []), ("CC(=O)CC(C)=O", []), ("C=CC=O", []),
])
def test_flat_diones_are_held(monkeypatch: pytest.MonkeyPatch, smiles: str, bonds: list[str]) -> None:
    surface = Diones(held=178.0, free=91.0)
    monkeypatch.setattr(xtb, "run", surface.run)
    rd = convert.to_rdkit(read(smiles))
    assert len(xtb.flat_diones(rd)) == len(bonds)
    result = xtb.optimize(rd, job())
    assert sorted(result.held) == bonds and len(surface.asked[0]) == len(bonds)
    assert len(surface.asked) == 1 and not result.from_saddle


def test_the_hold_is_not_in_the_energy(monkeypatch: pytest.MonkeyPatch) -> None:
    surface = Diones(held=170.0, free=91.0)
    monkeypatch.setattr(xtb, "run", surface.run)
    rd = convert.to_rdkit(read("OC(=O)C(=O)O"))
    result = xtb.optimize(rd, job())
    assert dione(rd) == pytest.approx(170.0, abs=0.01)
    assert result.energy_hartree == pytest.approx(-20.0 - xtb.HOLD * (1 - math.cos(math.radians(10))), abs=1e-9)


def test_crowded_diones_are_let_go(monkeypatch: pytest.MonkeyPatch) -> None:
    """Benzil made flat by hand: held, it stays 25° from flat, so GFN2-xTB is left to itself."""
    surface = Diones(held=155.0, free=100.0)
    monkeypatch.setattr(xtb, "run", surface.run)
    rd = convert.to_rdkit(read("O=C(c1ccccc1)C(=O)c1ccccc1"))
    rdMolTransforms.SetDihedralDeg(rd.GetConformer(), *rd.GetSubstructMatches(xtb.DIONE)[0], 175.0)
    result = xtb.optimize(rd, job())
    assert [len(held) for held in surface.asked] == [1, 0]
    assert dione(rd) == pytest.approx(100.0, abs=0.01) and result.held == [] and result.energy_hartree == -20.0 and result.cycles == 8


def test_gfn_ff_is_left_to_itself(monkeypatch: pytest.MonkeyPatch) -> None:
    surface = Diones(held=178.0, free=178.0)
    monkeypatch.setattr(xtb, "run", surface.run)
    assert xtb.optimize(convert.to_rdkit(read("CC(=O)C(C)=O")), job(), gfn="ff").held == [] and surface.asked == [[]]


def test_what_xtb_is_told_to_hold(monkeypatch: pytest.MonkeyPatch, tmp_path: Any) -> None:
    """The angles go into a file of xtb's own form; without any, there is none."""
    seen: list[str | None] = []

    def program(ctx: Any, args: list[str], *, cwd: str, **_: Any) -> tuple[int, str]:
        seen.append((Path(cwd) / args[args.index("--input") + 1]).read_text(encoding="utf-8") if "--input" in args else None)
        return 1, "stopped here"

    monkeypatch.setattr(xtb, "run_process", program)
    monkeypatch.setattr(xtb.paths, "executable", lambda *_: tmp_path / "xtb")
    rd = convert.to_rdkit(read("CC(=O)C(C)=O"))
    for held in (xtb.flat_diones(rd), []):
        with pytest.raises(RpcError):
            xtb.run(rd, job(), task="opt", held=held)
    assert seen == ["$constrain\n   force constant=0.0128\n   dihedral: 3,2,4,6,180.0\n$end\n", None]


def test_a_held_dione_is_reported(monkeypatch: pytest.MonkeyPatch) -> None:
    surface = Diones(held=179.0, free=91.0)
    monkeypatch.setattr(xtb, "available", lambda: True)
    monkeypatch.setattr(xtb, "run", lambda *args, **kwargs: surface.run(*args, **{"held": [], **kwargs}))
    oxalic = read("OC(=O)C(=O)O")
    entry = next(m for m in geometry.repair(oxalic, refine="gfn2-xtb", force_field="auto", ctx=job())["methods"] if m["method"].startswith("GFN2"))
    assert entry["detailsKey"] == "heldFlat" and entry["detailsParams"] == {"count": 4, "converged": True, "bond": "C2–C4"}
    assert entry["details"].startswith("4 cycles, converged; the C=O groups on either side of C2–C4 were held in one plane")
    minimised = minimize.run(MinimizeParams(molecule=oxalic, method="GFN2-xTB"), job())
    assert minimised["warningCodes"] == [{"code": "heldFlat", "params": {"bond": "C2–C4"}}]
    computed = properties.run(PropertiesParams(molecule=oxalic, level="fast", include=["nocache"]), job())
    assert {"code": "heldFlat", "params": {"bond": "C2–C4"}} in computed["warningCodes"]


G98 = """ Harmonic frequencies (cm**-1), IR intensities (km*mol⁻¹),
                     1                      2                      3
                     a                      a                      a
 Frequencies --  1539.4886              3643.1549              3651.4142
 Red. masses --     2.1484                 1.5497                 2.1378
 Frc consts  --     0.0000                 0.0000                 0.0000
 IR Inten    --   132.9040                 5.4350                14.6500
 Raman Activ --     0.0000                 0.0000                 0.0000
 Depolar     --     0.0000                 0.0000                 0.0000
 Atom AN      X      Y      Z        X      Y      Z        X      Y      Z
   1   8     0.27   0.00   0.00    -0.20   0.00   0.00     0.00   0.27   0.00
   2   1    -0.40  -0.55   0.00    -0.39   0.58   0.00     0.55  -0.40   0.00
   3   1    -0.40   0.55   0.00    -0.39  -0.58   0.00    -0.55  -0.40   0.00
                     4
                     a
 Frequencies --  3700.0000
 Red. masses --     1.0000
 Frc consts  --     0.0000
 IR Inten    --     1.0000
 Raman Activ --     0.0000
 Depolar     --     0.0000
 Atom AN      X      Y      Z
   1   8     0.10   0.00   0.00
   2   1     0.20   0.00   0.00
   3   1     0.30   0.00   0.00
"""


def test_normal_modes_have_one_row_for_each_atom(tmp_path: Any) -> None:
    """The numbers of the next block's modes were read as one more atom."""
    (tmp_path / "g98.out").write_text(G98, encoding="utf-8")
    result = xtb.XtbResult(method="GFN2-xTB", version="")
    xtb._parse_g98(tmp_path / "g98.out", result)
    assert result.frequencies == [1539.4886, 3643.1549, 3651.4142, 3700.0]
    assert [len(mode) for mode in result.normal_modes] == [3, 3, 3, 3]
    assert result.normal_modes[1][2] == [-0.39, -0.58, 0.0] and result.normal_modes[3] == [[0.1, 0, 0], [0.2, 0, 0], [0.3, 0, 0]]


def test_octahedra_and_squares_are_right_as_they_are() -> None:
    for smiles, element, expected in (("FS(F)(F)(F)(F)F", "S", OCTAHEDRON), ("F[Xe](F)(F)F", "Xe", SQUARE)):
        molecule = read(smiles)
        rd = convert.to_rdkit(molecule)
        assert not shapes.misshapen(rd) and not shapes.is_drawing(rd)
        after = angles(geometry.quick_relax(molecule, job()), element)
        assert max(abs(a - b) for a, b in zip(after, expected, strict=True)) < 2
