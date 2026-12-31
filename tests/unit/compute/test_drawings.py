"""Audit loop 57: the app's own 2D sketch shows the molecule it was made from.

It drew every cis double bond as trans (maleic acid as fumaric acid), left out the wedges of ring centres such as those of
cis,trans-1,3,5-cyclohexanetriol, and left RDKit switched to another drawing engine for everything that came after it. It put
hydrogens on top of other atoms, in methane and ammonia as in ethane and cyclohexane, and separate molecules into each other.

Audit loop 59: a drawing with both groups of an atom on one side of its double bond was read as one isomer or the other by the
order of the bonds in the file, and the app drew one such itself, of sarpagine.
"""

from __future__ import annotations

import itertools
import json
import math
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from rdkit import Chem
from rdkit.Chem import rdDepictor
from test_shapes import job

from mfcompute import handlers
from mfcompute.chem import convert, depict
from mfcompute.models import Atom, Bond, Molecule, MoleculeParams

DRAWINGS = json.loads((Path(__file__).resolve().parents[2] / "fixtures" / "drawings.json").read_text(encoding="utf-8"))


def named(rows: list[list[str]]) -> dict[str, Any]:
    return {"argnames": "smiles", "argvalues": [smiles for _, smiles in rows], "ids": [name for name, _ in rows]}


def laid_out(smiles: str) -> tuple[Chem.Mol, np.ndarray]:
    """A molecule with all its hydrogens, and where the sketch has its atoms."""
    mol = Chem.AddHs(Chem.MolFromSmiles(smiles))
    return mol, np.array(depict.layout_2d(mol))


def opened(smiles: str) -> Molecule:
    return convert.parse("smiles", smiles)[0]


def drawn(molecule: Molecule, *, explicit_h: bool) -> Molecule:
    """The sketch, as a molecule of its own: without the hydrogens that it does not show, and with nothing said about them."""
    rd = convert.to_rdkit(molecule)
    layout = depict.layout_2d(rd)
    wedges = {w["bond"]: w for w in depict.wedges(rd, layout, explicit_h=explicit_h)}
    shown = [a.i for a in molecule.atoms if explicit_h or a.el != "H" or a.isotope]
    number = {i: k for k, i in enumerate(shown)}
    bonds = []
    for k, bond in enumerate(molecule.bonds):
        if bond.a in number and bond.b in number:
            wedge = wedges.get(k)
            a, b = (bond.b, bond.a) if wedge and wedge["from"] == bond.b else (bond.a, bond.b)
            bonds.append(Bond(a=number[a], b=number[b], order=bond.order, stereo=wedge["kind"] if wedge else "none"))
    atoms = [molecule.atoms[i].model_copy(update={"i": k, "x": layout[i][0], "y": layout[i][1], "z": 0.0, "hCount": None}) for i, k in number.items()]
    return molecule.model_copy(update={"atoms": atoms, "bonds": bonds})


def one_sided(sketch: Molecule) -> list[tuple[int, int]]:
    """The double bonds that both groups of one of their atoms lie on the same side of."""
    beside: dict[int, list[int]] = {a.i: [] for a in sketch.atoms}
    for bond in sketch.bonds:
        beside[bond.a].append(bond.b)
        beside[bond.b].append(bond.a)

    def left(a: int, b: int, i: int) -> bool:
        p, q, r = (sketch.atoms[k] for k in (a, b, i))
        return (q.x - p.x) * (r.y - p.y) > (q.y - p.y) * (r.x - p.x)

    ends = [pair for bond in sketch.bonds if bond.order == "double" for pair in ((bond.a, bond.b), (bond.b, bond.a))]
    return [(a, b) for a, b in ends if len(beside[a]) == 3 and len({left(a, b, i) for i in beside[a] if i != b}) == 1]


def as_read(sketch: Molecule) -> str:
    return convert.parse("mol", convert.write("mol", [sketch]), embed3d=False)[0].meta.smiles


@pytest.mark.parametrize(**named(DRAWINGS["read back"]))
def test_a_sketch_shows_the_isomer(smiles: str) -> None:
    molecule = opened(smiles)
    assert molecule.meta.smiles == Chem.CanonSmiles(smiles)
    sketch = drawn(molecule, explicit_h=True)
    assert as_read(sketch) == molecule.meta.smiles
    assert one_sided(sketch) == []
    if not smiles.startswith("[H]"):
        assert as_read(drawn(molecule, explicit_h=False)) == molecule.meta.smiles


def test_the_double_bond_of_a_cage_is_plain_to_see() -> None:
    """CoordGen draws sarpagine's with both groups of its ring atom on one side."""
    molecule = opened(r"C/C=C\1/CN2[C@H]3C[C@@H]1[C@H]([C@@H]2CC4=C3NC5=C4C=C(C=C5)O)CO")
    sketch = drawn(molecule, explicit_h=True)
    assert one_sided(sketch) == []
    assert as_read(sketch) == molecule.meta.smiles
    assert molecule.meta.inchikey == "VTVQHYQGTTVKDE-CCUKBNNFSA-N"  # as PubChem has it


@pytest.mark.parametrize(("atoms", "bonds", "smiles"), [row[1:] for row in DRAWINGS["crowded"]], ids=[row[0] for row in DRAWINGS["crowded"]])
def test_a_crowded_double_bond_is_read_as_drawn(atoms: list[list[Any]], bonds: list[list[Any]], smiles: str) -> None:
    sketch = opened("C").model_copy(update={
        "atoms": [Atom(i=i, el=el, x=x, y=y, z=0.0, charge=sum(more[:1]), isotope=sum(more[1:]) or None) for i, (el, x, y, *more) in enumerate(atoms)],
        "bonds": [Bond(a=a, b=b, order=order, stereo=next(iter(more), "none")) for a, b, order, *more in bonds],
    })
    assert one_sided(sketch)
    for molecule in (convert.annotate(sketch), convert.parse("mol", convert.write("mol", [sketch]), embed3d=False)[0]):
        assert molecule.meta.smiles == smiles
        assert molecule.meta.inchi == Chem.MolToInchi(Chem.MolFromSmiles(smiles))


@pytest.mark.parametrize(**named(DRAWINGS["no wedges"]))
def test_no_wedges_where_they_say_nothing(smiles: str) -> None:
    rd = convert.to_rdkit(opened(smiles))
    layout = depict.layout_2d(rd)
    assert depict.wedges(rd, layout, explicit_h=True) == depict.wedges(rd, layout, explicit_h=False) == []


@pytest.mark.parametrize(**named(DRAWINGS["apart"]))
def test_the_atoms_of_a_sketch_are_apart(smiles: str) -> None:
    mol, at = laid_out(smiles)
    between = np.linalg.norm(at[:, None] - at, axis=2) + 9 * np.eye(len(at))
    assert between.min() > 0.6
    hydrogens = [b for b in mol.GetBonds() if 1 in (b.GetBeginAtom().GetAtomicNum(), b.GetEndAtom().GetAtomicNum())]
    assert [between[b.GetBeginAtomIdx(), b.GetEndAtomIdx()] for b in hydrogens] == pytest.approx([1.0] * len(hydrogens), abs=0.01)
    for atoms in Chem.GetMolFrags(mol):
        others = sorted(set(range(len(at))) - set(atoms))
        assert not others or between[np.ix_(atoms, others)].min() > 0.98


@pytest.mark.parametrize(("smiles", "angles"), [row[1:] for row in DRAWINGS["around"]], ids=[row[0] for row in DRAWINGS["around"]])
def test_the_hydrogens_of_an_atom_are_drawn_around_it(smiles: str, angles: list[float]) -> None:
    mol, at = laid_out(smiles)
    ways = sorted(math.degrees(math.atan2(*(at[n.GetIdx()] - at[0])[::-1])) % 360 for n in mol.GetAtomWithIdx(0).GetNeighbors())
    assert sorted((after - way) % 360 for way, after in zip(ways, [*ways[1:], ways[0]], strict=True)) == pytest.approx(angles, abs=0.5)


@pytest.mark.parametrize("smiles", ["C[C@H](O)CC12CC3CC(CC(C3)C1)C2", "C[C@H](N)C(=O)OP(=O)(O)O"], ids=["an adamantane beside it", "a phosphate beside it"])
def test_only_what_says_something_has_a_wedge(smiles: str) -> None:
    """The coordinates give the bridgeheads of adamantane and the phosphorus of a phosphate a label each, which is no isomer's."""
    rd = convert.to_rdkit(opened(smiles))
    for explicit_h in (True, False):
        assert {w["from"] for w in depict.wedges(rd, depict.layout_2d(rd), explicit_h=explicit_h)} == {1}


@pytest.mark.parametrize("smiles", ["OC(=O)/C=C\\C(=O)O", "C/C=C\\C", "c1ccccc1/N=N\\c1ccccc1", "C/C=N\\O", "C1=C/CCCCCC/1", "C1=C\\CCCCCC/1", "CCCCCCCC/C=C\\CCCCCCCC(=O)O"])
def test_the_app_is_given_a_double_bond_as_it_is(smiles: str) -> None:
    """Its request comes with coordinates only, in which nothing says cis or trans."""
    molecule = opened(smiles)
    layout = handlers.chem_layout_2d(MoleculeParams(molecule=molecule), job())["layout2d"]
    flat = molecule.model_copy(update={"atoms": [a.model_copy(update={"x": x, "y": y, "z": 0.0}) for a, (x, y) in zip(molecule.atoms, layout, strict=True)]})
    assert as_read(flat) == Chem.CanonSmiles(smiles)


def test_hydrogens_are_drawn_outside_a_ring_and_along_a_chain() -> None:
    mol, at = laid_out("C1CCCCC1")
    centre = at[:6].mean(axis=0)
    assert all(np.linalg.norm(at[h.GetIdx()] - centre) > 1.3 for h in mol.GetAtoms() if h.GetAtomicNum() == 1)
    for smiles, oxygen, methyl in (("OCC", 0, 2), ("CCO", 2, 0)):  # whatever the order of the atoms
        mol, at = laid_out(smiles)
        hydrogen = next(n.GetIdx() for n in mol.GetAtomWithIdx(oxygen).GetNeighbors() if n.GetAtomicNum() == 1)
        assert np.linalg.norm(at[hydrogen] - at[methyl]) == pytest.approx(math.sqrt(7), abs=0.01)


def test_a_molecule_opened_flat_is_drawn_like_a_sketch() -> None:
    """By the same engine, its bonds one unit long. RDKit's own drawings have 1.5."""
    for smiles in ("CC(=O)Oc1ccccc1C(=O)O", "C1CCC2CCCCC2C1", "[H][H]"):
        flat = convert.parse("smiles", smiles, embed3d=False)[0]
        lengths = [math.dist((flat.atoms[b.a].x, flat.atoms[b.a].y), (flat.atoms[b.b].x, flat.atoms[b.b].y)) for b in flat.bonds]
        assert lengths == pytest.approx([1.0] * len(lengths), abs=0.03)


def test_a_layout_changes_nothing_for_the_next_one() -> None:
    """Which engine draws is a switch for the whole process: whoever turns it on turns it off again."""
    flat = [(a.x, a.y) for a in convert.parse("smiles", "OC1CCCCC1", embed3d=False)[0].atoms]
    assert not rdDepictor.GetPreferCoordGen()
    depict.layout_2d(convert.to_rdkit(opened("C1=C/CCCCCC/1")))
    assert not rdDepictor.GetPreferCoordGen()
    assert [(a.x, a.y) for a in convert.parse("smiles", "OC1CCCCC1", embed3d=False)[0].atoms] == flat


def test_a_sketch_of_what_cannot_be() -> None:
    """A carbon with five bonds is drawn like any other: its atoms neither in one place nor in one line."""
    atoms = [Atom(i=k, el="C", x=math.cos(k), y=math.sin(k), z=0.3 * k) for k in range(6)]
    molecule = opened("C").model_copy(update={"atoms": atoms, "bonds": [Bond(a=0, b=k, order="single") for k in range(1, 6)]})
    layout = depict.layout_2d(convert.to_rdkit(molecule, sanitize=False))
    assert min(math.dist(p, q) for p, q in itertools.combinations(layout, 2)) > 0.5
    assert max(p[1] for p in layout) - min(p[1] for p in layout) > 0.5 < max(p[0] for p in layout) - min(p[0] for p in layout)


@pytest.mark.parametrize("text", [
    "[CH]12[CH]3[CH]4[CH]5[CH]1[Fe]23451678[CH]2[CH]1[CH]6[CH]7[CH]28", "C1C[NH2+][Co-3]23([NH2+]1)([NH2+]CC[NH2+]2)[NH2+]CC[NH2+]3",
    "CC(=O)Oc1ccccc1C(=O)O", "C1CCCCC1", "OC[C@H]1O[C@@H](O)[C@H](O)[C@@H](O)[C@@H]1O",
])
def test_a_molecule_is_drawn_the_same_way_every_time(text: str) -> None:
    """CoordGen settles a ring that holds a metal (ferrocene, Ru(bpy)₃, a chelate) from a start of its own choosing, so that such
    a molecule was drawn differently whenever it was opened (audit round 58)."""
    mol = convert.parse("smiles", text, embed3d=False)[0]
    drawings = [depict.draw(convert.to_rdkit(mol)).GetConformer().GetPositions() for _ in range(4)]
    for other in drawings[1:]:
        assert np.allclose(drawings[0], other, atol=1e-3)
