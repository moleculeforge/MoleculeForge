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

import itertools
import math
from collections.abc import Sequence
from dataclasses import dataclass, replace

import numpy as np
from rdkit import Chem, DistanceGeometry
from rdkit.Chem import rdDistGeom, rdForceFieldHelpers

from ..data import elements
from . import conformers, reference
from .xyz import HALOGENS, METALS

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
BITE = {5: 88.0, 6: 95.0}
#: Arrangements a SMILES or a file can state for an atom.
STATED = {Chem.ChiralType.CHI_SQUAREPLANAR, Chem.ChiralType.CHI_TRIGONALBIPYRAMIDAL, Chem.ChiralType.CHI_OCTAHEDRAL}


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
    #: Those a chelate ring of four atoms bends out of it, or that hang on how a ligand held side on in two places turns.
    loose: dict[tuple[int, int], float]
    #: The source states which neighbour goes where (``@SP1``, ``@OH3``), and RDKit's generator follows it.
    stated: bool = False
    #: The ligands held side on.
    side_on: tuple[Site, ...] = ()
    #: A drawing's wedges show which of two mirror images it is.
    handed: bool = False

    def rings(self) -> list[list[int]]:
        """The places of each ring held side on, which may turn about its axis."""
        return [[self.neighbours.index(a) for a in site] for site in self.side_on if _is_ring(site)]

    def moved(self, order: np.ndarray) -> Shape:
        """The shape with each neighbour at the corner of the one at place ``order[k]``."""
        angle = _angles(self.directions[order])
        held, loose = ({p: min(float(angle[p]), was if was in BITE.values() else 180.0) for p, was in angles.items()} for angles in (self.held, self.loose))
        return replace(self, directions=self.directions[order], held=held, loose=loose)


def _angles(directions: np.ndarray) -> np.ndarray:
    return np.asarray(np.degrees(np.arccos(np.clip(directions @ directions.T, -1.0, 1.0))))


def _electronegativity(z: int) -> float:
    value = elements.get(z=z)["electronegativityPauling"]["value"]
    return float(value) if value is not None else 2.0


def _gives_a_pair(metal: Chem.Atom, carbon: Chem.Atom) -> bool:
    """The carbon of M=C=O, M=C=S or M=C=NR, whose pair of electrons is its own however the bonds are drawn."""
    return (carbon.GetAtomicNum() == 6 and carbon.GetDegree() == 2 and carbon.GetFormalCharge() == 0
            and all(b.GetBondType() == Chem.BondType.DOUBLE for b in carbon.GetBonds())
            and any(n.GetIdx() != metal.GetIdx() for n in carbon.GetNeighbors()))


def _sites(atom: Chem.Atom) -> list[Site] | None:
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


def _is_ring(site: Site) -> bool:
    return len(site) > 4


def _electrons_used(atom: Chem.Atom, sites: list[Site] | None = None) -> float:
    """How many of its own electrons an atom has in its bonds. A ligand held side on brings pairs, and an odd electron if it
    has an odd number of atoms (one of a cyclopentadienyl's five)."""
    held = {a for site in sites or () if len(site) > 1 for a in site}
    used = float(sum(len(site) % 2 for site in sites or () if len(site) > 1))
    for bond in atom.GetBonds():
        if bond.GetOtherAtomIdx(atom.GetIdx()) in held:
            continue
        if bond.GetBondType() == Chem.BondType.DATIVE:
            used += 0.0 if bond.GetEndAtomIdx() == atom.GetIdx() else 2.0
        elif not (atom.GetAtomicNum() in METALS and _gives_a_pair(atom, bond.GetOtherAtom(atom))):
            used += bond.GetBondTypeAsDouble()
    return used


def _electron_pairs(atom: Chem.Atom, sites: list[Site] | None = None) -> int:
    """Ligands and lone pairs of a main-group atom (an odd electron counts as no pair)."""
    left = MAIN_GROUP[atom.GetAtomicNum()] - atom.GetFormalCharge() - _electrons_used(atom, sites)
    return (int(atom.GetDegree()) if sites is None else len(sites)) + max(0, math.floor(left / 2 + 1e-9))


def _d_electrons(atom: Chem.Atom, sites: list[Site]) -> float | None:
    """The d electrons a transition metal keeps; None for the f elements."""
    z = atom.GetAtomicNum()
    for first, group in SERIES.items():
        if first <= z < first + 12 - group:
            return group + z - first - atom.GetFormalCharge() - _electrons_used(atom, sites)
    return None


def _multiple(atom: Chem.Atom, other: Chem.Atom) -> bool:
    """A double or triple bond between them, such as an oxo ligand's (a carbonyl's is not one)."""
    bond = atom.GetOwningMol().GetBondBetweenAtoms(atom.GetIdx(), other.GetIdx())
    return bond.GetBondType() in (Chem.BondType.DOUBLE, Chem.BondType.TRIPLE) and not _gives_a_pair(atom, other)


@dataclass(frozen=True)
class Chelation:
    """How an atom's ligands are joined to each other without it, by their places."""

    #: The smallest ring through the atom and both.
    ring: dict[tuple[int, int], int]
    same_ligand: frozenset[tuple[int, int]]

    @classmethod
    def of(cls, atom: Chem.Atom, sites: list[Site]) -> Chelation:
        mol, centre = atom.GetOwningMol(), atom.GetIdx()
        place = {a: k for k, site in enumerate(sites) for a in site}
        ring: dict[tuple[int, int], int] = {}
        for members in mol.GetRingInfo().AtomRings():
            if centre in members:
                at = members.index(centre)
                a, b = sorted((place[members[at - 1]], place[members[(at + 1) % len(members)]]))
                if a != b:
                    ring[a, b] = min(ring.get((a, b), len(members)), len(members))
        ligand: dict[int, int] = {}
        for k, site in enumerate(sites):
            stack = list(site)
            while stack:
                here = stack.pop()
                if here not in ligand:
                    ligand[here] = k
                    stack += [n.GetIdx() for n in mol.GetAtomWithIdx(here).GetNeighbors() if n.GetIdx() != centre]
        same = [(a, b) for a, b in itertools.combinations(range(len(sites)), 2) if ligand[sites[a][0]] == ligand[sites[b][0]]]
        return cls(ring, frozenset(same))

    def circle(self) -> int:
        """How many donors one ligand has round the atom, each beside the next in a small ring: four for a porphyrin (or a
        salen, whose last two have no ring of their own), six for 18-crown-6; 0 for fewer than four or for an open chain of
        more (EDTA)."""
        near = [p for p, size in self.ring.items() if STRAINED < size <= CHELATE and p in self.same_ligand]
        beside: dict[int, set[int]] = {}
        for a, b in near:
            beside.setdefault(a, set()).add(b)
            beside.setdefault(b, set()).add(a)
        if any(len(others) > 2 for others in beside.values()):
            return 0
        closed = len(near) == len(beside)
        return len(beside) if (len(beside) == 4 and len(near) >= 3) or (closed and len(beside) in (5, 6)) else 0


def _corners(atom: Chem.Atom, sites: list[Site], chelation: Chelation) -> np.ndarray | None:
    """The corners an atom's ligands take, or None where RDKit's own rules do or no rule holds."""
    z, n = atom.GetAtomicNum(), len(sites)
    circle = chelation.circle() if z in METALS else 0
    if circle:
        round_it = {(4, 4): SQUARE, (4, 5): OCTAHEDRON[:5], (4, 6): OCTAHEDRON}
        return round_it.get((circle, n)) if circle == 4 else (PENTAGONAL if circle == 5 else HEXAGONAL)[:n]
    if z in MAIN_GROUP:
        pairs = _electron_pairs(atom, sites)
        if z in HALOGENS | NOBLE_GASES and pairs <= 4:
            return None if (z, n) == (17, 4) else BY_COUNT[pairs][:n]  # MMFF94 has perchlorate
        if pairs <= 4 and z not in METALS:
            return TRIANGLE if trigonal(atom) else None  # any other is an ordinary atom
        if n == 4 and pairs == 6:
            return SQUARE
        return OCTAHEDRON if n == 6 else BY_COUNT[pairs][:n] if pairs in BY_COUNT else None  # BrF₆⁻ too is an octahedron
    rings = sum(map(_is_ring, sites))
    n = sum(map(_feet, sites))
    if rings == 1:
        return LINE[:1] if n == 1 else STOOL[n - 2] if n - 2 < len(STOOL) else None
    if rings == 2 and n > 2:
        return JAW[n - 3] if n - 3 < len(JAW) else None
    d = _d_electrons(atom, sites)
    multiple = sum(_multiply(atom, site) for site in sites)
    if d is not None:
        if n <= 3 and d <= 0 and multiple:
            return None  # VO₂⁺ is bent, CrO₃ a pyramid
        if n == 3 and d == 8:
            return OCTAHEDRON[:3]
        weak = z in (28, 29) and all(a.GetAtomicNum() in HALOGENS for a in atom.GetNeighbors())  # NiCl₄²⁻ is a tetrahedron, CuCl₄²⁻ nearly
        if n == 4 and (d == 8 or (z == 29 and d == 9)) and not weak:
            return SQUARE
    if n == 5 and multiple == 1:
        return OCTAHEDRON[:5]
    return LINE[:1] if n == 1 else BY_COUNT.get(n)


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
    sites = _sites(atom) if atom.GetAtomicNum() in METALS or atom.GetAtomicNum() in MAIN_GROUP else None
    return sites is not None and 4 <= len(sites) <= 6 and _shown_flat(atom, sites, _corners(atom, sites, Chelation.of(atom, sites)))


#: How RDKit keeps the wedges and hashes of a file it has read.
WEDGES = {"_MolFileBondStereo": {1: 1.0, 6: -1.0}, "_MolFileBondCfg": {1: 1.0, 3: -1.0}}


def _wedge(bond: Chem.Bond) -> float:
    """1 for a bond drawn towards the reader, -1 for one drawn away, 0 for others."""
    direction = bond.GetBondDir()
    if direction in (Chem.BondDir.BEGINWEDGE, Chem.BondDir.BEGINDASH):
        return 1.0 if direction == Chem.BondDir.BEGINWEDGE else -1.0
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
            arms[k, 2] = _wedge(bond)
    return np.asarray(arms / np.linalg.norm(arms, axis=1, keepdims=True))


def _volumes(directions: np.ndarray) -> np.ndarray:
    """The volume each three directions span, by their places: its sign is their handedness."""
    return np.asarray(np.einsum("ai,bci->abc", directions, np.cross(directions[:, None], directions[None])))


def _multiply(atom: Chem.Atom, site: Site) -> bool:
    return len(site) == 1 and _multiple(atom, atom.GetOwningMol().GetAtomWithIdx(site[0]))


def _arranged(atom: Chem.Atom, sites: list[Site], corners: np.ndarray, chelation: Chelation, drawn: np.ndarray | None) -> list[np.ndarray]:
    """The corners each of the atom's ligands takes: the arrangement that suits its chelate rings, multiple bonds and the
    neighbours' electronegativities best, then the drawing, and their own order where nothing speaks against it."""
    n, mol = len(corners), atom.GetOwningMol()
    main = atom.GetAtomicNum() in MAIN_GROUP
    foot = list(range(n)) if n == len(sites) else [k for k, site in enumerate(sites) for _ in range(_feet(site))]
    multiple = [_multiply(atom, sites[k]) for k in foot]
    chi = [_electronegativity(mol.GetAtomWithIdx(sites[k][0]).GetAtomicNum()) for k in foot]
    ring = [_is_ring(sites[k]) for k in foot]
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
    d = None if main else _d_electrons(atom, sites)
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


def shape_of(atom: Chem.Atom) -> Shape | None:
    """The ideal shape around ``atom``, or None where RDKit's own rules do or no rule holds. A metal with one neighbour has
    one for its bond's length."""
    if atom.GetDegree() < (1 if atom.GetAtomicNum() in METALS else 2):
        return None
    sites = _sites(atom) if atom.GetAtomicNum() in METALS or atom.GetAtomicNum() in MAIN_GROUP else None
    if sites is None or len(sites) > 8:
        return None
    chelation = Chelation.of(atom, sites)
    corners = _corners(atom, sites, chelation) if len(sites) > 1 else LINE[:1]
    if corners is None:
        return None
    drawn = _drawn(atom, sites) if len(sites) > 3 and _shown_flat(atom, sites, corners) else None
    taken = _arranged(atom, sites, corners, chelation, drawn) if len(sites) > 1 else [corners]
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
    held: dict[tuple[int, int], float] = {}
    loose: dict[tuple[int, int], float] = {}
    for place in places:
        held.update({(a, b): float(angle[a, b]) for a, b in itertools.combinations(place, 2)})
    for p, q in itertools.combinations(range(len(sites)), 2):
        size = chelation.ring.get((p, q), CHELATE + 1)
        if size > tight:
            (loose if {p, q} & (strained | tied) else held).update(
                {(a, b): min(BITE.get(size, 180.0), float(angle[a, b])) for a, b in itertools.product(places[p], places[q])})
    neighbours = tuple(a for site in sites for a in site)
    side_on = tuple(site for site in sites if len(site) > 1)
    return Shape(int(atom.GetIdx()), neighbours, towards, tuple(bond_length(atom, a) for a in neighbours), held, loose,
                 stated=not side_on and atom.GetChiralTag() in STATED, side_on=side_on, handed=drawn is not None and bool(drawn[:, 2].any()))


def shapes(mol: Chem.Mol) -> list[Shape]:
    """The shapes of the atoms that need one stated (see ``shape_of``)."""
    return [s for s in map(shape_of, mol.GetAtoms()) if s is not None]


# ---------------------------------------------------------------------------
# 3D coordinates with these shapes
# ---------------------------------------------------------------------------


def bent(atom: Chem.Atom) -> bool:
    """Whether RDKit's generator holds an angle of the atom straight that is not: it does so for every X=Y=Z and X≡Y–Z, as
    in CO₂ and a nitrile, and the sulfur of SO₂, a sulfur diimide or NSF₃ is no such atom."""
    orders = [b.GetBondType() for b in atom.GetBonds()]
    straight = len(orders) > 1 and (Chem.BondType.TRIPLE in orders or orders == [Chem.BondType.DOUBLE] * 2)
    return straight and atom.GetAtomicNum() in MAIN_GROUP and _electron_pairs(atom) > 2


#: Ligand atoms whose bonds to a metal are mostly ionic; those of carbon, phosphorus, sulfur and hydrogen are covalent.
IONIC = {7, 8, 9, 17, 35, 53}
PLATINUM_GROUP = {44, 45, 46, 76, 77, 78, 79}


def metal_bond(metal: Chem.Atom, other: Chem.Atom) -> float:
    """The expected length (Å) of a metal's bond, within 0.06 on average for some 240 measured ones.

    Pyykkö's radii add up to a single bond of one electron each. The more polar a bond, the shorter (Schomaker and
    Stevenson): Ti–Cl in TiCl₄ is 2.17, 0.18 below the radii. And a metal that has more bonds than electrons for them
    shares these out, and every bond is longer (Pauling; the 0.37 is Brown's): Ni–O in Ni(H₂O)₆²⁺ is 2.05 instead of 1.59.
    Carbonyls lie between single and double bonds, and ligands held side on as far off as crystals' radii say.
    """
    table = Chem.GetPeriodicTable()
    ends = metal.GetSymbol(), other.GetSymbol()
    crystal = float(table.GetRcovalent(metal.GetAtomicNum()) + table.GetRcovalent(other.GetAtomicNum()))
    single = elements.expected_bond_length(*ends, "single")
    if other.GetAtomicNum() in METALS:
        return (single + crystal) / 2
    sites = _sites(metal)
    if any(other.GetIdx() in site for site in sites or () if len(site) > 1):
        return crystal
    bond = metal.GetOwningMol().GetBondBetweenAtoms(metal.GetIdx(), other.GetIdx())
    order = {2.0: "double", 3.0: "triple"}.get(bond.GetBondTypeAsDouble(), "single")
    oxide = other.GetAtomicNum() == 8 and other.GetFormalCharge() == -1 and other.GetDegree() == 1
    if oxide and any(_multiple(metal, a) for a in metal.GetNeighbors()):
        order = "double"  # the oxygens of permanganate are all alike
    if order != "single":
        length = elements.expected_bond_length(*ends, order)
        return (single + length) / 2 if _gives_a_pair(metal, other) else length
    if other.GetAtomicNum() not in IONIC:
        return single
    valence = metal.GetFormalCharge() + _electrons_used(metal, sites)
    bonds = metal.GetDegree() if sites is None else len(sites)
    longer = 0.37 * math.log(min(3.0, max(1.0, bonds / valence if valence > 0 else 3.0)))
    if metal.GetAtomicNum() in PLATINUM_GROUP:
        return single + longer / 2
    return single + longer - 0.09 * abs(_electronegativity(metal.GetAtomicNum()) - _electronegativity(other.GetAtomicNum()))


def held_bond(a: Chem.Atom, b: Chem.Atom) -> float:
    """The length of a bond in a ligand held side on: drawn single, and in truth between single and double."""
    return 1.41 if a.GetAtomicNum() == b.GetAtomicNum() == 6 else reference.bond_reference(a.GetSymbol(), b.GetSymbol(), "aromatic").typical


def bond_length(atom: Chem.Atom, neighbour: int) -> float:
    """The expected length (Å) of the bond to a neighbour."""
    mol = atom.GetOwningMol()
    ends = atom, mol.GetAtomWithIdx(neighbour)
    for metal, other in (ends, ends[::-1]):
        if metal.GetAtomicNum() in METALS:
            return metal_bond(metal, other)
    return reference.bond_type(mol.GetBondBetweenAtoms(atom.GetIdx(), neighbour))[2].typical


def _bound(matrix: np.ndarray, a: int, b: int, low: float, high: float) -> None:
    matrix[max(a, b), min(a, b)], matrix[min(a, b), max(a, b)] = low, high


def _third_side(a: float, b: float, degrees: float) -> float:
    return math.sqrt(a**2 + b**2 - 2 * a * b * math.cos(math.radians(degrees)))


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


def turned_over(mol: Chem.Mol, placed: Chem.Mol, found: list[Shape]) -> bool:
    """Whether a ligand held side on is not what the labels of its atoms say in the coordinates of ``placed``: the metal on a
    ring's other face, or a substituent on the other side of a double bond."""
    position = placed.GetConformer().GetPositions()
    labelled = [_labelled(mol.GetAtomWithIdx(a)) for shape in found for site in shape.side_on for a in site]
    return any(sign and _volume_of_four(position[near]) * sign < 0 for near, sign in labelled)


def holds_side_on(atom: Chem.Atom) -> bool:
    """Whether an atom is a metal with a ligand side on."""
    return atom.GetAtomicNum() in METALS and any(len(site) > 1 for site in _sites(atom) or [])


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
    chains = [site for atom in mol.GetAtoms() if atom.GetAtomicNum() in METALS for site in _sites(atom) or [] if len(site) > 2]
    if not any(_labelled(mol.GetAtomWithIdx(a))[1] for site in chains for a in site):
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
        if shape.stated:
            continue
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
            slack = 45.0 if flat & {shape.neighbours[a], shape.neighbours[b]} else 30.0
            _bound(matrix, shape.neighbours[a], shape.neighbours[b], _third_side(shape.lengths[a], shape.lengths[b], max(60.0, angle - slack)),
                   _third_side(shape.lengths[a], shape.lengths[b], min(180.0, angle + 45)))
            for here, there in ((a, b), (b, a)):
                for n, x in reach:
                    if n == shape.neighbours[there] and mol.GetBondBetweenAtoms(x, shape.neighbours[here]) is None:
                        _bound(matrix, shape.neighbours[here], x, 2.0, 100.0)
        for (a, b), angle in shape.held.items():
            if mol.GetBondBetweenAtoms(shape.neighbours[a], shape.neighbours[b]) is not None:
                continue
            theta = math.radians(angle)
            across = _third_side(shape.lengths[a], shape.lengths[b], angle)
            near = far = across
            if ring_of.get(a) != ring_of.get(b):  # however a ring turns about its axis
                turns = [_third_side(shape.lengths[a], shape.lengths[b], float(turned[i, j]))
                         for i in ring_of.get(a, [a]) for j in ring_of.get(b, [b])]
                near, far = min(turns), max(turns)
            _bound(matrix, shape.neighbours[a], shape.neighbours[b], near - (0.01 if theta > 3 else 0.05), far + 0.05)
            for here, there in ((a, b), (b, a)):  # and the neighbours' own neighbours, for any turn about the bond
                hinge = shape.neighbours[there]
                for (n, x), (arm, cosine) in reach.items():
                    if n != hinge or here in ring_of or mol.GetBondBetweenAtoms(x, shape.neighbours[here]) is not None:
                        continue
                    along = shape.lengths[there] - shape.lengths[here] * math.cos(theta) - arm * cosine
                    up, down = shape.lengths[here] * math.sin(theta), arm * math.sqrt(1 - cosine**2)
                    _bound(matrix, shape.neighbours[here], x, max(1.5, math.hypot(along, up - down) - 0.1), math.hypot(along, up + down) + 0.1)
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


def mirrored(mol: Chem.Mol, shape: Shape) -> bool:
    """Whether the molecule's coordinates have the mirror image of a shape that a drawing shows the handedness of."""
    if not shape.handed or shape.stated:
        return False
    position = mol.GetConformer().GetPositions()
    return bool((_volumes(shape.directions) * _volumes(position[list(shape.neighbours)] - position[shape.atom])).sum() < 0)


def _in_plane(points: np.ndarray) -> bool:
    return len(points) > 3 and bool(np.linalg.svd(points - points.mean(axis=0), compute_uv=False)[2] < 0.01)


def _in_line(points: np.ndarray) -> bool:
    return len(points) > 2 and bool(np.linalg.svd(points - points.mean(axis=0), compute_uv=False)[1] < 0.01)


def _has_depth(atom: Chem.Atom) -> bool:
    """Whether an atom's neighbours cannot all lie in one plane with it."""
    z, n = atom.GetAtomicNum(), atom.GetDegree()
    if n < 3:
        return False
    sites = _sites(atom) if z in METALS or z in MAIN_GROUP else None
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
    for bond in mol.GetBonds():
        a, b = bond.GetBeginAtom(), bond.GetEndAtom()
        length = (conf.GetAtomPosition(a.GetIdx()) - conf.GetAtomPosition(b.GetIdx())).Length()
        if abs(length / bond_length(a, b.GetIdx()) - 1) > DRAWN:
            return True
    sp3 = [a.GetHybridization() == Chem.HybridizationType.SP3 and a.GetAtomicNum() not in METALS for a in mol.GetAtoms()]
    folded = any(len(ring) > 3 and any(sp3[a] and sp3[b] for a, b in zip(ring, ring[1:] + ring[:1], strict=True)) for ring in mol.GetRingInfo().AtomRings())
    return folded or any(map(_has_depth, mol.GetAtoms()))


def misshapen(mol: Chem.Mol) -> bool:
    """Whether the neighbours of some atom are nowhere near its shape: a non-metal's four or more in one plane, two at less
    than half the angle they should have, or all of them far from every place it has for them (``_out_of_shape``)."""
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
    square = atom.GetAtomicNum() in PLATINUM_GROUP and len(shape.neighbours) == 4 and _in_plane(shape.directions)
    return off > 30.0 and (square or float(np.mean(np.abs(lengths / np.array(shape.lengths) - 1))) > 0.1)


#: GFN2-xTB's angles about an atom with more than four electron pairs are within 12° of VSEPR's (IF₅ 12.0, SF₄ 8.3), but for
#: three molecules it folds into square pyramids: SOF₄ (17°), SeF₄ (21°) and TeF₄ (23°), all measured to have VSEPR's shape.
STRAYED = 15.0


def _hypervalent(atom: Chem.Atom) -> bool:
    """More than four electron pairs, and no ring that has a say in the angles."""
    return atom.GetAtomicNum() in MAIN_GROUP and atom.GetAtomicNum() not in METALS and not atom.IsInRing() and _electron_pairs(atom) > 4


def strayed(mol: Chem.Mol) -> list[str]:
    """The atoms with more than four electron pairs whose neighbours are not where VSEPR has them, as the app names them (Se1)."""
    out = []
    for atom in filter(_hypervalent, mol.GetAtoms()):
        shape = shape_of(atom)
        if shape is None or not shape.held or any(n.GetAtomicNum() in METALS for n in atom.GetNeighbors()):
            continue
        if _off(_seen(mol, shape)[0], as_embedded(mol, shape), list(shape.held)) > STRAYED:
            out.append(f"{atom.GetSymbol()}{shape.atom + 1}")
    return out


def furthest_off(mol: Chem.Mol) -> float:
    """How far (``_off``) the atom furthest from its shape is from it."""
    held = [s for s in shapes(mol) if s.held and not s.side_on]
    return max((_off(_seen(mol, s)[0], as_embedded(mol, s), list(s.held)) for s in held), default=0.0)


def flat_peroxide(mol: Chem.Mol) -> bool:
    """Hydrogen peroxide with its atoms in one plane, a saddle point that an optimisation does not leave."""
    return [a.GetAtomicNum() for a in mol.GetAtoms() if a.GetDegree() == 2] == [8, 8] and _in_plane(mol.GetConformer().GetPositions())


def lone_pair_shape(atom: Chem.Atom) -> bool:
    """A see-saw or a T (SF₄, PhICl₂): five pairs with one or two of them lone. No force field here knows these: MMFF94
    takes the sulfur of SF₄ for a sulfate's, UFF makes a tetrahedron of TeCl₄."""
    return atom.GetAtomicNum() in MAIN_GROUP and atom.GetDegree() in (3, 4) and _electron_pairs(atom) == 5


def crowded(atom: Chem.Atom) -> bool:
    """An atom with more neighbours than any MMFF94 has a type for: RDKit takes silicon with up to eight."""
    return atom.GetDegree() > (1 if atom.GetAtomicNum() == 1 else 4)


def trigonal(atom: Chem.Atom) -> bool:
    """A sulfur, phosphorus or silicon with three neighbours and no electrons left (SO₃, PO₃⁻, a silyl cation), which lies in
    one plane with them. MMFF94 makes a pyramid of it."""
    z = atom.GetAtomicNum()
    return (z > 10 and z in MAIN_GROUP and z not in METALS and atom.GetDegree() == 3
            and MAIN_GROUP[z] - atom.GetFormalCharge() - _electrons_used(atom) == 0)


def pyramid(atom: Chem.Atom) -> bool:
    """Whether an atom has three neighbours under a lone pair (NH₃, CH₃⁻), which nothing beside it takes up as boron,
    silicon or a double bond would."""
    alone = atom.GetHybridization() == Chem.HybridizationType.SP3 and not atom.GetTotalNumHs() and not atom.GetNumRadicalElectrons()
    return atom.GetDegree() == 3 and alone and all(b.GetAtomicNum() in HALOGENS | {1, 6, 7, 8} for b in atom.GetNeighbors())


def open_carbon(atom: Chem.Atom) -> bool:
    """A carbon with an open valence that is bent (a carbene, a vinyl or an acyl radical) or a pyramid (CH₃⁻). MMFF94 takes
    any carbon with two neighbours for an alkyne's and any with three for an alkene's."""
    if atom.GetAtomicNum() != 6 or atom.GetIsAromatic() or atom.GetFormalCharge() > 0:
        return False
    if atom.GetDegree() == 3:
        return pyramid(atom)
    return bool(atom.GetDegree() == 2 and sum(b.GetBondTypeAsDouble() for b in atom.GetBonds()) - atom.GetFormalCharge() < 4)


#: UFF gives these a straight angle, by a formula that has no other: RDKit's energy for a bent one is 10⁹ kcal/mol.
STRAIGHT_IN_UFF = {3, 11, 19, 37, 55, 87, 9, 17, 35, 53, 85, 47, 80}


def _uff_angles(atom: Chem.Atom) -> tuple[float, ...]:
    """The angles at which RDKit's UFF terms for an atom are lowest."""
    hybrid = atom.GetHybridization()
    periodic = {Chem.HybridizationType.SP: (180.0,), Chem.HybridizationType.SP2: (120.0,), Chem.HybridizationType.SP3D2: (90.0, 180.0)}
    if hybrid in periodic:
        return periodic[hybrid]
    a, b = (n.GetIdx() for n in list(atom.GetNeighbors())[:2])
    typed = rdForceFieldHelpers.GetUFFAngleBendParams(atom.GetOwningMol(), a, atom.GetIdx(), b)
    rest = 180.0 if atom.GetAtomicNum() in STRAIGHT_IN_UFF else float(typed[1]) if typed else 109.47
    if hybrid == Chem.HybridizationType.SP3D and atom.GetDegree() == 5 and rest < 179.0:
        return 90.0, 120.0, 180.0
    return (rest,)


def uff_fits(atom: Chem.Atom) -> bool:
    """Whether UFF, where it has a type for the atom, has one for its shape: the angles its terms prefer are the shape's. It
    knows a metal as a tetrahedron (zinc) or by right angles (iron, the lanthanides), whatever its ligands are: it folds
    FeCl₄⁻, buckles a zinc porphyrin and pulls the legs of (C₆H₆)Cr(CO)₃ out of place."""
    z, n = atom.GetAtomicNum(), atom.GetDegree()
    if n < 2:
        return True
    if z not in STRAIGHT_IN_UFF and z in MAIN_GROUP and _electron_pairs(atom) <= 4 and (z not in METALS or _electron_pairs(atom) > n):
        # An ordinary atom, or a heavy one under a lone pair (BiCl₃ has 97°, UFF 90° and VSEPR 109.5°). Phosphorus is a pyramid
        # in UFF, whatever its type.
        return not (z in (15, 33, 51) and trigonal(atom))
    shape = shape_of(atom)
    if shape is None or (not shape.held and z in STRAIGHT_IN_UFF):  # a small ring's angle is not straight: Al₂Cl₆
        return False
    rest = _uff_angles(atom)
    off = [min(abs(angle - r) for r in rest) for angle in shape.held.values()]
    return math.sqrt(sum(x * x for x in off) / max(1, len(off))) < STRAYED


#: Stands in, while a structure is tidied, for an element UFF cannot do: UFF takes it with any number of bonds.
STAND_IN = 12


def tidy(mol: Chem.Mol, found: list[Shape], turns: Sequence[conformers.Turn] = ()) -> float | None:
    """A short UFF minimisation in place with the shapes held, and their bonds at their lengths. An atom UFF cannot do
    (platinum, xenon, the sulfur of SF₆) is stood in for. ``turns``: torsion angles held as well. Returns the energy, good
    for comparing forms of the same molecule only; None where UFF knows an atom besides those not."""
    found = [as_embedded(mol, s) for s in found]
    work = loosened(mol, found)
    unknown = [s for s in found if mol.GetAtomWithIdx(s.atom).GetAtomicNum() in STRAIGHT_IN_UFF and not uff_fits(mol.GetAtomWithIdx(s.atom))]
    if not rdForceFieldHelpers.UFFHasAllMoleculeParams(work):
        unknown = [s for s in found if s in unknown or any(
            rdForceFieldHelpers.GetUFFBondStretchParams(mol, s.atom, n) is None for n in s.neighbours)]
    for shape in unknown:
        work.GetAtomWithIdx(shape.atom).SetAtomicNum(STAND_IN)
    work.UpdatePropertyCache(strict=False)
    if not rdForceFieldHelpers.UFFHasAllMoleculeParams(work):
        return None
    ff = rdForceFieldHelpers.UFFGetMoleculeForceField(work, ignoreInterfragInteractions=False)
    ff.Initialize()
    for shape in found:
        for n, length in zip(shape.neighbours, shape.lengths, strict=True):
            ff.UFFAddDistanceConstraint(shape.atom, n, False, length, length, 20000.0 if shape.side_on else 5000.0)
        if not shape.side_on:
            for (a, b), angle in shape.held.items():
                ff.UFFAddAngleConstraint(shape.neighbours[a], shape.atom, shape.neighbours[b], False, angle - 0.5, min(180.0, angle + 0.5), 1.0)
            continue
        # As distances: UFF's angle constraints between so many neighbours, some of them opposite each other, end anywhere.
        for (a, b), angle in (shape.held | shape.loose).items():
            low, high = (angle, angle) if (a, b) in shape.held else (max(0.0, angle - 30.0), min(180.0, angle + 30.0))
            near, far = (_third_side(shape.lengths[a], shape.lengths[b], x) for x in (low, high))
            ff.UFFAddDistanceConstraint(shape.neighbours[a], shape.neighbours[b], False, near, far, 500.0)
        for site in shape.side_on:
            for a, b in itertools.combinations(site, 2):
                if work.GetBondBetweenAtoms(a, b) is not None:
                    held = held_bond(mol.GetAtomWithIdx(a), mol.GetAtomWithIdx(b))
                    ff.UFFAddDistanceConstraint(a, b, False, held, held, 5000.0)
    for atoms, degrees in turns:
        ff.UFFAddTorsionConstraint(*atoms, False, degrees - 5.0, degrees + 5.0, 1.0)
    ff.Minimize(maxIts=500)
    mol.GetConformer().SetPositions(work.GetConformer().GetPositions())
    return float(ff.CalcEnergy())
