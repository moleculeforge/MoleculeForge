"""The shape around an atom, where the 3D generator and the force fields do not know it.

RDKit's distance geometry has no angles for more than four neighbours, nor for the lone pairs of a heavy atom: SF₆ came
out with fluorines 1 Å apart, XeF₄ as a tetrahedron, cisplatin as something in between. The rules here are those of the
3D builder (ui/src/lib/build3d.ts), with the metals' added:

* Main-group atoms follow VSEPR. Neighbours and lone pairs share the corners of a polyhedron, the lone pairs taking
  the equator of a trigonal bipyramid (SF₄ a see-saw, ClF₃ a T, XeF₂ straight) and opposite corners of an octahedron
  (IF₅ a square pyramid, XeF₄ flat); the most electronegative neighbours take a bipyramid's poles.
* A halogen with more than one neighbour (a chloride between two metals, an iodonium, an iodate) is bent like water.
* Metals go by their number of neighbours: straight with two, flat with three, then tetrahedron, trigonal bipyramid,
  octahedron, pentagonal bipyramid and square antiprism. A d⁸ metal with four is flat (cisplatin), as is copper(II);
  with five, a multiple bond tops a square pyramid (VO(acac)₂).
* A ring of four, five or six donors has its metal in the middle (a porphyrin, 18-crown-6). Donors that share a small
  chelate ring are neighbours; donors of one ligand that do not are opposite each other, as in terpyridine.
* A ligand held side on (ferrocene's rings, the ethene of Zeise's salt) has all its atoms as far from the metal and their
  middle at a corner of the shape; an allyl or a diene takes two corners, and under a ring the other ligands are the legs
  of a stool.
* A flat drawing shows which ligands are opposite each other (cisplatin or transplatin), and its wedges which are in front.
"""

from __future__ import annotations

import functools
import itertools
import math
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass, replace
from typing import NamedTuple

import numpy as np
from rdkit import Chem, DistanceGeometry
from rdkit.Chem import rdDistGeom
from rdkit.Geometry import Point3D

from ..data import elements
from . import diatomics, large, reference
from .lewis import HALOGENS
from .xyz import METALS

#: Electrons a main-group atom brings to its bonds and lone pairs (the zinc group's d electrons count for neither).
MAIN_GROUP = {
    **dict.fromkeys((1, 3, 11, 19, 37, 55, 87), 1),
    **dict.fromkeys((4, 12, 20, 38, 56, 88, 30, 48, 80), 2),
    **dict.fromkeys((5, 13, 31, 49, 81), 3),
    **dict.fromkeys((6, 14, 32, 50, 82), 4),
    **dict.fromkeys((7, 15, 33, 51, 83), 5),
    **dict.fromkeys((8, 16, 34, 52, 84), 6),
    **dict.fromkeys((9, 17, 35, 53, 85), 7),
    **dict.fromkeys((2, 10, 18, 36, 54, 86), 8),
}
#: The first element of each transition series and its group.
SERIES = {21: 3, 39: 3, 72: 4}
NOBLE_GASES = {36, 54, 86}

_T = 1 / math.sqrt(3)


def _ring(n: int, z: float = 0.0, turn: float = 0.0) -> list[tuple[float, float, float]]:
    r = math.sqrt(1 - z * z)
    return [(r * math.cos(2 * math.pi * (k + turn) / n), r * math.sin(2 * math.pi * (k + turn) / n), z) for k in range(n)]


LINE = np.array([(0.0, 0.0, 1.0), (0.0, 0.0, -1.0)])
TRIANGLE = np.array(_ring(3))
TETRAHEDRON = np.array([(_T, _T, _T), (_T, -_T, -_T), (-_T, _T, -_T), (-_T, -_T, _T)])
#: The poles come first, so that the first four corners are a see-saw, the first three a T and the first two a line.
BIPYRAMID = np.array([(0, 0, 1), (0, 0, -1), *_ring(3)], dtype=float)
#: Opposite corners together: the first five are a square pyramid with its tip last.
OCTAHEDRON = np.array([(1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)], dtype=float)
#: In order round the square, as in the first arrangement (SP1) of a SMILES.
SQUARE = OCTAHEDRON[[0, 2, 1, 3]]
PENTAGONAL = np.array([*_ring(5), (0, 0, 1), (0, 0, -1)], dtype=float)
HEXAGONAL = np.array([*_ring(6), (0, 0, 1), (0, 0, -1)], dtype=float)
#: 59.3° between a corner and the axis: the arrangement with the least repulsion.
ANTIPRISM = np.array([*_ring(4, math.cos(math.radians(59.3))), *_ring(4, -math.cos(math.radians(59.3)), 0.5)])
BY_COUNT = {2: LINE, 3: TRIANGLE, 4: TETRAHEDRON, 5: BIPYRAMID, 6: OCTAHEDRON, 7: PENTAGONAL, 8: ANTIPRISM}


def _spread(n: int, degrees: float) -> np.ndarray:
    """``n`` corners round an axis, each at the same angle from the next."""
    out = math.sqrt((1 - math.cos(math.radians(degrees))) / (1 - math.cos(2 * math.pi / n)))
    return np.array([(out * x, out * y, math.sqrt(1 - out * out)) for x, y, _ in _ring(n)])


#: Two or three ligands of a heavy metal under a lone pair, which takes no part in the bonds: SnCl₂ has 99°, PbCl₂ 98°,
#: BiCl₃ and Bi(CH₃)₃ 97°.
UNDER_PAIR = {2: _spread(2, 98.5), 3: _spread(3, 97.0)}
#: The angle (degrees) between two oxo or sulfido ligands that are all a metal holds, by the d electrons it keeps: TiO₂ 112, ZrO₂ 108, VO₂
#: 118, TaO₂ 106, CrO₂ 128, WO₂ 114, MnO₂ 135, ReO₂ 127, FeO₂ and RuO₂ 150; CoO₂, NiO₂ and IrO₂ are straight. Three of them make a
#: pyramid where no d electron is left (CrO₃ 115, MoO₃ and WO₃ 109), and one lies in a plane with two single bonds (TiOCl₂).
DIOXIDES = (110.0, 113.0, 121.0, 131.0, 150.0)
#: The same for cerium(IV) and thorium(IV), which keep no electrons either. Uranium's are straight.
F_DIOXIDES = {58: 132.0, 90: 121.0}
#: One to five legs under a ring, the ring first: those of CpMn(CO)₃ are at right angles, 125° from the ring.
STOOL = [np.array([(0, 0, 1), *_ring(k + 1, math.cos(math.radians(degrees)))]) for k, degrees in enumerate((180, 133, 125.3, 117, 112))]


def _on_arc(degrees: float, x: float, y: float) -> tuple[float, float, float]:
    sine, cosine = math.sin(math.radians(degrees)), math.cos(math.radians(degrees))
    return x * sine, y * sine, cosine if x else -cosine


#: Two rings, then one to three ligands in the jaw they leave open (Cp₂TiCl₂).
JAW = [np.array([_on_arc(65.5, 1, 0), _on_arc(-65.5, 1, 0), *(_on_arc(a, 0, 1) for a in legs)]) for legs in ((0,), (-47, 47), (-65, 0, 65))]

#: Chelate rings up to this size hold their two donors side by side.
CHELATE = 8
#: Those up to this size set the angle themselves (near 65° for an acetate), and these have no room for a wider one.
STRAINED = 4
#: What a chelate ring of so many atoms looks like: the angle (degrees) at an atom of the ligand's chain that is flat, that at
#: any other, and the turn about a bond between two of the others.
IN_RING = {4: (113.0, 101.0, 0.0), 5: (115.0, 109.0, 48.0), 6: (124.0, 112.0, 67.0)}
#: And that at the carbon of a carboxylate between the two oxygens by which it holds a metal.
AT_CARBOXYLATE = 118.0
#: Between the two sulfurs of a dithiocarbamate or a xanthate: 109.8 in nickel's.
AT_DITHIO = 110.0
#: How far off (degrees) the angles beside a ring of four atoms may be, and those at a square with a diene.
NEARLY = 10.0
#: The angle (degrees) between two atoms that join a metal to another one, in a square ([PdCl₂]₂), an octahedron (78.7 in NbCl₅)
#: and a tetrahedron (AlCl₃).
IN_SQUARE, IN_OCTAHEDRON, IN_TETRAHEDRON = 85.0, 82.0, 92.0
#: How much wider those angles are beside sulfur, selenium or tellurium in a ring of five, whose own angle is narrow.
BESIDE_SULFUR = 4.0


class Form(NamedTuple):
    """A form whose arrangements of ligands have labels: its name in SMILES (@SP1), and its corners."""

    name: str
    corners: np.ndarray


FORMS = {
    Chem.ChiralType.CHI_SQUAREPLANAR: Form("SP", SQUARE),
    Chem.ChiralType.CHI_TRIGONALBIPYRAMIDAL: Form("TB", BIPYRAMID),
    Chem.ChiralType.CHI_OCTAHEDRAL: Form("OH", OCTAHEDRON),
}
#: In which RDKit keeps the number of an atom's arrangement, by the order of its bonds. A ligand that is missing from the form
#: (that of a square pyramid, a see-saw or a T) comes after them.
NUMBER = "_chiralPermutation"


#: A ligand's atoms at the metal: one, or those of a double bond, chain or ring held side on, in their order along it.
Site = tuple[int, ...]


@dataclass(frozen=True)
class Shape:
    """An atom, its neighbours and the direction of each in the ideal shape."""

    atom: int
    neighbours: tuple[int, ...]
    directions: np.ndarray
    #: How far each is (Å).
    lengths: tuple[float, ...]
    #: The angle the shape sets for a pair of neighbours (by place).
    held: dict[tuple[int, int], float]
    #: Those in and beside a ring of four atoms, or that hang on how a ligand held side on in two places turns, and by how much
    #: (degrees) they may differ from it.
    loose: dict[tuple[int, int], float]
    slack: dict[tuple[int, int], float]
    #: The widest angle that the ligand itself leaves two neighbours in a chelate ring of four to six atoms.
    bites: dict[tuple[int, int], float]
    #: The ligands held side on.
    side_on: tuple[Site, ...] = ()
    #: A label (``@OH3``) or a drawing's wedges say which of two mirror images it is.
    handed: bool = False

    def rings(self) -> list[list[int]]:
        """The places of each ring held side on, which may turn about its axis."""
        return [[self.neighbours.index(a) for a in site] for site in self.side_on if is_ring(site)]

    def moved(self, order: np.ndarray) -> Shape:
        """The shape with each neighbour at the corner of the one at place ``order[k]``."""
        angle = _angles(self.directions[order])
        held, loose = ({p: min(float(angle[p]), self.bites.get(p, 180.0)) for p in angles} for angles in (self.held, self.loose))
        return replace(self, directions=self.directions[order], held=held, loose=loose)

    def give(self) -> dict[int, float]:
        """How far (degrees) each neighbour in a chelate ring that is narrower than the shape is drawn aside, by place."""
        angle, out = _angles(self.directions), dict[int, float]()
        for p, bite in self.bites.items():
            for k in p:
                out[k] = max(out.get(k, 0.0), float(angle[p]) - bite)
        return out


def _between_two(mol: Chem.Mol, chain: Sequence[int]) -> float:
    """The angle (degrees) that a ligand has between the two donors of a ring of four, from donor to donor."""
    one, middle, other = (mol.GetAtomWithIdx(i) for i in chain)
    if middle.GetAtomicNum() not in (5, 6, 7) or middle.GetDegree() > 3:
        return IN_RING[STRAINED][1]
    if {one.GetAtomicNum(), other.GetAtomicNum()} <= {16, 34}:
        return AT_DITHIO
    oxygens = sum(n.GetAtomicNum() == 8 for n in middle.GetNeighbors())
    return AT_CARBOXYLATE if middle.GetAtomicNum() == 6 and one.GetAtomicNum() == other.GetAtomicNum() == 8 and oxygens == 2 else IN_RING[STRAINED][0]


def _donors_apart(mol: Chem.Mol, chain: Sequence[int]) -> float:
    """How far apart (Å) the two donors of a chelate ring of four to six atoms are where the ligand has the lengths and angles
    that it has by itself. ``chain``: the ring without its metal, from donor to donor."""
    five, atoms = len(chain) == 4, [mol.GetAtomWithIdx(i) for i in chain]
    flat = [True, *(a.GetAtomicNum() in (5, 6, 7) and a.GetDegree() < 4 for a in atoms[1:-1]), True]
    at_flat, at_other, turn = IN_RING[len(chain) + 1]
    # Bonds between flat atoms are between single and double, but for the one in the middle of a ring of five (bipyridine, oxalate).
    length = [elements.expected_bond_length(a.GetSymbol(), b.GetSymbol(), "aromatic" if flat[k] and flat[k + 1] and not (five and k == 1) else "single")
              for k, (a, b) in enumerate(itertools.pairwise(atoms))]
    if len(chain) == 3:
        ends = [reference.BETWEEN_DONORS.get(min((x := a.GetSymbol(), y := b.GetSymbol()), (y, x))) for a, b in itertools.pairwise(atoms)]
        alike = flat[1] or atoms[1].GetAtomicNum() in (15, 16, 33, 34)  # a phosphate's or a sulfate's
        one, other = (known.typical if known and alike else usual for known, usual in zip(ends, length, strict=True))
        return third_side(one, other, _between_two(mol, chain))
    corner = [math.radians(at_flat if f else at_other) for f in flat]
    for k, donor in ((1, atoms[0]), (-2, atoms[-1])):
        corner[k] += math.radians(BESIDE_SULFUR if five and donor.GetAtomicNum() in (16, 34, 52) else 0.0)
    turned = math.cos(math.radians(turn * flat[1:-1].count(False) / (len(chain) - 2)))
    if five:
        up, down = length[0] * math.sin(corner[1]), length[2] * math.sin(corner[2])
        along = length[1] - length[0] * math.cos(corner[1]) - length[2] * math.cos(corner[2])
        return math.sqrt(along**2 + up**2 + down**2 - 2 * up * down * turned)
    tilt = (math.pi - corner[2]) / 2  # between either bond to the middle atom and the line past it
    outwards = [-r * (math.cos(c) * math.cos(tilt) + math.sin(c) * math.sin(tilt) * turned) for r, c in ((length[0], corner[1]), (length[3], corner[3]))]
    return third_side(length[1], length[2], math.degrees(corner[2])) + sum(outwards)


def _bite(atom: Chem.Atom, chain: Sequence[int]) -> float:
    """The angle (degrees) at a metal between the two donors of a chelate ring, from the ligand's own shape and the lengths of
    the metal's bonds: the longer these, the narrower."""
    a, b = (bond_length(atom, chain[k]) for k in (0, -1))
    return _corner(a, b, _donors_apart(atom.GetOwningMol(), chain))


def _held_together(atom: Chem.Atom, chain: Sequence[int], corners: tuple[np.ndarray, np.ndarray]) -> float:
    """The angle (degrees) at an atom between two neighbours in a ring of four atoms, narrower than that between their corners."""
    wide = math.degrees(math.acos(max(-1.0, min(1.0, float(corners[0] @ corners[1])))))
    if not _has_corners(atom.GetOwningMol().GetAtomWithIdx(chain[1])):
        return min(wide, _bite(atom, chain))
    return min(wide, IN_TETRAHEDRON if wide > 100.0 else IN_OCTAHEDRON if atom.GetDegree() > 4 else IN_SQUARE)


def _at_bridge(mol: Chem.Mol, metals: Iterable[int]) -> float:
    """The angle (degrees) at a halogen that joins two metals to each other with another one: the ring lies flat, so it is what
    the angles at the metals leave (95 in Pd₂Cl₆²⁻)."""
    def between(metal: Chem.Atom) -> float:
        sites = sites_of(metal)
        if sites is not None and len(sites) > 4:
            return IN_OCTAHEDRON
        return IN_SQUARE if sites is not None and is_square(metal, sites) else IN_TETRAHEDRON

    return 180.0 - max(between(mol.GetAtomWithIdx(i)) for i in metals)


def in_chelate_of_four(atom: Chem.Atom) -> Iterator[tuple[int, int, float]]:
    """The angles (degrees) of an atom in a ring of four that holds one metal, each by its two ends: at the metal and between the
    donors those the ligand sets, at the donors what is left, and beside them at a flat atom half of the rest each."""
    mol, i = atom.GetOwningMol(), atom.GetIdx()
    for ring in mol.GetRingInfo().AtomRings():
        metals = [k for k in ring if _has_corners(mol.GetAtomWithIdx(k))]
        if len(ring) != STRAINED or i not in ring or len(metals) != 1:
            continue
        at = ring.index(metals[0])
        chain = ring[at + 1:] + ring[:at]
        metal, (one, middle, other) = mol.GetAtomWithIdx(metals[0]), chain
        if i == metal.GetIdx():
            yield one, other, _bite(metal, chain)
            continue
        wide = _between_two(mol, chain)
        ends = (one, other) if i == middle else (middle, metal.GetIdx())
        inside = wide if i == middle else (360.0 - wide - _bite(metal, chain)) / 2
        yield *ends, inside
        for outside in (n.GetIdx() for n in atom.GetNeighbors() if n.GetIdx() not in ring):
            if atom.GetDegree() == 3 and atom.GetAtomicNum() in (5, 6, 7):
                yield ends[0], outside, (360.0 - inside) / 2
                yield ends[1], outside, (360.0 - inside) / 2


def _has_corners(atom: Chem.Atom) -> bool:
    """A metal, or a main-group atom with more than four pairs of electrons: what is around it has places of its own."""
    return atom.GetAtomicNum() in METALS or (atom.GetAtomicNum() in MAIN_GROUP and electron_pairs(atom) > 4)


def _drawn_together(corners: list[np.ndarray], bites: dict[tuple[int, int], float]) -> list[np.ndarray]:
    """The corners of an atom's ligands, two each at these angles (degrees) from each other: both move by as much."""
    out = [own.copy() for own in corners]
    for (p, q), bite in bites.items():
        one, other = corners[p][0], corners[q][0]
        middle = one + other if one @ other > -0.999 else np.cross(one, np.eye(3)[np.argmin(np.abs(one))])  # opposite: any way
        turn = math.tan((math.acos(max(-1.0, min(1.0, float(one @ other)))) - math.radians(bite)) / 2)
        for place, own in ((p, one), (q, other)):
            out[place] += turn * _unit(middle - own * (own @ middle))
    return [own / np.linalg.norm(own, axis=1, keepdims=True) if k in {k for pair in bites for k in pair} else own for k, own in enumerate(out)]


def _angles(directions: np.ndarray) -> np.ndarray:
    return np.asarray(np.degrees(np.arccos(np.clip(directions @ directions.T, -1.0, 1.0))))


def _electronegativity(z: int) -> float:
    value = elements.get(z=z)["electronegativityPauling"]["value"]
    return float(value) if value is not None else 2.0


def gives_a_pair(metal: Chem.Atom, carbon: Chem.Atom) -> bool:
    """The carbon of M=C=O, M=C=S or M=C=NR, whose pair of electrons is its own however the bonds are drawn."""
    return (carbon.GetAtomicNum() == 6 and carbon.GetDegree() == 2 and carbon.GetFormalCharge() == 0
            and all(b.GetBondType() == Chem.BondType.DOUBLE for b in carbon.GetBonds())
            and any(n.GetIdx() != metal.GetIdx() for n in carbon.GetNeighbors()))


def sites_of(atom: Chem.Atom) -> list[Site] | None:
    """An atom's neighbours, those bonded to each other as one; None for a cluster, and for the small rings of non-metals."""
    mol, near = atom.GetOwningMol(), [int(a.GetIdx()) for a in atom.GetNeighbors()]
    beside = {a: [int(b.GetIdx()) for b in mol.GetAtomWithIdx(a).GetNeighbors() if b.GetIdx() in near] for a in near}
    left, sites = dict.fromkeys(near), []
    while left:
        members = [next(iter(left))]
        for a in members:
            members += [b for b in beside[a] if b not in members]
        if len(members) > 1 and (atom.GetAtomicNum() not in METALS or any(
                mol.GetAtomWithIdx(a).GetAtomicNum() in METALS | {1} or len(beside[a]) > 2 for a in members)):
            return None
        here: int | None = next((a for a in members if len(beside[a]) == 1), members[0])
        site: list[int] = []
        while here is not None:
            site.append(here)
            del left[here]
            here = next((a for a in beside[here] if a in left), None)
        sites.append(tuple(site))
    return sites


def _feet(site: Site) -> int:
    """How many corners of a shape a ligand takes: two for an allyl or a diene, one for others and for a ring."""
    return 2 if len(site) in (3, 4) else 1


def is_ring(site: Site) -> bool:
    return len(site) > 4


def electrons_used(atom: Chem.Atom, sites: list[Site] | None = None) -> float:
    """How many of its own electrons an atom has in its bonds. A ligand held side on brings pairs, and an odd electron if it
    has an odd number of atoms (one of a cyclopentadienyl's five)."""
    held = {a for site in sites or () if len(site) > 1 for a in site}
    used = float(sum(len(site) % 2 for site in sites or () if len(site) > 1))
    for bond in atom.GetBonds():
        if bond.GetOtherAtomIdx(atom.GetIdx()) in held:
            continue
        if bond.GetBondType() == Chem.BondType.DATIVE:
            used += 0.0 if bond.GetEndAtomIdx() == atom.GetIdx() else 2.0
        elif not (atom.GetAtomicNum() in METALS and gives_a_pair(atom, bond.GetOtherAtom(atom))):
            used += bond.GetBondTypeAsDouble()
    return used


def electron_pairs(atom: Chem.Atom, sites: list[Site] | None = None) -> int:
    """Ligands and lone pairs of a main-group atom. An odd electron counts for nothing beside less than four pairs, and for a pair
    beside four or more: PF₄ is a see-saw, SF₃ a T and SF₅ a square pyramid (B3LYP)."""
    left = MAIN_GROUP[atom.GetAtomicNum()] - atom.GetFormalCharge() - electrons_used(atom, sites)
    pairs = (int(atom.GetDegree()) if sites is None else len(sites)) + max(0, math.floor(left / 2 + 1e-9))
    return pairs + int(pairs > 3 and left > 0 and left % 2 == 1)


def d_electrons(atom: Chem.Atom, sites: list[Site] | None) -> float | None:
    """The d electrons a transition metal keeps; None for the f elements."""
    z = atom.GetAtomicNum()
    for first, group in SERIES.items():
        if first <= z < first + 12 - group:
            return group + z - first - atom.GetFormalCharge() - electrons_used(atom, sites)
    return None


def multiple_bond(atom: Chem.Atom, other: Chem.Atom) -> bool:
    """A double or triple bond between them, such as an oxo ligand's (a carbonyl's is not one)."""
    bond = atom.GetOwningMol().GetBondBetweenAtoms(atom.GetIdx(), other.GetIdx())
    return bond.GetBondType() in (Chem.BondType.DOUBLE, Chem.BondType.TRIPLE) and not gives_a_pair(atom, other)


@dataclass(frozen=True)
class Chelation:
    """How an atom's ligands are joined to each other without it, by their places."""

    #: The smallest ring through the atom and both, and its atoms from one of them to the other.
    ring: dict[tuple[int, int], int]
    chain: dict[tuple[int, int], tuple[int, ...]]
    same_ligand: frozenset[tuple[int, int]]

    @classmethod
    def of(cls, atom: Chem.Atom, sites: list[Site]) -> Chelation:
        mol, centre = atom.GetOwningMol(), atom.GetIdx()
        place = {a: k for k, site in enumerate(sites) for a in site}
        chain: dict[tuple[int, int], tuple[int, ...]] = {}
        for members in sorted((m for m in mol.GetRingInfo().AtomRings() if centre in m), key=len):
            at = members.index(centre)
            between = members[at + 1:] + members[:at]
            a, b = sorted((place[between[0]], place[between[-1]]))
            if a != b:
                chain.setdefault((a, b), between)
        ligand: dict[int, int] = {}
        for k, site in enumerate(sites):
            stack = list(site)
            while stack:
                here = stack.pop()
                if here not in ligand:
                    ligand[here] = k
                    stack += [n.GetIdx() for n in mol.GetAtomWithIdx(here).GetNeighbors() if n.GetIdx() != centre]
        same = [(a, b) for a, b in itertools.combinations(range(len(sites)), 2) if ligand[sites[a][0]] == ligand[sites[b][0]]]
        return cls({p: len(between) + 1 for p, between in chain.items()}, chain, frozenset(same))

    def _beside(self) -> dict[int, set[int]]:
        """Of each donor those that a small ring joins it to."""
        beside: dict[int, set[int]] = {}
        for (a, b), size in self.ring.items():
            if STRAINED < size <= CHELATE and (a, b) in self.same_ligand:
                beside.setdefault(a, set()).add(b)
                beside.setdefault(b, set()).add(a)
        return beside

    def closed(self) -> bool:
        """Whether the small rings go all the way round the atom, as a porphyrin's do. Their angles then share out the circle."""
        beside = self._beside()
        return len(beside) > 3 and all(len(others) == 2 for others in beside.values())

    def circle(self) -> int:
        """How many donors one ligand has round the atom, each beside the next in a small ring: four for a porphyrin (or a
        salen, whose last two have no ring of their own), six for 18-crown-6; 0 for fewer than four or for an open chain of
        more (EDTA)."""
        beside = self._beside()
        if any(len(others) > 2 for others in beside.values()):
            return 0
        rings = sum(map(len, beside.values())) // 2
        return len(beside) if (len(beside) == 4 and rings >= 3) or (self.closed() and len(beside) in (5, 6)) else 0


def _corners(atom: Chem.Atom, sites: list[Site], chelation: Chelation) -> np.ndarray | None:
    """The corners an atom's ligands take, or None where RDKit's own rules do or no rule holds."""
    z, n = atom.GetAtomicNum(), len(sites)
    circle = chelation.circle() if z in METALS else 0
    if circle:
        round_it = {(4, 4): SQUARE, (4, 5): OCTAHEDRON[:5], (4, 6): OCTAHEDRON}
        return round_it.get((circle, n)) if circle == 4 else (PENTAGONAL if circle == 5 else HEXAGONAL)[:n]
    if z in MAIN_GROUP:
        pairs = electron_pairs(atom, sites)
        if n == 2 and z in HALOGENS and (own := own_angle(atom, *atom.GetNeighbors())) is not None:
            return _spread(2, own)
        if z in HALOGENS | NOBLE_GASES and pairs <= 4:
            return BY_COUNT[pairs][:n]
        if pairs <= 4 and z not in METALS:
            return TRIANGLE if trigonal(atom) else LINE if in_line(atom) else None  # any other is an ordinary atom
        if pairs <= 4 and pairs > n > 1:
            return UNDER_PAIR[n]
        if n == 4 and pairs == 6:
            return SQUARE
        return BY_COUNT.get(n) if n > 5 else BY_COUNT[pairs][:n] if pairs in BY_COUNT else None  # BrF₆⁻ too is an octahedron
    rings = sum(map(is_ring, sites))
    n = sum(map(_feet, sites))
    if rings == 1:
        return LINE[:1] if n == 1 else STOOL[n - 2] if n - 2 < len(STOOL) else None
    if rings == 2 and n > 2:
        return JAW[n - 3] if n - 3 < len(JAW) else None
    if n == len(sites) and _paddle_wheel(atom):
        return SQUARE if n == 4 else OCTAHEDRON[:n]
    d = d_electrons(atom, sites)
    multiple = sum(_multiply(atom, site) for site in sites)
    if multiple == n == 2 and z in F_DIOXIDES:
        return _spread(2, F_DIOXIDES[z])
    if d is not None:
        if multiple and n == 2 and (multiple == 2 or d <= 0):
            return _spread(2, DIOXIDES[max(0, int(d))]) if d < len(DIOXIDES) else LINE
        if multiple and n == 3 and d <= 0:
            return TRIANGLE if multiple == 1 else _spread(3, 115.0 if z < 39 else 109.0)
        if n == 3 and d == 8:
            return OCTAHEDRON[:3]
        weak = z in (28, 29) and all(a.GetAtomicNum() in HALOGENS for a in atom.GetNeighbors())  # NiCl₄²⁻ is a tetrahedron, CuCl₄²⁻ nearly
        if n == 4 and (d == 8 or (z == 29 and d == 9)) and not weak:
            return SQUARE
    if n == 5 and multiple == 1:
        return OCTAHEDRON[:5]
    return LINE[:1] if n == 1 else BY_COUNT.get(n)


def _paddle_wheel(metal: Chem.Atom) -> list[int] | None:
    """Of a metal that four ligands hold beside a second one, each by two donors with an atom between them (Rh₂(CH₃CO₂)₄, with
    or without a water at either end): which corner of an octahedron each neighbour takes, so that the donors of a ligand lie
    side by side at the two metals. None for any other metal."""
    neighbours = [a.GetIdx() for a in metal.GetNeighbors()]
    mol, blades = metal.GetOwningMol(), dict[int, dict[int, int]]()  # by the second metal: the atom beside each donor
    if metal.GetAtomicNum() not in METALS or not 4 <= len(neighbours) <= 6:
        return None
    for donor in neighbours:
        for between in mol.GetAtomWithIdx(donor).GetNeighbors():
            for other in between.GetNeighbors() if between.GetIdx() != metal.GetIdx() else ():
                for second in other.GetNeighbors() if other.GetIdx() != donor else ():
                    if second.GetAtomicNum() in METALS and second.GetIdx() != metal.GetIdx():
                        blades.setdefault(second.GetIdx(), {})[donor] = between.GetIdx()
    for held in blades.values():
        if len(held) == 4 == len(set(held.values())):
            order = sorted(held, key=lambda donor: held[donor])
            ends = iter((4, 5))
            return [order.index(k) if k in held else next(ends) for k in neighbours]
    return None


def is_square(atom: Chem.Atom, sites: list[Site]) -> bool:
    """Whether a metal's ligands lie in a square about it, as those of platinum(II) do."""
    return _corners(atom, sites, Chelation.of(atom, sites)) is SQUARE


def is_flat(mol: Chem.Mol) -> bool:
    return bool(mol.GetNumConformers() and np.ptp(mol.GetConformer().GetPositions()[:, 2]) < 1e-3)


def _shown_flat(atom: Chem.Atom, sites: list[Site], corners: np.ndarray | None) -> bool:
    """Whether a flat drawing says how an atom's ligands are arranged. It does not for PF₅ or IF₅, whose places VSEPR gives."""
    if corners is None or len(corners) != len(sites):
        return False
    metals = len(sites) == 5 and atom.GetAtomicNum() not in MAIN_GROUP
    return metals or any(np.array_equal(corners, shape) for shape in (SQUARE, OCTAHEDRON))


def arrangement_shown(atom: Chem.Atom) -> bool:
    """The same, for an atom of a molecule."""
    sites = sites_of(atom) if atom.GetAtomicNum() in METALS or atom.GetAtomicNum() in MAIN_GROUP else None
    return sites is not None and 4 <= len(sites) <= 6 and _shown_flat(atom, sites, _corners(atom, sites, Chelation.of(atom, sites)))


#: How RDKit keeps the wedges and hashes of a file it has read.
WEDGES = {"_MolFileBondStereo": {1: 1.0, 6: -1.0}, "_MolFileBondCfg": {1: 1.0, 3: -1.0}}


def keep_wedges(mol: Chem.Mol) -> None:
    """Move the wedges and hashes of a drawing's bonds to where RDKit keeps a file's. A bond has one direction, and beside a
    double bond it says on which side a group lies."""
    for bond in large.bonds(mol):
        direction = bond.GetBondDir()
        if direction in (Chem.BondDir.BEGINWEDGE, Chem.BondDir.BEGINDASH):
            bond.SetIntProp("_MolFileBondStereo", 1 if direction == Chem.BondDir.BEGINWEDGE else 6)
            bond.SetBondDir(Chem.BondDir.NONE)


def wedge(bond: Chem.Bond) -> float:
    """1 for a bond drawn towards the reader, -1 for one drawn away, 0 for others."""
    return next((values.get(bond.GetIntProp(name), 0.0) for name, values in WEDGES.items() if bond.HasProp(name)), 0.0)


def _drawn(atom: Chem.Atom, sites: list[Site]) -> np.ndarray | None:
    """The direction in which a flat drawing shows each of an atom's ligands."""
    mol, centre = atom.GetOwningMol(), atom.GetIdx()
    if not mol.GetNumConformers():
        return None
    position = mol.GetConformer().GetPositions()
    if np.ptp(position[[centre, *itertools.chain(*sites)], 2]) > 1e-3:
        return None
    arms = np.array([position[list(site)].mean(axis=0) for site in sites]) - position[centre]
    size = np.linalg.norm(arms, axis=1, keepdims=True)
    if size.min() < 1e-3:
        return None
    arms /= size
    for k, site in enumerate(sites):
        bond = mol.GetBondBetweenAtoms(centre, site[0])
        if len(site) == 1 and bond.GetBeginAtomIdx() == centre:  # a wedge's narrow end is at the centre it is about
            arms[k, 2] = wedge(bond)
    return np.asarray(arms / np.linalg.norm(arms, axis=1, keepdims=True))


def _volumes(directions: np.ndarray) -> np.ndarray:
    """The volume each three directions span, by their places: its sign is their handedness."""
    return np.asarray(np.einsum("ai,bci->abc", directions, np.cross(directions[:, None], directions[None])))


@functools.cache
def numbers(tag: Chem.ChiralType) -> dict[tuple[int, ...], int]:
    """RDKit's number for each way of placing an atom's neighbours on the corners of a form: a corner for each, in the order of
    the atom's bonds."""
    corners = FORMS[tag].corners
    first, *rest = ["F", "Cl", "Br", "I", "[NH2]", "[OH]"][:len(corners)]
    mol = Chem.MolFromSmiles(f"{first}[Pt]" + "".join(f"({ligand})" for ligand in rest), sanitize=False)
    found: dict[tuple[int, ...], int] = {}
    for places in itertools.permutations(range(len(corners))):
        conformer = Chem.Conformer(mol.GetNumAtoms())
        for atom, place in zip(mol.GetAtomWithIdx(1).GetNeighbors(), places, strict=True):
            conformer.SetAtomPosition(atom.GetIdx(), Point3D(*(float(2 * v) for v in corners[place])))
        mol.RemoveAllConformers()
        mol.AddConformer(conformer)
        Chem.AssignStereochemistryFrom3D(mol)
        found[places] = mol.GetAtomWithIdx(1).GetIntProp(NUMBER)
    return found


@functools.cache
def ways(tag: Chem.ChiralType) -> dict[int, tuple[int, ...]]:
    """One of the ways for each number."""
    out: dict[int, tuple[int, ...]] = {}
    for places, number in numbers(tag).items():
        out.setdefault(number, places)
    return out


@functools.cache
def _ideal(tag: Chem.ChiralType, n: int) -> tuple[list[int], np.ndarray, np.ndarray]:
    """For each number, the cosines between the first n neighbours, and the volumes that each three of them span."""
    order = sorted(ways(tag))
    at = np.array([FORMS[tag].corners[list(ways(tag)[number][:n])] for number in order])
    return order, at @ at.transpose(0, 2, 1), np.array([_volumes(directions) for directions in at])


def nearest(tag: Chem.ChiralType, directions: np.ndarray) -> int:
    """The number of the arrangement that an atom's neighbours come nearest to, in these directions from it."""
    order, cosines, volumes = _ideal(tag, len(directions))
    off = ((cosines - directions @ directions.T) ** 2).sum(axis=(1, 2)) + ((volumes - _volumes(directions)) ** 2).sum(axis=(1, 2, 3))
    return order[int(np.argmin(np.round(off, 6)))]


def four_of_six(atom: Chem.Atom, directions: np.ndarray | None = None) -> None:
    """Label four ligands at corners of an octahedron as the see-saw or the square that they are, by their directions from the
    atom or else by its label. RDKit calls a see-saw an octahedron where the two at its equator are less than 100 degrees apart:
    (CH₃)₂SeBr₂, with 97, changed its name with every calculation."""
    if atom.GetChiralTag() != Chem.ChiralType.CHI_OCTAHEDRAL or not atom.GetDegree() == atom.GetTotalDegree() == 4:
        return
    if directions is None:
        corners = ways(atom.GetChiralTag()).get(atom.GetUnsignedProp(NUMBER) if atom.HasProp(NUMBER) else 0)
        if corners is None:
            return
        directions = OCTAHEDRON[list(corners[:4])]
    square = np.count_nonzero(np.triu(directions @ directions.T < -0.5)) == 2
    atom.SetChiralTag(Chem.ChiralType.CHI_SQUAREPLANAR if square else Chem.ChiralType.CHI_TRIGONALBIPYRAMIDAL)
    atom.SetUnsignedProp(NUMBER, nearest(atom.GetChiralTag(), directions))


def _as_labelled(atom: Chem.Atom, sites: list[Site], chelation: Chelation) -> list[np.ndarray] | None:
    """The corner of each ligand where a label says it. RDKit's generator follows such labels only as far as the distances go: it
    builds either mirror image, and has no rule for a form that a ligand is missing from. None where there is no such label, or
    one that puts a lone pair on a pole of a bipyramid, or the two ends of a chelate ring opposite each other."""
    form = FORMS.get(atom.GetChiralTag())
    if form is None or not atom.HasProp(NUMBER) or not len(form.corners) - 1 <= len(sites) == atom.GetDegree():
        return None
    places = ways(atom.GetChiralTag()).get(atom.GetUnsignedProp(NUMBER), ())
    if not places or (len(sites) < len(form.corners) and form.name == "TB" and places[-1] < 2):
        return None
    near = [a.GetIdx() for a in atom.GetNeighbors()]
    corners = [form.corners[[places[near.index(site[0])]]] for site in sites]
    across = any(size <= CHELATE and corners[p][0] @ corners[q][0] < -0.9 for (p, q), size in chelation.ring.items())
    return None if across else corners


def _multiply(atom: Chem.Atom, site: Site) -> bool:
    return len(site) == 1 and multiple_bond(atom, atom.GetOwningMol().GetAtomWithIdx(site[0]))


def _arranged(atom: Chem.Atom, sites: list[Site], corners: np.ndarray, chelation: Chelation, drawn: np.ndarray | None) -> list[np.ndarray]:
    """The corners each of the atom's ligands takes: the arrangement that suits its chelate rings, multiple bonds and the
    neighbours' electronegativities best, then the drawing, and their own order where nothing speaks against it."""
    n, mol = len(corners), atom.GetOwningMol()
    if n == len(sites) and (wheel := _paddle_wheel(atom)):
        place = {a.GetIdx(): corner for a, corner in zip(atom.GetNeighbors(), wheel, strict=True)}
        return [OCTAHEDRON[[place[site[0]]]] for site in sites]
    main = atom.GetAtomicNum() in MAIN_GROUP
    foot = list(range(n)) if n == len(sites) else [k for k, site in enumerate(sites) for _ in range(_feet(site))]
    multiple = [_multiply(atom, sites[k]) for k in foot]
    chi = [_electronegativity(mol.GetAtomWithIdx(sites[k][0]).GetAtomicNum()) for k in foot]
    ring = [is_ring(sites[k]) for k in foot]
    want = np.zeros((n, n))  # the cost of each ligand (row) at each corner (column)
    if main and n >= 3 and np.array_equal(corners[:3], BIPYRAMID[:3]):
        want[:, :2] = np.array([[4.0 - c + (3.0 if m else 0.0)] for c, m in zip(chi, multiple, strict=True)])
    elif any(ring) and not main:  # a stool's top, a jaw's two sides
        want[np.ix_(ring, np.arange(n) >= sum(ring))] = 100.0
    elif n == 5 and np.array_equal(corners, OCTAHEDRON[:5]):
        want[:, 4] = [(c if main else 0.0) - (5.0 if m else 0.0) for c, m in zip(chi, multiple, strict=True)]
    elif n == 7:
        want[:, 5:] = np.array([[-5.0 if m else 0.0] for m in multiple])
    cosine = corners @ corners.T
    orders = np.array(list(itertools.permutations(range(n))))
    cost = want[np.arange(n), orders].sum(axis=1)
    d = None if main else d_electrons(atom, sites)
    for p, q in itertools.combinations(range(n), 2):
        between = cosine[orders[:, p], orders[:, q]]
        a, b = foot[p], foot[q]
        size = 0 if a == b else chelation.ring.get((a, b), CHELATE + 1)
        if size <= 6:
            cost += 10.0 * (1.0 - between)
        elif size <= CHELATE:
            cost += np.where(between < -0.6, 10.0, 0.0)
        elif (a, b) in chelation.same_ligand:
            cost += 1.0 + between
        elif n == 6 and multiple[p] and multiple[q]:  # two oxo ligands: side by side in MoO₂²⁺ (d⁰), opposite in UO₂²⁺
            cost += np.abs(between) if d is not None and d <= 0 else 1.0 + between
        if drawn is not None:
            cost += 0.5 * (between - drawn[p] @ drawn[q]) ** 2
    if drawn is not None and drawn[:, 2].any():
        ideal, seen = _volumes(corners), _volumes(drawn)
        for p, q, r in itertools.combinations(range(n), 3):
            cost -= 0.2 * ideal[orders[:, p], orders[:, q], orders[:, r]] * seen[p, q, r]
    best = corners[orders[int(np.argmin(np.round(cost, 6)))]]
    return [best[[p for p in range(n) if foot[p] == k]] for k in range(len(sites))]


def _way(taken: np.ndarray, corners: np.ndarray) -> np.ndarray:
    """The way a ligand held side on points, across the direction it lies in. An allyl or a diene reaches from one of its two
    corners to the other. A double bond lies across the plane of a square, and in the plane of three ligands (Ni(C₂H₄)₃,
    the equator of Fe(CO)₄(C₂H₄))."""
    if len(taken) > 1:
        return np.asarray(taken[1] - taken[0])
    axis = taken[0]
    if abs(axis[2]) < 0.5 and any(np.array_equal(corners, flat[:len(corners)]) for flat in (TRIANGLE, BIPYRAMID)):
        return np.cross((0.0, 0.0, 1.0), axis)
    return np.array((0.0, 0.0, 1.0) if abs(axis[2]) < 0.9 else (0.0, 1.0, 0.0))


def _unit(v: np.ndarray) -> np.ndarray:
    return np.asarray(v / np.linalg.norm(v))


def _side_on_directions(metal: Chem.Atom, site: Site, axis: np.ndarray, way: np.ndarray) -> np.ndarray:
    """The directions of the atoms of a ligand held side on, all as far from the metal, with their middle towards ``axis``."""
    mol, k = metal.GetOwningMol(), len(site)
    closed = k > 2 and mol.GetBondBetweenAtoms(site[0], site[-1]) is not None
    first = mol.GetAtomWithIdx(site[0])
    sides = k if closed else 2 if k == 2 else 6  # of the polygon whose corners they are
    radius = held_bond(first, mol.GetAtomWithIdx(site[1])) / (2 * math.sin(math.pi / sides))
    sine = min(0.95, radius / metal_bond(metal, first))
    cosine = math.sqrt(1 - sine * sine)
    angles = [(j - (k - 1) / 2) * 2 * math.pi / sides for j in range(k)]
    e2 = _unit(way - axis * (way @ axis))
    side = np.cross(e2, axis)
    off = 0.0 if closed else math.atan(sine / cosine * sum(map(math.cos, angles)) / k)
    e3, e1 = axis * math.cos(off) - side * math.sin(off), axis * math.sin(off) + side * math.cos(off)
    return np.array([e3 * cosine + e1 * sine * math.cos(a) + e2 * sine * math.sin(a) for a in angles])


def shape_of(atom: Chem.Atom, *, labelled: bool = False) -> Shape | None:
    """The ideal shape around ``atom``, or None where RDKit's own rules do or no rule holds. A metal with one neighbour has
    one for its bond's length. ``labelled``: the shape is the one its label names (@OH3), where it has such a label."""
    if atom.GetDegree() < (1 if atom.GetAtomicNum() in METALS else 2):
        return None
    sites = sites_of(atom) if atom.GetAtomicNum() in METALS or atom.GetAtomicNum() in MAIN_GROUP else None
    if sites is None or len(sites) > 8:
        return None
    chelation = Chelation.of(atom, sites)
    stated = _as_labelled(atom, sites, chelation) if labelled else None
    corners = np.concatenate(stated) if stated else _corners(atom, sites, chelation) if len(sites) > 1 else LINE[:1]
    if corners is None:
        return None
    drawn = _drawn(atom, sites) if not stated and len(sites) > 3 and _shown_flat(atom, sites, corners) else None
    taken = stated or (_arranged(atom, sites, corners, chelation, drawn) if len(sites) > 1 else [corners])
    narrow = {(p, q): _held_together(atom, between, (taken[p][0], taken[q][0])) for (p, q), between in chelation.chain.items()
              if len(between) + 1 == STRAINED and len(sites[p]) == len(sites[q]) == 1 and _has_corners(atom)}
    taken = _drawn_together(taken, narrow)
    directions: list[np.ndarray] = []
    places = []
    for site, own in zip(sites, taken, strict=True):
        axis = _unit(own.sum(axis=0))
        places.append(range(len(directions), len(directions) + len(site)))
        directions += list(_side_on_directions(atom, site, axis, _way(own, corners)) if len(site) > 1 else [axis])
    towards = np.array(directions)
    angle = _angles(towards)
    tight = 6 if trigonal(atom) else STRAINED  # the largest ring that sets its own angle
    strained = {k for p, size in chelation.ring.items() if size <= tight for k in p}
    tied = {k for p in chelation.same_ligand for k in p if len(sites[k]) > 1}
    square = stated is None and corners is SQUARE and all(len(site) < 3 for site in sites)  # a double bond lies across it
    held: dict[tuple[int, int], float] = {}
    loose: dict[tuple[int, int], float] = {}
    slack: dict[tuple[int, int], float] = {}
    bites = {} if chelation.closed() else {
        (places[p][0], places[q][0]): _bite(atom, between) for (p, q), between in chelation.chain.items()
        if tight < len(between) + 1 in IN_RING and len(sites[p]) == len(sites[q]) == 1}
    bites |= {(places[p][0], places[q][0]): bite for (p, q), bite in narrow.items()}
    for place in places:
        held.update({(a, b): float(angle[a, b]) for a, b in itertools.combinations(place, 2)})
    for p, q in itertools.combinations(range(len(sites)), 2):
        if (p, q) in narrow or chelation.ring.get((p, q), CHELATE + 1) > tight:
            between = {(a, b): min(bites.get((a, b), 180.0), float(angle[a, b])) for a, b in itertools.product(places[p], places[q])}
            (loose if {p, q} & (strained | tied) else held).update(between)
            if {p, q} & (strained | tied):
                known = {p, q} & strained <= {k for pair in narrow for k in pair} and (square or not {p, q} & tied)
                slack.update(dict.fromkeys(between, NEARLY if known else 45.0 if len(sites[p]) > 1 or len(sites[q]) > 1 else 30.0))
        elif atom.GetAtomicNum() in HALOGENS and chelation.ring[p, q] == STRAINED:
            pair = places[p][0], places[q][0]
            loose[pair], slack[pair] = _at_bridge(atom.GetOwningMol(), (*sites[p], *sites[q])), 30.0
    neighbours = tuple(a for site in sites for a in site)
    side_on = tuple(site for site in sites if len(site) > 1)
    handed = bool(np.abs(_volumes(towards)).max() > 0.1) if stated else drawn is not None and bool(drawn[:, 2].any())
    return Shape(int(atom.GetIdx()), neighbours, towards, tuple(bond_length(atom, a) for a in neighbours), held, loose, slack, bites, side_on, handed)


def shapes(mol: Chem.Mol, *, labelled: bool = False) -> list[Shape]:
    """The shapes of the atoms that need one stated (see ``shape_of``)."""
    return [s for atom in mol.GetAtoms() if (s := shape_of(atom, labelled=labelled)) is not None]


# ---------------------------------------------------------------------------
# 3D coordinates with these shapes
# ---------------------------------------------------------------------------


def bent(atom: Chem.Atom) -> bool:
    """Whether RDKit's generator holds an angle of the atom straight that is not: it does so for every X=Y=Z and X≡Y–Z, as
    in CO₂ and a nitrile, and the sulfur of SO₂, a sulfur diimide or NSF₃ is no such atom."""
    orders = [b.GetBondType() for b in atom.GetBonds()]
    straight = len(orders) > 1 and (Chem.BondType.TRIPLE in orders or orders == [Chem.BondType.DOUBLE] * 2)
    return straight and atom.GetAtomicNum() in MAIN_GROUP and electron_pairs(atom) > 2


#: Ligand atoms whose bonds to a metal are mostly ionic; those of carbon, phosphorus, sulfur and hydrogen are covalent.
IONIC = {7, 8, 9, 17, 35, 53}
PLATINUM_GROUP = {44, 45, 46, 76, 77, 78, 79}
#: How strongly (Å) a metal's bonds lengthen as they become more than the electrons it has for them, and for the small ions that
#: hold their ligands by charge: Mg–O is 2.07 in Mg(H₂O)₆²⁺, Al–F 1.63 in AlF₃ and 1.80 in AlF₆³⁻.
LONGER, LONGER_LIGHT, LIGHT = 0.37, 0.25, {3, 4, 12, 13, 20}
#: How much shorter (Å) than the rule has them the halides of beryllium and aluminium are, and aluminium's bonds to up to three
#: oxygens (1.69 in Al(OH)₃ and 1.67 in O=AlOH by B3LYP).
HALIDES_SHORTER = {4: 0.06, 13: 0.06}
OXYGEN_ON_ALUMINIUM = 0.04
#: By how much of the full polar term a double bond to a main-group metal is shorter than its radii (O=AlOH 1.60, SnO₂ 1.81).
DOUBLY_BOUND = 0.5
#: How much longer (Å) the bonds of these metals are when a lone pair stays on them (TlCl, SnCl₂, PbCl₂), as the mean over 30
#: gaseous molecules; bismuth's radius is already that of such an atom.
UNDER_PAIR_LONGER = {31: 0.09, 49: 0.10, 81: 0.17, 50: 0.07, 82: 0.13}


#: How much shorter (Å) the six bonds of UF₆, NpF₆, PuF₆ and UCl₆ are than the rule for the others says.
HEXAVALENT_SHORTER = 0.12
#: How many of a metal's electrons an oxo ligand (V=O) and a nitrido ligand (Os≡N) keep from its other bonds, by the measured
#: lengths of 50 such bonds. One drawn with a charge keeps half of that.
TAKEN = {Chem.BondType.DOUBLE: 1.75, Chem.BondType.TRIPLE: 2.6}
#: The atoms of oxo, sulfido and imido ligands, which can lend a metal another pair of electrons on top of a double bond.
LENDING = {7, 8, 16, 34}


def under_pair(atom: Chem.Atom, sites: list[Site] | None = None) -> bool:
    """Whether an atom is a heavy metal of the main groups that keeps a lone pair (Sn in SnCl₂)."""
    n = atom.GetDegree() if sites is None else len(sites)
    return atom.GetAtomicNum() in METALS and atom.GetAtomicNum() in MAIN_GROUP and n < electron_pairs(atom, sites) <= 4


def _multiple_bonds(metal: Chem.Atom) -> dict[int, float]:
    """The neighbours a metal holds with a double or triple bond, and the electrons each takes. The oxygens of permanganate
    and the sulfurs of thiomolybdate are all alike, also those drawn with a charge."""
    mol, found = metal.GetOwningMol(), {}
    for other in metal.GetNeighbors():
        if multiple_bond(metal, other):
            found[other.GetIdx()] = TAKEN[mol.GetBondBetweenAtoms(metal.GetIdx(), other.GetIdx()).GetBondType()]
    for other in metal.GetNeighbors() if found else ():
        if other.GetAtomicNum() in LENDING and other.GetFormalCharge() == -1 and other.GetDegree() == 1:
            found[other.GetIdx()] = TAKEN[Chem.BondType.DOUBLE] / 2
    return found


def _true_order(metal: Chem.Atom, sites: list[Site] | None, multiple: dict[int, float]) -> float:
    """The order, from 2 to 3, of a metal's bonds to oxo, sulfido and imido ligands, which are drawn double. For the pairs of
    electrons they lend it the metal has three empty orbitals, or four among up to four ligands, less one for every two d
    electrons it keeps. So a lone oxo ligand has a triple bond (V–O in VO(acac)₂ is 1.57), and permanganate's four have double
    ones (1.63). Within 0.03 Å on average for 74 measured lengths, where a double bond throughout is 0.075 off."""
    if metal.GetAtomicNum() in MAIN_GROUP:
        return 2.0
    lending = sum(metal.GetOwningMol().GetAtomWithIdx(i).GetAtomicNum() in LENDING for i in multiple)
    kept = max(0.0, d_electrons(metal, sites) or 0.0)
    empty = (4 if metal.GetDegree() <= 4 else 3) - math.ceil(kept / 2)
    return 1.0 + min(2.0, max(1.0, empty / lending))


def _saturated(atom: Chem.Atom) -> bool:
    return all(b.GetBondType() == Chem.BondType.SINGLE for b in atom.GetBonds())


def _unpaired(metal: Chem.Atom, bonds: int, d: float | None) -> bool:
    """Whether a metal from chromium to nickel keeps its electrons unpaired: beside halides, oxygen and ammonia, but not in a
    square (nickel's four other ligands) nor as cobalt(III) with more than three, fluoride apart."""
    z, near = metal.GetAtomicNum(), {a.GetAtomicNum() for a in metal.GetNeighbors()}
    if not 24 <= z <= 28 or d is None or not 4 <= d <= 8 or not near <= {7, 8, 9, 16, 17, 35, 53}:
        return False
    if z == 27 and d == 6 and bonds > 3:
        return 9 in near
    if z == 28 and bonds == 4:
        return near <= HALOGENS
    return z == 25 or near != {7} or (bonds > 4 and any(map(_saturated, metal.GetNeighbors())))


def _polar(metal: Chem.Atom, other: Chem.Atom, bonds: int, d: float | None, oxo: int) -> float:
    """How much shorter (Å) a metal's bond is for being polar (Schomaker and Stevenson). It takes empty d orbitals for the
    ligand's lone pairs: at zinc, cadmium and mercury a bond is 0.09 shorter at most, and beside two or more oxo ligands of
    chromium(VI), manganese(VII) and rhenium(VII), which fill them, by half (Mn–O–Mn 1.77 in Mn₂O₇). And the radii of chromium
    to nickel are those of compounds with their electrons paired. Beside ligands that leave them unpaired the bonds are longer,
    by the whole of this for up to three ligands (Fe–F 1.763 in FeF₃) and by half of it for more (Fe–O 2.00 in Fe(H₂O)₆³⁺)."""
    z, x = metal.GetAtomicNum(), other.GetAtomicNum()
    polar = 0.09 * abs(_electronegativity(z) - _electronegativity(x))
    if z in (30, 48, 80):
        return min(polar, 0.09)
    filled = z in (24, 25, 43, 75) and oxo > 1 and d is not None and d <= 0
    if filled or (z == 29 and d == 9 and x != 7) or (bonds > 3 and _unpaired(metal, bonds, d)):
        return polar / 2
    if z == 13 and x == 8 and bonds < 4:
        return polar + OXYGEN_ON_ALUMINIUM
    return 0.0 if _unpaired(metal, bonds, d) else polar + (HALIDES_SHORTER.get(z, 0.0) if x in HALOGENS else 0.0)


def metal_bond(metal: Chem.Atom, other: Chem.Atom) -> float:
    """The expected length (Å) of a metal's bond, within 0.04 on average for some 200 measured ones.

    Pyykkö's radii add up to a single bond of one electron each. The more polar a bond, the shorter (``_polar``): Ti–Cl in
    TiCl₄ is 2.17, 0.18 below the radii. And a metal that has more bonds than electrons for them shares these out, and every
    bond is longer (Pauling; the 0.37 is Brown's): Ni–O in Ni(H₂O)₆²⁺ is 2.05 instead of 1.59. So is each beside a lone pair
    (``UNDER_PAIR_LONGER``), and beside oxo ligands, which leave fewer electrons to the others (``TAKEN``): U–O in
    UO₂(H₂O)₅²⁺ is 2.42. Iron(II) between six unsaturated nitrogens has its electrons paired, and holds them as closely as an
    iron(III) would (1.97 in Fe(bpy)₃²⁺). Carbonyls lie between single and double bonds, and ligands held side on as far off as
    crystals' radii say. A molecule of two atoms has its measured length (``diatomics``).
    """
    if (measured := diatomics.length(metal.GetOwningMol().GetBondBetweenAtoms(metal.GetIdx(), other.GetIdx()))) is not None:
        return measured
    table = Chem.GetPeriodicTable()
    ends = metal.GetSymbol(), other.GetSymbol()
    crystal = float(table.GetRcovalent(metal.GetAtomicNum()) + table.GetRcovalent(other.GetAtomicNum()))
    single = elements.expected_bond_length(*ends, "single")
    if other.GetAtomicNum() in METALS:
        return (single + crystal) / 2
    sites = sites_of(metal)
    if any(other.GetIdx() in site for site in sites or () if len(site) > 1):
        return crystal
    double, triple = (elements.expected_bond_length(*ends, order) for order in ("double", "triple"))
    if gives_a_pair(metal, other):
        return (single + double) / 2
    multiple = _multiple_bonds(metal)
    if other.GetIdx() in multiple:
        order = 3.0 if multiple[other.GetIdx()] == TAKEN[Chem.BondType.TRIPLE] else (
            _true_order(metal, sites, multiple) if other.GetAtomicNum() in LENDING else 2.0)
        polar = 0.09 * abs(_electronegativity(metal.GetAtomicNum()) - _electronegativity(other.GetAtomicNum())) if metal.GetAtomicNum() in MAIN_GROUP else 0.0
        return double + (order - 2) * (triple - double) - DOUBLY_BOUND * polar
    if under_pair(metal, sites):
        single += UNDER_PAIR_LONGER.get(metal.GetAtomicNum(), 0.0)
    if other.GetAtomicNum() not in IONIC:
        return single
    valence, d = metal.GetFormalCharge() + electrons_used(metal, sites) - sum(multiple.values()), d_electrons(metal, sites)
    ligands = metal.GetDegree() if sites is None else len(sites)
    bonds = ligands - len(multiple)
    if metal.GetAtomicNum() == 26 and d == 6 and ligands == 6 and not any(a.GetAtomicNum() not in (6, 7) or _saturated(a) for a in metal.GetNeighbors()):
        valence += 1
    longer = (LONGER_LIGHT if metal.GetAtomicNum() in LIGHT else LONGER) * math.log(min(3.0, max(1.0, bonds / valence if valence > 0 else 3.0)))
    if metal.GetAtomicNum() in PLATINUM_GROUP:
        return single + longer / 2
    if ends == ("Hg", "O"):  # 2.0 to 2.1 Å, in no way shortened
        return single + longer
    if metal.GetAtomicNum() > 88 and bonds == valence == 6:
        longer -= HEXAVALENT_SHORTER
    return single + longer - _polar(metal, other, ligands, d, len(multiple))


def held_bond(a: Chem.Atom, b: Chem.Atom) -> float:
    """The length of a bond in a ligand held side on: drawn single, and in truth between single and double."""
    return 1.41 if a.GetAtomicNum() == b.GetAtomicNum() == 6 else reference.bond_reference(a.GetSymbol(), b.GetSymbol(), "aromatic").typical


#: How much longer (Å) than a single bond one is that has half a pair of electrons (Pauling).
HALF_BOND = 0.37 * math.log(2)


def longer(atom: Chem.Atom, other: Chem.Atom) -> float:
    """How much longer (Å) than usual a bond is of a main-group atom with more than four pairs of electrons around it.

    Two ligands opposite each other share one pair there, half a bond each: I–I is 2.92 in I₃⁻ and 2.67 in I₂, I–O 2.16 in
    PhI(OCOCH₃)₂ and 1.99 in others. The more polar the bond, and the more electrons the atom has lost to its ligands, the less
    this shows: S–F in SF₄ is 1.65 and 1.55. And the ligands of an ion are more than the electrons they can share (six for the
    four of TeCl₆²⁻), which matters less without a lone pair on the atom (PF₆⁻). Within 0.04 on average for 38 measured
    compounds, for which the usual lengths are 0.13 off.
    """
    mol, z = atom.GetOwningMol(), atom.GetAtomicNum()
    order = {a.GetIdx(): mol.GetBondBetweenAtoms(atom.GetIdx(), a.GetIdx()).GetBondTypeAsDouble() for a in atom.GetNeighbors()}
    n, pairs = len(order), electron_pairs(atom) if z in MAIN_GROUP and z not in METALS else 0
    if pairs < 5 or order[other.GetIdx()] != 1.0:
        return 0.0
    given = atom.GetFormalCharge() + electrons_used(atom)
    shared = 0.37 * math.log(min(3.0, max(1.0, n / given if given > 0 else 3.0)))
    if pairs == n:
        shared /= 2
        if n != 5:
            return shared
    rivals = [_electronegativity(mol.GetAtomWithIdx(i).GetAtomicNum()) for i, o in order.items() if o == 1.0]
    mine = _electronegativity(other.GetAtomicNum())
    places = {5: 2, 6: 4}.get(pairs, n) - sum(chi > mine for chi in rivals)  # the most electronegative ones lie opposite each other
    lost = given - sum(o for i, o in order.items() if mol.GetAtomWithIdx(i).GetAtomicNum() in (1, 6))
    covalent = math.exp(-((mine - _electronegativity(z)) ** 2) / 4)
    half = HALF_BOND * covalent * min(1.0, max(0.0, (7 - lost) / 5)) * min(1.0, max(0.0, places / rivals.count(mine)))
    return max(shared, half)


def expected_bond(bond: Chem.Bond) -> tuple[str, bool, reference.BondRef]:
    """How the reports name a bond, whether it is aromatic, and its expected length with the range usual for it."""
    label, aromatic, usual = reference.bond_type(bond)
    ends = bond.GetBeginAtom(), bond.GetEndAtom()
    for metal, other in (ends, ends[::-1]):
        if metal.GetAtomicNum() in METALS:
            length = metal_bond(metal, other)
            return label, aromatic, reference.BondRef(round(length, 3), round(length * 0.85, 3), round(length * 1.15, 3), usual.source)
    extra = max(longer(*ends), longer(*ends[::-1]))
    if extra > 0:
        usual = reference.BondRef(round(usual.typical + extra, 3), usual.low, round(usual.high + 1.5 * extra, 3), usual.source)
    return label, aromatic, usual


def bond_length(atom: Chem.Atom, neighbour: int) -> float:
    """The expected length (Å) of the bond to a neighbour."""
    mol = atom.GetOwningMol()
    ends = atom, mol.GetAtomWithIdx(neighbour)
    for metal, other in (ends, ends[::-1]):
        if metal.GetAtomicNum() in METALS:
            return metal_bond(metal, other)
    return expected_bond(mol.GetBondBetweenAtoms(atom.GetIdx(), neighbour))[2].typical


def _bound(matrix: np.ndarray, a: int, b: int, low: float, high: float) -> None:
    matrix[max(a, b), min(a, b)], matrix[min(a, b), max(a, b)] = low, high


def third_side(a: float, b: float, degrees: float) -> float:
    return math.sqrt(a**2 + b**2 - 2 * a * b * math.cos(math.radians(degrees)))


def _corner(a: float, b: float, opposite: float) -> float:
    """The angle (degrees) between two sides of a triangle."""
    return math.degrees(math.acos(max(-1.0, min(1.0, (a**2 + b**2 - opposite**2) / (2 * a * b)))))


def _bounds(mol: Chem.Mol) -> np.ndarray:
    return np.array(rdDistGeom.GetMoleculeBoundsMatrix(mol, set15bounds=False, doTriangleSmoothing=False))


def _labelled(atom: Chem.Atom) -> tuple[list[int], int]:
    """An atom's neighbours in the order its label goes by, and 1 if the first three span a positive volume with the last,
    -1 for the mirror image, 0 without a label."""
    signs = {Chem.ChiralType.CHI_TETRAHEDRAL_CCW: 1, Chem.ChiralType.CHI_TETRAHEDRAL_CW: -1}
    near = [int(b.GetOtherAtomIdx(atom.GetIdx())) for b in atom.GetBonds()]
    return near, signs.get(atom.GetChiralTag(), 0) if len(near) == 4 else 0


def _volume_of_four(points: np.ndarray) -> float:
    return float(np.linalg.det(points[:3] - points[3]))


def _across(mol: Chem.Mol, metal: int, a: int, b: int) -> tuple[int, int, bool] | None:
    """A substituent of each end of a double bond held side on, and whether both are on one side of it, by the ends' labels:
    2-butene is still cis or trans when a metal holds it."""
    ends = []
    for here, other, x in ((a, b, -1.0), (b, a, 1.0)):
        near, sign = _labelled(mol.GetAtomWithIdx(here))
        own = [n for n in near if n not in (metal, other)]
        if not sign or len(own) != 2:
            return None
        place = {metal: (0.0, 0.0, -3.0), other: (-x, 0.0, 0.0), own[0]: (2 * x, 1.0, 0.3), own[1]: (2 * x, -1.0, 0.3)}
        ends.append((own[0], _volume_of_four(np.array([place[n] for n in near])) * sign > 0))
    return ends[0][0], ends[1][0], ends[0][1] == ends[1][1]


def _on_one_side(bond: Chem.Bond, a: int, b: int) -> bool | None:
    """Whether a neighbour of each end of a double bond are on one side of it by its label; None where that says nothing."""
    if bond.GetStereo() in (Chem.BondStereo.STEREONONE, Chem.BondStereo.STEREOANY):
        return None
    named = bond.GetStereoAtoms()  # of each end, the neighbour that the label speaks of
    return (bond.GetStereo() in (Chem.BondStereo.STEREOZ, Chem.BondStereo.STEREOCIS)) == ((a in named) == (b in named))


#: The angles (degrees) between which two groups on one side of a double bond may move apart: 120 to 136 in cis-di-tert-butylethene.
OPENED = 112.0, 142.0


def opened(mol: Chem.Mol) -> np.ndarray | None:
    """Distance bounds in which large groups on one side of a double bond may move apart. RDKit's own hold every angle there
    near 120°, and it builds no cis-azoadamantane (C–N=N 135°). None for a molecule without a double bond that is stated cis."""
    matrix = _bounds(mol)
    middle, found = (matrix + matrix.T) / 2, False
    for bond in mol.GetBonds():
        a, b = bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()
        groups = [[n.GetIdx() for n in mol.GetAtomWithIdx(i).GetNeighbors() if n.GetIdx() not in (a, b) and n.GetAtomicNum() > 1] for i in (a, b)]
        for p, q in itertools.product(*groups):
            if bond.IsInRing() or not _on_one_side(bond, p, q):
                continue
            found, length, arms = True, middle[a, b], middle[a, p] + middle[b, q]
            for i, k, arm in ((p, b, middle[a, p]), (q, a, middle[b, q])):
                _bound(matrix, i, k, third_side(arm, length, OPENED[0]), third_side(arm, length, OPENED[1]))
            _bound(matrix, p, q, *(length - arms * math.cos(math.radians(degrees)) for degrees in OPENED))
    return matrix if found and DistanceGeometry.DoTriangleSmoothing(matrix) else None


def turned_over(mol: Chem.Mol, placed: Chem.Mol, found: list[Shape]) -> bool:
    """Whether a ligand held side on is not what the labels of its atoms say in the coordinates of ``placed``: the metal on a
    ring's other face, or a substituent on the other side of a double bond."""
    position = placed.GetConformer().GetPositions()
    labelled = [_labelled(mol.GetAtomWithIdx(a)) for shape in found for site in shape.side_on for a in site]
    return any(sign and _volume_of_four(position[near]) * sign < 0 for near, sign in labelled)


def holds_side_on(atom: Chem.Atom) -> bool:
    """Whether an atom is a metal with a ligand side on."""
    return atom.GetAtomicNum() in METALS and any(len(site) > 1 for site in sites_of(atom) or [])


def _tied_twice(mol: Chem.Mol, site: tuple[int, ...]) -> bool:
    """Whether a substituent with a labelled atom is joined to a ring or chain in two places, as the CH(CH₃)–CH₂–CH(CH₃) of an
    indane is: its groups then point to the metal or away from it."""
    left = {n.GetIdx() for a in site for n in mol.GetAtomWithIdx(a).GetNeighbors()} - set(site)
    while left:
        part, joined, labelled = [left.pop()], 0, False
        for i in part:
            atom = mol.GetAtomWithIdx(i)
            if atom.GetAtomicNum() in METALS:
                continue
            labelled |= atom.GetChiralTag() != Chem.ChiralType.CHI_UNSPECIFIED
            for near in (n.GetIdx() for n in atom.GetNeighbors()):
                joined += near in site
                if near not in site and near not in part:
                    part.append(near)
        left -= set(part)
        if joined > 1 and labelled:
            return True
    return False


def alike_from_both_sides(mol: Chem.Mol) -> list[int]:
    """The atoms of rings and chains held side on whose labels say nothing. A ring is the same seen from either face unless
    its substituents tell the ways round it apart (1-ethyl-2-methylferrocene is chiral, ferrocene is not), and so is an
    allyl or a diene whose ends carry two groups of one kind."""
    chains = [site for atom in mol.GetAtoms() if atom.GetAtomicNum() in METALS for site in sites_of(atom) or [] if len(site) > 2]
    if all(mol.GetAtomWithIdx(a).GetChiralTag() == Chem.ChiralType.CHI_UNSPECIFIED for site in chains for a in site):
        return []
    bare = Chem.Mol(mol)
    for a in itertools.chain(*chains):
        bare.GetAtomWithIdx(a).SetChiralTag(Chem.ChiralType.CHI_UNSPECIFIED)
    kind = list(Chem.CanonicalRankAtoms(bare, breakTies=False))

    def ends_in_two_of_a_kind(site: tuple[int, ...], end: int) -> bool:
        atom = mol.GetAtomWithIdx(end)
        groups = {kind[n.GetIdx()] for n in atom.GetNeighbors() if n.GetIdx() not in site and n.GetAtomicNum() not in METALS}
        return len(groups | ({-1} if atom.GetTotalNumHs() else set())) <= 1

    out: list[int] = []
    for site in chains:
        way = [kind[a] for a in site]
        back = way[::-1]
        if mol.GetBondBetweenAtoms(site[0], site[-1]) is not None:
            alike = any(way == back[k:] + back[:k] for k in range(len(way)))
        else:
            alike = way == back and all(ends_in_two_of_a_kind(site, end) for end in (site[0], site[-1]))
        if alike and not _tied_twice(bare, site):
            out += site
    return out


def loosened(mol: Chem.Mol, found: list[Shape]) -> Chem.RWMol:
    """A copy in which the ligands held side on are flat molecules again, their bonds to the metal gone: with those RDKit
    takes each of their atoms for a corner of a small ring."""
    work = Chem.RWMol(mol)
    sites = [(shape.atom, site) for shape in found for site in shape.side_on]
    sides: dict[tuple[int, ...], tuple[int, int, bool] | None] = {site: _across(mol, metal, *site) for metal, site in sites if len(site) == 2}
    for metal, site in sites:
        for a in site:
            work.RemoveBond(metal, a)
            atom = work.GetAtomWithIdx(a)
            atom.SetHybridization(Chem.HybridizationType.SP2)
            atom.SetChiralTag(Chem.ChiralType.CHI_UNSPECIFIED)
            atom.SetIsAromatic(len(site) > 2)
            atom.SetNoImplicit(True)
    if not sites:
        return work
    Chem.GetSymmSSSR(work)
    for _, site in sites:
        for a, b in itertools.combinations(site, 2):
            bond = work.GetBondBetweenAtoms(a, b)
            if bond is None:
                continue
            bond.SetBondType(Chem.BondType.AROMATIC if len(site) > 2 else Chem.BondType.DOUBLE)
            bond.SetIsAromatic(len(site) > 2)
            bond.SetIsConjugated(True)
            rings = [r for r in work.GetRingInfo().AtomRings() if a in r and b in r]
            side = sides.get(site)
            if side is not None:
                bond.SetStereoAtoms(*(side[:2] if bond.GetBeginAtomIdx() == site[0] else side[1::-1]))
                bond.SetStereo(Chem.BondStereo.STEREOCIS if side[2] else Chem.BondStereo.STEREOTRANS)
            elif len(site) == 2 and rings:  # 1,5-cyclooctadiene's double bonds are cis
                ring = min(rings, key=len)
                ends = [next(x for x in (ring[ring.index(i) - 1], ring[(ring.index(i) + 1) % len(ring)]) if x not in site)
                        for i in (bond.GetBeginAtomIdx(), bond.GetEndAtomIdx())]
                bond.SetStereoAtoms(*ends)
                bond.SetStereo(Chem.BondStereo.STEREOCIS)
    work.UpdatePropertyCache(strict=False)
    return work


def distance_bounds(mol: Chem.Mol, found: list[Shape]) -> np.ndarray | None:
    """RDKit's distance bounds for a ``loosened`` molecule, with the shapes' lengths and angles in them; None if they
    contradict each other."""
    matrix = _bounds(mol)
    for shape in found:
        middle = (matrix + matrix.T) / 2
        flat = {a for site in shape.side_on for a in site}
        turned = _angles(shape.directions)
        ring_of = {k: ring for ring in shape.rings() for k in ring}
        reach: dict[tuple[int, int], tuple[float, float]] = {}  # (neighbour, its neighbour): its bond's length and angle
        for n, length in zip(shape.neighbours, shape.lengths, strict=True):
            was = middle[shape.atom, n]
            _bound(matrix, shape.atom, n, length - 0.01, length + 0.01)
            for other in mol.GetAtomWithIdx(n).GetNeighbors():
                x = other.GetIdx()
                if x == shape.atom or x in shape.neighbours:
                    continue
                arm = middle[n, x]
                if n in flat:
                    _bound(matrix, shape.atom, x, math.hypot(length, arm) - 0.2, length + arm)
                    continue
                cosine = max(-1.0, min(1.0, (was**2 + arm**2 - middle[shape.atom, x] ** 2) / (2 * was * arm)))
                reach[n, x] = arm, cosine
                across = math.sqrt(length**2 + arm**2 - 2 * length * arm * cosine)
                _bound(matrix, shape.atom, x, across - 0.05, across + 0.05)
        for (a, b), angle in shape.loose.items():
            less = shape.slack[a, b]
            _bound(matrix, shape.neighbours[a], shape.neighbours[b], third_side(shape.lengths[a], shape.lengths[b], max(min(60.0, angle), angle - less)),
                   third_side(shape.lengths[a], shape.lengths[b], min(180.0, angle + (less if less == NEARLY else 45.0))))
            for here, there in ((a, b), (b, a)):
                for n, x in reach:
                    if n == shape.neighbours[there] and mol.GetBondBetweenAtoms(x, shape.neighbours[here]) is None:
                        _bound(matrix, shape.neighbours[here], x, 2.0, 100.0)
        for (a, b), angle in shape.held.items():
            if mol.GetBondBetweenAtoms(shape.neighbours[a], shape.neighbours[b]) is not None:
                continue
            theta = math.radians(angle)
            near = far = third_side(shape.lengths[a], shape.lengths[b], angle)
            if ring_of.get(a) != ring_of.get(b):  # however a ring turns about its axis
                turns = [third_side(shape.lengths[a], shape.lengths[b], float(turned[i, j]))
                         for i in ring_of.get(a, [a]) for j in ring_of.get(b, [b])]
                near, far = min(turns), max(turns)
            _bound(matrix, shape.neighbours[a], shape.neighbours[b], near - (0.01 if theta > 3 else 0.05), far + 0.05)
            for here, there in ((a, b), (b, a)):  # and the neighbours' own neighbours, for any turn about a bond but a double one
                hinge = shape.neighbours[there]
                for (n, x), (arm, cosine) in reach.items():
                    if n != hinge or here in ring_of or mol.GetBondBetweenAtoms(x, shape.neighbours[here]) is not None:
                        continue
                    along = shape.lengths[there] - shape.lengths[here] * math.cos(theta) - arm * cosine
                    up, down = shape.lengths[here] * math.sin(theta), arm * math.sqrt(1 - cosine**2)
                    cis, trans = math.hypot(along, up - down), math.hypot(along, up + down)
                    same = _on_one_side(mol.GetBondBetweenAtoms(shape.atom, hinge), shape.neighbours[here], x)
                    _bound(matrix, shape.neighbours[here], x, max(1.5, (trans if same is False else cis) - 0.1), (cis if same else trans) + 0.1)
    return matrix if DistanceGeometry.DoTriangleSmoothing(matrix) else None


def as_embedded(mol: Chem.Mol, shape: Shape) -> Shape:
    """The shape with its corners given to the neighbours nearest them in the molecule's coordinates; where ligands are held
    side on, with their rings turned as they are there."""
    n = len(shape.neighbours)
    position = mol.GetConformer().GetPositions()
    arms = position[list(shape.neighbours)] - position[shape.atom]
    arms /= np.linalg.norm(arms, axis=1, keepdims=True)
    ideal, real = shape.directions @ shape.directions.T, arms @ arms.T
    if shape.side_on:
        rings = shape.rings()
        turns = [[np.roll(ring[::way], k) for k in range(len(ring)) for way in (1, -1)] for ring in rings]
        orders = np.tile(np.arange(n), (math.prod(map(len, turns)), 1))
        for order, turn in zip(orders, itertools.product(*turns), strict=True):
            for ring, turned in zip(rings, turn, strict=True):
                order[ring] = turned
    else:
        orders = np.array(list(itertools.permutations(range(n))))
    off = np.zeros(len(orders))
    for a, b in itertools.combinations(range(n), 2):
        off += (ideal[orders[:, a], orders[:, b]] - real[a, b]) ** 2
    return shape.moved(orders[int(np.argmin(np.round(off, 9)))])


#: By how much an angle between two ligands differs at most from the shape's when both are where they belong (degrees). Two that
#: have changed places make a difference of 60° or 90°.
IN_PLACE = 40.0


def misplaced(mol: Chem.Mol, shape: Shape) -> bool:
    """Whether the molecule's coordinates have the mirror image of a shape whose handedness is stated, or a ligand at another corner
    than the shape has it: RDKit's generator now and then leaves two in each other's place."""
    position = mol.GetConformer().GetPositions()
    arms = position[list(shape.neighbours)] - position[shape.atom]
    if shape.handed and (_volumes(shape.directions) * _volumes(arms)).sum() < 0:
        return True
    seen = _angles(arms / np.linalg.norm(arms, axis=1, keepdims=True))
    known = shape.held | {pair: angle for pair, angle in shape.loose.items() if shape.slack[pair] == NEARLY}
    return not shape.side_on and any(abs(seen[pair] - angle) > IN_PLACE for pair, angle in known.items())


def _in_plane(points: np.ndarray) -> bool:
    return len(points) > 3 and bool(np.linalg.svd(points - points.mean(axis=0), compute_uv=False)[2] < 0.01)


def _in_line(points: np.ndarray) -> bool:
    return len(points) > 2 and bool(np.linalg.svd(points - points.mean(axis=0), compute_uv=False)[1] < 0.01)


def _has_depth(atom: Chem.Atom) -> bool:
    """Whether an atom's neighbours cannot all lie in one plane with it."""
    z, n = atom.GetAtomicNum(), atom.GetDegree()
    if n < 3:
        return False
    sites = sites_of(atom) if z in METALS or z in MAIN_GROUP else None
    corners = None if sites is None else _corners(atom, sites, Chelation.of(atom, sites))
    if corners is not None:  # a chain or ring held side on is not in one plane with its metal
        return any(len(site) > 2 for site in sites or []) or bool(np.linalg.matrix_rank(corners, tol=1e-3) > 2)
    return z not in METALS and (n + atom.GetTotalNumHs() > 3 or pyramid(atom))


#: What RDKit calls an atom whose two bonds are at an angle.
BENT = {Chem.HybridizationType.SP2, Chem.HybridizationType.SP3}
#: How far off its length some bond of a drawing is, as a share of it: a drawing's bonds are all alike, 1 or 1.5 Å. In real
#: flat molecules a bond drawn single can be 14% short (the C–O of a phenoxyl radical or a cyanate, the N–O of a furoxan).
DRAWN = 0.18


def is_drawing(mol: Chem.Mol) -> bool:
    """Whether the coordinates are a drawing's: every atom in one plane, with bonds far from their lengths, or though those
    around some atom (CF₄, SF₆) or in some ring (cyclohexane) cannot be in one. No force leads out of a plane, so a minimiser
    would leave them in it."""
    if not mol.GetNumConformers():
        return False
    conf = mol.GetConformer()
    position = conf.GetPositions()
    if _in_line(position):  # water drawn straight
        return any(a.GetDegree() == 2 and a.GetHybridization() in BENT and a.GetAtomicNum() not in METALS for a in mol.GetAtoms())
    if not _in_plane(position):
        return False
    for bond in large.bonds(mol):
        a, b = bond.GetBeginAtom(), bond.GetEndAtom()
        length = (conf.GetAtomPosition(a.GetIdx()) - conf.GetAtomPosition(b.GetIdx())).Length()
        if abs(length / bond_length(a, b.GetIdx()) - 1) > DRAWN:
            return True
    sp3 = [a.GetHybridization() == Chem.HybridizationType.SP3 and a.GetAtomicNum() not in METALS for a in mol.GetAtoms()]
    folded = any(len(ring) > 3 and any(sp3[a] and sp3[b] for a, b in zip(ring, ring[1:] + ring[:1], strict=True)) for ring in mol.GetRingInfo().AtomRings())
    return folded or any(map(_has_depth, mol.GetAtoms()))


#: Two atoms nearer to each other than this (Å) are in one place, and two neighbours of an atom whose directions from it differ by
#: less than this (degrees) are in one line with it: the narrowest angle there is, between the ends of a ligand that a large metal
#: holds side on, is over 20°.
ONE_PLACE, ONE_LINE = 0.2, 10.0


def jumbled(mol: Chem.Mol) -> bool:
    """Whether the coordinates are no structure at all: some atoms in one place, or two neighbours of an atom in the same
    direction from it, as in a file that has lost a column. RDKit's minimiser ends in an error in some of these, a force field's
    energy is not a number in others, and xtb looks for a way out for minutes."""
    from scipy.spatial import cKDTree

    position = mol.GetConformer().GetPositions()
    if len(position) > 1 and cKDTree(position).query_pairs(ONE_PLACE):
        return True
    for atom in mol.GetAtoms():
        if atom.GetDegree() > 1:
            arms = position[[n.GetIdx() for n in atom.GetNeighbors()]] - position[atom.GetIdx()]
            arms /= np.linalg.norm(arms, axis=1)[:, None]
            if np.triu(arms @ arms.T, 1).max() > math.cos(math.radians(ONE_LINE)):
                return True
    return False


def misshapen(mol: Chem.Mol) -> bool:
    """Whether the neighbours of some atom are nowhere near its shape: a non-metal's four or more in one plane, two at less
    than half the angle they should have, or all of them far from every place it has for them (``_out_of_shape``)."""
    if jumbled(mol):
        return True
    position = mol.GetConformer().GetPositions()
    many = [a for a in mol.GetAtoms() if a.GetDegree() > 3 and a.GetAtomicNum() not in METALS and _has_depth(a)]
    if any(_in_plane(position[[a.GetIdx(), *(b.GetIdx() for b in a.GetNeighbors())]]) for a in many):
        return True
    for shape in shapes(mol):
        angle, lengths = _seen(mol, shape)
        apart = [p for p in shape.held if mol.GetBondBetweenAtoms(shape.neighbours[p[0]], shape.neighbours[p[1]]) is None]
        if apart and min(angle[p] for p in apart) < min(shape.held[p] for p in apart) / 2:
            return True
        if apart and not shape.side_on and _out_of_shape(mol, shape, angle, apart, lengths):
            return True
    return False


def _seen(mol: Chem.Mol, shape: Shape) -> tuple[np.ndarray, np.ndarray]:
    """The angles between an atom's bonds, as the coordinates have them, and the bonds' lengths."""
    position = mol.GetConformer().GetPositions()
    arms = position[list(shape.neighbours)] - position[shape.atom]
    lengths = np.linalg.norm(arms, axis=1)
    return _angles(arms / np.maximum(lengths, 1e-6)[:, None]), lengths


def _off(angle: np.ndarray, ideal: Shape, apart: list[tuple[int, int]]) -> float:
    """How far an atom's angles are from its shape's, as their root mean square."""
    return math.sqrt(sum((angle[p] - ideal.held[p]) ** 2 for p in apart) / len(apart))


def _out_of_shape(mol: Chem.Mol, shape: Shape, angle: np.ndarray, apart: list[tuple[int, int]], lengths: np.ndarray) -> bool:
    """Whether an atom's angles are, on average, further from its shape's than those of any known compound. Among non-metals a
    phosphorane's square pyramid is 17° from the bipyramid, while the tetrahedral SF₄ and the prismatic SiF₆²⁻ that some
    generators make are 33° and 29° away. Metals differ more (NiCl₂(PPh₃)₂ is a tetrahedron, W(CH₃)₆ a prism): except for the
    square of palladium and platinum, only one whose bonds have wrong lengths as well is taken for a mistake."""
    off = _off(angle, as_embedded(mol, shape), apart)
    atom = mol.GetAtomWithIdx(shape.atom)
    if atom.GetAtomicNum() not in METALS:
        return off > (STRAYED if _hypervalent(atom) else 20.0) and not any(n.GetAtomicNum() in METALS for n in atom.GetNeighbors())
    if atom.GetAtomicNum() != 80 and any(holds_twice(n, atom) for n in atom.GetNeighbors()):
        return False  # copper acetate, drawn with two bonds, is held by four oxygens
    square = atom.GetAtomicNum() in PLATINUM_GROUP and len(shape.neighbours) == 4 and _in_plane(shape.directions)
    return off > 30.0 and (square or float(np.mean(np.abs(lengths / np.array(shape.lengths) - 1))) > 0.1)


#: GFN2-xTB's angles about an atom with more than four electron pairs are within 12° of VSEPR's (IF₅ 12.0, SF₄ 8.3), but for
#: three molecules it folds into square pyramids: SOF₄ (17°), SeF₄ (21°) and TeF₄ (23°), all measured to have VSEPR's shape.
STRAYED = 15.0
#: A bond this many times as long as the covalent radii of its atoms add up to is none any more. Of 266 molecules minimised with
#: GFN2-xTB the bonds that hold reach 1.29 (Fe–N in [Fe(EDTA)]⁻); a proton that has gone over to another atom is at 1.49
#: (NH₄NO₃) or more.
PARTED = 1.4


def _hypervalent(atom: Chem.Atom) -> bool:
    """More than four electron pairs, and no ring that has a say in the angles."""
    return atom.GetAtomicNum() in MAIN_GROUP and atom.GetAtomicNum() not in METALS and not atom.IsInRing() and electron_pairs(atom) > 4


def holds_twice(donor: Chem.Atom, metal: Chem.Atom) -> bool:
    """Whether a ligand can hold the metal by a second atom as well, as a carboxylate does. Its bonds are longer then."""
    beyond = [n for n in donor.GetNeighbors() if n.GetIdx() != metal.GetIdx()]
    return donor.GetAtomicNum() in (7, 8, 16) and any(
        second.GetAtomicNum() in (7, 8, 16) and second.GetIdx() != donor.GetIdx() for n in beyond for second in n.GetNeighbors())


def _can_fold(atom: Chem.Atom) -> bool:
    """A metal whose ligands GFN2-xTB folds together: under a lone pair (PbCl₂ to 59°, SnBr₂ to 74°), or two of zinc, cadmium
    and mercury (C₆H₅HgO₂CCH₃ to 120°, Cd(C₂H₅)₂ to 140°), which are measured straight. Zinc and cadmium take a carboxylate by
    both its oxygens."""
    z, n = atom.GetAtomicNum(), atom.GetDegree()
    if atom.IsInRing() or n < 2:
        return False
    return under_pair(atom) or (n == 2 and (z == 80 or (z in (30, 48) and not any(holds_twice(a, atom) for a in atom.GetNeighbors()))))


def strayed(mol: Chem.Mol) -> list[str]:
    """The atoms whose neighbours are not where VSEPR has them, as the app names them (Se1): of those with more than four
    electron pairs, and of the metals that ``_can_fold`` those whose ligands are too near to each other. Bulky ones may well
    be further apart than usual."""
    out = []
    for atom in mol.GetAtoms():
        folded = _can_fold(atom)
        if not folded and not _hypervalent(atom):
            continue
        shape = shape_of(atom)
        if shape is None or not shape.held or any(n.GetAtomicNum() in METALS for n in atom.GetNeighbors()):
            continue
        ideal, seen = as_embedded(mol, shape), _seen(mol, shape)[0]
        off = max(ideal.held[p] - seen[p] for p in shape.held) if folded else _off(seen, ideal, list(shape.held))
        if off > STRAYED:
            out.append(f"{atom.GetSymbol()}{shape.atom + 1}")
    return out


def parted(mol: Chem.Mol, limit: float = PARTED) -> list[str]:
    """The bonds that have come apart, the furthest first, as the app names them (N1–H8)."""
    table, at = Chem.GetPeriodicTable(), mol.GetConformer().GetPositions()
    apart = []
    for bond in large.bonds(mol):
        a, b = sorted((bond.GetBeginAtom(), bond.GetEndAtom()), key=lambda atom: (atom.GetAtomicNum() == 1, atom.GetIdx()))
        times = float(np.linalg.norm(at[a.GetIdx()] - at[b.GetIdx()])) / (table.GetRcovalent(a.GetAtomicNum()) + table.GetRcovalent(b.GetAtomicNum()))
        if times > limit:
            apart.append((-times, f"{a.GetSymbol()}{a.GetIdx() + 1}–{b.GetSymbol()}{b.GetIdx() + 1}"))
    return [name for _, name in sorted(apart)]


def furthest_off(mol: Chem.Mol) -> float:
    """How far (``_off``) the atom furthest from its shape is from it."""
    held = [s for s in shapes(mol) if s.held and not s.side_on]
    return max((_off(_seen(mol, s)[0], as_embedded(mol, s), list(s.held)) for s in held), default=0.0)


def flat_peroxide(mol: Chem.Mol) -> bool:
    """Hydrogen peroxide with its atoms in one plane, a saddle point that an optimisation does not leave."""
    return [a.GetAtomicNum() for a in mol.GetAtoms() if a.GetDegree() == 2] == [8, 8] and _in_plane(mol.GetConformer().GetPositions())


def lone_pair_shape(atom: Chem.Atom) -> bool:
    """A see-saw, a T or a square (SF₄, PhICl₂, SeCl₄²⁻): five or six pairs with some of them lone. No force field here knows
    the first two, and MMFF94 none: it takes the sulfur of SF₄ for a sulfate's; UFF makes a tetrahedron of TeCl₄."""
    return atom.GetAtomicNum() in MAIN_GROUP and atom.GetDegree() in (3, 4) and electron_pairs(atom) > 4


#: The angle at a nitrogen or an oxygen between a fluorine and each of these (degrees): HOF 97.2, HNF₂ 99.8; CH₃NF₂ 104.6,
#: CF₃OF 104.8; NF₃ 102.4, OF₂ 103.1.
BESIDE_FLUORINE = {1: 98.5, 6: 104.7, 9: 102.7}


#: The angle (degrees) at an oxygen between a metal and another atom, by its element (0: any other): where the metal has empty
#: orbitals for the oxygen's lone pairs, or holds it by charge, and where not. B3LYP has 180 in CH₃OTiF₃ and CH₃OMgCH₃, 142 in
#: CH₃OAlF₂, 137 in CH₃OVOF₂ and 130 in CH₃OZnCH₃, and 133 in HOAlO and HOTi(O)OH; crystals have 140 to 175 in titanium alkoxides.
BESIDE_METAL = {1: (130.0, 112.0), 6: (150.0, 124.0), 7: (125.0, 115.0), 8: (115.0, 112.0), 14: (155.0, 135.0), 0: (140.0, 128.0)}
#: The same for an acyl group's carbon, and for a second metal, with chromium's and its neighbours' (126 in the dichromate ion).
ACYL_BESIDE_METAL, BETWEEN_METALS, BETWEEN_OXO_METALS = (135.0, 118.0), (150.0, 135.0), 125.0
#: And in Cu₂(CH₃CO₂)₄ and its like, whose metals are 2.4 to 2.6 Å apart by it.
IN_PADDLE_WHEEL = 123.0


def _wide(metal: Chem.Atom) -> bool:
    """Whether the oxygen beside a metal spreads its bonds: one of the s-block, aluminium, gallium, an f element, or a
    transition metal without d electrons."""
    z = metal.GetAtomicNum()
    if z in MAIN_GROUP:
        return z in (13, 31) or (MAIN_GROUP[z] <= 2 and z not in (30, 48, 80))
    d = d_electrons(metal, sites_of(metal))
    return d is None or d <= 0


def _beside_metal(one: Chem.Atom, other: Chem.Atom) -> float:
    """The angle at an oxygen between two atoms, one or both of them metals."""
    metals = [a for a in (one, other) if a.GetAtomicNum() in METALS]
    narrow = not any(map(_wide, metals))
    if len(metals) == 2:
        return BETWEEN_OXO_METALS if not narrow and {one.GetAtomicNum(), other.GetAtomicNum()} <= {23, 24, 25} else BETWEEN_METALS[narrow]
    end = other if metals[0].GetIdx() == one.GetIdx() else one
    if end.GetAtomicNum() == 6 and any(b.GetBondType() == Chem.BondType.DOUBLE and b.GetOtherAtom(end).GetAtomicNum() in (7, 8, 16) for b in end.GetBonds()):
        return ACYL_BESIDE_METAL[narrow]
    return BESIDE_METAL.get(end.GetAtomicNum(), BESIDE_METAL[0])[narrow]


def own_angle(atom: Chem.Atom, one: Chem.Atom, other: Chem.Atom) -> float | None:
    """The angle between two neighbours of an atom, in degrees, where both force fields are 6 to 26° off: NO₂ has 134.1 and its
    anion 115, SO₂ 119.3, ClO₂ 117.4, PO₂ 135.3 and its anion 119 (B3LYP), CH₂ with its two unpaired electrons 133.9, the anion of
    an alkene or an aldehyde 108 to 112 (B3LYP), ClPO 110 and HPO 104.6, SiF₂ 100.8 and SiH₂ 92.1, the sulfur in B(SCH₃)₃
    105 (B3LYP) and that beside a metal about as much, for which UFF has 92 and folds flat dithiolates; beside a fluorine on
    nitrogen or oxygen; and at an oxygen beside a metal, for which UFF has 105 or 120."""
    z, n, ends = atom.GetAtomicNum(), atom.GetDegree(), {one.GetAtomicNum(), other.GetAtomicNum()}
    if n == 2 and ends == {8} and max(one.GetDegree(), other.GetDegree()) == 1:
        if any(a.GetNumRadicalElectrons() for a in (atom, one, other)):
            return {7: 134.1, 15: 135.3, 17: 117.4}.get(z)
        return {7: 115.0, 15: 119.0, 16: 119.3}.get(z) if electron_pairs(atom) == 3 else None  # not the nitronium ion's, which is straight
    if z == 6 and n == 2 and ends == {1} and atom.GetNumRadicalElectrons() == 2:
        return 133.9
    if z == 6 and n == 2 and atom.GetFormalCharge() == -1 and not atom.IsInRing() and sum(b.GetBondTypeAsDouble() for b in atom.GetBonds()) == 3:
        return 110.0
    if z == 16 and n == 2 and ((ends & METALS and not atom.IsInRingSize(3) and not atom.IsInRingSize(4)) or (5 in ends and not atom.IsInRing())):
        return 105.0
    if z == 8 and n == 2 and ends & METALS and not atom.IsInRing():
        return _beside_metal(one, other)
    if z == 8 and n == 2 and any(a.GetAtomicNum() in METALS and _paddle_wheel(a) for a in (one, other)):
        return IN_PADDLE_WHEEL
    if z in (14, 15) and n == 2 and electron_pairs(atom) == 3 and not atom.IsInRing():
        if z == 14:
            return 92.1 if ends == {1} else 97.5 if ends & {1, 6} else 101.0
        double = {b.GetOtherAtom(atom).GetAtomicNum() for b in atom.GetBonds() if b.GetBondType() == Chem.BondType.DOUBLE}
        return None if not double <= {7, 8, 16} else 104.6 if 1 in ends else 109.0 if ends <= {7, 8, 9, 16, 17, 35, 53} else None
    if {7: 3, 8: 2}.get(z) == n and 9 in ends and electron_pairs(atom) == 4:
        return BESIDE_FLUORINE.get(min(ends))
    return None


def has_own_angle(atom: Chem.Atom) -> bool:
    return any(own_angle(atom, *two) is not None for two in itertools.combinations(atom.GetNeighbors(), 2))


def crowded(atom: Chem.Atom) -> bool:
    """An atom with more neighbours than any MMFF94 has a type for: RDKit takes silicon with up to eight."""
    return atom.GetDegree() > (1 if atom.GetAtomicNum() == 1 else 4)


def _spent(atom: Chem.Atom) -> bool:
    """Whether a main-group atom has all its electrons in bonds."""
    return MAIN_GROUP[atom.GetAtomicNum()] - atom.GetFormalCharge() - electrons_used(atom) == 0


def trigonal(atom: Chem.Atom) -> bool:
    """A sulfur, phosphorus or silicon with three neighbours and no electrons left (SO₃, PO₃⁻, a silyl cation), which lies in
    one plane with them. MMFF94 makes a pyramid of it."""
    z = atom.GetAtomicNum()
    return z > 10 and z in MAIN_GROUP and z not in METALS and atom.GetDegree() == 3 and _spent(atom)


def in_line(atom: Chem.Atom) -> bool:
    """A boron, silicon or germanium with two neighbours and no electrons left (HOBO, SiS₂), which lies in line with them unless
    a ring holds it, and the nitrogen of an iminoborane (RB=NR), whose lone pair goes to such a boron. MMFF94 and UFF take
    silicon's for a silane's, and UFF has no such boron."""
    if atom.GetDegree() != 2 or atom.IsInRing():
        return False
    if atom.GetAtomicNum() == 7:
        return any(b.GetBondType() == Chem.BondType.DOUBLE and b.GetOtherAtom(atom).GetAtomicNum() == 5 and in_line(b.GetOtherAtom(atom)) for b in atom.GetBonds())
    return atom.GetAtomicNum() in (5, 14, 32) and _spent(atom)


def unsaturated_silicon(atom: Chem.Atom) -> bool:
    """A silicon with a double or a triple bond (CH₂=Si, CH₂=SiH₂): to MMFF94 every silicon is a silane's, with single bonds."""
    return atom.GetAtomicNum() == 14 and any(b.GetBondTypeAsDouble() > 1 for b in atom.GetBonds())


def pyramid(atom: Chem.Atom) -> bool:
    """Whether an atom has three neighbours under a lone pair (NH₃, CH₃⁻), which nothing beside it takes up as boron,
    silicon or a double bond would."""
    alone = atom.GetHybridization() == Chem.HybridizationType.SP3 and not atom.GetTotalNumHs() and not atom.GetNumRadicalElectrons()
    return atom.GetDegree() == 3 and alone and all(b.GetAtomicNum() in HALOGENS | {1, 6, 7, 8} for b in atom.GetNeighbors())


def open_shell(atom: Chem.Atom) -> bool:
    """An atom with an unpaired electron on it that no force field has parameters for. MMFF94 and UFF take a nitroxide's N–O
    for an amine oxide's (1.44 Å against the 1.285 of TEMPO's crystal structures), a peroxyl radical's O–O for a peroxide's
    (1.47 against 1.335), an alkoxyl radical's C–O for an alcohol's and chlorine dioxide's Cl–O for a chlorite ester's (1.70
    against 1.470). A radical on carbon they come within 0.05 Å of, and ``open_carbon`` catches the shapes they get wrong."""
    return atom.GetNumRadicalElectrons() > 0 and atom.GetAtomicNum() not in (1, 6)


def open_carbon(atom: Chem.Atom) -> bool:
    """A carbon with electrons left over that is bent (a carbene, a vinyl or an acyl radical or anion), a pyramid (CH₃⁻) or the
    end of a double bond (:C=CH₂). MMFF94 takes any carbon with one neighbour for an isocyanide's, any with two for an alkyne's
    and any with three for an alkene's."""
    if atom.GetAtomicNum() != 6 or atom.GetIsAromatic() or atom.GetFormalCharge() > 0:
        return False
    if atom.GetDegree() == 3:
        return pyramid(atom)
    bonded = sum(b.GetBondTypeAsDouble() for b in atom.GetBonds())
    return bool(bonded < 3 if atom.GetDegree() == 1 else atom.GetDegree() == 2 and bonded + atom.GetFormalCharge() < 4)
