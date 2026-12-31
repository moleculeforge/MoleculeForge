"""Audit round 60: labels of how four, five or six ligands are arranged (``chem/arrangements.py``).

One complex had up to 23 SMILES, by the order of its atoms, so that the library took it for another one. Two metals that share
two ligands lost their arrangement in the text. And a structure typed with such a label was built as its mirror image half the
time, or as another isomer altogether where a lone pair takes a ligand's place, while its name went on saying what was typed.
"""

from __future__ import annotations

import itertools
import json
import random
import re
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from rdkit import Chem

from mfcompute.chem import arrangements, convert, shapes
from mfcompute.models import Molecule

FIXTURE: dict[str, dict[str, list[list[Any]]]] = json.loads((Path(__file__).parents[2] / "fixtures" / "arrangements.json").read_text(encoding="utf-8"))
#: How many ways each form has.
WAYS = {"SP": 3, "TB": 20, "OH": 30}
#: The OpenSMILES specification's table for a bipyramid: the two ligands on its axis, by their places in the text, and which way
#: round the others follow each other, seen from the first of the two.
AXES = {1: "AE@", 2: "AE@@", 3: "AD@", 4: "AD@@", 5: "AC@", 6: "AC@@", 7: "AB@", 8: "AB@@", 9: "BE@", 10: "BD@", 11: "BE@@", 12: "BD@@", 13: "BC@",
        14: "BC@@", 15: "CE@", 16: "CD@", 17: "DE@", 18: "DE@@", 19: "CD@@", 20: "CE@@"}


def rows(table: str) -> list[Any]:
    return [pytest.param(*row[1:], id=row[0]) if len(row) > 1 else row[0] for row in FIXTURE[table]["rows"]]


def read(smiles: str) -> Molecule:
    return convert.parse("smiles", smiles)[0]


def labelled(text: str, form: str, number: int) -> str:
    return text.replace("{}", f"{form}{number}")


def loose(smiles: str) -> Chem.Mol:
    """The text's own molecule, as RDKit reads it."""
    mol = Chem.MolFromSmiles(smiles, sanitize=False)
    mol.UpdatePropertyCache(strict=False)
    Chem.FastFindRings(mol)
    return mol


def plain(name: str) -> str:
    return re.sub(r"\[(Cl|Br|CH3)\]", lambda found: found[1].removesuffix("H3"), name)


def centres(mol: Chem.Mol) -> list[Chem.Atom]:
    return [a for a in mol.GetAtoms() if a.GetChiralTag() in shapes.FORMS]


def arms(molecule: Molecule, centre: int, near: list[int]) -> np.ndarray:
    at = np.array([(a.x, a.y, a.z) for a in molecule.atoms])
    away = at[near] - at[centre]
    return np.asarray(away / np.linalg.norm(away, axis=1, keepdims=True))


@pytest.mark.parametrize(("text", "form", "isomers"), rows("isomers"))
def test_there_are_as_many_names_as_isomers(text: str, form: str, isomers: int) -> None:
    names = [arrangements.smiles(loose(labelled(text, form, number))) for number in range(1, WAYS[form] + 1)]
    assert len(set(names)) == isomers
    assert [arrangements.smiles(loose(name)) for name in names] == names


@pytest.mark.parametrize(("name", "others"), rows("one"))
def test_one_isomer_has_one_name(name: str, others: list[str]) -> None:
    dice = random.Random(7)
    for text in (name, *others):
        mol = convert.to_rdkit(read(text))
        assert read(text).meta.smiles == name
        for _ in range(6):
            order = list(range(mol.GetNumAtoms()))
            dice.shuffle(order)
            assert convert.canonical_smiles(Chem.RenumberAtoms(mol, order)) == name


@pytest.mark.parametrize(("text", "form", "possible"), rows("built"))
def test_a_label_is_built_as_it_says(text: str, form: str, possible: int) -> None:
    """The structure's own coordinates have the arrangement that was typed, and from a file they get its name."""
    right = 0
    for number in range(1, WAYS[form] + 1):
        typed = labelled(text, form, number)
        built = read(typed)
        right += plain(built.meta.smiles) == plain(arrangements.smiles(loose(typed)))
        assert convert.parse("sdf", convert.write("sdf", [built]))[0].meta.smiles == built.meta.smiles
    assert right == possible


@pytest.mark.parametrize(("text", "form"), [row[1:3] for row in FIXTURE["built"]["rows"] if row[0] in ("square", "bipyramid", "octahedron")])
def test_rdkit_sees_the_same_arrangement_in_the_coordinates(text: str, form: str) -> None:
    for number in range(1, WAYS[form] + 1):
        typed = labelled(text, form, number)
        asked = centres(loose(typed))[0]
        mol = convert.to_rdkit(read(typed))
        for atom in mol.GetAtoms():
            atom.SetChiralTag(Chem.ChiralType.CHI_UNSPECIFIED)
            atom.ClearProp(shapes.NUMBER)
        Chem.AssignStereochemistryFrom3D(mol)
        seen = mol.GetAtomWithIdx(asked.GetIdx())
        assert (seen.GetChiralTag(), seen.GetUnsignedProp(shapes.NUMBER)) == (asked.GetChiralTag(), asked.GetUnsignedProp(shapes.NUMBER)), typed


@pytest.mark.parametrize("number", range(1, 21))
def test_a_see_saw_is_the_one_that_its_label_names(number: int) -> None:
    """By the specification, where the lone pair stands right after the atom that comes before the centre. RDKit's own reading of
    coordinates takes two of the twelve for their mirror images. A lone pair is never on the axis: then the label is no such form."""
    built = read(f"C[Se@TB{number}](F)(Cl)Br")
    ligands = dict(zip("ACDE", arms(built, 1, [0, 2, 3, 4]), strict=True))  # B is the lone pair
    axis, turn = AXES[number][:2], AXES[number][2:]
    if "B" in axis:
        assert not [a for a in centres(loose(built.meta.smiles)) if arrangements.smiles(loose(built.meta.smiles)) == arrangements.smiles(loose(f"C[Se@TB{number}](F)(Cl)Br"))]
        return
    assert ligands[axis[0]] @ ligands[axis[1]] < -0.95
    ligands["B"] = -sum(v for k, v in ligands.items() if k not in axis)
    one, two, three = (ligands[k] for k in "ABCDE" if k not in axis)
    clockwise = np.cross(one, two) @ ligands[axis[0]] < 0 and np.cross(two, three) @ ligands[axis[0]] < 0
    assert clockwise == (turn == "@@")


@pytest.mark.parametrize("text", rows("open"))
def test_what_is_built_without_a_label_has_one(text: str) -> None:
    built = read(text)
    assert read(built.meta.smiles).meta.smiles == built.meta.smiles
    assert convert.parse("sdf", convert.write("sdf", [built]))[0].meta.smiles == built.meta.smiles
    exported = convert.write("smiles", [built]).split()[0]
    assert read(exported).meta.smiles == built.meta.smiles


def screw(one: tuple[np.ndarray, np.ndarray], other: tuple[np.ndarray, np.ndarray]) -> float:
    """The sense in which two lines, each through two points, turn past each other."""
    u, v = one[1] - one[0], other[1] - other[0]
    return float((np.cross(u, v) @ (sum(other) - sum(one))) * (u @ v))


def test_left_and_right_handed_rings_around_cobalt() -> None:
    """Λ- and Δ-[Co(en)₃]³⁺ came out as either, whichever was typed: each turns the way its label says."""
    hands: dict[str, set[bool]] = {}
    for number in range(1, 9):
        built = read(f"[NH2+]1CC[NH2+][Co@OH{number}-3]123([NH2+]CC[NH2+]2)[NH2+]CC[NH2+]3")
        mol = convert.to_rdkit(built)
        cobalt = next(a for a in mol.GetAtoms() if a.GetSymbol() == "Co")
        near = [n.GetIdx() for n in cobalt.GetNeighbors()]
        at = dict(zip(near, arms(built, cobalt.GetIdx(), near), strict=True))
        edges = [tuple(at[i] for i in near if i in ring) for ring in mol.GetRingInfo().AtomRings()]
        turns = {screw(one, other) > 0 for one, other in itertools.combinations(edges, 2)}
        assert len(edges) == 3 and len(turns) == 1
        hands.setdefault(built.meta.smiles, set()).update(turns)
    assert sorted(map(list, hands.values())) == [[False], [True]]


def test_a_label_that_cannot_be_is_left_aside() -> None:
    """Both ends of ethylenediamine opposite each other, or both chlorides that two platinums share: once they tore the molecule."""
    for text in ("[NH2+]1CC[NH2+][Pt@SP3-2]1(Cl)Cl", "[NH2+]1CC[NH2+][Pt@SP2-2]1(Cl)Cl", "[NH3+][Pt@SP3-2]1(Cl)[Cl+][Pt@SP1-2]([NH3+])(Cl)[Cl+]1"):
        built = read(text)
        mol = convert.to_rdkit(built)
        for atom in mol.GetAtoms():
            if atom.GetSymbol() == "Pt":
                near = [n.GetIdx() for n in atom.GetNeighbors()]
                away = arms(built, atom.GetIdx(), near)
                assert abs(np.linalg.svd(away, compute_uv=False)[-1]) < 0.15  # flat
                for i, j in itertools.combinations(range(4), 2):
                    if mol.GetRingInfo().AreAtomsInSameRing(near[i], near[j]):
                        assert away[i] @ away[j] > -0.3
        assert read(built.meta.smiles).meta.smiles == built.meta.smiles


def test_unlike_pieces_have_each_their_own_shape() -> None:
    """Two isomers in one text were told apart by RDKit's name, which was the same for both, and the second got the first's shape."""
    trans, cis = "[NH3+][Pt@SP2-2]1([Cl])[Cl+][Pt@SP2-2]([NH3+])([Cl])[Cl+]1", "[NH3+][Pt@SP2-2]1([Cl])[Cl+][Pt@SP1-2]([NH3+])([Cl])[Cl+]1"
    both = read(f"{trans}.{cis}.{trans}")
    assert sorted(both.meta.smiles.split(".")) == sorted([trans, cis, trans])
    apart = []
    for piece in Chem.GetMolFrags(convert.to_rdkit(both), asMols=True):
        first, second = (piece.GetConformer().GetAtomPosition(a.GetIdx()) for a in piece.GetAtoms() if a.GetSymbol() == "N")
        apart.append((first - second).Length())
    assert apart[0] == pytest.approx(apart[2], abs=0.05) and apart[0] > apart[1] + 0.4


def test_many_like_ligands_are_named_at_once() -> None:
    """Ligands that nothing tells apart may stand for each other: tried one by one, eight ammonias are 40,320 ways."""
    name = read("[NH3+][Co-3]([NH3+])([NH3+])([NH3+])(Cl)CCCC[Co-3]([NH3+])([NH3+])([NH3+])([NH3+])Cl").meta.smiles
    assert read(name).meta.smiles == name and name.count("@OH") == 2
