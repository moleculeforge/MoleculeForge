"""Audit loop 57: what files say and the reader left out.

* The unpaired electrons of a radical (``M  RAD``) were dropped on the way to a calculation, which took a closed shell; opening
  one was an error the checker "corrected".
* An XYZ file holds no bonds and seldom its charge: ions could not be opened, some molecules changed, and at a wrong charge the
  search for bond orders ran for hours.
* A file whose title is empty, with a line too many or too few, with a blank line at its end, or with old line ends.
* Text for several molecules (a salt, a hydrate) put them all in one place.
* A nanoparticle or a nanodiamond took a quarter of a minute and more to read, and atoms piled on each other hours.
"""

from __future__ import annotations

import itertools
import math
import time
from typing import Any

import numpy as np
import pytest
from rdkit import Chem
from rdkit.Chem import AllChem
from scipy.spatial import cKDTree
from test_conformers import table

from mfcompute.chem import convert, packing, validate
from mfcompute.chem.xyz import stated_charge, title_line
from mfcompute.models import Atom, Bond, Molecule
from mfcompute.rpc import RpcError

Row = tuple[str, float, float, float]


def mol_file(atoms: list[Row], bonds: list[tuple[int, int, int]], extra: str = "", header: str = "x\n  t\n\n") -> str:
    rows = "".join(f"{x:10.4f}{y:10.4f}{z:10.4f} {el:<3s} 0  0  0  0  0  0  0  0  0  0  0  0\n" for el, x, y, z in atoms)
    return (f"{header}{len(atoms):3d}{len(bonds):3d}  0  0  0  0  0  0  0  0999 V2000\n{rows}"
            + "".join(f"{a:3d}{b:3d}{o:3d}  0\n" for a, b, o in bonds) + extra + "M  END\n")


def read(fmt: str, text: str) -> Molecule:
    return convert.parse(fmt, text)[0]


def net(molecule: Molecule) -> int:
    return sum(a.charge for a in molecule.atoms)


def unpaired(molecule: Molecule) -> int:
    return sum(a.GetNumRadicalElectrons() for a in convert.to_rdkit(molecule).GetAtoms())


# ---------------------------------------------------------------------------
# Radicals
# ---------------------------------------------------------------------------

METHYL: list[Row] = [("C", 0, 0, 0.0), ("H", 1.08, 0, 0.05), ("H", -0.54, 0.935, 0.05), ("H", -0.54, -0.935, 0.05)]
STAR = [(1, 2, 1), (1, 3, 1), (1, 4, 1)]
RADICALS = [
    ("mol", mol_file(METHYL, STAR, "M  RAD  1   1   2\n"), "CH3", 1),
    ("sdf", mol_file(METHYL, STAR, "M  RAD  1   1   2\n") + "$$$$\n", "CH3", 1),
    ("mol", mol_file([("C", 0, 0, 0), ("C", 1.5, 0, 0.1)], [(1, 2, 1)], "M  RAD  1   2   2\n"), "C2H5", 1),
    ("mol", mol_file([("C", 0, 0, 0), ("H", 1.1, 0, 0.1), ("H", -0.2, 1.1, 0)], [(1, 2, 1), (1, 3, 1)], "M  RAD  1   1   3\n"), "CH2", 2),
    ("mol", mol_file([("N", 0, 0, 0), ("O", 1.15, 0, 0.1)], [(1, 2, 2)], "M  RAD  1   1   2\n"), "NO", 1),
    ("mol", mol_file([("C", 0, 0, 0), ("C", 1.5, 0, 0.1)], [(1, 2, 1)]), "C2H6", 0),  # without the line: ethane
    ("smiles", "[CH3]", "CH3", 1),
    ("smiles", "CC1(C)CCCC(C)(C)N1[O]", "C9H18NO", 1),
    ("smiles", "[CH2]C[CH2]", "C3H6", 2),
    ("inchi", "InChI=1S/CH3/h1H3", "CH3", 1),
    ("xyz", "4\nmethyl\nC 0 0 0\nH 1.08 0 0\nH -0.54 0.935 0\nH -0.54 -0.935 0\n", "CH3", 1),
    ("xyz", "3\nnitrogen dioxide\nN 0 0 0\nO 1.19 0 0\nO -0.83 0.86 0\n", "NO2", 1),
]


@pytest.mark.parametrize(("fmt", "text", "formula", "electrons"), RADICALS)
def test_a_radical_stays_one(fmt: str, text: str, formula: str, electrons: int) -> None:
    molecule = read(fmt, text)
    assert (molecule.formula, unpaired(molecule)) == (formula, electrons)
    checked = validate.validate(molecule, [], [], True)
    assert (checked["fixes"], {i.code for i in checked["issues"]}) == ([], {"RADICAL"} if electrons else set())
    for other in ("sdf", "mol", "smiles"):
        again = read(other, convert.write(other, [checked["molecule"]]))
        assert (other, again.formula, unpaired(again)) == (other, formula, electrons)


def test_an_edit_beside_a_radical_leaves_it_alone() -> None:
    """Only on an atom just edited is a missing hydrogen an oversight, which the checker puts right."""
    ethyl = read("smiles", "C[CH2]")
    radical = next(i for i, a in enumerate(convert.to_rdkit(ethyl).GetAtoms()) if a.GetNumRadicalElectrons())
    other = 1 - radical
    away = validate.validate(ethyl, [other], [], True)
    assert (away["fixes"], unpaired(away["molecule"])) == ([], 1)
    here = validate.validate(ethyl, [radical], [], True)
    assert ([f["reason"] for f in here["fixes"]], unpaired(here["molecule"])) == ([here["fixes"][0]["reason"]], 0)


# ---------------------------------------------------------------------------
# XYZ
# ---------------------------------------------------------------------------

AXES = [(1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)]
CORNERS = [(1, 1, 1), (1, -1, -1), (-1, 1, -1), (-1, -1, 1)]


def star(centre: str, ligand: str, length: float, directions: list[tuple[int, int, int]]) -> list[Row]:
    return [(centre, 0.0, 0.0, 0.0), *((ligand, *(length * c / math.hypot(*d) for c in d)) for d in directions)]  # type: ignore[misc]


def around(centre: str, ligand: str, length: float, n: int, z: float = 0.0) -> list[Row]:
    return [(centre, 0.0, 0.0, 0.0), *((ligand, length * math.cos(2 * math.pi * k / n), length * math.sin(2 * math.pi * k / n), z) for k in range(n))]


def ammonias(directions: list[tuple[int, int, int]], length: float) -> list[Row]:
    rows: list[Row] = []
    for d in directions:
        u = np.array(d) / np.linalg.norm(d)
        a = np.cross(u, (0, 0, 1) if abs(u[2]) < 0.9 else (1, 0, 0))
        b = np.cross(u, a)
        nitrogen = length * u
        rows.append(("N", *map(float, nitrogen)))  # type: ignore[arg-type]
        for k in range(3):
            turn = 2 * math.pi * k / 3
            rows.append(("H", *map(float, nitrogen + 0.34 * u + 0.96 * (math.cos(turn) * a + math.sin(turn) * b))))  # type: ignore[arg-type]
    return rows


def carbonyls(directions: list[tuple[int, int, int]], length: float) -> list[Row]:
    return [(el, *(r * c / math.hypot(*d) for c in d)) for d in directions for el, r in (("C", length), ("O", length + 1.15))]  # type: ignore[misc]


def ring(z: float) -> list[Row]:
    out: list[Row] = []
    for k in range(5):
        turn = 2 * math.pi * k / 5
        out += [("C", 1.21 * math.cos(turn), 1.21 * math.sin(turn), z), ("H", 2.30 * math.cos(turn), 2.30 * math.sin(turn), z)]
    return out


def xyz(rows: list[Row], title: str = "") -> str:
    return f"{len(rows)}\n{title}\n" + "\n".join(f"{el} {x:.5f} {y:.5f} {z:.5f}" for el, x, y, z in rows) + "\n"


def embedded(smiles: str) -> str:
    """The molecule's hydrogens and coordinates, separate molecules 9 Å apart, as an XYZ block that says nothing of its charge."""
    rows: list[Row] = []
    for k, part in enumerate(Chem.GetMolFrags(Chem.AddHs(Chem.MolFromSmiles(smiles)), asMols=True)):
        assert AllChem.EmbedMolecule(part, randomSeed=7) == 0
        for atom, (x, y, z) in zip(part.GetAtoms(), part.GetConformer().GetPositions(), strict=True):
            rows.append((atom.GetSymbol(), float(x) + 9 * k, float(y), float(z)))
    return xyz(rows)


@pytest.mark.parametrize("smiles", [
    "CCO", "c1ccccc1", "CC(=O)[O-]", "[NH4+]", "[OH3+]", "O=S(=O)([O-])[O-]", "O=[N+]([O-])[O-]", "O=[N+]([O-])c1ccccc1", "C[N+](C)(C)[O-]",
    "[NH3+]CC(=O)[O-]", "NC(N)=[NH2+]", "CCCCn1cc[n+](C)c1", "CC(=O)OCC[N+](C)(C)C", "C[S+](C)C", "F[B-](F)(F)F", "[Cl-].[Na+]", "O.O.[Cl-].[Na+]",
    "O=C([O-])[O-]", "COP(=O)([O-])[O-]", "CS(C)=O", "CS(=O)(=O)[O-]", "C[P+](C)(C)C", "[BH3-][NH3+]", "[O]c1ccccc1", "[CH2]c1ccccc1", "[CH2]C=C",
    "CC1(C)CCCC(C)(C)N1[O]", "[O]O", "O=O", "[C-]#[O+]", "O=C=O", "CC#N", "O=[O+][O-]", "CN=[N+]=[N-]", "NS(=O)(=O)c1ccccc1", "Cn1c(=O)c2c(ncn2C)n(C)c1=O",
    "C[n+]1ccccc1",
])
def test_xyz_files_that_say_nothing_of_their_charge(smiles: str) -> None:
    """Each molecule is neutral, or has the charge of the groups that always carry one."""
    molecule = read("xyz", embedded(smiles))
    assert Chem.CanonSmiles(molecule.meta.smiles) == Chem.CanonSmiles(smiles)


@pytest.mark.parametrize(("name", "rows", "smiles"), [
    ("SF6", star("S", "F", 1.56, AXES), "FS(F)(F)(F)(F)F"),
    ("PF6-", star("P", "F", 1.60, AXES), "F[P-](F)(F)(F)(F)F"),
    ("PF5", [*around("P", "F", 1.53, 3), ("F", 0, 0, 1.58), ("F", 0, 0, -1.58)], "FP(F)(F)(F)F"),
    ("SO3", around("S", "O", 1.42, 3), "O=S(=O)=O"),
    ("CO3 2-", around("C", "O", 1.29, 3), "O=C([O-])[O-]"),
    ("ClO4-", star("Cl", "O", 1.44, CORNERS), "[O-][Cl+3]([O-])([O-])[O-]"),
    ("XeF4", star("Xe", "F", 1.95, AXES[:4]), "F[Xe](F)(F)F"),
    ("I3-", star("I", "I", 2.92, AXES[:2]), "I[I-]I"),
    ("MnO4-", star("Mn", "O", 1.63, CORNERS), "[O]=[Mn](=[O])(=[O])[O-]"),
    ("OsO4", star("Os", "O", 1.71, CORNERS), "[O]=[Os](=[O])(=[O])=[O]"),
    ("AlCl4-", star("Al", "Cl", 2.13, CORNERS), "[Cl][Al-]([Cl])([Cl])[Cl]"),
    ("Ni(CO)4", [("Ni", 0, 0, 0), *carbonyls(CORNERS, 1.82)], "O=[C]=[Ni](=[C]=O)(=[C]=O)=[C]=O"),
    ("cisplatin", [("Pt", 0, 0, 0), ("Cl", 2.32, 0, 0), ("Cl", 0, 2.32, 0), *ammonias([(-1, 0, 0), (0, -1, 0)], 2.05)], "[NH3+][Pt-2]([NH3+])([Cl])[Cl]"),
    ("ferrocene", [("Fe", 0, 0, 0), *ring(1.66), *ring(-1.66)], "[CH]12[CH]3[CH]4[CH]5[CH]1[Fe]23451678[CH]2[CH]1[CH]6[CH]7[CH]28"),
    ("diborane", [("B", 0.885, 0, 0), ("B", -0.885, 0, 0), ("H", 0, 0, 0.975), ("H", 0, 0, -0.975),
                  *(("H", 1.46 * a, 1.04 * b, 0) for a in (1, -1) for b in (1, -1))], "B.B"),
    ("cyanide on lithium", [("Li", 0, 0, 0), ("C", 2.0, 0, 0), ("N", 3.16, 0, 0)], "[C-]#N.[Li+]"),
    ("Na+ and water", [("Na", 0, 0, 0), ("O", 2.4, 0, 0), ("H", 2.99, 0.76, 0), ("H", 2.99, -0.76, 0)], "O.[Na+]"),
])
def test_xyz_files_of_ions_and_metal_compounds(name: str, rows: list[Row], smiles: str) -> None:
    molecule = read("xyz", xyz(rows, name))
    assert (molecule.name, Chem.MolToSmiles(Chem.MolFromSmiles(molecule.meta.smiles, sanitize=False), isomericSmiles=False)) == (
        name, Chem.MolToSmiles(Chem.MolFromSmiles(smiles, sanitize=False), isomericSmiles=False))


def without_its_charge(smiles: str) -> tuple[str, str]:
    """A structure as typed and as read back from the elements and positions of what the app makes of it, both without the
    labels of isomers (the positions tell more of those than the text does)."""
    typed = read("smiles", smiles)
    back = read("xyz", xyz([(a.el, a.x, a.y, a.z) for a in typed.atoms]))
    one, other = (Chem.MolToSmiles(Chem.MolFromSmiles(m.meta.smiles, sanitize=False), isomericSmiles=False) for m in (typed, back))
    return one, other


TEMPO = "CC1(C)CCCC(C)(C)N1[O]"


@pytest.mark.parametrize("smiles", [
    # ions of one atom, and what has bonds of its own to lithium and magnesium
    "[Na+].[Cl-]", "[Mg+2].[Cl-].[Cl-]", "[Na+].[Na+].[O-2]", "[Li+].[Li+].[Li+].[N-3]", "[Li]CCCC", "C[Mg]Br", "C[Mg]C", "[Li+].F[P-](F)(F)(F)(F)F", "[Na+].[BH4-]", "[Li+].[AlH4-]",
    "[Li+].c1cc[cH-]c1", "[Mg+2].c1cc[cH-]c1.c1cc[cH-]c1",
    # an anion that would be a radical on its own
    "[Na+].[OH-]", "[Na+].C[O-]", "[K+].CC(C)(C)[O-]", "[Na+].CC[S-]", "[Li+].CC(C)[N-]C(C)C", "[Na+].[C-]#C", "[Na+].[O-]O", "[Na+].[O-]Cl", "[Na+].[O-]Cl=O", "[Na+].[O-]c1ccc(cc1)[N+](=O)[O-]",
    "[Na+].O=C1[N-]C(=O)c2ccccc12", "[Na+].c1cc[cH-]c1", "[Na+].[Cl-]." + TEMPO,
    # one that is an anion by what it is made of or by its shape
    "[K+].[C-]#N", "[Na+].[N-]=[N+]=[N-]", "[K+].[S-]C#N", "[K+].N#C[N-]C#N", "[Na+].[O-]N=O", "[Na+].[Na+].[O-]S(=O)[O-]", "[Na+].[Na+].[O-]S(=O)(=O)[S-]", "[Na+].CN(C)C(=S)[S-]", "[K+].CCOC(=S)[S-]",
    # no hydrogen in the file, and none missing
    "[Na+].[Na+].[O-]C(=O)[O-]", "[K+].[K+].[O-]C(=O)C(=O)[O-]", "[Ca+2].[O-]C(=O)[O-]",
    # peroxide, superoxide, polysulfide
    "[Na+].[Na+].[O-][O-]", "[Ba+2].[O-][O-]", "[K+].[O][O-]", "[Na+].[Na+].[S-]SS[S-]",
    # cations that would be radicals or neutral on their own
    "F[Sb-](F)(F)(F)(F)F.N#[O+]", "F[B-](F)(F)F.O=[N+]=O",
    # metals in the anion or the cation
    "[K+].[O-][Mn](=O)(=O)=O", "[K+].[K+].[O-][Mn](=O)(=O)[O-]", "[K+].[K+].[O-][Cr](=O)(=O)O[Cr](=O)(=O)[O-]", "[Na+].[Na+].[O-][Mo](=O)(=O)[O-]", "[K+].[K+].[O-][Fe](=O)(=O)[O-]",
    "[K+].[K+].[K+].N#C[Fe-3](C#N)(C#N)(C#N)(C#N)C#N", "[K+].[K+].[K+].[K+].N#C[Fe-4](C#N)(C#N)(C#N)(C#N)C#N", "[Na+].O=C=[Co-](=C=O)(=C=O)=C=O",
    "[NH3+][Co-3]([NH3+])([NH3+])([NH3+])([NH3+])[NH3+].[Cl-].[Cl-].[Cl-]", "[NH3+][Cu-2]([NH3+])([NH3+])[NH3+].[O-]S(=O)(=O)[O-]",
    # beryllium has bonds of its own to fluorine, more than its two electrons are enough for
    "[K+].F[Be-](F)F", "[K+].[K+].F[Be-2](F)(F)F",
    # with a metal compound beside them: the electron is the anion's first, and a radical that is one as it is stays one
    "[K+].C[O-].Cl[Cu]Cl", "[Na+].[O-]c1ccccc1.Cl[Cu]Cl", "[K+].Cl[Cu-]Cl." + TEMPO,
])
def test_a_salt_without_a_stated_charge_is_neutral(smiles: str) -> None:
    """They came with an ion's charge left out (CH₃O• and Na⁺), or with bonds between the ions."""
    typed, back = without_its_charge(smiles)
    assert back == typed


@pytest.mark.parametrize("smiles", [
    # as always, with few and with many ligands
    "[OH2+][Zn-4]([OH2+])([OH2+])([OH2+])([OH2+])[OH2+]", "[NH3+][Ag-][NH3+]", "[Cl][Au-][Cl]", "[Cl][Au-]([Cl])([Cl])[Cl]", "[Cl][Pt-2]([Cl])([Cl])[Cl]", "[Cl][Pt-2]([Cl])([Cl])([Cl])([Cl])[Cl]",
    "[Cl][Cu-2]([Cl])([Cl])[Cl]", "[NH3+][Cu-2]([NH3+])([NH3+])[NH3+]", "CC#[N+][Cu-3]([N+]#CC)([N+]#CC)[N+]#CC", "N#C[Fe-3](C#N)(C#N)(C#N)(C#N)C#N", "N#C[Ni-2](C#N)(C#N)C#N",
    # by the length of the bonds: cobalt(III); by fluorine: platinum(VI) and chromium(V), but not (VI)
    "[NH3+][Co-3]([NH3+])([NH3+])([NH3+])([NH3+])[NH3+]", "[NH2+]1CC[NH2+][Ni-4]123([NH2+]CC[NH2+]2)[NH2+]CC[NH2+]3", "F[Pt](F)(F)(F)(F)F", "F[Cr](F)(F)(F)F", "F[Cr-3](F)(F)(F)(F)F", "F[Al-3](F)(F)(F)(F)F",
    "F[Be-](F)F", "O[Be-2](O)(O)O", "C[Be]C",
    # oxo ions
    "[O-][Cr](=O)(=O)[O-]", "O=[Cr](=O)(Cl)Cl", "Cl[V](Cl)(Cl)=O", "O=[Os](=O)(=O)=O", "[OH2+][V-3](=O)([OH2+])([OH2+])([OH2+])[OH2+]", "[OH2+][U-3](=O)(=O)([OH2+])([OH2+])([OH2+])[OH2+]",
    # where no other state is known: samarium(II)
    "I[Sm-2](I)([O+](C)C)[O+](C)C",
    # carbonyls, by their 18 electrons
    "O=C=[Ni](=C=O)(=C=O)=C=O", "O=C=[Co-](=C=O)(=C=O)=C=O", "O=C=[Mn+](=C=O)(=C=O)(=C=O)(=C=O)=C=O", "O=C=[V](=C=O)(=C=O)(=C=O)(=C=O)=C=O",
    # alkyls and carbenes
    "C[Hg]C", "C[Al](C)C", "[Cl][Ru-2]([Cl])([P+](C)(C)C)([P+](C)(C)C)=Cc1ccccc1",
    # ligands with bonds and lone pairs: which is which
    "C1=CC2=[N+]3C1=Cc1ccc4[n]1[Zn-2]31[n]3c(ccc3=CC3=[N+]1C(=C4)C=C3)=C2", "CC1=CC(C)=[O+][Cu-2]2(O1)OC(C)=CC(C)=[O+]2", "O=C1O[Fe-3]23(OC1=O)(OC(=O)C(=O)O2)OC(=O)C(=O)O3",
    "c1ccc2c(c1)S[Ni-2]1(S2)Sc2ccccc2S1", "c1ccc2c(c1)O[Ti-2]13(O2)(Oc2ccccc2O1)Oc1ccccc1O3", "CC1=[N+]([O-])[Ni-2]2([N+](O)=C1C)[N+]([O-])=C(C)C(C)=[N+]2O", "CC(=O)O[Zn]OC(C)=O",
    "C[P+](C)(C)[Ir-2]1([Cl])(=C=O)(OO1)[P+](C)(C)C", "CS(=O)(=O)[Pd-]([Cl])[P+](C)(C)C", "[O-][N+](=O)[Co-3]([N+](=O)[O-])([N+](=O)[O-])([N+](=O)[O-])([N+](=O)[O-])[N+](=O)[O-]",
    "O=C1C[N+]23CC[N+]45CC(=O)[O][Fe-3]24([O]1)([O]C(=O)C3)[O]C(=O)C5", "c1cc[n+]2c(c1)-c1cccc[n+]1[Ir-3]213(c2ccccc2-c2cccc[n+]21)c1ccccc1-c1cccc[n+]13",
    "C1=CC2=[N+]3C1=Cc1ccc4[n]1[Mg-2]31[n]3c(ccc3=CC3=[N+]1C(=C4)C=C3)=C2",
    # an acid's anion on the metal: with one bond to it, the second charge stays; with two, the metal is no neighbour of the atom between
    "[NH3+][Co-4]([NH3+])([NH3+])([NH3+])([NH3+])OC(=O)[O-]", "[NH3+][Pt-2]([NH3+])([NH3+])OC(=O)C(=O)[O-]", "[O-]S(=O)(=O)O[Zn]Cl",
    "O=C1O[Cu-2]2(O1)OC(=O)O2", "CS1=[O+][Pt-2]([NH3+])([NH3+])O1", "O=S1(=O)O[Pt-2]([NH3+])([NH3+])O1", "O=P1(O)O[Pt-2]([NH3+])([NH3+])O1",
    "O=[Se]1(=O)O[Pt-2]([NH3+])([NH3+])O1", "S=P1(C)[S][Pt-2]([NH3+])([NH3+])O1", "[O-][Cl+3]1([O-])O[Pd-2]2(O1)[NH2+]CC[NH2+]2",
])
def test_a_lone_complex_has_its_metals_usual_oxidation_number(smiles: str) -> None:
    typed, back = without_its_charge(smiles)
    assert back == typed


def bent(ends: str, middle: str, length: float, degrees: float) -> list[Row]:
    half = math.radians(degrees / 2)
    return [(middle, 0, 0, 0), *((ends, length * math.sin(half) * side, length * math.cos(half), 0) for side in (1, -1))]


@pytest.mark.parametrize(("rows", "smiles"), [
    (bent("O", "N", 1.19, 134.1), "[O]N=O"),
    (bent("O", "N", 1.24, 115.0), "O=N[O-]"),
    (bent("O", "N", 1.15, 180.0), "O=[N+]=O"),
    ([("C", 0, 0, 0), ("N", 1.20, 0, 0)], "[C-]#N"),  # GFN2-xTB's length; it came back as CH₂=NH
    ([("C", 0, 0, 0), ("N", 1.27, 0, 0)], "C=N"),
    # Sulfur in one plane with three oxygens has no lone pair, one 0.6 Å above them does.
    (around("S", "O", 1.42, 3), "O=S(=O)=O"),
    (around("S", "O", 1.50, 3, 0.4), "O=S([O-])[O-]"),
    # Cobalt's bonds to nitrogen are 1.96 Å long in the ion with 3+, 2.2 Å in the one with 2+.
    ([("Co", 0, 0, 0), *ammonias(AXES, 1.96)], "[NH3+][Co-3]([NH3+])([NH3+])([NH3+])([NH3+])[NH3+]"),
    ([("Co", 0, 0, 0), *ammonias(AXES, 2.19)], "[NH3+][Co-4]([NH3+])([NH3+])([NH3+])([NH3+])[NH3+]"),
    # Two irons are bound at the 2.52 Å of Fe₂(CO)₉, not at the 2.75 Å that sulfur holds them at in a protein.
    ([("Fe", -1.26, 0, 0), ("Fe", 1.26, 0, 0), ("Cl", 0, 1.9, 0)], "[Cl+]1[Fe][Fe-]1"),
    ([("Fe", -1.375, 0, 0), ("Fe", 1.375, 0, 0), ("Cl", 0, 1.8, 0)], "[Fe][Cl+][Fe-]"),
])
def test_what_lengths_and_angles_say_of_a_charge(rows: list[Row], smiles: str) -> None:
    back = read("xyz", xyz(rows)).meta.smiles
    assert Chem.MolToSmiles(Chem.MolFromSmiles(back, sanitize=False), isomericSmiles=False) == Chem.MolToSmiles(Chem.MolFromSmiles(smiles, sanitize=False), isomericSmiles=False)


def test_metals_are_given_no_strange_oxidation_number() -> None:
    """A sodium or ammonium ion beside zinc chloride: zinc(I) would make the file neutral, but that is not what it holds."""
    for smiles, charge in (("[Na+].Cl[Zn]Cl", 1), ("[NH4+].Cl[Zn]Cl", 1), ("[Na+].Cl[Cu-]Cl", 0)):
        typed, back = without_its_charge(smiles)
        assert (back, Chem.GetFormalCharge(Chem.MolFromSmiles(back, sanitize=False))) == (typed, charge)


def test_the_charges_of_an_oxo_ion_are_on_its_long_bonds() -> None:
    """Chromate, two of whose oxygens are held in a crystal: Cr–O 1.62 and 1.72 Å."""
    lengths = [1.62, 1.72, 1.62, 1.72]
    molecule = read("xyz", xyz([("Cr", 0, 0, 0), *(("O", *(r * c / math.sqrt(3) for c in corner)) for r, corner in zip(lengths, CORNERS, strict=True))]))
    assert [a.charge for a in molecule.atoms] == [0, 0, -1, 0, -1]


def test_a_charge_that_nothing_can_take_stays() -> None:
    """Sodium in water, and a potassium ion in a crown ether: the file holds no anion."""
    for smiles in ("[Na+].O.O.O.O", "[K+].C1COCCOCCOCCOCCOCCO1"):
        typed, back = without_its_charge(smiles)
        assert back == typed


@pytest.mark.parametrize(("title", "charge", "name"), [
    ("charge=-1", -1, ""),
    ("hydroxide charge=-1", -1, "hydroxide"),
    ("Charge: +2 of a salt", 2, "of a salt"),
    ('Properties=species:S:1:pos:R:3 total_charge="1" pbc="F F F"', 1, 'Properties=species:S:1:pos:R:3 pbc="F F F"'),
    ("charge=3 in its name charge=-1", -1, "charge=3 in its name"),
    ("charges of -1 and 2", None, "charges of -1 and 2"),
    ("partial-charge=1", None, "partial-charge=1"),
    ("charge=0.35", None, "charge=0.35"),
    ("water", None, "water"),
])
def test_the_charge_on_an_xyz_files_second_line(title: str, charge: int | None, name: str) -> None:
    assert stated_charge(title) == (charge, name)


@pytest.mark.parametrize(("smiles", "name"), [
    ("O=S(=O)([O-])[O-]", "sulfate"), ("[NH4+]", "ammonium"), ("[OH-]", "hydroxide"), ("[Fe+2]", "Fe2+"), ("CC(=O)[O-]", "acetate, charge=3 in its name"),
    ("N#[O+]", "NO+"), ("[O][O-]", "superoxide"), ("[cH-]1cccc1", "cyclopentadienide"), ("[Cl][Au-][Cl]", "AuCl2-"), ("[NH3+][Cu-2]([NH3+])([NH3+])[NH3+]", "Cu(NH3)4 2+"),
    ("O", "water, charge=1 (not so)"), ("[NH3+]CC(=O)[O-]", "glycine"), ("[BH3-]C#[O+]", "borane carbonyl"), ("[BH3-]C#[N+]C", "its isocyanide relative"),
    ("[NH3+][Xe-](F)F", "XeF2 and ammonia"),
])
def test_an_ion_written_as_xyz_comes_back(smiles: str, name: str) -> None:
    molecule = convert.parse("smiles", smiles, name=name)[0]
    text = convert.write("xyz", [molecule])
    assert text.splitlines()[1] == title_line(name, net(molecule), unsure=any(atom.charge for atom in molecule.atoms))
    assert ("charge=" in text.splitlines()[1].replace(name, "")) == (smiles != "O" or "charge" in name)
    back = read("xyz", text)
    assert (back.name, net(back), back.meta.smiles) == (name, net(molecule), molecule.meta.smiles)


def test_an_xyz_file_without_hydrogens_implies_them() -> None:
    ethanol = "\n".join(line for line in embedded("CCO").splitlines()[2:] if not line.startswith("H"))
    assert read("xyz", f"3\n\n{ethanol}\n").formula == "C2H6O"


def test_a_protonated_peptide_is_read_at_once() -> None:
    """An arginine, a lysine with NH₃⁺ and a carboxylic acid at the wrong total charge: the search for bond orders did not end."""
    mol = Chem.MolFromSequence("KRMCHW")
    for (i,) in mol.GetSubstructMatches(Chem.MolFromSmarts("[NX3;H2;$(N[CH2][CH2][CH2][CH2])]")):
        mol.GetAtomWithIdx(i).SetFormalCharge(1)
        mol.GetAtomWithIdx(i).SetNumExplicitHs(3)
    mol.UpdatePropertyCache()
    Chem.SanitizeMol(mol)
    text = embedded(Chem.MolToSmiles(mol))
    start = time.monotonic()
    molecule = read("xyz", text)
    assert time.monotonic() - start < 20
    found = Chem.CanonSmiles(Chem.CanonSmiles(molecule.meta.smiles, useChiral=0))  # twice: the first keeps [H]N= for its stereo
    assert (net(molecule), found) == (1, Chem.MolToSmiles(mol, isomericSmiles=False))


def crystal(cell: float, base: list[Row], radius: float) -> list[Row]:
    """The atoms of a crystal of this cubic cell (Å) that are no farther than this from one of them."""
    cells = range(-math.ceil(radius / cell) - 1, math.ceil(radius / cell) + 2)
    atoms = [(el, (x + i) * cell, (y + j) * cell, (z + k) * cell) for i, j, k in itertools.product(cells, repeat=3) for el, x, y, z in base]
    return [row for row in atoms if math.hypot(*row[1:]) <= radius]


FACES = [(0.0, 0.0, 0.0), (0.0, 0.5, 0.5), (0.5, 0.0, 0.5), (0.5, 0.5, 0.0)]


@pytest.mark.parametrize(("name", "cell", "base", "radius", "formula"), [
    ("diamond", 3.567, [("C", x + d, y + d, z + d) for x, y, z in FACES for d in (0, 0.25)], 9.5, "C633H300"),
    ("magnesium oxide", 4.211, [(el, x + d, y, z) for x, y, z in FACES for el, d in (("Mg", 0.0), ("O", 0.5))], 14.0, "Mg627O610+34"),
    ("iron", 2.867, [("Fe", 0.0, 0.0, 0.0), ("Fe", 0.5, 0.5, 0.5)], 10.0, "Fe339"),
], ids=lambda value: value if isinstance(value, str) else "")
def test_a_piece_of_a_crystal_is_read_in_a_few_seconds(name: str, cell: float, base: list[Row], radius: float, formula: str) -> None:
    start = time.monotonic()
    molecule = read("xyz", xyz(crystal(cell, base, radius), name))
    assert time.monotonic() - start < 10
    assert (molecule.formula, unpaired(molecule) if name == "magnesium oxide" else 0) == (formula, 0)


@pytest.mark.parametrize("fmt", ["xyz", "pdb"])
def test_atoms_piled_on_each_other_are_refused_at_once(fmt: str) -> None:
    rng = np.random.default_rng(1)
    rows: list[Row] = [("C", *map(float, p)) for p in rng.uniform(0, 3, (150, 3))]
    text = xyz(rows) if fmt == "xyz" else "".join(
        f"HETATM{i:5d}  C   LIG A   1    {x:8.3f}{y:8.3f}{z:8.3f}  1.00  0.00           C\n" for i, (_, x, y, z) in enumerate(rows, 1)) + "END\n"
    apart, first, second = min((math.dist(p[1:], q[1:]), i, k) for (i, p), (k, q) in itertools.combinations(enumerate(rows, 1), 2))
    start = time.monotonic()
    with pytest.raises(RpcError) as refused:
        read(fmt, text)
    assert time.monotonic() - start < 5
    data = refused.value.data
    assert (data["code"], data["first"], data["second"]) == ("QC_ATOMS_OVERLAP", first, second)
    assert data["distance"] == pytest.approx(apart, abs=0.006)


def net_of(atoms: list[Row], reach: float) -> str:
    """A MOL file of these atoms, those bonded that are no farther apart than this."""
    near = cKDTree(np.array([row[1:] for row in atoms])).query_pairs(reach)
    lines = ["", "  0  0  0     0  0            999 V3000", "M  V30 BEGIN CTAB", f"M  V30 COUNTS {len(atoms)} {len(near)} 0 0 0", "M  V30 BEGIN ATOM"]
    lines += [f"M  V30 {i} {el} {x:.4f} {y:.4f} {z:.4f} 0" for i, (el, x, y, z) in enumerate(atoms, 1)] + ["M  V30 END ATOM", "M  V30 BEGIN BOND"]
    lines += [f"M  V30 {k} 1 {a + 1} {b + 1}" for k, (a, b) in enumerate(sorted(near), 1)]
    return "\n\n" + "\n".join([*lines, "M  V30 END BOND", "M  V30 END CTAB", "M  END", ""])


def refusal(fmt: str, text: str) -> dict[str, Any]:
    start = time.monotonic()
    with pytest.raises(RpcError) as refused:
        read(fmt, text)
    assert time.monotonic() - start < 5
    return dict(refused.value.data)


SHEET = [("C", 1.42 * (1.5 * i + d), 1.42 * math.sqrt(3) * (j + i / 2), 0.0) for i in range(70) for j in range(70) for d in (0, 1)]


@pytest.mark.parametrize("fmt", ["xyz", "mol"])
def test_a_network_of_too_many_rings_is_refused_before_it_takes_all_the_memory(fmt: str) -> None:
    """A sheet of graphene of 9,800 atoms, all but the 142 at two of its edges and corners in rings."""
    data = refusal(fmt, xyz(SHEET) if fmt == "xyz" else net_of(SHEET, 1.5))
    assert (data["code"], data["rings"], data["limit"], data["atomLimit"]) == ("TOO_MANY_RINGS", 69 * 68, 2500, 10_000)
    assert data["atomCount"] == len(SHEET) - 142


def test_a_ring_of_ten_thousand_atoms_is_the_largest_searched() -> None:
    """RDKit goes round it from every atom of it: of twice as many that takes four times as long."""
    assert refusal("smiles", f"C1{'C' * 9999}C1") == {"code": "TOO_MANY_RINGS", "atomCount": 10_001, "rings": 1, "atomLimit": 10_000, "limit": 2500}


@pytest.mark.parametrize("counts", ["  2     0  0  0  0  0  0999 V2000", "     1", "  2", "2 1", "  2  \N{SUPERSCRIPT TWO}  0", "  2 -1", "  2  x", ""])
def test_a_mol_file_without_its_numbers_of_atoms_and_bonds_is_refused_politely(counts: str) -> None:
    atoms = [f"{x:10.4f}{0:10.4f}{0:10.4f} {el}   0  0" for x, el in ((0, "C"), (1.4, "O"))]
    assert refusal("mol", "\n".join(["name", "  made", "", counts, *atoms, "  1  2  1  0", "M  END", ""]))["code"] == "PARSE_FAILED"


def test_atoms_bonded_to_dozens_of_others_are_refused_before_their_rings_are_sought() -> None:
    """Forty atoms of iron, each bonded to all others: as a MOL file, as SMILES, and as the app itself holds them."""
    rng = np.random.default_rng(1)
    atoms: list[Row] = [("Fe", *map(float, p)) for p in rng.uniform(0, 5, (40, 3))]
    pairs = list(itertools.combinations(range(40), 2))
    smiles = ".".join("[Fe]" + "".join(f"%({k})" for k, pair in enumerate(pairs, 1) if i in pair) for i in range(40))
    too_many = {"code": "TOO_MANY_RINGS", "atomCount": 40, "rings": 40 * 39 // 2 - 40 + 1, "atomLimit": 10_000, "limit": 500}
    assert refusal("mol", net_of(atoms, 99)) == refusal("smiles", smiles) == too_many
    held = Molecule(id="net", atoms=[Atom(i=i, el=el, x=x, y=y, z=z) for i, (el, x, y, z) in enumerate(atoms)], bonds=[Bond(a=a, b=b) for a, b in pairs])
    with pytest.raises(RpcError) as refused:
        validate.validate(held, [], [], auto_fix=False)
    assert refused.value.data == too_many


def test_many_small_networks_of_rings_are_no_large_one() -> None:
    """Nine hundred molecules of decalin: 1,800 rings, two at a time. A chain of rings that share no atoms is as harmless."""
    assert [len(convert.parse("smiles", smiles, embed3d=False)[0].atoms) for smiles in (".".join(["C1CCC2CCCCC2C1"] * 900), "C1CC1" * 900)] == [9000, 2700]


# ---------------------------------------------------------------------------
# XYZ files as other programs write them
# ---------------------------------------------------------------------------

WATER = ["O 0.0 0.0 0.119", "H 0.0 0.763 -0.477", "H 0.0 -0.763 -0.477"]
LATTICE = 'Lattice="9 0 0 0 9 0 0 0 9" Properties='
PLAIN = [("O", 0.0, 0.0, 0.119), ("H", 0.0, 0.763, -0.477), ("H", 0.0, -0.763, -0.477)]


@pytest.mark.parametrize(("rows", "title"), [
    (WATER, "water"),
    (["O 0.0 0.0 1.19E-01", "H 1.2e-17 .763 -4.77e-1", "H -1.2E-17 -.763 -477.e-3"], "powers of ten"),
    (["O 0.0 0.0 1.19D-01", "H 0.0D+00 7.63d-1 -0.477", "H 0.0 -0.763 -0.477"], "Fortran's"),
    (["O 0,0 0,0 0,119", "H 0,0 0,763 -0,477", "H 0,0 -0,763 -0,477"], "decimal commas"),
    (["8 0.0 0.0 0.119", "1 0.0 0.763 -0.477", "1 0.0 -0.763 -0.477"], "atomic numbers"),
    (["O1 0.0 0.0 0.119", "H1a 0.0 0.763 -0.477", "H(2) 0.0 -0.763 -0.477"], "labels"),
    (["o\t0.0\t0.0\t+0.119", "  h  0.0 0.763 -0.477  ", "h 0.0 -0.763 -0.477"], "lower case, tabs"),
    (["O 0.0 0.0 0.119 -0.834", "H 0.0 0.763 -0.477 0.417", "H 0.0 -0.763 -0.477 0.417"], "charges behind"),
    (["O 0 0.0 0.0 0.119", "H -1 0.0 0.763 -0.477", "H 0 0.0 -0.763 -0.477"], "Gaussian's column of 0 and -1"),
    (["O 0 0 0.119 0.5", "H 0 0.763 -0.477 0.5", "H 0 -0.763 -0.477 0.5"], "zeros without a point, a column behind"),
    (["O 0.0 0.0 0.119 1 2 3", "H 0.0 0.763 -0.477 1 2 3", "H 0.0 -0.763 -0.477 1 2 3"], LATTICE + "species:S:1:pos:R:3:forces:R:3"),
    (["7 0.0 0.0 0.119 O", "8 0.0 0.763 -0.477 H", "9 0.0 -0.763 -0.477 H"], LATTICE + "id:I:1:pos:R:3:species:S:1"),
    (["0.0 0.0 0.119 8", "0.0 0.763 -0.477 1", "0.0 -0.763 -0.477 1"], LATTICE + '"pos:R:3:Z:I:1"'),
    (["O 0 0.0 0.0 0.119", "H 1 0.0 0.763 -0.477", "H 1 0.0 -0.763 -0.477"], LATTICE + "species:S:1:molecule:I:1:pos:R:3"),
])
def test_xyz_files_in_the_ways_programs_write_them(rows: list[str], title: str) -> None:
    """All but the first were refused; decimal commas were read as 0 or cut off, which put the atoms elsewhere."""
    for end in ("\n", "\r\n"):
        for lines in (["3", title, *rows], ["", "  3  ", title, *rows, "", " "]):
            molecule = read("xyz", end.join([*lines, ""]))
            assert [(a.el, a.x, a.y, a.z) for a in molecule.atoms] == PLAIN
            assert (molecule.name, molecule.meta.smiles, molecule.formula) == (title, "O", "H2O")


def test_an_xyz_file_of_several_structures() -> None:
    """The path of an optimisation, or a library as the app exports it: refused, with the app's own export of two molecules."""
    path = [line for k in range(3) for line in ("3", f"step {k} charge=0", f"O 0.0 0.0 {0.119 + k / 100}", *WATER[1:], *[""] * k)]
    steps = convert.parse("xyz", "\n".join(path))
    assert [(m.name, m.meta.smiles, m.atoms[0].z) for m in steps] == [("step 0", "O", 0.119), ("step 1", "O", 0.129), ("step 2", "O", 0.139)]
    several = [convert.parse("smiles", smiles, name=smiles)[0] for smiles in ("CCO", "CC(=O)[O-]", "[CH3]", "C[NH3+]", "[Cl-].[Na+]")]
    again = convert.parse("xyz", convert.write("xyz", several))
    assert [(m.name, Chem.CanonSmiles(m.meta.smiles)) for m in again] == [(m.name, Chem.CanonSmiles(m.name)) for m in several]


def test_heavy_hydrogen_in_an_xyz_file() -> None:
    molecule = read("xyz", "\n".join(["3", "", WATER[0], "D" + WATER[1][1:], "t" + WATER[2][1:], ""]))
    assert ([a.isotope for a in molecule.atoms], molecule.meta.smiles) == ([None, 2, 3], "[2H]O[3H]")


@pytest.mark.parametrize(("lines", "data"), [
    (["2", "", *WATER], None),
    (["4", "", *WATER], None),
    (["three", "", *WATER], None),
    (["-3", "", *WATER], None),
    (["\N{SUPERSCRIPT THREE}", "", *WATER], None),
    (["0", "nothing"], None),
    (["3"], None),
    (["3", "", *WATER[:2], "H 0.0 -0.763"], None),
    (["3", "", *WATER[:2], ""], None),
    (["3", "", *WATER[:2], "H 0.0 -0.763 x"], None),
    (["3", "", *WATER[:2], "H 0.0 -0.763 nan"], None),
    (["3", "", *WATER[:2], "H 0.0 -0.763 -inf"], None),
    (["3", "", *WATER[:2], "H 0.0 -0.763 1e300"], None),
    (["3", "", *WATER[:2], "H 0.0 -0.763 1_0"], None),
    (["3", "", *WATER[:2], "H 0.0 -0.763 1.000,5"], None),
    (["3", LATTICE + "species:S:1:pos:R:3:charge", *WATER[:2], "H 0.0 -0.763"], None),
    (["3", LATTICE + "species:S:999999:pos:R:3", *WATER[:2], "H 0.0 -0.763"], None),
    (["3", "", *WATER[:2], "Bq 0.0 -0.763 -0.477"], "Bq"),
    (["3", "", *WATER[:2], "Hx1 0.0 -0.763 -0.477"], "Hx1"),
    (["3", "", *WATER[:2], "0 0.0 -0.763 -0.477"], "0"),
    (["3", "", *WATER[:2], "119 0.0 -0.763 -0.477"], "119"),
    (["3", "", *WATER[:2], "10001 0.0 -0.763 -0.477"], "10001"),
    (["3", "", *WATER[:2], "\N{DIGIT ONE}\N{SUPERSCRIPT TWO} 0.0 -0.763 -0.477"], "1\N{SUPERSCRIPT TWO}"),
    (["3", "", *WATER[:2], "Hydrogen 0.0 -0.763 -0.477"], "Hydrogen"),
    (["3", "", *WATER[:2], "X" * 5000 + " 0.0 -0.763 -0.477"], "X" * 20),
])
def test_what_is_no_xyz_file_is_refused(lines: list[str], data: str | None) -> None:
    expected = {"code": "PARSE_FAILED", "format": "xyz"} if data is None else {"code": "UNKNOWN_ELEMENT", "element": data}
    assert refusal("xyz", "\n".join([*lines, ""])) == expected


def test_an_xyz_file_that_holds_too_much_is_refused_before_it_is_read() -> None:
    few = "1\n\nAr 0 0 0\n"
    assert refusal("xyz", few * (convert.MAX_RECORDS + 1)) == {"code": "TOO_MANY_RECORDS", "format": "xyz", "limit": convert.MAX_RECORDS}
    assert refusal("xyz", few + "20001\n\n" + "Ar 0 0 0\n" * 20001) == {"code": "TOO_MANY_ATOMS", "limit": 20_000, "atomCount": 20_001}
    assert refusal("xyz", "99999999\n\nAr 0 0 0\n")["code"] == "TOO_MANY_ATOMS"


# ---------------------------------------------------------------------------
# Headers, line ends, the end of the file
# ---------------------------------------------------------------------------

BODY = mol_file([("C", 0, 0, 0), ("O", 1.299, 0.75, 0)], [(1, 2, 1)], header="")


@pytest.mark.parametrize(("header", "name"), [
    ("methanol\n     TEST\n\n", "methanol"),
    ("\n     TEST\n\n", ""),
    ("\n\n\n", ""),
    ("", ""),
    ("\n", ""),
    ("     TEST\n\n", ""),
    ("\n\n\n\n", ""),
    ("\nmethanol\n     TEST\n\n", "methanol"),
    ("Compound V2000\n     TEST\n\n", "Compound V2000"),
])
def test_mol_headers(header: str, name: str) -> None:
    """Three lines, any of which may be empty; text copied by hand has often lost or gained one."""
    for ends in ("\n", "\r\n", "\r"):
        molecule = convert.parse("mol", (header + BODY).replace("\n", ends), embed3d=False)[0]
        assert (molecule.formula, molecule.name) == ("CH4O", name), repr(ends)


@pytest.mark.parametrize("says", ["3D", "2D", "nothing"])
@pytest.mark.parametrize("z", [0.0, 0.94, 0.0008])
def test_the_coordinates_of_a_mol_file_are_kept_where_they_are_those_of_a_structure(says: str, z: float) -> None:
    """Where the second line says so, or an atom is off the plane of the page (the same table as in reading.test.ts)."""
    water: list[Row] = [("O", 0, 0, 0), ("H", 0.98, 0, 0), ("H", -0.27, 0 if z > 0.5 else 0.94, z)]
    header = "name\n\n\n" if says == "nothing" else f"name\n  program 0101260101{says}\n\n"
    molecule = read("mol", mol_file(water, [(1, 2, 1), (1, 3, 1)], header=header))
    same = all(math.dist((a.x, a.y, a.z), row[1:]) < 0.001 for a, row in zip(molecule.atoms, water, strict=True))
    kept = says == "3D" or z > 0.5
    assert (same, molecule.meta.stereo) == (kept, "coordinates" if kept else "none")


@pytest.mark.parametrize("end", ["$$$$\n", "$$$$\n\n", "$$$$\n\n\n\n", "$$$$", "$$$$  \n", "\n", "\n\n\n", ""])
def test_the_end_of_an_sdf_file(end: str) -> None:
    """A blank line after the last ``$$$$`` was an empty molecule, for which the whole file was refused."""
    first = "a\n     TEST\n\n" + BODY + ">  <NOTE>\nkept out\n\n$$$$\n"
    second = "\n     TEST\n\n" + BODY + end
    molecules = convert.parse("sdf", first + second, embed3d=False)
    assert [(m.name, m.formula) for m in molecules] == [("a", "CH4O"), ("", "CH4O")]


@pytest.mark.parametrize("smiles", ["C/C=C\\[C@H](C)O", "CC/C(C)=C/[C@@H](N)C(=O)O", "O[C@@H]1CC/C=C/CCC1", "C/C=C1/CCC[C@H](C)C1", "CC=C[C@H](C)O"])
def test_a_drawing_keeps_its_wedges_and_double_bonds(smiles: str) -> None:
    """A bond has one direction in RDKit. A wedge beside a double bond took the place of what says cis or trans there. A double
    bond drawn as either is one of the two once the molecule has a shape, and is named so, as when it is typed."""
    drawn = Chem.MolFromSmiles(smiles)
    AllChem.Compute2DCoords(drawn)
    block = Chem.MolToMolBlock(drawn)
    flat, built = convert.parse("mol", block, embed3d=False)[0], convert.parse("mol", block)[0]
    assert flat.meta.smiles == Chem.CanonSmiles(smiles)
    assert built.meta.smiles == read("smiles", smiles).meta.smiles == Chem.CanonSmiles(smiles.replace("CC=C[", "C/C=C/["))
    assert sum(b.stereo in ("wedge", "hash") for b in flat.bonds) == 1
    assert all(b.stereo not in ("wedge", "hash") for b in built.bonds)
    if "/" in smiles:
        assert Chem.MolToSmiles(Chem.RemoveHs(convert.to_rdkit(flat))) == Chem.CanonSmiles(smiles)


def test_a_broken_record_is_still_an_error() -> None:
    with pytest.raises(RpcError):
        convert.parse("sdf", "a\n     TEST\n\n" + BODY + "$$$$\nb\n     TEST\n\n  9  9  0\n$$$$\n", embed3d=False)


def ended(symbol: str, extra: str = "") -> str:
    """Ethane, its third atom being this one."""
    return mol_file([("C", 0, 0, 0), ("C", 1.299, 0.75, 0), (symbol, 2.598, 0, 0)], [(1, 2, 1), (2, 3, 1)], extra)


UNKNOWN = "UNKNOWN_ELEMENT"


@pytest.mark.parametrize(("fmt", "text", "data"), [
    ("smiles", "*CC", {"code": UNKNOWN, "element": "*"}),
    ("smiles", "CC[*:1]", {"code": UNKNOWN, "element": "*"}),
    ("mol", ended("R1"), {"code": UNKNOWN, "element": "R1"}),
    ("mol", ended("R#", "M  RGP  1   3   1\n"), {"code": UNKNOWN, "element": "R1"}),
    ("mol", ended("A"), {"code": UNKNOWN, "element": "A"}),
    ("mol", ended("Q"), {"code": UNKNOWN, "element": "Q"}),
    ("mol", ended("Pol"), {"code": UNKNOWN, "element": "Pol"}),
    ("mol", ended("Du"), {"code": UNKNOWN, "element": "Du"}),
    ("mol", ended("L", "M  ALS   3  2 F N   O   \n"), {"code": UNKNOWN, "element": "L"}),
    ("mol", ended("L", "  3 F    2   7   8\n"), {"code": UNKNOWN, "element": "L"}),  # as files of before 1990 have a list
    ("xyz", "2\n\nC 0 0 0\n* 0 0 1.1\n", {"code": UNKNOWN, "element": "*"}),
    ("inchi", "InChI=1B/C2H5Zz/c1-2-3/h2H2,1H3", {"code": "PARSE_FAILED", "format": "inchi"}),
    ("smiles", "[351C]", {"code": "UNKNOWN_ISOTOPE", "atom": 1, "element": "C", "isotope": 351}),
    ("mol", ended("C", "M  ISO  1   3 400\n"), {"code": "UNKNOWN_ISOTOPE", "atom": 3, "element": "C", "isotope": 400}),
    ("smiles", "C.[Fe+9]", {"code": "SANITIZE_FAILED", "detail": "Fe atom # 1 has the charge +9"}),
    ("mol", ended("Fe", "M  CHG  1   3 -12\n"), {"code": "SANITIZE_FAILED", "detail": "Fe atom # 2 has the charge -12"}),
    ("smiles", "[FeH13]", {"code": "SANITIZE_FAILED", "detail": "Fe atom # 0 has 13 hydrogens"}),
])
def test_what_is_no_atom_is_refused(fmt: str, text: str, data: dict[str, object]) -> None:
    """An attachment point, an R group, an atom of a search or one with a charge that no atom has ended as an internal error; Du,
    Pol and a list of elements opened as an atom."""
    for embed3d in (True, False):
        with pytest.raises(RpcError) as error:
            convert.parse(fmt, text, embed3d=embed3d)
        assert error.value.data == data


@pytest.mark.parametrize("smiles", ["[Fe+8]", "[350C]", "[ReH9-2]"])
def test_what_an_atom_can_have_at_most_is_read(smiles: str) -> None:
    assert convert.parse("smiles", smiles, embed3d=False)[0].meta.smiles == smiles


# ---------------------------------------------------------------------------
# What an SDF file calls its molecule, and stereochemistry through the checks
# ---------------------------------------------------------------------------


def test_an_sdf_file_names_the_structure_written() -> None:
    """Its SMILES and InChIKey fields were those the molecule was opened with, whatever had been done to it since."""
    opened = read("smiles", "CCO")
    edited = opened.model_copy(update={"atoms": [a.model_copy(update={"el": "S"}) if a.el == "O" else a for a in opened.atoms]})
    text = convert.write("sdf", [edited])
    assert "CCS" in text and "CCO" not in text
    assert text.count("DNJIEGIFACGWOD-UHFFFAOYSA-N") == 1
    assert opened.meta.inchikey not in text


@pytest.mark.parametrize("smiles", ["C[C@H](N)C(=O)O", "C[C@@H](N)C(=O)O", "C/C=C/C", "C/C=C\\C", "C[S@](=O)c1ccccc1", "OC[C@H]1O[C@@H](O)[C@H](O)[C@@H](O)[C@@H]1O"])
def test_checks_keep_stereochemistry(smiles: str) -> None:
    molecule = read("smiles", smiles)
    known = (molecule.meta.smiles, molecule.meta.inchi, molecule.meta.inchikey)
    assert "@" in known[0] or "/" in known[0]
    for checked in (validate.validate(molecule, [], [], True)["molecule"], validate.sanitize(molecule)["molecule"]):
        assert (checked.meta.smiles, checked.meta.inchi, checked.meta.inchikey) == known


@pytest.mark.parametrize(("label", "plain"), [
    ("F[S@OH1](F)(F)(F)(F)F", "FS(F)(F)(F)(F)F"), ("F[S@OH2](F)(F)(F)(F)Cl", "FS(F)(F)(F)(F)Cl"), ("F[P@TB1](F)(F)(F)F", "FP(F)(F)(F)F"),
    ("Cl[Pt@SP1-2](Cl)(Cl)[NH3+]", "[NH3+][Pt-2]([Cl])([Cl])[Cl]"),
])
def test_labels_that_say_nothing_are_left_out(label: str, plain: str) -> None:
    """RDKit labels every centre with right angles; ligands that can be arranged in one way only need no label."""
    assert read("smiles", label).meta.smiles == plain
    in_space = read("sdf", convert.write("sdf", [read("smiles", plain)]))
    assert in_space.meta.smiles == plain


def test_labels_that_tell_isomers_apart_are_kept() -> None:
    texts = ["Cl[Pt@SP1-2](Cl)([NH3+])[NH3+]", "Cl[Pt@SP2-2](Cl)([NH3+])[NH3+]", "F[S@OH1](F)(F)(F)(Cl)Cl", "F[S@OH12](F)(F)(F)(Cl)Cl"]
    names = [read("smiles", text).meta.smiles for text in texts]
    assert len(set(names)) == 4 and all("@" in name for name in names)


# ---------------------------------------------------------------------------
# Several molecules in one text
# ---------------------------------------------------------------------------


def parts(molecule: Molecule) -> list[tuple[list[int], np.ndarray]]:
    rd = convert.to_rdkit(molecule)
    points = np.array([(a.x, a.y, a.z) for a in molecule.atoms])
    return [(list(p), points[list(p)]) for p in Chem.GetMolFrags(rd)]


@pytest.mark.parametrize(("smiles", "near", "far"), table("separate"))
def test_separate_molecules_lie_side_by_side(smiles: str, near: float, far: float) -> None:
    """All lay around the same point: sodium chloride opened from its SMILES had both ions in one place."""
    molecule = read("smiles", smiles)
    found = parts(molecule)
    assert len(found) == smiles.count(".") + 1
    for k, (_, points) in enumerate(found):
        others = np.concatenate([p for j, (_, p) in enumerate(found) if j != k])
        assert near <= float(np.linalg.norm(points[:, None] - others[None], axis=2).min()) <= far
    assert not [i.code for i in validate.geometry_issues(molecule)]


def test_ions_of_one_kind_have_the_other_between_them() -> None:
    molecule = read("smiles", "[Na+].[Na+].[Cl-].[Cl-]")
    points = {k: np.array([(a.x, a.y, a.z) for a in molecule.atoms if a.charge == k]) for k in (1, -1)}
    for alike in points.values():
        assert np.linalg.norm(alike[0] - alike[1]) > 3.0


def test_molecules_are_moved_whole() -> None:
    """Set beside each other they keep their own shape and handedness."""
    rd = Chem.AddHs(Chem.MolFromSmiles("C[C@H](N)C(=O)O.C[C@H](N)C(=O)O.OCC(F)Cl"))
    assert AllChem.EmbedMolecule(rd, randomSeed=3) == 0
    before = rd.GetConformer().GetPositions()
    packing.set_apart(rd)
    after = rd.GetConformer().GetPositions()
    for part in Chem.GetMolFrags(rd):
        a, b = before[list(part)], after[list(part)]
        for (i, j) in itertools.combinations(range(len(part)), 2):
            assert np.linalg.norm(a[i] - a[j]) == pytest.approx(np.linalg.norm(b[i] - b[j]), abs=1e-6)
        assert np.linalg.det(a[1:4] - a[0]) == pytest.approx(np.linalg.det(b[1:4] - b[0]), abs=1e-6)
