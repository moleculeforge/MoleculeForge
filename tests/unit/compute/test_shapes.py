"""Audit loop 57: the shape around atoms the 3D generator and the force fields do not know (``chem/shapes.py``).

SF₆ opened with fluorines 1 Å apart, XeF₄ and cisplatin as something near a tetrahedron, SO₃ as a pyramid, ferrocene as a
tangle, and the drawings of cisplatin and transplatin each as the other. A sketch drawn flat stayed flat in Repair and in
every calculation.
"""

from __future__ import annotations

import itertools
import json
import math
from pathlib import Path

import numpy as np
import pytest
from rdkit import Chem

from mfcompute.chem import convert, geometry, shapes, validate
from mfcompute.jobs import JobContext
from mfcompute.models import Atom, Bond, Molecule

ROOT = Path(__file__).resolve().parents[3]


def read(smiles: str) -> Molecule:
    return convert.parse("smiles", smiles)[0]


def places(molecule: Molecule) -> np.ndarray:
    return np.array([(a.x, a.y, a.z) for a in molecule.atoms])


def neighbours(molecule: Molecule, i: int) -> list[int]:
    return sorted(b.b if b.a == i else b.a for b in molecule.bonds if i in (b.a, b.b))


def centre_of(molecule: Molecule, element: str) -> int:
    return max((i for i, a in enumerate(molecule.atoms) if a.el == element), key=lambda i: len(neighbours(molecule, i)))


def angle(u: np.ndarray, v: np.ndarray) -> float:
    return math.degrees(math.acos(max(-1.0, min(1.0, float(u @ v) / float(np.linalg.norm(u) * np.linalg.norm(v))))))


def angles(molecule: Molecule, element: str) -> list[float]:
    i = centre_of(molecule, element)
    p = places(molecule)
    return sorted(angle(p[a] - p[i], p[b] - p[i]) for a, b in itertools.combinations(neighbours(molecule, i), 2))


def job() -> JobContext:
    return JobContext("test", emit=lambda *_: None)


OCTAHEDRON = [90.0] * 12 + [180.0] * 3
SQUARE = [90.0] * 4 + [180.0] * 2
BIPYRAMID = [90.0] * 6 + [120.0] * 3 + [180.0]
TETRAHEDRON = [109.5] * 6


# ---------------------------------------------------------------------------
# Around one atom
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("smiles", "element", "expected", "tolerance"), [
    ("FS(F)(F)(F)(F)F", "S", OCTAHEDRON, 2),
    ("F[P-](F)(F)(F)(F)F", "P", OCTAHEDRON, 2),
    ("F[U](F)(F)(F)(F)F", "U", OCTAHEDRON, 2),
    ("FP(F)(F)(F)F", "P", BIPYRAMID, 2),
    ("ClP(Cl)(Cl)(Cl)Cl", "P", BIPYRAMID, 2),
    ("O=C=[Fe](=C=O)(=C=O)(=C=O)=C=O", "Fe", BIPYRAMID, 3),
    ("FI(F)(F)(F)F", "I", [90.0] * 8 + [180.0] * 2, 3),
    ("F[Xe](F)(F)F", "Xe", SQUARE, 2),
    ("F[Xe]F", "Xe", [180.0], 2),
    ("I[I-]I", "I", [180.0], 2),
    ("FS(F)(F)F", "S", [90.0] * 4 + [120.0, 180.0], 3),
    ("Cl[Te](Cl)(Cl)Cl", "Te", [90.0] * 4 + [120.0, 180.0], 3),
    ("ClI(Cl)c1ccccc1", "I", [90.0, 90.0, 180.0], 3),
    ("[O-]I(=O)=O", "I", [109.5] * 3, 12),
    ("O=[Xe](=O)=O", "Xe", [109.5] * 3, 12),
    ("O=[Cl+]=O", "Cl", [120.0], 4),
    ("[O][Cl]=O", "Cl", [117.6], 9),
    ("Cl[Sn]Cl", "Sn", [120.0], 25),
    ("Cl[Pt-2](Cl)(Cl)Cl", "Pt", SQUARE, 2),
    ("N#C[Ni-2](C#N)(C#N)C#N", "Ni", SQUARE, 3),
    ("[NH3+][Cu-2]([NH3+])([NH3+])[NH3+]", "Cu", SQUARE, 3),
    ("Cl[Ni-2](Cl)(Cl)Cl", "Ni", TETRAHEDRON, 3),
    ("Cl[Zn-2](Cl)(Cl)Cl", "Zn", TETRAHEDRON, 3),
    ("Cl[Ti](Cl)(Cl)Cl", "Ti", TETRAHEDRON, 3),
    ("O=[Mn](=O)(=O)[O-]", "Mn", TETRAHEDRON, 3),
    ("O=[Os](=O)(=O)=O", "Os", TETRAHEDRON, 3),
    ("Cl[Au-]Cl", "Au", [180.0], 3),
    ("C[Hg]C", "Hg", [180.0], 4),
    ("[OH2+][Ni-4]([OH2+])([OH2+])([OH2+])([OH2+])[OH2+]", "Ni", OCTAHEDRON, 5),
    ("Cl[Pt-2](Cl)(Cl)(Cl)(Cl)Cl", "Pt", OCTAHEDRON, 3),
    # Three neighbours and no electrons left: in one plane, where MMFF94 makes a pyramid.
    ("O=S(=O)=O", "S", [120.0] * 3, 3),
    ("O=P(=O)[O-]", "P", [120.0] * 3, 3),
    ("O=P(=O)Cl", "P", [120.0] * 3, 8),
    ("C[Si+](C)C", "Si", [120.0] * 3, 4),
    ("C=[Si](C)C", "Si", [120.0] * 3, 8),
    # And under a lone pair a pyramid, where MMFF94 puts them in a plane.
    ("[CH3-]", "C", [109.5] * 3, 8),
    ("F[C-](F)F", "C", [109.5] * 3, 12),
])
def test_angles_around_an_atom(smiles: str, element: str, expected: list[float], tolerance: float) -> None:
    molecule = read(smiles)
    found = angles(molecule, element)
    assert len(found) == len(expected)
    assert max(abs(a - b) for a, b in zip(found, expected, strict=True)) <= tolerance, [round(a) for a in found]
    assert not [i.code for i in validate.geometry_issues(molecule)]


@pytest.mark.parametrize(("smiles", "low", "high"), [
    ("C[CH2]", 105, 125), ("CN1C=CN(C)[C]1", 95, 125), ("C[C]=O", 115, 140), ("C=[CH]", 115, 145), ("CO[O]", 95, 120), ("[CH2]", 100, 140),
    ("CC#N", 175, 180), ("O=C=O", 178, 180), ("C=C=C", 178, 180), ("O=S=O", 112, 122), ("CN=S=NC", 95, 125), ("O=S=Nc1ccccc1", 95, 125),
])
def test_which_middle_atoms_are_bent(smiles: str, low: float, high: float) -> None:
    """Carbenes, vinyl and acyl radicals were drawn straight, sulfur diimides had no structure at all; CO₂ and nitriles are straight."""
    molecule = read(smiles)
    middle = {"CN1C=CN(C)[C]1": "C", "O=S=O": "S", "CN=S=NC": "S", "O=S=Nc1ccccc1": "S", "CO[O]": "O"}.get(smiles, "C")
    p = places(molecule)
    two = [i for i, a in enumerate(molecule.atoms) if a.el == middle and len(neighbours(molecule, i)) == (3 if smiles == "C[CH2]" else 2)]
    found = [angle(p[n[0]] - p[i], p[n[1]] - p[i]) for i in two for n in [neighbours(molecule, i)]]
    assert found and all(low <= a <= high for a in found), found


def test_most_electronegative_neighbours_take_the_poles() -> None:
    molecule = read("CP(F)(F)(F)F")
    p, i = places(molecule), centre_of(molecule, "P")
    poles = next((a, b) for a, b in itertools.combinations(neighbours(molecule, i), 2) if angle(p[a] - p[i], p[b] - p[i]) > 170)
    assert {molecule.atoms[a].el for a in poles} == {"F"}
    oxide = read("O=S(F)(F)(F)F")
    p, i = places(oxide), centre_of(oxide, "S")
    poles = next((a, b) for a, b in itertools.combinations(neighbours(oxide, i), 2) if angle(p[a] - p[i], p[b] - p[i]) > 170)
    assert {oxide.atoms[a].el for a in poles} == {"F"}


# ---------------------------------------------------------------------------
# Complexes with chelate rings, and ligands held side on
# ---------------------------------------------------------------------------

BIPYRIDINES = "c1cc[n+]2c(c1)-c1cccc[n+]1[Ru-4]213([n+]2ccccc2-c2cccc[n+]21)[n+]1ccccc1-c1cccc[n+]13"
SALEN = "C1=[N+]2CC[N+]3=Cc4ccccc4[O][Ni-2]23[O]c2ccccc21"
PORPHINE = "C1=CC2=CC3=CC=C4N3[Zn-2]35[N+]2=C1C=C1C=CC(=[N+]13)C=C1C=CC(=C4)N15"
CROWN = "C1C[O+]2CC[O+]3CC[O+]4CC[O+]5CC[O+]6CC[O+]1[K-5]26354"
TERPY = "[Cl][Pd-2]12[n+]3ccccc3-c3cccc([n+]31)-c1cccc[n+]12"


@pytest.mark.parametrize(("smiles", "element", "lengths"), [
    (BIPYRIDINES, "Ru", (1.95, 2.20)), (SALEN, "Ni", (1.78, 2.02)), (PORPHINE, "Zn", (1.95, 2.12)), (CROWN, "K", (2.6, 3.0)), (TERPY, "Pd", (1.9, 2.4)),
    ("C1C[NH2+][Co-3]23([NH2+]1)([NH2+]CC[NH2+]2)[NH2+]CC[NH2+]3", "Co", (1.9, 2.1)),
    ("O=C1C[N+]23CC[N+]45CC(=O)[O][Fe-3]24([O]1)([O]C(=O)C3)[O]C(=O)C5", "Fe", (1.85, 2.3)),
    ("[Cl][Pd-2]([Cl])([P+](c1ccccc1)(c1ccccc1)c1ccccc1)[P+](c1ccccc1)(c1ccccc1)c1ccccc1", "Pd", (2.2, 2.4)),
])
def test_chelates_and_bulky_ligands(smiles: str, element: str, lengths: tuple[float, float]) -> None:
    """Every donor at its distance, none on another, and no two atoms of the ligands in each other."""
    molecule = read(smiles)
    p, i = places(molecule), centre_of(molecule, element)
    near = neighbours(molecule, i)
    assert all(lengths[0] <= np.linalg.norm(p[a] - p[i]) <= lengths[1] for a in near), [round(float(np.linalg.norm(p[a] - p[i])), 2) for a in near]
    assert angles(molecule, element)[0] > 55
    assert not [i.code for i in validate.geometry_issues(molecule)]


def test_planar_macrocycles_and_opposite_donors() -> None:
    for smiles, element in ((PORPHINE, "Zn"), (SALEN, "Ni"), (TERPY, "Pd")):
        found = angles(read(smiles), element)
        assert found[-2] > 155, (element, [round(a) for a in found])  # four in a plane: two pairs opposite each other
        assert sum(found) == pytest.approx(720, abs=12)
    crown = angles(read(CROWN), "K")
    assert sum(a < 75 for a in crown) == 6 and sum(a > 150 for a in crown) == 3


def groups(molecule: Molecule, i: int) -> list[list[int]]:
    """The neighbours of atom ``i``, those bonded to each other together."""
    left, out = neighbours(molecule, i), []
    while left:
        group = [left.pop(0)]
        for a in group:
            for b in [b for b in neighbours(molecule, a) if b in left]:
                left.remove(b)
                group.append(b)
        out.append(group)
    return out


FERROCENE = "[CH]12[CH]3[CH]4[CH]5[CH]1[Fe]23451678[CH]2[CH]1[CH]6[CH]7[CH]28"
TITANOCENE = "[Cl][Ti]12345678([Cl])([CH]9[CH]1[CH]2[CH]3[CH]94)[CH]1[CH]5[CH]6[CH]7[CH]18"
STOOL = "O=[C]=[Mn]1234(=[C]=O)(=[C]=O)[CH]5[CH]1[CH]2[CH]3[CH]54"
ARENE = "O=[C]=[Cr]12345(=[C]=O)(=[C]=O)[CH]6[CH]1[CH]2[CH]3[CH]4[CH]65"
ZEISE = "[Cl][Pt-]1([Cl])([Cl])[CH2][CH2]1"


@pytest.mark.parametrize(("smiles", "element", "sizes", "expected"), [
    (FERROCENE, "Fe", [5, 5], [180]), (TITANOCENE, "Ti", [1, 1, 5, 5], [94, 107, 107, 107, 107, 131]), (STOOL, "Mn", [1, 1, 1, 5], [90, 90, 90, 125, 125, 125]),
    (ARENE, "Cr", [1, 1, 1, 6], [90, 90, 90, 125, 125, 125]), (ZEISE, "Pt", [1, 1, 1, 2], SQUARE),
    ("[CH2]1[CH2][Ni]123([CH2][CH2]2)[CH2][CH2]3", "Ni", [2, 2, 2], [120, 120, 120]),
])
def test_ligands_held_side_on(smiles: str, element: str, sizes: list[int], expected: list[float]) -> None:
    """All atoms of a ring or a double bond as far from the metal, their middle at a corner of the shape, the ring flat."""
    molecule = read(smiles)
    p, i = places(molecule), centre_of(molecule, element)
    found = groups(molecule, i)
    assert sorted(map(len, found)) == sizes
    for group in found:
        if len(group) > 1:
            away = [float(np.linalg.norm(p[a] - p[i])) for a in group]
            assert max(away) - min(away) < 0.06 and 1.95 < min(away) < 2.55, away
        if len(group) > 3:
            flat = p[group] - p[group].mean(axis=0)
            assert np.linalg.svd(flat, compute_uv=False)[2] < 0.1
            assert len({round(float(np.linalg.norm(p[a] - p[b])), 1) for a, b in itertools.combinations(group, 2)}) <= 3
    middles = [p[group].mean(axis=0) - p[i] for group in found]
    between = sorted(angle(u, v) for u, v in itertools.combinations(middles, 2))
    assert max(abs(a - b) for a, b in zip(between, expected, strict=True)) < 12, [round(a) for a in between]
    assert not [i.code for i in validate.geometry_issues(molecule)]


def test_ethene_lies_across_the_plane_of_a_square() -> None:
    molecule = read(ZEISE)
    p, i = places(molecule), centre_of(molecule, "Pt")
    carbons = [a for a in neighbours(molecule, i) if molecule.atoms[a].el == "C"]
    chlorides = [a for a in neighbours(molecule, i) if molecule.atoms[a].el == "Cl"]
    normal = np.cross(p[chlorides[0]] - p[i], p[chlorides[1]] - p[i])
    if np.linalg.norm(normal) < 1:
        normal = np.cross(p[chlorides[0]] - p[i], p[chlorides[2]] - p[i])
    assert min(angle(p[carbons[0]] - p[carbons[1]], normal), 180 - angle(p[carbons[0]] - p[carbons[1]], normal)) < 15


# ---------------------------------------------------------------------------
# Lengths of metals' bonds
# ---------------------------------------------------------------------------

#: Measured (gas electron diffraction, or the middle of crystals' range), Å.
MEASURED = [
    ("Cl[Ti](Cl)(Cl)Cl", "Ti", "Cl", 2.170), ("F[W](F)(F)(F)(F)F", "W", "F", 1.832), ("F[U](F)(F)(F)(F)F", "U", "F", 1.996), ("Cl[Al](Cl)Cl", "Al", "Cl", 2.063),
    ("F[Al](F)F", "Al", "F", 1.630), ("Cl[Sn](Cl)(Cl)Cl", "Sn", "Cl", 2.280), ("Cl[Zn]Cl", "Zn", "Cl", 2.072), ("Cl[Hg]Cl", "Hg", "Cl", 2.252), ("Cl[Mg]Cl", "Mg", "Cl", 2.179),
    ("[Na]Cl", "Na", "Cl", 2.361), ("[Li]F", "Li", "F", 1.564), ("Cl[Fe](Cl)Cl", "Fe", "Cl", 2.136), ("C[Hg]C", "Hg", "C", 2.083), ("C[Al](C)C", "Al", "C", 1.957),
    ("C[Sn](C)(C)C", "Sn", "C", 2.144), ("C[Li]", "Li", "C", 1.959), ("Cl[Pt-2](Cl)(Cl)Cl", "Pt", "Cl", 2.316), ("Cl[Pd-2](Cl)(Cl)Cl", "Pd", "Cl", 2.31),
    ("Cl[Ni-2](Cl)(Cl)Cl", "Ni", "Cl", 2.27), ("Cl[Zn-2](Cl)(Cl)Cl", "Zn", "Cl", 2.28), ("F[Al-3](F)(F)(F)(F)F", "Al", "F", 1.80),
    ("[OH2+][Ni-4]([OH2+])([OH2+])([OH2+])([OH2+])[OH2+]", "Ni", "O", 2.05), ("[OH2+][Mg-4]([OH2+])([OH2+])([OH2+])([OH2+])[OH2+]", "Mg", "O", 2.07),
    ("[OH2+][Al-3]([OH2+])([OH2+])([OH2+])([OH2+])[OH2+]", "Al", "O", 1.88), ("[NH3+][Co-3]([NH3+])([NH3+])([NH3+])([NH3+])[NH3+]", "Co", "N", 1.96),
    ("[NH3+][Pt-2]([NH3+])(Cl)Cl", "Pt", "N", 2.04), ("[NH3+][Ag-][NH3+]", "Ag", "N", 2.12), ("[Cl][Au-][P+](C)(C)C", "Au", "P", 2.23),
    ("O=C=[Ni](=C=O)(=C=O)=C=O", "Ni", "C", 1.838), ("O=C=[Cr](=C=O)(=C=O)(=C=O)(=C=O)=C=O", "Cr", "C", 1.915), ("O=C=[W](=C=O)(=C=O)(=C=O)(=C=O)=C=O", "W", "C", 2.058),
    ("O=[Mn](=O)(=O)[O-]", "Mn", "O", 1.629), ("O=[Os](=O)(=O)=O", "Os", "O", 1.711), (FERROCENE, "Fe", "C", 2.064), (TITANOCENE, "Ti", "Cl", 2.364),
]


def test_metal_bond_lengths_are_near_the_measured_ones() -> None:
    """They were 0.13 Å off on average: the sum of two radii, whatever the metal's charge and number of ligands."""
    off = {}
    for smiles, metal, ligand, measured in MEASURED:
        molecule = read(smiles)
        p, i = places(molecule), centre_of(molecule, metal)
        found = [float(np.linalg.norm(p[a] - p[i])) for a in neighbours(molecule, i) if molecule.atoms[a].el == ligand]
        off[f"{metal}-{ligand} {measured}"] = float(np.mean(found)) - measured
        assert max(found) - min(found) < 0.05, smiles
    assert {name: round(d, 2) for name, d in off.items() if abs(d) > 0.17} == {}
    assert np.mean(np.abs(list(off.values()))) < 0.06


# ---------------------------------------------------------------------------
# Which ligand is where: stated, or shown by a drawing
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("smiles", "chlorides"), [
    ("Cl[Pt@SP1-2](Cl)([NH3+])[NH3+]", 90), ("Cl[Pt@SP2-2](Cl)([NH3+])[NH3+]", 180), ("Cl[Co@OH1-3](Cl)([NH3+])([NH3+])([NH3+])[NH3+]", 90),
])
def test_a_stated_arrangement_is_built(smiles: str, chlorides: float) -> None:
    molecule = read(smiles)
    p, i = places(molecule), next(k for k, a in enumerate(molecule.atoms) if a.el in ("Pt", "Co"))
    a, b = [k for k, atom in enumerate(molecule.atoms) if atom.el == "Cl"]
    assert angle(p[a] - p[i], p[b] - p[i]) == pytest.approx(chlorides, abs=6)
    assert read(molecule.meta.smiles).meta.smiles == molecule.meta.smiles == convert.annotate(molecule).meta.smiles


End = tuple[str, float, int]  # element, direction in the drawing (°), wedge (1: towards the reader, 6: away)


def drawing(centre: str, ends: list[End], charges: dict[int, int] | None = None, extra: list[tuple[str, float, float]] | None = None,
            bonds: list[tuple[int, int]] | None = None, v3000: bool = False) -> str:
    rows = [(centre, 0.0, 0.0), *((el, 1.5 * math.cos(math.radians(a)), 1.5 * math.sin(math.radians(a))) for el, a, _ in ends), *(extra or [])]
    links = [(1, k, wedge) for k, (_, _, wedge) in enumerate(ends, 2)] + [(a, b, 0) for a, b in bonds or []]
    signs = charges or {}
    if v3000:
        atoms = [f"M  V30 {k} {el} {x:.4f} {y:.4f} 0 0" + (f" CHG={signs[k - 1]}" if k - 1 in signs else "") for k, (el, x, y) in enumerate(rows, 1)]
        lines = [f"M  V30 {k} 1 {a} {b}" + ({1: " CFG=1", 6: " CFG=3"}.get(w, "")) for k, (a, b, w) in enumerate(links, 1)]
        return "\n".join(["x", "     TEST            2D", "", "  0  0  0     0  0            999 V3000", "M  V30 BEGIN CTAB", f"M  V30 COUNTS {len(rows)} {len(links)} 0 0 0",
                          "M  V30 BEGIN ATOM", *atoms, "M  V30 END ATOM", "M  V30 BEGIN BOND", *lines, "M  V30 END BOND", "M  V30 END CTAB", "M  END", ""])
    return ("x\n     TEST            2D\n\n" + f"{len(rows):3d}{len(links):3d}  0  0  0  0  0  0  0  0999 V2000\n"
            + "".join(f"{x:10.4f}{y:10.4f}{0:10.4f} {el:<3} 0  0  0  0  0  0  0  0  0  0  0  0\n" for el, x, y in rows)
            + "".join(f"{a:3d}{b:3d}  1{w:3d}\n" for a, b, w in links) + "".join(f"M  CHG  1{i + 1:4d}{q:4d}\n" for i, q in signs.items()) + "M  END\n")


def octahedron(elements: str, wedges: bool = True, mirror: bool = False) -> list[End]:
    """Six ligands as chemists draw them: one up, one down, two in front and two behind."""
    where = [(90, 0), (-90, 0), (210, 1), (330, 1), (150, 6), (30, 6)]
    return [(el, a, 0 if not wedges else {1: 6, 6: 1, 0: 0}[w] if mirror else w) for el, (a, w) in zip(elements.split(), where, strict=True)]


AMMINES = {0: -2, 2: 1, 4: 1}
DRAWINGS: list[tuple[str, str, list[tuple[int, int]]]] = [
    ("cisplatin", drawing("Pt", [("Cl", 0, 0), ("N", 180, 0), ("Cl", 90, 0), ("N", 270, 0)], AMMINES), [(1, 2), (3, 4)]),
    ("transplatin", drawing("Pt", [("Cl", 0, 0), ("N", 90, 0), ("Cl", 180, 0), ("N", 270, 0)], AMMINES), [(1, 3), (2, 4)]),
    ("cisplatin in perspective", drawing("Pt", [("Cl", 30, 6), ("N", 210, 1), ("Cl", 330, 1), ("N", 150, 6)], AMMINES), [(1, 2), (3, 4)]),
    ("cisplatin, V3000", drawing("Pt", [("Cl", 30, 6), ("N", 210, 1), ("Cl", 330, 1), ("N", 150, 6)], AMMINES, v3000=True), [(1, 2), (3, 4)]),
    ("PtCl2(en)", drawing("Pt", [("Cl", 45, 0), ("Cl", 135, 0), ("N", 225, 0), ("N", 315, 0)], {0: -2, 3: 1, 4: 1}, [("C", -0.7, -2.4), ("C", 0.7, -2.4)],
                          [(4, 6), (6, 7), (7, 5)]), [(1, 3), (2, 4)]),
    ("mer, no wedges", drawing("Co", octahedron("Cl Cl Cl N N N", wedges=False), {0: -3, 4: 1, 5: 1, 6: 1}), [(1, 2), (3, 6), (4, 5)]),
    ("fac", drawing("Co", octahedron("Cl N Cl Cl N N"), {0: -3, 2: 1, 5: 1, 6: 1}), [(1, 2), (3, 6), (4, 5)]),
    ("trans-CoCl2(NH3)4", drawing("Co", octahedron("Cl Cl N N N N"), {0: -3, 3: 1, 4: 1, 5: 1, 6: 1}), [(1, 2), (3, 6), (4, 5)]),
    ("cis-SF4Cl2", drawing("S", octahedron("F Cl Cl F F F")), [(1, 2), (3, 6), (4, 5)]),
    ("trans-SF4Cl2", drawing("S", octahedron("Cl Cl F F F F")), [(1, 2), (3, 6), (4, 5)]),
    ("XeF2Cl2", drawing("Xe", [("F", 0, 0), ("F", 90, 0), ("Cl", 180, 0), ("Cl", 270, 0)]), [(1, 3), (2, 4)]),
    ("Fe(CO)4-like, axial P", drawing("Fe", [("P", 90, 0), ("Cl", 270, 0), ("Cl", 180, 0), ("Cl", 330, 1), ("Cl", 30, 6)], {0: -1, 1: 1}), [(1, 2)]),
]


@pytest.mark.parametrize(("name", "text", "opposite"), DRAWINGS, ids=[name for name, _, _ in DRAWINGS])
def test_a_flat_drawing_says_which_ligands_are_opposite(name: str, text: str, opposite: list[tuple[int, int]]) -> None:
    molecule = convert.parse("mol", text)[0]
    p = places(molecule)
    found = [(a, b) for a, b in itertools.combinations(neighbours(molecule, 0), 2) if angle(p[a] - p[0], p[b] - p[0]) > 150]
    assert found == opposite
    assert np.ptp(p[:, 2]) > 0.3 or len(neighbours(molecule, 0)) == 4


@pytest.mark.parametrize("v3000", [False, True])
def test_wedges_give_the_handedness(v3000: bool) -> None:
    charges = {0: -2, 5: 1, 6: 1}
    one, other = (convert.parse("mol", drawing("Co", octahedron("F Cl Br I N P", mirror=mirror), charges, v3000=v3000))[0] for mirror in (False, True))
    hands = []
    for molecule in (one, other):
        p = places(molecule)
        hands.append(float(np.linalg.det([p[1] - p[0], p[3] - p[0], p[4] - p[0]])))
    # Up, then front left, then front right: seen from the front a right-handed triple.
    assert hands[0] > 1 and hands[1] < -1
    assert convert.annotate(one).meta.smiles != convert.annotate(other).meta.smiles


def test_what_a_drawing_does_not_say() -> None:
    """A sulfate drawn with right angles is a tetrahedron, PF₃Cl₂ has its fluorines at the poles wherever they are drawn."""
    sulfate = convert.parse("mol", drawing("S", [("O", 0, 0), ("O", 90, 0), ("C", 180, 0), ("C", 270, 0)], {0: 2, 1: -1, 2: -1}))[0]
    assert "@" not in sulfate.meta.smiles
    assert max(angles(sulfate, "S")) < 130
    zincate = convert.parse("mol", drawing("Zn", [("Cl", a, 0) for a in (0, 90, 180, 270)], {0: -2}))[0]
    assert max(angles(zincate, "Zn")) < 113
    phosphorane = convert.parse("mol", drawing("P", [("Cl", 90, 0), ("Cl", 270, 0), ("F", 180, 0), ("F", 330, 1), ("F", 30, 6)]))[0]
    p = places(phosphorane)
    poles = [(a, b) for a, b in itertools.combinations(range(1, 6), 2) if angle(p[a] - p[0], p[b] - p[0]) > 170]
    assert [{phosphorane.atoms[a].el for a in pair} for pair in poles] == [{"F"}]


# ---------------------------------------------------------------------------
# Sketches: flat coordinates of molecules that are not flat
# ---------------------------------------------------------------------------


def flat(centre: str, ligand: str, n: int, *, charge: int = 0, length: float = 1.5, order: str = "single") -> Molecule:
    """What the 2D canvas holds after drawing: every atom at z = 0."""
    atoms = [Atom(i=0, el=centre, x=0, y=0, z=0, charge=charge)]
    atoms += [Atom(i=k + 1, el=ligand, x=length * math.cos(2 * math.pi * k / n + 0.2), y=length * math.sin(2 * math.pi * k / n + 0.2), z=0) for k in range(n)]
    return convert.annotate(Molecule(id="sketch", atoms=atoms, bonds=[Bond(a=0, b=k + 1, order=order) for k in range(n)]))  # type: ignore[arg-type]


SKETCHES = [("C", "F", 4, 0, TETRAHEDRON, 1.36), ("P", "Cl", 4, 1, TETRAHEDRON, 1.95), ("Ti", "Cl", 4, 0, TETRAHEDRON, 2.17), ("S", "F", 6, 0, OCTAHEDRON, 1.56), ("P", "F", 5, 0, BIPYRAMID, 1.55)]


@pytest.mark.parametrize(("centre", "ligand", "n", "charge", "expected", "length"), SKETCHES)
def test_a_flat_sketch_gets_its_shape(centre: str, ligand: str, n: int, charge: int, expected: list[float], length: float) -> None:
    """In live physics, in Repair, and before a calculation: no force leads out of a plane, and Repair called some "already optimal"."""
    sketch = flat(centre, ligand, n, charge=charge)
    assert shapes.is_drawing(convert.to_rdkit(sketch))
    relaxed = geometry.quick_relax(sketch, job())
    prepared = convert.from_rdkit(convert.with_hydrogens(convert.to_rdkit(sketch)))
    repaired = geometry.repair(sketch, refine="fast", force_field="auto", ctx=job())
    for molecule in (relaxed, prepared, repaired["molecule"]):
        found = angles(molecule, centre)
        assert max(abs(a - b) for a, b in zip(found, expected, strict=True)) < 6, [round(a) for a in found]
        p = places(molecule)
        assert np.mean([np.linalg.norm(p[a] - p[0]) for a in neighbours(molecule, 0)]) == pytest.approx(length, abs=0.2)  # UFF's are long
    assert repaired["status"] == "repaired"


def test_a_relaxed_sketch_stays_where_it_was_drawn() -> None:
    sketch = flat("S", "F", 6)
    moved = sketch.model_copy(update={"atoms": [a.model_copy(update={"x": a.x + 20, "y": a.y - 7}) for a in sketch.atoms]})
    middle = places(geometry.quick_relax(moved, job())).mean(axis=0)
    assert np.linalg.norm(middle - (20, -7, 0)) < 0.5


def test_a_square_complex_and_flat_molecules_are_no_sketches() -> None:
    for molecule in (flat("Pt", "Cl", 4, charge=-2, length=2.3), flat("Xe", "F", 4, length=1.95), flat("B", "F", 3, length=1.3), flat("Fe", "Cl", 3, length=2.1)):
        rd = convert.to_rdkit(molecule)
        assert not shapes.is_drawing(rd) and not shapes.misshapen(rd)
    for smiles in ("c1ccccc1", "NC(N)=O", "C=C", "O=C=O", "O"):
        assert not shapes.is_drawing(convert.to_rdkit(read(smiles)))
    assert shapes.is_drawing(convert.to_rdkit(convert.parse("smiles", "C1CCCCC1", embed3d=False)[0]))


def test_hydrogens_are_added_where_no_force_field_can_place_them() -> None:
    """"Add hydrogens" on a sketch of cisplatin did nothing."""
    sketch = convert.parse("smiles", "[NH3+][Pt-2]([NH3+])(Cl)Cl", embed3d=False)[0]
    done = geometry.quick_relax(sketch, job(), add_hydrogens=True)
    assert sum(a.el == "H" for a in done.atoms) == 6
    assert not [i.code for i in validate.geometry_issues(done)]


def test_no_library_molecule_passes_for_a_sketch() -> None:
    library = json.loads((ROOT / "data" / "molecules" / "library.json").read_text(encoding="utf-8"))["molecules"]
    marked = []
    for entry in library:
        molecule = Molecule.model_validate(entry["molecule"])
        rd = convert.to_rdkit(molecule)
        if shapes.is_drawing(rd) or shapes.misshapen(rd):
            marked.append(molecule.name)
    assert marked == []


#: The uranium hexafluoride of earlier releases' library: two fluorines 30° apart, which Repair called "already optimal".
OLD_UF6 = [(0.079796, -0.000262, 0.276681), (0.959697, -0.866726, -1.430573), (1.807187, -1.389841, 0.200778), (-1.239232, 1.508646, -0.320765),
           (-1.642762, 1.032738, 0.545644), (-1.45974, -1.64302, 0.696294), (1.495056, 1.358464, 0.031942)]


def test_a_structure_with_ligands_on_each_other_is_made_again() -> None:
    old = flat("U", "F", 6)
    heap = old.model_copy(update={"atoms": [a.model_copy(update=dict(zip("xyz", at, strict=True))) for a, at in zip(old.atoms, OLD_UF6, strict=True)]})
    assert "CLASH" in {i.code for i in validate.geometry_issues(heap)}
    result = geometry.repair(heap, refine="fast", force_field="auto", ctx=job())
    for molecule in (result["molecule"], geometry.quick_relax(heap, job())):
        assert max(abs(a - b) for a, b in zip(angles(molecule, "U"), OCTAHEDRON, strict=True)) < 3
    assert result["status"] == "repaired"


@pytest.mark.parametrize(("smiles", "planar", "pyramid", "open_"), [
    ("O=S(=O)=O", True, False, False), ("O=P(=O)[O-]", True, False, False), ("C[Si+](C)C", True, False, False), ("CS(C)=O", False, False, False), ("CP(C)C", False, True, False),
    ("N", False, True, False), ("NC=O", False, False, False), ("NB", False, False, False), ("[CH3-]", False, True, True), ("[CH3+]", False, False, False), ("[CH3]", False, False, False),
    ("C=[CH]", False, False, True), ("CN1C=CN(C)[C]1", False, False, True), ("CC#N", False, False, False),
])
def test_what_kind_of_centre_an_atom_is(smiles: str, planar: bool, pyramid: bool, open_: bool) -> None:
    rd = Chem.AddHs(Chem.MolFromSmiles(smiles))
    found = tuple(any(rule(a) for a in rd.GetAtoms() if a.GetSymbol() != "H" and (a.GetDegree() == 3 or rule is shapes.open_carbon))
                  for rule in (shapes.trigonal, shapes.pyramid, shapes.open_carbon))
    assert found[0] == planar and found[2] == open_
    if smiles in ("CP(C)C", "N", "NC=O", "NB", "[CH3-]", "[CH3+]", "[CH3]"):
        assert found[1] == pyramid
