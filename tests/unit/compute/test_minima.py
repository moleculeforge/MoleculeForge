"""Audit loop 57: a minimisation ends at a minimum, as the isomer that came in, and with the shape the atoms have.

The forces on atoms in a plane point along the plane, so biphenyl drawn flat stayed flat; MMFF94 turned cis azo compounds
into the trans ones; UFF folded iron and manganese complexes; and structures that 1.0.x had built wrong (SF₄ as a tetrahedron)
stayed wrong in everything done with them.
"""

from __future__ import annotations

import itertools
import math
from typing import Any

import numpy as np
import pytest
from rdkit import Chem
from rdkit.Chem import AllChem, rdMolTransforms
from test_shapes import (
    BIPYRAMID,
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
from mfcompute.models import Atom, Bond, MinimizeParams, Molecule
from mfcompute.rpc import CHEMISTRY_ERROR, INTERNAL_ERROR, RpcError
from mfcompute.sim import forcefield, minimize, xtb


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


def test_a_molecule_at_its_minimum_stays_there() -> None:
    rd = convert.to_rdkit(read("CC(=O)Oc1ccccc1C(=O)O"))
    forcefield.minimize(rd, "MMFF94s", job(), stream=False)
    before = rd.GetConformer().GetPositions()
    forcefield.minimize(rd, "MMFF94s", job(), stream=False)
    assert np.abs(rd.GetConformer().GetPositions() - before).max() < 0.01


# ---------------------------------------------------------------------------
# The isomer that came in
# ---------------------------------------------------------------------------

CROWDED = {
    "cis-azobenzene": "c1ccccc1/N=N\\c1ccccc1", "cis-azo-tert-butane": "CC(C)(C)/N=N\\C(C)(C)C", "tert-butyl phenyl diazene": "CC(C)(C)/N=N\\c1ccccc1",
    "cis-stilbene": "c1ccccc1/C=C\\c1ccccc1", "cis-di-tert-butylethene": "CC(C)(C)/C=C\\C(C)(C)C", "Z-imine": "CC(C)(C)/C=N\\c1ccccc1", "tamoxifen core": "CC/C(c1ccccc1)=C(/C)c1ccccc1",
}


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


def test_an_isomer_the_force_field_cannot_hold_is_reported() -> None:
    """cis-Azo-tert-butane has no minimum in MMFF94 at all: a generated structure of it is given, and the result says so."""
    molecule = read(CROWDED["cis-azo-tert-butane"])
    result = minimize.run(MinimizeParams(molecule=molecule), job())
    assert [note["code"] for note in result["warningCodes"]] == ["isomerLost"] and not result["converged"]
    assert result["warnings"][0].startswith("MMFF94 cannot hold this isomer")
    assert not [i.code for i in validate.geometry_issues(result["geometry"])]
    ordinary = minimize.run(MinimizeParams(molecule=read(CROWDED["cis-stilbene"])), job())
    assert ordinary["warningCodes"] == [] and ordinary["converged"]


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

#: Element, x, y, z, the first atom of each with the bonds in a star around the second.
OLD: dict[str, tuple[list[tuple[Any, ...]], str, list[float]]] = {
    "PF5": ([("F", -0.19, 1.05, -0.17), ("P", 0.15, -0.57, -0.02), ("F", 1.79, -0.48, 0.19), ("F", -0.24, 0.73, -0.97), ("F", -1.19, -1.51, 0.06), ("F", -0.33, 0.78, 0.9)], "P", BIPYRAMID),
    "PCl5": ([("Cl", -0.24, -1.27, 0.05), ("P", 0.24, 0.74, -0.05), ("Cl", 2.38, 0.57, 0.1), ("Cl", -0.4, -0.99, -0.97), ("Cl", -1.53, 1.82, -0.16), ("Cl", -0.44, -0.87, 1.02)], "P", BIPYRAMID),
    "SF4": ([("F", 0.22, 1.17, -1.04), ("S", 0.0, 0.0, 0.0), ("F", 1.36, -0.76, 0.24), ("F", -0.51, 0.6, 1.37), ("F", -1.08, -1.01, -0.56)], "S", [90.0] * 4 + [120.0, 180.0]),
    "XeF4": ([("F", 1.77, -0.3, -1.07), ("Xe", -0.05, 0.07, -0.02), ("F", -0.02, -1.51, 1.38), ("F", 0.03, 1.95, 0.79), ("F", -1.73, -0.21, -1.09)], "Xe", SQUARE),
    "XeF2": ([("F", 1.53, -0.41, 0.0), ("Xe", -0.02, 0.84, 0.0), ("F", -1.51, -0.43, 0.0)], "Xe", [180.0]),
    "IF5": ([("F", -0.22, 1.21, -0.03), ("I", 0.26, -0.8, -0.3), ("F", 2.16, -0.1, -0.24), ("F", -0.22, 0.1, 1.51), ("F", -1.67, -1.41, 0.13), ("F", -0.31, 1.0, -1.08)], "I", [90.0] * 8 + [180.0] * 2),
}


def star(atoms: list[tuple[Any, ...]]) -> Molecule:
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


def test_the_search_ends_where_nothing_is_gained(monkeypatch: pytest.MonkeyPatch) -> None:
    """A methyl group that turns freely has a mode of −15 cm⁻¹ wherever it stands."""
    surface = Surface(noise=15.0)
    monkeypatch.setattr(xtb, "run", surface.run)
    rd = two_atoms(1.0)
    result = xtb.optimize(rd, job())
    assert surface.calls <= 3 and rd.GetConformer().GetAtomPosition(0).x == 1.0 and result.energy_hartree == 0.0 and not result.from_saddle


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
