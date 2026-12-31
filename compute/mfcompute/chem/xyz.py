"""The molecules behind an XYZ file, which holds elements and positions and nothing else.

Every program writes these files in its own way, and a file can hold many structures, as an optimisation's path does (``frames``).

Bonds follow from the distances (RDKit's ``DetermineConnectivity``, without those it sees across a small ring). Bond orders and
formal charges follow from the bonds: of all structures that give every atom a normal valence, the likeliest one (see ``lewis``).
Where the file states its total charge, it is the likeliest one of that charge. Where it does not, each molecule (each set of
bonded atoms) gets the charge it most likely has: the nitrogen of an ammonium has four neighbours, a carboxylate two oxygens
of one each, a guanidinium three nitrogens and no lone pair to spare, and a nitroxide is a radical and no ion.

A metal's bonds are not of that kind, so its ligands are read without it and joined to it again: through an
unpaired electron (a plain bond), or a lone pair (one that leaves the donor with + and the metal with -). The
complex as a whole is taken as neutral if that leaves the metal with a usual oxidation number, and else as the
ion in which it has one: six cyanides around iron are ferricyanide, six waters around zinc a dication.

Sodium, calcium and their like are ions beside whatever they touch. A file that holds ions and states no charge is
a salt: what is missing to make it neutral belongs to a radical (CH₃O• beside Na⁺ is methoxide) or a metal.

Files from X-ray work often hold no hydrogens. Then the lengths of the bonds decide which are double, and the hydrogens are
left for the reader of the molecule to add.
"""

from __future__ import annotations

import math
import re
from collections import defaultdict, deque
from collections.abc import Callable, Collection, Iterator
from dataclasses import dataclass
from functools import cached_property
from itertools import combinations

import numpy as np
from rdkit import Chem
from rdkit.Chem import rdDetermineBonds

from ..data import elements
from ..rpc import CHEMISTRY_ERROR, RpcError
from . import donors, large, lookalikes, radicals, valence
from .lewis import CENTRAL, CHALCOGENS, HALOGENS, OUTER, TRIPLE, USED, Lewis, Pair, Shape, Skeleton
from .lewis import pair as _pair

PNICTOGENS = {7, 15, 33}
HOLD_BY_THEMSELVES = {15, 16, 33, 34}
#: Electrons a metal has for plain bonds: with more bonds than that it is an anion (MnO₄⁻, CrO₄²⁻, ZnCl₄²⁻, AlF₆³⁻). The
#: late transition metals, which seldom use all of theirs, are left out.
VALENCE_ELECTRONS = {
    **dict.fromkeys((3, 11, 19, 37, 55), 1),
    **dict.fromkeys((4, 12, 20, 38, 56, 30, 48, 80), 2),
    **dict.fromkeys((13, 31, 49, 81, 21, 39, *range(57, 72)), 3),
    **dict.fromkeys((50, 82, 22, 40, 72), 4),
    **dict.fromkeys((83, 23, 41, 73), 5),
    **dict.fromkeys((24, 42, 74, 92), 6),
    **dict.fromkeys((25, 43, 75), 7),
    26: 6,  # ferrate
    **dict.fromkeys((44, 76), 8),
}
S_BLOCK = {3, 11, 19, 37, 55, 4, 12, 20, 38, 56}
P_BLOCK = {13, 31, 49, 81, 50, 82, 83}
GROUP_13 = {5, 13, 31, 49}
MOST_BONDS = 8  # for each atom of a structure: seven where every one has fourteen neighbours, as in solid iron or sodium
BRIDGE = 2.0  # Å: the longest bond of a bridging hydrogen (B-H 1.33, Al-H 1.75, Ga-H 1.71)
LINE = 155.0  # degrees, from which an atom's two bonds are in a line
#: How far from a single bond's length (0) to a double one's (1) a bond must be to be a multiple one, if not 0.4 (C–C 1.44 Å).
SHORT_FROM = {(6, 7): 0.3, (6, 8): 0.55, (7, 7): 0.25, (7, 8): 0.1, (6, 16): 0.35, (6, 34): 0.35}  # C–N 1.40, C–O 1.30, N–N 1.365, N–O 1.32, C–S 1.72 Å
#: How much longer than a single bond the distance of two atoms with a common neighbour is when they have no bond: those across a
#: ring of four (1.87 Å in bicyclo[1.1.1]pentane, 1.60 with a bond in propellane). Less where it would be an atom's fifth bond.
ACROSS, ACROSS_FIFTH = 1.2, 1.05
#: How much more stretched than its bond to a carboxylate's oxygen a metal's distance to the carbon behind that is; to the second
#: carbon of an alkyl group; and, the least, to the sulfur behind a sulfinate's oxygen. Of an alkene's two carbon atoms neither is.
BEYOND, BEYOND_CARBON, BEYOND_LIGHTER = 1.08, 1.2, 1.0
ACROSS_METALS = 1.12  # the same for two transition metals: Fe–Fe is 1.09 in Fe₂(CO)₉, 1.16 in an iron–sulfur cluster
MOST_NEIGHBOURS = {1: 1, 6: 4, 7: 4, 8: 3}
#: Flat rings: the mean turn about their bonds (degrees) by size, how far what is bound to them may be from their plane (Å), the
#: least angle in a ring of six that is no CH₂ group's, and how long a multiple bond may be in a ring of five (0: a single bond's
#: length, 1: a double one's). In 106 aromatic rings of ligands in the Protein Data Bank the turn is 0.6° in the middle and 6° at most,
#: the distance 0.03 and 0.22 Å.
FLAT, ASIDE, BENT, LONGEST = {5: 7.5, 6: 10.0}, 0.4, 115.5, 0.2
LEVEL = 0.2  # Å, how far an sp² atom may be from the plane of its three neighbours: there 0.06 at most in 95 of 100, an sp³ one 0.40 at least
WIDE = 118.0
TWIST = 0.7  # the cosine of 45°, which no double bond of a chain or an ordinary ring is twisted by
LIKE_SINGLE = 0.3  # both bonds of a quinone's C=O carbon in the ring (1.48 Å); an aromatic ring's are 0.6
BY_SHAPE = 0.5  # what a bond that only the shape speaks for counts for beside short ones
MANY_RINGS = 12
ALIKE = 0.5  # how much better than another form one must fit the lengths to be sure: 0.05 Å between an amidinium's two C–N bonds
TRIES = 200  # after so many forms (in a graphene flake) a charge or an unpaired electron is not tried in other places again
PARTED = 1.6  # times a single bond's length: how far two atoms with an unpaired electron each can be and still share them
METALS = {*VALENCE_ELECTRONS, *range(21, 32), *range(39, 51), *range(57, 84), *range(87, 104)}
CARBON_BOUND = {3, 4, 12}  # the s-block metals with bonds of their own to carbon and hydrogen: butyllithium, a Grignard reagent
#: The least and the most electrons a metal has given away in its complexes, whatever their number of ligands; with up to four of
#: them; and with more. The metals left out show too many oxidation numbers to tell.
ALWAYS = {
    47: (1, 1), **dict.fromkeys((30, 48, 80), (2, 2)), **dict.fromkeys((13, 31, 49, 21, 39, *range(57, 72)), (3, 3)), 58: (3, 4), **dict.fromkeys((40, 72), (4, 4)),
    81: (1, 3), **dict.fromkeys((50, 82), (2, 4)), 83: (3, 5),
}
FEW = {25: (2, 2), 26: (2, 3), 27: (2, 2), 28: (2, 2), 29: (1, 2), 45: (1, 1), 46: (2, 2), 77: (1, 1), 78: (2, 2), 79: (3, 3)}
MANY = {
    22: (3, 4), 23: (3, 5), 24: (3, 3), 25: (2, 3), 26: (2, 3), 27: (2, 3), 28: (2, 2), 29: (2, 2), 43: (3, 4), 44: (2, 4), 45: (3, 3), 46: (2, 4), 75: (3, 4),
    76: (2, 4), 77: (3, 4), 78: (4, 4), 79: (3, 3),
}
OXO = {22: 4, 23: 4, 92: 6}  # titanyl, vanadyl and uranyl ions
MOST_TO_FLUORINE = {24: 5, 25: 4, 26: 3, 27: 3, 28: 4, 29: 3, 43: 6, 44: 6, 45: 6, 46: 4, 75: 7, 76: 7, 77: 6, 78: 6, 79: 5}  # PtF₆ is no anion
#: The same in all their salts, for the charge that is left when the other ions are known.
RANGE = {
    **ALWAYS, 22: (2, 4), 23: (2, 5), 24: (2, 6), 25: (2, 7), 26: (2, 6), 27: (1, 4), 28: (1, 4), 29: (1, 3), 42: (2, 6), 43: (1, 7), 44: (2, 8), 45: (1, 4), 46: (2, 4),
    50: (2, 4), 62: (2, 3), 63: (2, 3), 70: (2, 3), 74: (2, 6), 75: (1, 7), 76: (2, 8), 77: (1, 5), 78: (2, 4), 79: (1, 3), 81: (1, 3), 82: (2, 4), 83: (3, 5), 92: (3, 6),
}
TRIVALENT = 2.04  # Å: cobalt(III)'s bonds to nitrogen are shorter (1.96 in hexaamminecobalt), those of cobalt(II) longer (2.1 and more)
#: Small molecules that are anions far more often than radicals: CN⁻, N₃⁻, OCN⁻, SCN⁻, SeCN⁻, N(CN)₂⁻, C(CN)₃⁻.
PSEUDOHALIDES = {(6, 7), (7, 7, 7), (6, 7, 8), (6, 7, 16), (6, 7, 34), (6, 6, 7, 7, 7), (6, 6, 6, 6, 7, 7, 7)}
CYANIDE = 1.25  # the same for the bond between them (0: single, 1: double)
#: By how much (Å) an acid's bonds to two atoms of oxygen, sulfur or selenium differ: by 0.12 and more in 28 acids by GFN2-xTB, by 0.04 at
#: most in their ions.
UNEVEN = 0.075
NITRITE, NITRONIUM = 125.0, 160.0  # degrees: O–N–O is 115 in nitrite, 134 in nitrogen dioxide, 180 in the nitronium ion
STEEP = 0.25  # Å, how far an atom with three neighbours is at least from their plane where it has a lone pair (sulfite 0.5)
#: Two neighbours are across an atom from each other at more than this angle (degrees): at 150 to 180 in seesaws, 145 or less in a pentagon.
OPPOSITE = 147.0
#: The lone pairs of an atom by the number of its neighbours, and how many pairs of them are across from each other.
SHAPES = {(2, 0): 2, (2, 1): 3, (3, 0): 1, (3, 1): 2, (4, 0): 0, (4, 1): 1, (4, 2): 2, (5, 0): 2, (5, 1): 0, (5, 2): 1}
#: The mean angle (degrees) between three bonds of silicon, germanium, tin and lead, below which there is a lone pair as well: 91 to 101
#: in anions, 106 to 111 in radicals by B3LYP. GFN2-xTB has 101 to 104 in those of hydrides and alkyls (the second limit).
STEEPER, STEEPER_CARBON = 104.0, 101.0
#: Four bonds that point to one side leave the other to a lone pair: the length of the sum of the unit vectors along them. By B3LYP it is
#: 1.2 to 1.6 in seesaws (1.0 with an unpaired electron), 0.5 at most around the sulfur and phosphorus of 300 sulfones and phosphates.
LEANING = 0.56
#: By how much (Å) an atom's bonds to halogens are longer than single ones, on average, where it has kept a lone pair and its shape
#: does not tell: by its neighbours, then by its element or its outer electrons, to fluorine and to the others. In crystals SnCl₆²⁻
#: has 0.03, SnCl₆⁴⁻ 0.39; SbCl₆⁻ -0.03, SbCl₆³⁻ 0.26; IF₆⁺ -0.21, IF₆⁻ 0.01. Calculated, PbCl₄ has 0.05 and PbBr₄²⁻, a tetrahedron too,
#: 0.26; SbCl₄⁺ -0.10 and BiCl₄⁻ 0.13. A square pyramid of five is also the way of PF₅ (-0.18) and SnCl₅⁻ (0.05) from one trigonal
#: bipyramid to another; SbF₅²⁻ has 0.01, SbCl₅²⁻ 0.18, PbCl₅³⁻ 0.28. In group 16 six of the others always leave a pair: there is SeCl₆²⁻
#: and no SeCl₆. Silicon and phosphorus never have one beside five halogens, nor they and sulfur beside six: SF₆⁻ is a radical.
KEPT: dict[int, dict[int, tuple[float, float]]] = {
    4: {4: (0.15, 0.15), 5: (0.06, 0.06), 15: (math.inf, math.inf)},
    5: {4: (math.inf, 0.245), 5: (-0.06, 0.11), 14: (math.inf, math.inf), 15: (math.inf, math.inf), 83: (-0.06, -1.0)},
    6: {
        4: (math.inf, 0.305), 5: (0.0, 0.17), 6: (0.0, -1.0), 7: (0.03, -1.0), 53: (-0.05, -1.0), 83: (0.0, -1.0),
        **dict.fromkeys((14, 15, 16), (math.inf, math.inf)),
    },
}
#: The same for seesaws of phosphorus and arsenic and square pyramids of sulfur and selenium, which are radicals below it (PCl₄ -0.01 to
#: 0.03, PF₄ -0.19 to -0.12, SF₅ -0.07 to -0.04) and anions above it (0.06 to 0.18, -0.08 to -0.04, 0.03 to 0.06).
PAIRED = {(4, 15): (-0.11, 0.045), (4, 33): (-0.05, 0.045), (5, 16): (0.0, -1.0), (5, 34): (0.0, -1.0)}

BOND_TYPES = {1: Chem.BondType.SINGLE, 2: Chem.BondType.DOUBLE, 3: Chem.BondType.TRIPLE}


#: All of RDKit's checks but the step that makes a donor's bond to a metal a coordinate one: ``Reader.bind`` decides on those.
CHECKS = Chem.SanitizeFlags.SANITIZE_ALL ^ Chem.SanitizeFlags.SANITIZE_CLEANUP_ORGANOMETALLICS


def _read_off(mol: Chem.Mol, atoms: list[int]) -> Lewis | None:
    """The structure RDKit holds, in the file's numbering; None where a valence is impossible."""
    donors.oxides(mol)
    try:
        valence.perceive(mol, CHECKS)
        Chem.Kekulize(mol, clearAromaticFlags=True)
    except Exception:
        return None
    return Lewis(
        orders={_pair(atoms[b.GetBeginAtomIdx()], atoms[b.GetEndAtomIdx()]): round(b.GetBondTypeAsDouble()) for b in large.bonds(mol)},
        charges={atoms[a.GetIdx()]: a.GetFormalCharge() for a in mol.GetAtoms() if a.GetFormalCharge()},
        unpaired={atoms[a.GetIdx()]: a.GetNumRadicalElectrons() for a in mol.GetAtoms() if a.GetNumRadicalElectrons()},
    )


def refuse_crowds(mol: Chem.Mol | None, positions: np.ndarray) -> None:
    """Atoms on top of each other are no structure, and to sort out what they are bonded to would take hours and all the memory
    there is. ``mol`` has the bonds that the distances show; RDKit gives none for a file in which an atom has over 127."""
    if mol is not None and mol.GetNumBonds() <= MOST_BONDS * mol.GetNumAtoms():
        return
    nearest = (np.inf, 0, 0)
    for i in range(len(positions) - 1):
        apart = np.linalg.norm(positions[i + 1:] - positions[i], axis=1)
        nearest = min(nearest, (float(apart.min()), i, i + 1 + int(apart.argmin())))
    distance, i, j = nearest
    raise RpcError(CHEMISTRY_ERROR, f"atoms {i + 1} and {j + 1} are only {distance:.2f} Å apart",
                   {"code": "QC_ATOMS_OVERLAP", "atoms": [i, j], "first": i + 1, "second": j + 1, "distance": round(distance, 2)})


class _Bonds:
    """Which atoms are bonded, in the order of the bonds, while that is sorted out. RDKit numbers its bonds anew whenever one goes,
    which takes half a minute for the thousands of a crystal."""

    def __init__(self, mol: Chem.Mol) -> None:
        self.numbers: list[int] = [a.GetAtomicNum() for a in mol.GetAtoms()]
        self.near: list[list[int]] = [[n.GetIdx() for n in a.GetNeighbors()] for a in mol.GetAtoms()]
        self.pairs = {_pair(b.GetBeginAtomIdx(), b.GetEndAtomIdx()): (b.GetBeginAtomIdx(), b.GetEndAtomIdx()) for b in large.bonds(mol)}

    def part(self, a: int, b: int) -> None:
        if self.pairs.pop(_pair(a, b), None):
            self.near[a].remove(b)
            self.near[b].remove(a)

    def join(self, a: int, b: int) -> None:
        self.pairs[_pair(a, b)] = a, b
        self.near[a].append(b)
        self.near[b].append(a)

    def graph(self, *, across_metal: bool = True) -> Chem.Mol:
        """The atoms with their bonds, or without those between two metals."""
        out = Chem.RWMol()
        for z in self.numbers:
            out.AddAtom(Chem.Atom(z))
        for a, b in self.pairs.values():
            if across_metal or not METALS.issuperset((self.numbers[a], self.numbers[b])):
                out.AddBond(a, b, Chem.BondType.SINGLE)
        return out.GetMol()


def _divide_bridges(bonds: _Bonds, positions: np.ndarray) -> None:
    """Two atoms of transition metals with one between them have a bond of their own only if they are as near as one makes them:
    those of Fe₂(CO)₉, not of a dichromate. Two atoms of boron, or of metals with at most three electrons for bonds, that other
    atoms hold together have none (diborane, Al₂Cl₆, (AlMe₃)₂, Li₂F₂). A hydrogen between two borons belongs to one of them, one
    between boron and sodium to the boron."""
    numbers, near = bonds.numbers, bonds.near
    hydrogens = np.array([i for i, z in enumerate(numbers) if z == 1], dtype=int)
    for a, b in list(bonds.pairs.values()):
        kinds = numbers[a], numbers[b]
        shared = set(near[a]) & set(near[b])
        if any(z not in GROUP_13 | S_BLOCK for z in kinds):
            if shared and METALS.issuperset(kinds) and np.linalg.norm(positions[a] - positions[b]) > ACROSS_METALS * single_bond(*kinds):
                bonds.part(a, b)
            continue
        apart = [np.linalg.norm(positions[hydrogens] - positions[i], axis=1) for i in (a, b)]
        between = [int(h) for h in hydrogens[np.maximum(*apart) < BRIDGE]]
        if between or shared:
            bonds.part(a, b)
        for h in between:
            for n in list(near[h]):
                bonds.part(h, n)
        for h in between:
            bonds.join(h, min((a, b), key=lambda i: (numbers[i] in S_BLOCK, len(near[i]))))


def single_bond(a: int, b: int) -> float:
    return sum(elements.covalent_radius(Chem.GetPeriodicTable().GetElementSymbol(z)) for z in (a, b))


def _part_neighbours(bonds: _Bonds, positions: np.ndarray) -> None:
    """Bonds RDKit sees between atoms that are only near each other: across a small ring, to a metal across the atom that holds it, of
    an atom that has enough without its longest one, or to a metal of one that has none left for it: the sulfur of a sulfate."""
    numbers, near = bonds.numbers, bonds.near

    def stretched(i: int, j: int) -> float:
        return float(np.linalg.norm(positions[i] - positions[j])) / single_bond(numbers[i], numbers[j])

    for a, b in list(bonds.pairs.values()):
        if (numbers[a] in METALS) != (numbers[b] in METALS):  # carbon atoms side by side on a metal do have their bonds to it
            metal, other = (a, b) if numbers[a] in METALS else (b, a)
            between = [n for n in near[other] if numbers[n] not in {1, *METALS} and n in near[metal]]
            if any(stretched(a, b) > (BEYOND_CARBON if numbers[n] == 6 else BEYOND_LIGHTER if numbers[n] < 10 < numbers[other] else BEYOND) * stretched(metal, n)
                   for n in between):
                bonds.part(a, b)
            continue
        crowded = max(len(near[a]), len(near[b])) > 4 and numbers[a] not in METALS
        if stretched(a, b) > (ACROSS_FIFTH if crowded else ACROSS) and set(near[a]) & set(near[b]):
            bonds.part(a, b)
    for i, z in enumerate(numbers):
        if z in METALS:
            continue  # how many ligands a metal takes is settled by Reader.complex: ferrocene has ten carbon atoms around its iron
        others = sorted((n for n in near[i] if numbers[n] not in METALS), key=lambda j, i=i: stretched(i, j))  # type: ignore[misc]
        for j in others[MOST_NEIGHBOURS.get(z, 9):] + ([n for n in near[i] if numbers[n] in METALS] if len(others) > 3 and z != 5 else []):
            bonds.part(i, j)


def _part_ions(bonds: _Bonds) -> None:
    """The bonds RDKit sees between an ion of an s-block metal and what it touches. A bond of its own is one of lithium or magnesium
    to carbon (not a cyanide's, nor of a ring held side on) or to a hydrogen that has no other, and then its other bonds are
    left as well: a Grignard reagent has one to its halogen. The magnesium of chlorophyll is held by four nitrogens."""
    numbers, near = bonds.numbers, bonds.near
    for metal in [i for i, z in enumerate(numbers) if z in S_BLOCK - {4}]:
        around = list(near[metal])
        ring = [n for n in around if numbers[n] == 7 and len(near[n]) == 3 and all(numbers[x] != 1 for x in near[n])]
        if all(numbers[n] in S_BLOCK for n in around) or len(ring) > 3:
            continue
        if numbers[metal] in CARBON_BOUND and any(_own_bond(bonds, n, around) for n in around):
            continue
        for n in around:
            bonds.part(metal, n)


def _own_bond(bonds: _Bonds, atom: int, around: Collection[int]) -> bool:
    """Whether an atom beside lithium or magnesium, whose neighbours are ``around``, is bound to it."""
    numbers = bonds.numbers
    others = [n for n in bonds.near[atom] if numbers[n] not in S_BLOCK]
    if numbers[atom] == 1:
        return not others
    return numbers[atom] == 6 and not set(around) & set(others) and not (len(others) == 1 and numbers[others[0]] in {7, 8})


@dataclass
class Centre:
    """A metal among its ligands."""

    used: int = 0  # electrons it has in plain bonds, those to carbon not counted
    state: int = 0  # its oxidation number: those to carbon count too, one for each ring of five atoms that holds it side on
    pairs: int = 0  # lone pairs it takes
    ligands: int = 0
    carbonyls: int = 0  # and isocyanides
    nitrosyls: int = 0
    multiple: bool = False  # an oxo, imido or carbene ligand
    classical: bool = True  # halides, water, amines, carboxylates, cyanide, nitrosyl: no carbonyl, phosphine or alkene


class Reader:
    """The atoms of one XYZ block, and which are bonded: by the bonds ``mol`` has, or else by the distances. ``others``: atoms that
    only stand for something else at the end of a single bond."""

    def __init__(self, mol: Chem.Mol, others: Collection[int] = ()) -> None:
        self.positions: np.ndarray = mol.GetConformer().GetPositions()
        self.bare = False  # whether the file leaves the hydrogens out
        self.others = others
        if mol.GetNumBonds():
            bonds = _Bonds(mol)
        else:
            seen = Chem.Mol(mol)
            rdDetermineBonds.DetermineConnectivity(seen)
            refuse_crowds(seen, self.positions)
            bonds = _Bonds(seen)
            _part_neighbours(bonds, self.positions)
            _divide_bridges(bonds, self.positions)
            _part_ions(bonds)
        self.numbers, self.near = bonds.numbers, bonds.near
        self.centres: dict[int, Centre] = defaultdict(Centre)
        self.kept: dict[int, int | None] = {}  # what ``lone_pairs`` found
        self.pieces: list[list[int]] = [sorted(piece) for piece in Chem.GetMolFrags(bonds.graph())]
        skeleton = bonds.graph(across_metal=False)  # rings through solid metal are none of a ligand's, and to find them takes minutes
        large.refuse_networks(skeleton)
        self.rings: list[tuple[int, ...]] = [tuple(ring) for ring in Chem.GetSymmSSSR(skeleton)]
        self.in_fives = {i for ring in self.rings if len(ring) == 5 for i in ring}
        self.ringed: tuple[list[int], Chem.Mol] = [], Chem.Mol()  # the piece last asked about, with its rings

    @cached_property
    def ranks(self) -> list[int]:
        """The atoms' places in an order that does not depend on the one they have in the file."""
        return list(Chem.CanonicalRankAtoms(self.part(list(range(len(self.numbers)))), breakTies=False))

    def part(self, atoms: list[int], charges: dict[int, int] | None = None) -> Chem.Mol:
        """These atoms and the bonds between them, all single."""
        rw, inside = Chem.RWMol(), {idx: k for k, idx in enumerate(atoms)}
        for idx in atoms:
            atom = Chem.Atom(self.numbers[idx])
            atom.SetNoImplicit(True)
            rw.AddAtom(atom)
        for idx, k in inside.items():
            for other in self.near[idx]:
                if other > idx and other in inside:
                    rw.AddBond(k, inside[other], Chem.BondType.SINGLE)
        for k, charge in (charges or {}).items():
            rw.GetAtomWithIdx(k).SetFormalCharge(charge)
        rw.UpdatePropertyCache(strict=False)
        return rw.GetMol()

    def solve(self, atoms: list[int], charge: int | None, prefer: Collection[int] = (), *, seldom: bool = False) -> Lewis | None:
        """The structure with this total charge, or with the likeliest, its unpaired electrons on atoms of ``prefer`` if it can have
        them there. ``seldom``: whether structures count that are hardly ever met."""
        mol, inside = self.part(atoms), {idx: k for k, idx in enumerate(atoms)}
        Chem.FastFindRings(mol)
        skeleton = Skeleton([self.numbers[i] for i in atoms], [[inside[n] for n in self.near[i] if n in inside] for i in atoms], mol.GetRingInfo().AtomRings(),
                            {inside[i] for i in atoms if self.steep(i)}, {inside[i]: n for i in atoms if (n := self.lone_pairs(i)) is not None}, seldom=seldom)
        lewis = skeleton.solve(charge, {inside[i] for i in prefer if i in inside})
        if lewis is None:
            return None
        for (a, b), order in lewis.orders.items():
            mol.GetBondBetweenAtoms(a, b).SetBondType(BOND_TYPES[order])
        for k, own in lewis.charges.items():
            mol.GetAtomWithIdx(k).SetFormalCharge(own)
        found = _read_off(mol, atoms)
        if found is None or charge not in {None, found.charge}:
            return None
        return found if prefer else self.usual(found, atoms)

    def usual(self, lewis: Lewis, atoms: list[int]) -> Lewis:
        """Of the places resonance gives an unpaired electron or a charge, the usual one. It leaves the molecule most aromatic (a
        benzyl radical's is on the CH₂, nitrophenolate's not on the nitro group, an indolylpyridinium's on the pyridine), charges
        small and few (N⁻=N⁺=N⁻, S=C=S), and is on the atom that is drawn with it: not one of a nitrile or a nitro group's oxygen, nor
        one beside a ring that can have the double bond in it (ethidium, benzimidazolyl), nor a nitrogen between two double bonds. Of
        places as good as each other the lengths of the bonds say which it is, and where they hardly differ an order that is the same
        in any file of the molecule (an imidazolium's two nitrogens)."""
        if lewis.plain:
            return lewis

        def worth(form: Lewis) -> tuple[float, ...]:
            seldom = sum(n for i, n in form.unpaired.items() if self.of_nitro(i) or self.of_nitrile(i))
            # HC≡C–CH₂•, not HC•=C=CH₂; but O=S=O⁺• in a sulfone's radical cation, not O•–S≡O⁺
            triple = sum(order == 3 and max(self.numbers[i], self.numbers[j]) < 9 for (i, j), order in form.orders.items()) if form.radical else 0
            onium = [i for i, q in form.charges.items() if q > 0 and self.numbers[i] > 6]
            ylide = sum(any(form.charges.get(n, 0) > 0 for n in self.near[i]) for i, q in form.charges.items() if q < 0)  # N⁺–O⁻ and O•, not N⁺–O• and O⁻
            if (found := self.aromatics(form, atoms)) is None:
                return (-1.0,)  # B=C=O for the B⁻–C≡O⁺ of borane carbonyl
            ringed, joined = found
            return (len(ringed) + len(joined), -sum(q * q for q in form.charges.values()), -seldom - sum(self.unusual(form, i) for i, q in form.charges.items() if q < 0), triple,
                    sum(form.orders[bond] > 1 for bond in joined), -sum(self.numbers[i] == 7 and len(self.near[i]) < 3 for i in onium), -sum(self.numbers[n] > 1 for i in onium for n in self.near[i]), ylide)

        value, tried = worth(lewis), 0
        while tried < TRIES:  # one move can make way for another: nitrotetrazolate's
            before = lewis
            starts = [(i, 0) for i, n in lewis.unpaired.items() if n]
            starts += [(i, 1 if q > 0 else -1) for i, q in lewis.charges.items() if (self.numbers[i] == 6 if q > 0 else len(self.near[i]) < 4)]
            lacking = {self.numbers[i] for i, q in lewis.charges.items() if q > 0} & {7, 8, 16}  # which another such atom may do, giving its lone pair
            starts += [(i, -1) for i in atoms if self.numbers[i] in lacking and not lewis.charges.get(i) and not lewis.unpaired.get(i)]
            for start, sign in starts:
                came = self.resonance(lewis, start)
                forms = [self.shifted(lewis, came, x, sign) for x, by in came.items() if by is not None and self.is_place(lewis, start, x, by[0], sign)]
                values = [value, *map(worth, forms)]
                value, tried = max(values), tried + len(forms)
                lewis = self.steadiest([form for form, own in zip([lewis, *forms], values, strict=True) if own == value])
            if lewis is before:
                break
        return lewis

    def steadiest(self, forms: list[Lewis]) -> Lewis:
        """Of forms as good as each other, the one the lengths of the bonds speak for; if they hardly do, the first in an order that
        is the same in any file of the molecule."""
        misfits = [self.misfit(form) for form in forms]
        close = [(sum(n * self.ranks[i] for own in (form.charges, form.unpaired) for i, n in own.items()), misfit, k)
                 for k, (form, misfit) in enumerate(zip(forms, misfits, strict=True)) if misfit < min(misfits) + ALIKE]
        return forms[min(close)[2]]

    def of_nitro(self, i: int) -> bool:
        """Whether an atom is one of a nitro group's oxygens."""
        return self.numbers[i] == 8 and any(self.numbers[n] == 7 and len(self.near[n]) == 3 and self.oxides(n) > 1 for n in self.near[i])

    def of_nitrile(self, i: int) -> bool:
        """Whether an atom is the carbon or the nitrogen of a nitrile."""
        ends = [(self.numbers[a], self.numbers[b]) for a in (i, *self.near[i]) if len(self.near[a]) == 1 for b in self.near[a] if i in {a, b} and len(self.near[b]) < 3]
        return (7, 6) in ends

    def oxides(self, i: int) -> int:
        """How many oxygen atoms have this one for their only neighbour."""
        return sum(self.numbers[n] == 8 and len(self.near[n]) == 1 for n in self.near[i])

    def misfit(self, lewis: Lewis) -> float:
        """How far the bonds' lengths are from what their orders ask for."""
        return round(sum((self.multiple(i, j) - order + 1) ** 2 for (i, j), order in lewis.orders.items() if min(self.numbers[i], self.numbers[j]) > 1), 3)

    def is_place(self, lewis: Lewis, start: int, x: int, before: int, sign: int) -> bool:
        """Whether an unpaired electron (``sign`` 0), a charge or a lone pair may move from ``start`` to ``x``, which it reaches from
        ``before``. The other oxygen of a carboxylate, nitro or phosphate group is as good a place for a charge as the one it is on."""
        if sign >= 0:
            return not sign or self.numbers[x] == 6
        if not lewis.charges.get(start):
            return self.numbers[x] == self.numbers[start] and lewis.charges.get(x, 0) > 0
        return (before != start or self.numbers[x] != self.numbers[start] or len(self.near[x]) > 1 or len(self.near[start]) > 1
                or lewis.charges[start] < -1 or bool(lewis.charges.get(x)))

    def unusual(self, lewis: Lewis, i: int) -> float:
        """How unusual a negative charge on this atom is: least on an amide's nitrogen, then on oxygen and sulfur; more on another
        nitrogen, on carbon (but less in a ring of five), and most on an oxygen beside S=C or P=C, for C⁻–S=O, and on the nitrogen
        of N⁻=C=C or N⁻=C=N, a nitrile's."""
        near = self.near[i]
        if self.numbers[i] == 6:
            return 1.5 if i in self.in_fives else 2
        if self.numbers[i] != 7:
            return 2.5 * any(self.numbers[n] in {15, 16} and self.numbers[c] == 6 and lewis.orders.get(_pair(n, c)) == 2 for n in near for c in self.near[n])
        if len(near) == 1:
            return 0.5 if self.numbers[near[0]] == 7 else 3
        if any(lewis.orders.get(_pair(n, o)) == 2 and self.numbers[n] != 7 and self.numbers[o] == 8 and len(self.near[o]) == 1 for n in near for o in self.near[n]):
            return -1
        return 0.5 if i in self.in_fives else 1

    def aromatic(self, lewis: Lewis, atoms: list[int]) -> int:
        """How many of the atoms and of the bonds are aromatic; -1 if the structure is impossible. Of two forms of protonated adenine
        that have all their atoms aromatic, one has the bond between the rings so as well."""
        found = self.aromatics(lewis, atoms)
        return -1 if found is None else len(found[0]) + len(found[1])

    def aromatics(self, lewis: Lewis, atoms: list[int]) -> tuple[set[int], set[Pair]] | None:
        """Which of the atoms and bonds are aromatic; None if the structure is impossible. In a graphene flake that is asked ring by
        ring: to try all rings joined to larger ones takes a second for each place of an electron. The rings themselves are the same
        for every place, and found once."""
        if self.ringed[0] != atoms:
            blank = self.part(atoms)
            Chem.GetSymmSSSR(blank)
            self.ringed = atoms, blank
        mol, inside = Chem.RWMol(self.ringed[1]), {i: k for k, i in enumerate(atoms)}
        for i, charge in lewis.charges.items():
            mol.GetAtomWithIdx(inside[i]).SetFormalCharge(charge)
        for (a, b), order in lewis.orders.items():
            mol.GetBondBetweenAtoms(inside[a], inside[b]).SetBondType(BOND_TYPES[order])
        try:
            Chem.Cleanup(mol)
            mol.UpdatePropertyCache(strict=True)
        except Exception:
            if valence.exceeded(mol):
                return None
        Chem.AssignRadicals(mol)
        many = mol.GetRingInfo().NumRings() > MANY_RINGS
        Chem.SetAromaticity(mol, Chem.AromaticityModel.AROMATICITY_SIMPLE if many else Chem.AromaticityModel.AROMATICITY_RDKIT)
        return ({atoms[a.GetIdx()] for a in mol.GetAtoms() if a.GetIsAromatic()},
                {_pair(atoms[b.GetBeginAtomIdx()], atoms[b.GetEndAtomIdx()]) for b in mol.GetBonds() if b.GetIsAromatic()})

    def resonance(self, lewis: Lewis, start: int) -> dict[int, Pair | None]:
        """Where an unpaired electron can go (X•–Y=Z becomes X=Y–Z•), nearest first: each atom with the X and Y it is reached by."""
        came: dict[int, Pair | None] = {start: None}
        queue = deque([start])
        while queue:
            x = queue.popleft()
            for y in self.near[x]:
                for z in self.near[y]:
                    if z not in came and lewis.orders.get(_pair(x, y)) and lewis.orders.get(_pair(y, z), 0) > 1:
                        came[z] = (x, y)
                        queue.append(z)
        return came

    @staticmethod
    def shifted(lewis: Lewis, came: dict[int, Pair | None], x: int, sign: int = 0) -> Lewis:
        """The structure with the unpaired electron, or a charge of this sign, moved to ``x``; as it was if the way there passes
        a bond twice (across a cage)."""
        out = Lewis(dict(lewis.orders), dict(lewis.charges), dict(lewis.unpaired))
        moved, one = (out.charges, sign) if sign else (out.unpaired, 1)
        moved[x] = moved.get(x, 0) + one
        while (step := came[x]) is not None:
            before, middle = step
            out.orders[_pair(middle, x)] -= 1
            out.orders[_pair(before, middle)] += 1
            x = before
        moved[x] = moved.get(x, 0) - one
        return out if all(1 <= order <= 3 for order in out.orders.values()) else lewis

    def multiple(self, i: int, j: int) -> float:
        """Where a bond's length is between a single bond's (0) and a double one's (1), by Pyykkö's radii (which make an O–O bond too
        short)."""
        single, double = (1.46, 1.21) if self.numbers[i] == self.numbers[j] == 8 else (sum(elements.covalent_radius(Chem.GetPeriodicTable().GetElementSymbol(self.numbers[k]), order) for k in (i, j)) for order in (1, 2))
        return (single - float(np.linalg.norm(self.positions[i] - self.positions[j]))) / max(0.05, single - double)

    def shortness(self, i: int, j: int) -> float:
        """The same, with 0 for a bond too long or too twisted to be a multiple one."""
        if i in self.others or j in self.others:
            return 0.0
        found = self.multiple(i, j)
        return found if found > SHORT_FROM.get(_pair(self.numbers[i], self.numbers[j]), 0.4) and not self.twisted(i, j) else 0.0

    def twisted(self, i: int, j: int) -> bool:
        """Whether the neighbours of two atoms are turned out of a plane with them: across a single bond."""
        if self.in_line(i) or self.in_line(j):
            return False
        along = self.positions[j] - self.positions[i]
        sides = [np.cross(along, self.positions[[n for n in self.near[at] if n != other and self.numbers[n] not in METALS]] - self.positions[at])
                 for at, other in ((i, j), (j, i))]
        u, v = (side / np.maximum(1e-9, np.linalg.norm(side, axis=1))[:, None] for side in sides)
        return bool((np.abs(u @ v.T) < TWIST).any())

    def angle(self, a: int, i: int, b: int) -> float:
        u, v = self.positions[a] - self.positions[i], self.positions[b] - self.positions[i]
        return float(np.degrees(np.arccos(np.clip(u @ v / (np.linalg.norm(u) * np.linalg.norm(v)), -1, 1))))

    def steep(self, i: int) -> bool:
        """Whether an atom has three neighbours and does not lie in one plane with them: it has a lone pair."""
        near = [n for n in self.near[i] if self.numbers[n] not in METALS]
        if len(near) != 3:
            return False
        a, b, c = (self.positions[n] - self.positions[i] for n in near)
        across = np.cross(b - a, c - a)
        return bool(abs(a @ across) > STEEP * np.linalg.norm(across))

    def in_line(self, i: int) -> bool:
        return len(self.near[i]) == 2 and self.angle(self.near[i][0], i, self.near[i][1]) > LINE

    def flat_rings(self) -> list[tuple[int, ...]]:
        """The rings of five and six atoms that are flat with what is bound to them, as aromatic ones are."""
        out = []
        for ring in self.rings:
            size = len(ring)
            if size not in FLAT or any(self.numbers[i] not in {6, 7, 8, 16} or len(self.near[i]) > 3 for i in ring):
                continue
            at = self.positions[list(ring)]
            along = np.roll(at, -1, axis=0) - at
            across = np.cross(along, np.roll(along, -1, axis=0))
            across /= np.maximum(1e-9, np.linalg.norm(across, axis=1))[:, None]
            turns = np.degrees(np.arccos(np.clip(np.sum(across * np.roll(across, -1, axis=0), axis=1), -1, 1)))
            normal = np.linalg.svd(at - at.mean(axis=0))[2][2]
            aside = [n for i in ring for n in self.near[i] if n not in ring and self.numbers[n] not in METALS]
            if turns.mean() < FLAT[size] and all(abs((self.positions[n] - at.mean(axis=0)) @ normal) < ASIDE for n in aside):
                out.append(ring)
        return out

    def unsaturated(self) -> tuple[dict[Pair, float], set[int]]:
        """What the shape of the molecule says about its multiple bonds, whatever their lengths, which X-ray work finds to 0.1 Å at
        best. Sure to have one is a carbon atom with three neighbours in a plane with it, or in a flat ring of six; a CH₂ group in
        such a ring shows by its angle, one in a flat ring of five by its bonds' lengths. Likely to have one is a carbon atom between
        two sure ones if its angle is wide. The bonds between those atoms, and theirs to oxygen, sulfur and nitrogen, can be
        multiple ones; each comes with what it counts for beside a short one."""
        likely: dict[Pair, float] = {}
        sure: set[int] = set()
        for ring in self.flat_rings():
            size = len(ring)
            for k, i in enumerate(ring):
                if size == 5 and self.multiple(i, ring[(k + 1) % size]) > LONGEST:
                    likely[_pair(i, ring[(k + 1) % size])] = BY_SHAPE
            if size == 6:
                carbon = [i for i in ring if self.numbers[i] == 6]
                bent = {i for k, i in enumerate(ring) if i in carbon and len(self.near[i]) == 2 and self.angle(ring[k - 1], i, ring[(k + 1) % size]) <= BENT}
                sure.update(i for i in carbon if i not in bent or (len(bent) == 1 and len(carbon) == 6))  # one CH₂ alone there would leave another
        for i, z in enumerate(self.numbers):
            near = [n for n in self.near[i] if self.numbers[n] not in METALS]
            if z == 6 and len(near) == 3:
                a, b, c = (self.positions[n] - self.positions[i] for n in near)
                across = np.cross(b - a, c - a)
                if abs(a @ across) < LEVEL * np.linalg.norm(across):
                    sure.add(i)
        between = {i for i, z in enumerate(self.numbers) if z == 6 and len(self.near[i]) == 2 and sure.issuperset(self.near[i]) and self.angle(self.near[i][0], i, self.near[i][1]) > WIDE}
        for i in sure | between:
            for n in self.near[i]:
                if n in sure | between and not self.twisted(i, n):
                    likely[_pair(i, n)] = BY_SHAPE
                elif self.numbers[n] in {7, *CHALCOGENS} and len(self.near[n]) < 2 + (self.numbers[n] == 7) and n not in self.others:
                    likely[_pair(i, n)] = max(likely.get(_pair(i, n), 0.0), self.multiple(i, n), 0.3)
        return likely, sure

    def quinoid(self) -> set[int]:
        """The atoms of rings of six carbon atoms whose bonds to both neighbours in the ring are as long as single ones."""
        return {i for ring in self.rings if len(ring) == 6 and all(self.numbers[n] == 6 for n in ring) for k, i in enumerate(ring)
                if self.multiple(i, ring[k - 1]) + self.multiple(i, ring[(k + 1) % 6]) < 2 * LIKE_SINGLE}

    def side_on(self, i: int) -> bool:
        """Whether a carbon atom is bound to a metal together with a neighbour: of a cyclopentadienyl ring, of an alkene."""
        metals = {m for m in self.near[i] if self.numbers[m] in METALS}
        return self.numbers[i] == 6 and any(self.numbers[n] == 6 and metals & set(self.near[n]) for n in self.near[i])

    def without_hydrogens(self) -> bool:
        """Whether no carbon atom has one, or there are two atoms of nitrogen or oxygen only: of hydrazine as well as N₂."""
        if len(self.numbers) == 2 and {7, 8}.issuperset(self.numbers):
            return True
        return len(self.numbers) > 1 and 6 in self.numbers and not any(z == 6 and any(self.numbers[n] == 1 for n in self.near[i]) for i, z in enumerate(self.numbers))

    def lacks_hydrogens(self) -> bool:
        """Whether a file without any hydrogen on carbon leaves them out: more than one is missing there, by its bonds' lengths and
        directions. (Of CCl₃ that cannot be told: a radical.) A carbon and a nitrogen alone are cyanide up to 1.22 Å."""
        if not self.without_hydrogens() or (sorted(self.numbers) == [6, 7] and self.multiple(0, 1) > CYANIDE):
            return False
        missing = 0
        for i in (i for i, z in enumerate(self.numbers) if z == 6):
            others = [n for n in self.near[i] if self.numbers[n] not in METALS]
            bound, best = len(self.near[i]) - len(others), max((self.shortness(i, n) for n in others), default=0.0)
            if len(others) == 1:
                missing += 0 if best > (TRIPLE if not bound else 1.2) else 3 - bound - (best > 0)
            elif len(others) == 2:
                missing += 0 if self.in_line(i) or (bound and best and not self.side_on(i)) else 2
            else:
                missing += max(0, 4 - bound - len(others) - (best > 0))
        return missing > 1

    def fits(self, lewis: Lewis, stated: bool = False) -> bool:
        """Whether a structure without hydrogens can be all there is: urea's nitrogens would have unpaired electrons, uric acid's
        double bonds that are not short enough. A salt whose ions make up for each other is, and so is an ion with the charge that
        the file states (``stated``), whose double bonds are often long: squarate, the radical anion of DDQ."""
        salt = not lewis.charge and any(len(piece) == 1 and lewis.charges.get(piece[0]) for piece in self.pieces)
        if not self.without_hydrogens() or (salt and not lewis.radical):
            return True
        if sum(lewis.unpaired.values()) > 1:
            return False
        for (i, j), order in lewis.orders.items():
            if METALS & {self.numbers[i], self.numbers[j]}:
                continue
            at, end = (i, j) if self.near[j] == [i] else (j, i)
            ends = [n for n in self.near[at] if self.numbers[n] == self.numbers[end] and self.near[n] == [at]] if self.numbers[end] in CHALCOGENS else []
            if ends and self.lost(lewis, at, ends):
                return False
            if order > 1 and not stated and (not any(self.shortness(at, n) for n in ends) if ends else self.shortness(i, j) <= 0.5):  # resonance writes it to any of them
                return False
        return True

    def lost(self, lewis: Lewis, at: int, ends: list[int]) -> bool:
        """Whether one of these atoms of oxygen, sulfur or selenium, which only the atom ``at`` holds, has lost its hydrogen. In an
        ion they are as far from it as each other, in an acid the one with the hydrogen is farther, but not as far as a single bond
        is long: so they are in an ion too where a force field that knows no resonance has placed them. And beside a double bond a
        radical's is near, a phenol's is not."""
        far = [float(np.linalg.norm(self.positions[n] - self.positions[at])) for n in ends]
        return (max(far) - min(far) > UNEVEN and max(far) < single_bond(self.numbers[at], self.numbers[ends[0]])) or (
            any(lewis.unpaired.get(n) and not self.shortness(at, n) for n in ends) and any(lewis.orders[_pair(at, n)] > 1 for n in self.near[at]))

    def heavy(self, atoms: list[int], contacts: Collection[int] = ()) -> Lewis:
        """A molecule, or a ligand bound through ``contacts``, by its heavy atoms alone."""
        inside = {idx: k for k, idx in enumerate(atoms)}
        near = [[inside[n] for n in self.near[i] if n in inside] for i in atoms]
        beside = {i for i in contacts if self.side_on(i)}  # their electrons go to the metal
        likely, sure = self.unsaturated()
        short = {(inside[i], inside[j]): s for i in atoms for j in self.near[i] if j in inside and i < j and not {i, j} & beside
                 and (s := max(self.shortness(i, j), likely.get((i, j), 0.0)))}
        skeleton = Skeleton([self.numbers[i] for i in atoms], near, [[inside[i] for i in ring] for ring in self.rings if inside.keys() >= set(ring)])
        linear = {k for k, i in enumerate(atoms) if self.in_line(i)}
        quinoid = {inside[i] for i in self.quinoid() if i in inside}
        found = skeleton.bare(Shape(short, linear, {inside[i] for i in sure if i in inside}, quinoid), {inside[i] for i in contacts})
        out = Lewis({_pair(atoms[a], atoms[b]): order for (a, b), order in found.orders.items()}, {atoms[k]: q for k, q in found.charges.items()})
        for i in contacts:  # an alkoxide, a thiolate, an alkyl or a pyrrole's nitrogen has a bond of its own to the metal
            single = all(out.orders[_pair(i, n)] == 1 for n in self.near[i] if n in inside)
            many = sum(n in inside for n in self.near[i])
            taken = sum(out.orders[_pair(i, n)] for n in self.near[i] if n in inside)
            flat = self.numbers[i] == 7 and many == 2 and any(self.shortness(i, n) for n in self.near[i] if n in inside)
            if (self.numbers[i] == 6 and taken < 4 and not out.charges.get(i)) or (single and (flat or (self.numbers[i] in CHALCOGENS and many == 1))):
                out.unpaired[i] = 1
        return out

    def molecule(self, atoms: list[int], contacts: Collection[int] = ()) -> Lewis:
        """A molecule without metals. With ``contacts`` it is a ligand, bound to a metal through these atoms: rather neutral,
        with an unpaired electron for that bond, than the ion it is on its own."""
        if self.bare and not (len(atoms) == 1 and self.numbers[atoms[0]] in HALOGENS):
            return self.heavy(atoms, contacts)
        single = _read_off(self.part(atoms), atoms)
        if single is not None and (single.plain or len(atoms) == 1) and (contacts or all(self.lone_pairs(i) is None for i in atoms)):
            return single
        if contacts and (neutral := self.solve(atoms, 0, contacts)) is not None and not any(q < 0 and self.numbers[i] == 6 for i, q in neutral.charges.items()):
            return self.with_bonds(atoms, contacts, neutral)
        if not contacts and (usual := self.small_ion(atoms)) is not None and (found := self.solve(atoms, usual)) is not None:
            return found
        return self.solve(atoms, None) or self.solve(atoms, None, seldom=True) or single or Lewis({_pair(i, j): 1 for i in atoms for j in self.near[i] if j in atoms})

    def with_bonds(self, atoms: list[int], contacts: Collection[int], lewis: Lewis) -> Lewis:
        """A ligand with a bond of its own to the metal from two atoms more, if that makes more of it aromatic: a porphyrin, a
        catecholate. Without them they would be quinones that only lend their lone pairs."""
        ends = [i for i in contacts if not lewis.unpaired.get(i) and not lewis.charges.get(i) and (
            (self.numbers[i] == 7 and i in self.in_fives) or (self.numbers[i] in CHALCOGENS and self.ends_with(i, atoms)))]
        rings = {i for ring in self.rings if set(ring) <= set(atoms) for i in ring}
        if len(ends) < 2 or (most := self.aromatic(lewis, atoms)) >= len(rings):
            return lewis
        own = [i for i, n in lewis.unpaired.items() if n]
        for more in sorted(combinations(ends, 2), key=lambda two: -float(np.linalg.norm(self.positions[two[0]] - self.positions[two[1]]))):
            found = self.capped(atoms, [*own, *more])
            if found is not None and found[1] > most:
                lewis, most = found
        return lewis

    def ends_with(self, i: int, atoms: Collection[int]) -> bool:
        return sum(n in atoms for n in self.near[i]) == 1

    def capped(self, atoms: list[int], ends: list[int]) -> tuple[Lewis, int] | None:
        """The neutral molecule with a hydrogen at each of these atoms in place of the metal, the hydrogens then taken for unpaired
        electrons, and how many of its atoms are aromatic; None if it has unpaired electrons or charges elsewhere."""
        mol, inside = Chem.RWMol(self.part(atoms)), {idx: k for k, idx in enumerate(atoms)}
        for i in ends:
            hydrogen = Chem.Atom(1)
            hydrogen.SetNoImplicit(True)
            mol.AddBond(inside[i], mol.AddAtom(hydrogen), Chem.BondType.SINGLE)
        near = [[n.GetIdx() for n in a.GetNeighbors()] for a in mol.GetAtoms()]
        Chem.FastFindRings(mol)
        lewis = Skeleton([a.GetAtomicNum() for a in mol.GetAtoms()], near, mol.GetRingInfo().AtomRings()).solve(0)
        if lewis is None or not lewis.plain:
            return None
        for (a, b), order in lewis.orders.items():
            mol.GetBondBetweenAtoms(a, b).SetBondType(BOND_TYPES[order])
        try:
            Chem.SanitizeMol(mol, CHECKS)
        except Exception:
            return None
        aromatic = sum(a.GetIsAromatic() for a in mol.GetAtoms())
        found = _read_off(mol, [*atoms, *(-1 - k for k in range(len(ends)))])
        if found is None:
            return None
        return Lewis({pair: order for pair, order in found.orders.items() if min(pair) >= 0}, {}, dict.fromkeys(ends, 1)), aromatic

    def small_ion(self, atoms: list[int]) -> int | None:
        """The charge of a molecule that is an ion by what it is made of or by its shape; None for any other."""
        made = tuple(sorted(self.numbers[i] for i in atoms))
        if made in PSEUDOHALIDES:
            return -1
        if made == (7, 8, 8) and (middle := next((i for i in atoms if self.numbers[i] == 7 and len(self.near[i]) == 2), None)) is not None:
            angle = self.angle(self.near[middle][0], middle, self.near[middle][1])
            return -1 if angle < NITRITE else 1 if angle > NITRONIUM else None
        return None

    def complex(self, atoms: list[int]) -> Lewis:
        """A molecule with metals: each ligand read without them, then bound to them again."""
        out = Lewis()
        metals = [i for i in atoms if self.numbers[i] in METALS]
        rest = [i for i in atoms if i not in metals]
        out.orders = {_pair(m, n): 1 for m in metals for n in self.near[m] if n in metals}
        for fragment in Chem.GetMolFrags(self.part(rest)):
            ligand = sorted(rest[k] for k in fragment)
            bound = {i: [m for m in self.near[i] if m in metals] for i in ligand}
            contacts = [i for i in ligand if bound[i]]
            self.note(contacts, bound)
            whole = None if self.bare else _read_off(self.part(ligand + metals), ligand + metals)
            if whole is not None and not any(whole.unpaired.get(i) for i in ligand):
                # Every atom has its valence with single bonds, those to the metals among them: halides, alkyls, η-bound rings.
                out.orders.update({pair: 1 for pair in whole.orders if pair[0] in bound or pair[1] in bound})
                for i in contacts:
                    for m in bound[i]:
                        self.centres[m].used += self.numbers[i] != 6
                        self.centres[m].state += not self.side_on(i)
                continue
            lewis = self.molecule(ligand, contacts)
            for i, j in combinations(contacts, 2):  # an alkyne or O₂ that a metal holds side on has a bond less, and two to the metal
                order = lewis.orders.get(_pair(i, j), 0)
                if set(bound[i]) & set(bound[j]) and not {i, j} & {k for k, n in lewis.unpaired.items() if n} and (
                        (order == 3 and self.numbers[i] == self.numbers[j] == 6) or (order == 2 and {self.numbers[i], self.numbers[j]} <= CHALCOGENS)):
                    lewis.orders[_pair(i, j)], lewis.unpaired[i], lewis.unpaired[j] = order - 1, 1, 1
            for i in [i for i, n in lewis.unpaired.items() if n and i not in contacts and self.numbers[i] in CHALCOGENS]:
                held = next((n for n in self.near[i] if n in contacts and not lewis.unpaired.get(n)), None)
                if held is not None and self.numbers[held] in HOLD_BY_THEMSELVES:  # a sulfinate or a phosphinite
                    lewis.orders[_pair(i, held)] += 1
                    lewis.unpaired[i], lewis.unpaired[held] = lewis.unpaired[i] - 1, 1
                elif held is not None and self.numbers[held] == 7:  # an oxime's anion, held by its nitrogen
                    self.ionise(lewis, i, bound[held][0], out)
            for start in [i for i, n in lewis.unpaired.items() if n and i not in contacts]:  # an enolate's, on its carbon: to an oxygen
                came = self.resonance(lewis, start)
                end = next((x for x in came if x in contacts and not lewis.unpaired.get(x)), None)
                lewis = lewis if end is None else self.shifted(lewis, came, end)
            if lewis.charge < 0 and contacts and self.numbers[bound[contacts[0]][0]] not in S_BLOCK:
                metal = bound[contacts[0]][0]  # an anion (sulfate) has its electrons from the metal
                out.charges[metal] = out.charges.get(metal, 0) - lewis.charge
                self.centres[metal].state -= lewis.charge
            for i in [i for i, n in lewis.unpaired.items() if n and i not in contacts and self.numbers[i] in CHALCOGENS and self.of_an_acid(i)]:
                # The anion's second charge, or that of an arm that holds nothing.
                self.ionise(lewis, i, next((bound[c][0] for c in contacts if set(self.near[c]) & set(self.near[i]) - set(metals)), None), out)
            chelated = [m for m in metals if sum(m in bound[i] for i in contacts if lewis.unpaired.get(i)) > 1]
            for i in contacts:
                self.bind(lewis, i, bound[i], out, chelated)
            out.orders.update(lewis.orders)
            out.unpaired.update(lewis.unpaired)
            out.charges.update(lewis.charges)
        for m in metals:
            if self.numbers[m] in S_BLOCK:
                if not any(m in pair for pair in out.orders):
                    out.charges[m] = VALENCE_ELECTRONS[self.numbers[m]]  # only donors around it: the ion
                elif over := min(0, VALENCE_ELECTRONS[self.numbers[m]] - self.centres[m].used):  # BeF₃⁻, MgF₃⁻
                    out.charges[m] = out.charges.get(m, 0) + over
            elif own := self.usual_charge(m):
                out.charges[m] = out.charges.get(m, 0) + own
                self.centres[m].state += own
        return out

    def ionise(self, lewis: Lewis, i: int, metal: int | None, out: Lewis) -> None:
        """An electron for the unpaired one of a ligand's atom, from the metal if one is named."""
        lewis.unpaired[i], lewis.charges[i] = 0, -1
        if metal is not None:
            out.charges[metal] = out.charges.get(metal, 0) + 1
            self.centres[metal].state += 1

    def of_an_acid(self, i: int) -> bool:
        """Whether this is one of two or more atoms at the ends of an acid's anion: of a carboxylate, a sulfate, a phosphate."""
        beside = [n for n in self.near[i] if self.numbers[n] not in METALS]
        return len(beside) == 1 and sum(self.numbers[n] in CHALCOGENS and len([x for x in self.near[n] if self.numbers[x] not in METALS]) == 1 for n in self.near[beside[0]]) > 1

    def note(self, contacts: list[int], bound: dict[int, list[int]]) -> None:
        """What a ligand with these atoms on metals says of the metals, before it is read."""
        for m in {m for metals in bound.values() for m in metals}:
            centre, on = self.centres[m], [i for i in contacts if m in bound[i]]
            beside = [i for i in on if self.side_on(i)]
            centre.ligands += len(on) - len(beside) + bool(beside)
            centre.state += len(beside) % 2
            for i in on:
                others = [n for n in self.near[i] if self.numbers[n] not in METALS]
                cyanide = len(others) == 1 and self.numbers[others[0]] == 7
                aryl = i in {k for ring in self.rings if m not in ring for k in ring}
                nitrosyl = self.numbers[i] == 7 and len(others) == 1 and self.numbers[others[0]] in {7, 8} and len(self.near[others[0]]) == 1
                centre.nitrosyls += nitrosyl
                centre.classical &= self.numbers[i] in {7, *CHALCOGENS, *HALOGENS} or (self.numbers[i] == 6 and i not in beside and (cyanide or aryl))

    def lone_pairs(self, i: int) -> int | None:
        """How many lone pairs a heavier atom of groups 14 to 18 has kept, by its shape, for they take places as neighbours do: a
        tetrahedron shows none, a seesaw one, a square two; -1 stands for an unpaired electron. None if it has as many as is usual for
        such an atom, or if its shape does not tell."""
        z, near = self.numbers[i], self.near[i]
        outer, count = OUTER.get(z, 0), len(near)
        if not outer or not CENTRAL[outer] <= count < 9:
            return None
        if i not in self.kept:
            pairs = self.pairs_shown(i, outer)
            fits = pairs is not None and (pairs < 0 or (-4 <= outer - count - 2 * pairs <= 1 and outer - 2 * pairs >= USED[outer]))
            even = count % 2 == 0 and not HALOGENS.issuperset(self.numbers[n] for n in near)  # an iodonium ion
            usual = {4: 0 if count > 3 else None, 5: 0, 6: int(count < 6), 7: (8 - count) // 2 - even, 8: None if count % 2 else (8 - count) // 2}[outer]
            self.kept[i] = pairs if fits and (pairs != usual or z in METALS) else None
        return self.kept[i]

    def pairs_shown(self, i: int, outer: int) -> int | None:
        """What the shape itself says, for ``lone_pairs``."""
        z, near = self.numbers[i], self.near[i]
        count, halogens = len(near), sum(self.numbers[n] in HALOGENS for n in near)
        kinds = {self.numbers[n] for n in near} - HALOGENS
        angles = [self.angle(a, i, b) for a, b in combinations(near, 2)]
        pairs = SHAPES.get((count, sum(angle > OPPOSITE for angle in angles)))
        if outer == 4 and count == 3:  # GeCl₃⁻ and SnMe₃⁻ are steeper pyramids than the radicals
            return 1 if sum(angles) / 3 < (STEEPER_CARBON if kinds & {1, 6} else STEEPER) else None
        donors = sum(self.gives(n, i) for n in near)
        if count == 4 and pairs != 2 and not any(self.near_too(a, b, i) for a, b in combinations(near, 2)):
            pairs = int(self.leaning(i) > LEANING)
            if not (kinds or pairs) and outer < 6:
                pairs = int(self.longer(i, KEPT[4], outer))
        if outer == 4 and 6 in kinds and count > 4:
            return 0
        if count == 5 and pairs == 1 and outer < 6 and halogens and not donors:
            pairs = int(self.longer(i, KEPT[5], outer))
        if not kinds and pairs == 1 and (count, z) in PAIRED and not self.longer(i, {z: PAIRED[count, z]}, z):
            return -1
        if count == 6:
            if donors and donors % 2 == outer % 2:  # SbCl₃ with three molecules of ammonia, IF₅ with one
                return (outer - count + donors) // 2
            if kinds and halogens < 4:
                return None
            return 1 if outer == 8 else int((outer < 6 or not kinds) and self.longer(i, KEPT[6], outer))
        if not kinds:
            return pairs if count < 7 else int(outer == 8)
        if (outer, count) == (7, 2):  # ammonia's nitrogen, iodine and chlorine are in a line, the carbon atoms of an iodonium ion not
            return pairs if kinds <= {6, 7, 8, 15, 16, 34} else None
        if (outer, count) == (5, 4) and z == 15 and not halogens:  # a phosphoranyl radical
            return -1 if pairs == 1 else None
        if count == 4:
            return pairs if outer != 4 or sum(self.numbers[n] in {1, 6} for n in near) < 3 else None
        if (outer, count) == (6, 3):
            return pairs if halogens else None
        return pairs if (outer, count) == (5, 5) and halogens and count - halogens - donors < 2 else None

    def gives(self, n: int, i: int) -> bool:
        """Whether an atom beside another has its valence without that bond, so that it has given a lone pair for it: the nitrogen of
        ammonia or pyridine."""
        z, count = self.numbers[n], len(self.near[n])
        if z == 7 and count == 3:
            for ring in self.rings:
                if n in ring and i not in ring and len(ring) in {5, 6} and all(len(self.near[x]) < 4 for x in ring):
                    return len(ring) == 6 or any(x != n and len(self.near[x]) == {7: 3, 8: 2, 16: 2}.get(self.numbers[x]) for x in ring)
        return count > {7: 3, 8: 2, 15: 3, 16: 2, 34: 2}.get(z, 9)

    def near_too(self, a: int, b: int, i: int) -> bool:
        """Whether two neighbours of an atom are in a ring of three or four with it, which draws them to one side."""
        return b in self.near[a] or bool(set(self.near[a]) & set(self.near[b]) - {i})

    def leaning(self, i: int) -> float:
        along = self.positions[self.near[i]] - self.positions[i]
        return float(np.linalg.norm((along / np.linalg.norm(along, axis=1)[:, None]).sum(axis=0)))

    def beyond_single(self, i: int, n: int) -> float:
        return float(np.linalg.norm(self.positions[n] - self.positions[i])) - single_bond(self.numbers[i], self.numbers[n])

    def longer(self, i: int, limits: dict[int, tuple[float, float]], outer: int) -> bool:
        """Whether an atom's bonds to halogens, taken together, are longer than these limits, one of which is for fluorine."""
        fluorine, others = limits.get(self.numbers[i], limits.get(outer, (math.inf, math.inf)))
        return sum(self.beyond_single(i, n) - (fluorine if self.numbers[n] == 9 else others) for n in self.near[i] if self.numbers[n] in HALOGENS) > 0

    def usual_charge(self, m: int) -> int:
        """What a metal must have besides the charges of its bonds for its oxidation number to be a usual one."""
        centre, z, kinds = self.centres[m], self.numbers[m], {self.numbers[n] for n in self.near[m]}
        if (pairs := self.lone_pairs(m)) is not None and centre.state + centre.pairs == len(self.near[m]) and (pairs or not centre.pairs or 6 in kinds):
            return OUTER[z] - 2 * pairs - centre.state  # tin, lead, bismuth
        if z in P_BLOCK and 0 < centre.state < VALENCE_ELECTRONS[z] and (VALENCE_ELECTRONS[z] - centre.state) % 2 and not (kinds & METALS or centre.classical):
            # (CH₃)₃Sn(OH₂)₂⁺ and (CH₃)₂Tl⁺, which is straight, are ions; (CH₃)₃Sn is a radical.
            return int(bool(centre.pairs) or (VALENCE_ELECTRONS[z] == 3 and self.in_line(m)))
        over = min(0, VALENCE_ELECTRONS.get(z, 99) - centre.used)
        if (over and z not in ALWAYS) or kinds & METALS or (centre.ligands < 2 and z not in ALWAYS):
            return over
        if centre.multiple:
            return max(0, OXO.get(z, 0) - centre.state) if centre.pairs else 0
        table = ALWAYS if z in ALWAYS else MANY if centre.ligands > 4 else FEW
        least, most = table.get(z, (0, VALENCE_ELECTRONS.get(z, 99)))
        if centre.carbonyls == centre.ligands and z not in P_BLOCK | {23}:  # they have 18 electrons: Co(CO)₄⁻, Mn(CO)₆⁺; but V(CO)₆ is a radical
            return {17: -1, 19: 1}.get(z - next(core for core in (68, 36, 18) if z > core) + 2 * centre.carbonyls, 0)
        if kinds == {9}:
            most = MOST_TO_FLUORINE.get(z, most) if (z, centre.ligands) != (24, 6) else most
        elif z in {25, 27} and centre.ligands < 4:
            most = 3
        elif z == 79 and centre.ligands == 2:
            least = most = 1
        elif z == 27 and centre.ligands > 4 and self.short_to_nitrogen(m):
            least = 3
        elif z == 29 and centre.ligands == 4 and max(self.angle(a, m, b) for a in self.near[m] for b in self.near[m] if a < b) > LINE:
            least = 2
        if centre.state > most + centre.nitrosyls and (table is ALWAYS or (1 not in kinds and (centre.classical or table is FEW))):
            return most + centre.nitrosyls - centre.state
        rare = z in {62, 63, 70} and centre.state == 2  # samarium(II), europium(II), ytterbium(II)
        return least - centre.state if centre.state < least and centre.pairs and centre.classical and not centre.nitrosyls and not rare else 0

    def short_to_nitrogen(self, m: int) -> bool:
        apart = [float(np.linalg.norm(self.positions[n] - self.positions[m])) for n in self.near[m] if self.numbers[n] == 7]
        return len(apart) > 2 and sum(apart) / len(apart) < TRIVALENT

    def bind(self, lewis: Lewis, i: int, metals: list[int], out: Lewis, held: Collection[int]) -> None:
        """Bind atom ``i`` of a ligand to the metals it touches with what it has: its unpaired electrons, then one lone pair.
        An atom with neither (of an η-bound ring) stays unbound, as does a donor beside an s-block metal, unless its ligand holds
        that (``held``): the magnesium of chlorophyll."""
        free, given = lewis.unpaired.get(i, 0), False
        for m in sorted(metals, key=lambda m: (self.centres[m].used, sum(m in pair for pair in out.orders))):  # Al₂Cl₆: a plain bond for each
            charge, centre = lewis.charges.get(i, 0), self.centres[m]
            if free:
                order = min(free, 3) if len(metals) == 1 else 1  # M=O, M=CR₂, M≡N
                out.orders[_pair(i, m)] = order
                centre.used += order * (self.numbers[i] != 6)
                centre.state += order * (not self.side_on(i))
                centre.multiple |= order > 1
                free -= order
            elif given or (self.numbers[m] in S_BLOCK and m not in held):
                continue
            elif charge < 0 or (charge == 0 and self.numbers[i] in HALOGENS | CHALCOGENS | PNICTOGENS):
                given = True
                partner = next((n for n in self.near[i] if lewis.charges.get(n) == 1 and lewis.orders.get(_pair(i, n)) == 3), None)
                if charge == -1 and partner is not None and self.numbers[m] not in P_BLOCK:  # carbon monoxide, an isocyanide: M=C=O
                    out.orders[_pair(i, m)] = lewis.orders[_pair(i, partner)] = 2
                    lewis.charges[i] = lewis.charges[partner] = 0
                    centre.carbonyls += 1
                else:
                    out.orders[_pair(i, m)] = 1
                    lewis.charges[i] = charge + 1
                    out.charges[m] = out.charges.get(m, 0) - 1
                    centre.pairs += 1
        lewis.unpaired[i] = free

    def ions(self, parts: list[tuple[list[int], Lewis]]) -> None:
        """s-block metals on their own beside other molecules are ions, and so are halogens (salts, ions in water), unless something
        else has unpaired electrons and nothing a positive charge: then a bond is broken in two (H• and Cl•)."""
        metals, halogens = ([(atoms[0], lewis) for atoms, lewis in parts if len(atoms) == 1 and self.numbers[atoms[0]] in kind] for kind in (S_BLOCK, HALOGENS))
        lone = {i for i, _ in metals + halogens}
        others = [(atoms, lewis) for atoms, lewis in parts if atoms[0] not in lone or len(atoms) > 1]
        if not (metals and halogens) and not any(len(atoms) > 1 or (metals and self.numbers[atoms[0]] in CHALCOGENS | PNICTOGENS) for atoms, _ in others):
            return
        loose = any(n % 2 for _, lewis in others for n in lewis.unpaired.values())  # not a lone pair, as in GeCl₂
        for i, lewis in metals:
            lewis.charges, lewis.unpaired = {i: VALENCE_ELECTRONS[self.numbers[i]]}, {}
        if not loose or sum(lewis.charge for atoms, lewis in parts if atoms[0] not in {i for i, _ in halogens}) > 0:
            for i, lewis in halogens:
                lewis.charges, lewis.unpaired = {i: -1}, {}

    def likeliest(self, charge: int | None = None, complete: bool | None = None) -> Lewis:
        """The whole file. ``complete``: whether its hydrogens are all there; None if the structure must tell (``bare`` is set if
        they are not)."""
        self.bare = self.lacks_hydrogens() if complete is None else not complete and self.without_hydrogens()
        lewis = self.read(None if self.bare else charge)
        if complete is None and not self.bare and not self.fits(lewis, stated=bool(charge) and lewis.charge == charge):
            self.bare = True
            lewis = self.read()
        return lewis

    def read(self, charge: int | None = None) -> Lewis:
        """The whole file as it stands. ``charge``: its total charge, when that is known."""
        self.centres.clear()
        parts = [(atoms, self.complex(atoms) if len(atoms) > 1 and any(self.numbers[i] in METALS for i in atoms) else self.molecule(atoms))
                 for atoms in self.pieces]
        before = {} if self.bare else self.settle(parts)
        self.ions(parts)
        missing = (charge or 0) - sum(lewis.charge for _, lewis in parts)
        for k, lewis in before.items() if charge is not None else ():  # the file's charge may say it is the radical after all
            step = lewis.charge - parts[k][1].charge
            if step * missing > 0:
                parts[k], missing = (parts[k][0], lewis), missing - step
        if missing and (charge is not None or len(parts) > 1):
            self.balance(parts, missing, charge is not None)
        out = Lewis()
        for _, lewis in parts:
            out.orders.update(lewis.orders)
            out.charges.update(lewis.charges)
            out.unpaired.update(lewis.unpaired)
        self.on_oxygen(out)
        self.join(out)
        return out

    def settle(self, parts: list[tuple[list[int], Lewis]]) -> dict[int, Lewis]:
        """Settle which molecules are radicals and which are ions (see ``radicals``), and give what those that change were taken for.
        No radical becomes an ion beside one that stays a radical: there a bond is being broken or made."""
        found = {k: radicals.settled(self, lewis, atoms) for k, (atoms, lewis) in enumerate(parts) if len(atoms) > 1 and not any(self.numbers[i] in METALS for i in atoms)}
        loose = any(found.get(k, lewis).radical and (len(atoms) > 1 or self.numbers[atoms[0]] not in HALOGENS | S_BLOCK) for k, (atoms, lewis) in enumerate(parts))
        before = {k: parts[k][1] for k, lewis in found.items() if lewis is not parts[k][1] and (lewis.radical or not loose)}
        for k in before:
            parts[k] = parts[k][0], found[k]
        return before

    def join(self, lewis: Lewis) -> None:
        """A bond that is being broken or made, in a transition state, is too long to be seen: two atoms side by side with an
        unpaired electron each share them."""
        lone = [i for i, n in lewis.unpaired.items() if n and not self.bare]
        apart = [(float(np.linalg.norm(self.positions[i] - self.positions[j])) / single_bond(self.numbers[i], self.numbers[j]), i, j)
                 for i in lone for j in lone if i < j and _pair(i, j) not in lewis.orders]
        for far, i, j in sorted(apart):
            if far < PARTED and lewis.unpaired[i] and lewis.unpaired[j] and not set(self.near[i]) & set(self.near[j]):
                lewis.orders[_pair(i, j)] = 1
                lewis.unpaired[i] -= 1
                lewis.unpaired[j] -= 1

    def balance(self, parts: list[tuple[list[int], Lewis]], missing: int, stated: bool) -> None:
        """Give the molecules of a file the charge it states, or none at all where it holds ions and states nothing: ``missing`` is
        what they lack. An electron more is an unpaired one's partner (CH₃O•, HO•) or a metal's, or makes O₂ a peroxide; one less is
        a metal's, or leaves a radical without its own (NO⁺). What a file states goes elsewhere if it must: on the first molecule that
        has a structure with it. What it does not state stays as it was."""
        for turn in ((self.pair_up, self.on_metals, self.reduce) if missing < 0 else (self.on_metals, self.pair_up)):
            missing = turn(parts, missing, stated)
        if not missing or not stated:
            return
        ions = [len(atoms) == 1 and self.numbers[atoms[0]] in S_BLOCK for atoms, _ in parts]
        for seldom in (False, True):
            for k in sorted(range(len(parts)), key=lambda k: (ions[k], not parts[k][1].radical)):
                if (found := self.with_charge(parts[k][0], parts[k][1].charge + missing, seldom=seldom)) is not None:
                    parts[k] = (parts[k][0], found)
                    return
        for atoms, lewis in parts:
            for i in atoms:
                if self.numbers[i] in METALS:
                    lewis.charges[i] = lewis.charges.get(i, 0) + missing
                    return

    def with_charge(self, atoms: list[int], total: int, *, seldom: bool = False) -> Lewis | None:
        if any(self.numbers[i] in METALS for i in atoms) and len(atoms) > 1:
            return None
        found = self.solve(atoms, total, seldom=seldom) if len(atoms) > 1 else _read_off(self.part(atoms, {0: total}), atoms)
        return found if found is not None and found.charge == total else None

    def pair_up(self, parts: list[tuple[list[int], Lewis]], missing: int, stated: bool) -> int:
        """Electrons to molecules that have unpaired ones, first those with one on another atom than carbon; or from them, if that
        leaves none unpaired. A nitroxide stays the radical it is."""
        step = 1 if missing > 0 else -1

        def places(k: int) -> set[int]:
            return {self.numbers[i] for i, n in parts[k][1].unpaired.items() if n}

        def paired(k: int) -> bool:  # GeCl₂, a carbene
            return not any(n % 2 for n in parts[k][1].unpaired.values())

        for k in sorted((k for k in range(len(parts)) if parts[k][1].radical), key=lambda k: (paired(k), places(k) <= {6})):
            atoms, lewis = parts[k]
            if not stated and any(n and self.numbers[i] == 8 and [len(self.near[x]) for x in self.near[i] if self.numbers[x] == 7] == [3] for i, n in lewis.unpaired.items()):
                continue
            while missing and lewis.radical and (found := self.with_charge(atoms, lewis.charge + step)) is not None:
                if sum(found.unpaired.values()) >= sum(lewis.unpaired.values()) or (step > 0 and found.radical):
                    break
                lewis, missing = found, missing - step
            parts[k] = (atoms, lewis)
        return missing

    def on_metals(self, parts: list[tuple[list[int], Lewis]], missing: int, stated: bool) -> int:
        """All that is missing to the transition metals, one after the other, so that their oxidation numbers become or stay usual ones;
        where the file does not state its charge only if they do."""
        of = {m: k for k, (atoms, _) in enumerate(parts) for m in atoms if self.numbers[m] in METALS - S_BLOCK}
        if not of:
            return missing
        step = 1 if missing > 0 else -1
        states = {m: self.centres[m].state for m in of}

        def strange(m: int, state: int) -> int:
            least, most = RANGE.get(self.numbers[m], (0, 9))
            return max(0, (least if self.centres[m].classical else -2) - state, state - most)

        for _ in range(abs(missing)):
            m = min(of, key=lambda m: (strange(m, states[m] + step) - strange(m, states[m]), abs(states[m] - self.centres[m].state), m))
            states[m] += step
        if not stated and any(strange(m, state) for m, state in states.items() if state != self.centres[m].state):
            return missing
        for m, k in of.items():
            atoms, lewis = parts[k]
            own = lewis.charges.get(m, 0) + states[m] - self.centres[m].state
            if len(atoms) == 1:
                parts[k] = (atoms, _read_off(self.part(atoms, {0: own}), atoms) or lewis)
            else:
                lewis.charges[m] = own
            self.centres[m].state = states[m]
        return 0

    def reduce(self, parts: list[tuple[list[int], Lewis]], missing: int, stated: bool) -> int:
        """O₂, S₂ and chains of sulfur beside sodium or barium are superoxide, peroxide and polysulfides."""
        for k in [k for k, (atoms, _) in enumerate(parts) if len(atoms) > 1 and len({self.numbers[i] for i in atoms} | {0}) == 2 and self.numbers[atoms[0]] in CHALCOGENS]:
            for most in range(max(-2, missing), 0):
                if (found := self.with_charge(parts[k][0], most)) is not None:
                    parts[k], missing = (parts[k][0], found), missing - most
                    break
        return missing

    def on_oxygen(self, lewis: Lewis) -> None:
        """The negative charge of permanganate, chromate or thiomolybdate is on its oxygen or sulfur atoms, as it is drawn: on those
        with the longest bonds."""
        for m, centre in self.centres.items():
            own = -lewis.charges.get(m, 0) - centre.pairs
            ends = [n for n in self.near[m] if self.numbers[n] in CHALCOGENS and self.near[n] == [m] and lewis.orders.get(_pair(m, n)) == 2]
            if not 0 < own <= len(ends) or len(self.near[m]) > 4:
                continue
            for n in sorted(ends, key=lambda n: -round(float(np.linalg.norm(self.positions[n] - self.positions[m])), 2))[:own]:
                lewis.orders[_pair(m, n)], lewis.charges[n] = 1, -1
                lewis.charges[m] = lewis.charges.get(m, 0) + 1


STATED = re.compile(r"(?<![\w.-])(?:total_)?charge\s*[=:]\s*\"?([+-]?\d{1,2})(?![\d.])\"?", re.IGNORECASE)


def stated_charge(title: str) -> tuple[int | None, str]:
    """The charge an XYZ file's second line states (``charge=-1``, as in extended XYZ), and that line without it. The last one
    counts: a molecule's name, which comes first, may hold such words too."""
    matches = list(STATED.finditer(title))
    if not matches:
        return None, title
    match = matches[-1]
    return int(match.group(1)), " ".join((title[: match.start()] + title[match.end() :]).split())


#: A coordinate: 1.5, .5, 1.0E-05, Fortran's 1.0D-05 and, from programs of many countries, 1,5.
NUMBER = re.compile(r"[+-]?(?:\d+[.,]?\d*|[.,]\d+)(?:[eEdD][+-]?\d{1,3})?")
SYMBOL = re.compile(r"([A-Za-z]{1,2})(?![A-Za-z])")
#: What extended XYZ says of its columns: a name, a kind and a width for each, as in ``species:S:1:pos:R:3:forces:R:3``.
PROPERTIES = re.compile(r"(?<!\w)Properties\s*=\s*\"?([^\s\"]+)", re.IGNORECASE)
FARTHEST = 1e6  # Å from the origin


@dataclass(frozen=True)
class Frame:
    """One structure of an XYZ file: its second line, and of each atom the element, the isotope (0: none stated) and the position."""

    title: str
    elements: list[tuple[str, int]]
    positions: list[tuple[float, float, float]]

    @property
    def block(self) -> str:
        rows = (f"{el} {x:.10f} {y:.10f} {z:.10f}" for (el, _), (x, y, z) in zip(self.elements, self.positions, strict=True))
        return "\n".join([str(len(self.elements)), "", *rows, ""])

    def perceive(self, charge: int | None) -> Chem.Mol | None:
        mol = perceive(self.block, charge)
        for i, (_, isotope) in enumerate(self.elements if mol is not None else ()):
            mol.GetAtomWithIdx(i).SetIsotope(isotope)  # type: ignore[union-attr]
        return mol


def _unreadable() -> RpcError:
    return RpcError(CHEMISTRY_ERROR, "Could not parse XYZ", {"code": "PARSE_FAILED", "format": "xyz"})


def _element(token: str) -> tuple[str, int]:
    """The element and isotope an atom's line names: a symbol in any case, with or without a label (C1), D or T, or an atomic
    number."""
    symbol: str | None
    if token.isdecimal():
        z = int(token[:4])
        symbol = Chem.GetPeriodicTable().GetElementSymbol(z) if 0 < z < 119 else None
    else:
        letters = SYMBOL.match(lookalikes.latin(token))
        name = letters.group().capitalize() if letters else token
        if name in ("D", "T"):
            return "H", 2 if name == "D" else 3
        symbol = elements.known_symbol(name)
    if symbol is None:
        raise RpcError(CHEMISTRY_ERROR, f"Unknown element symbol '{token[:20]}'", {"code": "UNKNOWN_ELEMENT", "element": token[:20]})
    return symbol, 0


def _columns(title: str, rows: list[list[str]]) -> tuple[int, int]:
    """In which columns the atoms have their element and their first coordinate. Beside what extended XYZ says of them, there is
    Gaussian's column between the two, 0 or -1 for every atom."""
    stated = PROPERTIES.search(title)
    if stated:
        fields, start, at = stated.group(1).split(":"), 0, dict[str, int]()
        for name, width in zip(fields[::3], fields[2::3], strict=False):
            at[name.lower()] = start
            start += int(width) if width.isdecimal() and len(width) < 4 else 1
        return at.get("species", at.get("z", 0)), at.get("pos", 1)
    frozen = all(len(row) > 4 and row[1] in ("0", "-1") and all("." in field for field in row[2:5]) for row in rows)
    return 0, 2 if frozen else 1


def _coordinate(field: str) -> float:
    value = float(re.sub("[dD]", "e", field.replace(",", "."))) if NUMBER.fullmatch(field) else math.inf
    if not abs(value) < FARTHEST:
        raise _unreadable()
    return value


def frames(text: str, check: Callable[[int], None]) -> Iterator[Frame]:
    """The structures of an XYZ file: each a number of atoms, for ``check`` to refuse, a line of text and a line for each atom,
    whose columns after the coordinates (charges, forces) are left out."""
    lines, at = text.splitlines(), 0
    while True:
        while at < len(lines) and not lines[at].strip():
            at += 1
        if at == len(lines):
            return
        count, title = lines[at].strip(), lines[at + 1].strip() if at + 1 < len(lines) else ""
        size = int(count) if count.isdecimal() and len(count) < 10 else 0
        check(size)
        rows = [line.split() for line in lines[at + 2 : at + 2 + size]]
        if not size or len(rows) < size:
            raise _unreadable()
        el, first = _columns(title, rows)
        if any(len(row) <= max(el, first + 2) for row in rows):
            raise _unreadable()
        yield Frame(title, [_element(row[el]) for row in rows], [tuple(map(_coordinate, row[first : first + 3])) for row in rows])  # type: ignore[misc]
        at += 2 + size


def title_line(name: str, charge: int, *, unsure: bool = False) -> str:
    """The second line of an XYZ file: the name, and the charge. One of 0 is left out unless the name says something of the kind
    or positions alone leave it ``unsure``: a radical can be read as an ion (see ``radicals``), and so can a molecule whose atoms
    have charges that make up for each other (the ammonia adduct of XeF₂)."""
    return f"{name} charge={charge}" if charge or unsure or stated_charge(name)[0] is not None else name


def perceive(block: str, charge: int | None = None, *, complete: bool | None = None) -> Chem.Mol | None:
    """The molecules of one XYZ block, not yet sanitised; None if the text is no XYZ block. ``charge``: its total charge, when
    that is known. ``complete``: whether the hydrogens are all there, if that is known."""
    mol = Chem.MolFromXYZBlock(block)
    if mol is None:
        return None
    reader = Reader(mol)
    lewis = reader.likeliest(charge, complete)
    out = Chem.RWMol(mol)
    for atom in out.GetAtoms():
        atom.SetFormalCharge(lewis.charges.get(atom.GetIdx(), 0))
        atom.SetNoImplicit(not reader.bare)
    for (a, b), order in sorted(lewis.orders.items()):
        out.AddBond(a, b, BOND_TYPES[order])
    return out.GetMol()
