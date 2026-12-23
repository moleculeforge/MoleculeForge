"""The molecules behind an XYZ file, which holds elements and positions and nothing else.

Bonds follow from the distances (RDKit's ``DetermineConnectivity``, without those it sees across a small ring). Bond orders and
formal charges follow from the bonds: of all structures that give every atom a normal valence, the likeliest one (see ``lewis``).
Where the file states its total charge, it is the likeliest one of that charge. Where it does not, each molecule (each set of
bonded atoms) gets the charge it most likely has: the nitrogen of an ammonium has four neighbours, a carboxylate two oxygens
of one each, a guanidinium three nitrogens and no lone pair to spare, and a nitroxide is a radical and no ion.

A metal's bonds are not of that kind, so its ligands are read without it and joined to it again: through an
unpaired electron (a plain bond), or a lone pair (one that leaves the donor with + and the metal with -). The
complex as a whole is taken as neutral, which is as much as its atoms and their positions tell.

Files from X-ray work often hold no hydrogens. Then the lengths of the bonds decide which are double, and the hydrogens are
left for the reader of the molecule to add.
"""

from __future__ import annotations

import re
from collections import deque
from collections.abc import Collection

import numpy as np
from rdkit import Chem
from rdkit.Chem import rdDetermineBonds

from ..data import elements
from .lewis import CHALCOGENS, HALOGENS, TRIPLE, Lewis, Pair, Shape, Skeleton
from .lewis import pair as _pair

PNICTOGENS = {7, 15, 33}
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
    **dict.fromkeys((26, 44, 76), 8),
}
S_BLOCK = {3, 11, 19, 37, 55, 4, 12, 20, 38, 56}
GROUP_13 = {5, 13, 31, 49}
BRIDGE = 2.0  # Å: the longest bond of a bridging hydrogen (B-H 1.33, Al-H 1.75, Ga-H 1.71)
LINE = 155.0  # degrees, from which an atom's two bonds are in a line
#: How far from a single bond's length (0) to a double one's (1) a bond must be to be a multiple one, if not 0.4 (C–C 1.44 Å).
SHORT_FROM = {(6, 7): 0.3, (6, 8): 0.55, (7, 7): 0.25, (7, 8): 0.1, (6, 16): 0.35, (6, 34): 0.35}  # C–N 1.40, C–O 1.30, N–N 1.365, N–O 1.32, C–S 1.72 Å
#: How much longer than a single bond the distance of two atoms with a common neighbour is when they have no bond: those across a
#: ring of four (1.87 Å in bicyclo[1.1.1]pentane, 1.60 with a bond in propellane). Less where it would be an atom's fifth bond.
ACROSS, ACROSS_FIFTH = 1.2, 1.05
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
PARTED = 1.6  # times a single bond's length: how far two atoms with an unpaired electron each can be and still share them
METALS = {*VALENCE_ELECTRONS, *range(21, 32), *range(39, 51), *range(57, 84), *range(87, 104)}
LONE_IONS = HALOGENS | S_BLOCK

BOND_TYPES = {1: Chem.BondType.SINGLE, 2: Chem.BondType.DOUBLE, 3: Chem.BondType.TRIPLE}


#: All of RDKit's checks but the step that makes a donor's bond to a metal a coordinate one: ``Reader.bind`` decides on those.
CHECKS = Chem.SanitizeFlags.SANITIZE_ALL ^ Chem.SanitizeFlags.SANITIZE_CLEANUP_ORGANOMETALLICS


def _read_off(mol: Chem.Mol, atoms: list[int]) -> Lewis | None:
    """The structure RDKit holds, in the file's numbering; None where a valence is impossible."""
    try:
        Chem.SanitizeMol(mol, CHECKS)
        Chem.Kekulize(mol, clearAromaticFlags=True)
    except Exception:
        return None
    return Lewis(
        orders={_pair(atoms[b.GetBeginAtomIdx()], atoms[b.GetEndAtomIdx()]): round(b.GetBondTypeAsDouble()) for b in mol.GetBonds()},
        charges={atoms[a.GetIdx()]: a.GetFormalCharge() for a in mol.GetAtoms() if a.GetFormalCharge()},
        unpaired={atoms[a.GetIdx()]: a.GetNumRadicalElectrons() for a in mol.GetAtoms() if a.GetNumRadicalElectrons()},
    )


def _divide_bridges(mol: Chem.RWMol, positions: np.ndarray) -> None:
    """Two atoms of boron, or of metals with at most three electrons for bonds, that other atoms hold together have no bond of
    their own (diborane, Al₂Cl₆, (AlMe₃)₂, Li₂F₂). A hydrogen between two borons belongs to one of them (see ``donors``)."""
    for a, b in [(b.GetBeginAtomIdx(), b.GetEndAtomIdx()) for b in mol.GetBonds()]:
        if any(mol.GetAtomWithIdx(i).GetAtomicNum() not in GROUP_13 | S_BLOCK for i in (a, b)):
            continue
        apart = np.linalg.norm(positions - positions[a], axis=1), np.linalg.norm(positions - positions[b], axis=1)
        between = [h.GetIdx() for h in mol.GetAtoms() if h.GetAtomicNum() == 1 and max(d[h.GetIdx()] for d in apart) < BRIDGE]
        if between or {n.GetIdx() for n in mol.GetAtomWithIdx(a).GetNeighbors()} & {n.GetIdx() for n in mol.GetAtomWithIdx(b).GetNeighbors()}:
            mol.RemoveBond(a, b)
        for h in between:
            for n in list(mol.GetAtomWithIdx(h).GetNeighbors()):
                mol.RemoveBond(h, n.GetIdx())
        for h in between:
            mol.AddBond(h, min((a, b), key=lambda i: mol.GetAtomWithIdx(i).GetDegree()), Chem.BondType.SINGLE)


def single_bond(a: int, b: int) -> float:
    return sum(elements.covalent_radius(Chem.GetPeriodicTable().GetElementSymbol(z)) for z in (a, b))


def _part_neighbours(mol: Chem.RWMol, positions: np.ndarray) -> None:
    """Bonds RDKit sees between atoms that are only near each other: across a small ring, or of an atom that has enough without
    its longest one."""
    def stretched(i: int, j: int) -> float:
        return float(np.linalg.norm(positions[i] - positions[j])) / single_bond(*(mol.GetAtomWithIdx(k).GetAtomicNum() for k in (i, j)))

    for a, b in [(b.GetBeginAtomIdx(), b.GetEndAtomIdx()) for b in mol.GetBonds()]:
        ends = [mol.GetAtomWithIdx(i) for i in (a, b)]
        if len({e.GetAtomicNum() in METALS for e in ends}) > 1:  # carbon atoms side by side on a metal do have their bonds to it
            continue
        crowded = max(e.GetDegree() for e in ends) > 4 and ends[0].GetAtomicNum() not in METALS
        if stretched(a, b) > (ACROSS_FIFTH if crowded else ACROSS) and set.intersection(*({n.GetIdx() for n in e.GetNeighbors()} for e in ends)):
            mol.RemoveBond(a, b)
    for atom in mol.GetAtoms():
        if atom.GetAtomicNum() in METALS:
            continue  # how many ligands a metal takes is settled by Reader.complex: ferrocene has ten carbon atoms around its iron
        i, most = atom.GetIdx(), MOST_NEIGHBOURS.get(atom.GetAtomicNum(), 9)
        near = [n.GetIdx() for n in atom.GetNeighbors() if n.GetAtomicNum() not in METALS]
        for j in sorted(near, key=lambda j: stretched(i, j))[most:]:
            mol.RemoveBond(i, j)


class Reader:
    """The atoms of one XYZ block, and which are bonded: by the bonds ``mol`` has, or else by the distances. ``others``: atoms that
    only stand for something else at the end of a single bond."""

    def __init__(self, mol: Chem.Mol, others: Collection[int] = ()) -> None:
        skeleton = Chem.RWMol(mol)
        self.numbers: list[int] = [a.GetAtomicNum() for a in mol.GetAtoms()]
        self.positions: np.ndarray = mol.GetConformer().GetPositions()
        self.bare = False  # whether the file leaves the hydrogens out
        self.others = others
        if not mol.GetNumBonds():
            rdDetermineBonds.DetermineConnectivity(skeleton)
            _part_neighbours(skeleton, self.positions)
            _divide_bridges(skeleton, self.positions)
        self.near: list[list[int]] = [[n.GetIdx() for n in a.GetNeighbors()] for a in skeleton.GetAtoms()]
        self.pieces: list[list[int]] = [sorted(piece) for piece in Chem.GetMolFrags(skeleton)]
        self.rings: list[tuple[int, ...]] = [tuple(ring) for ring in Chem.GetSymmSSSR(skeleton)]
        self.in_fives = {i for ring in self.rings if len(ring) == 5 for i in ring}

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

    def solve(self, atoms: list[int], charge: int | None, prefer: Collection[int] = ()) -> Lewis | None:
        """The structure with this total charge, or with the likeliest, its unpaired electrons on atoms of ``prefer`` if it can have
        them there."""
        mol, inside = self.part(atoms), {idx: k for k, idx in enumerate(atoms)}
        Chem.FastFindRings(mol)
        skeleton = Skeleton([self.numbers[i] for i in atoms], [[inside[n] for n in self.near[i] if n in inside] for i in atoms], mol.GetRingInfo().AtomRings())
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
        benzyl radical's is on the CH₂, nitrophenolate's not on the nitro group), charges small and few (N⁻=N⁺=N⁻, S=C=S), and is
        on the atom that is drawn with it: not on a nitrile's nitrogen."""
        def worth(form: Lewis) -> tuple[int, int, float, int]:
            cyano = sum(n for i, n in form.unpaired.items() if self.numbers[i] == 7 and len(self.near[i]) == 1 and self.numbers[self.near[i][0]] == 6)
            triple = sum(order == 3 for order in form.orders.values()) if form.radical else 0  # HC≡C–CH₂•, not HC•=C=CH₂
            return (self.aromatic(form, atoms), -sum(q * q for q in form.charges.values()), -cyano - sum(self.unusual(form, i) for i, q in form.charges.items() if q < 0), triple)

        starts = [(i, 0) for i, n in lewis.unpaired.items() if n]
        starts += [(i, 1 if q > 0 else -1) for i, q in lewis.charges.items() if q < 0 or (q > 0 and self.numbers[i] == 6)]
        for start, sign in starts:
            came = self.resonance(lewis, start)
            places = [x for x, by in came.items() if by is not None and self.is_place(lewis, start, x, by[0], sign)]
            best = max((self.shifted(lewis, came, x, sign) for x in places), key=worth, default=lewis)
            lewis = best if worth(best) > worth(lewis) else lewis
        return lewis

    def is_place(self, lewis: Lewis, start: int, x: int, before: int, sign: int) -> bool:
        """Whether an unpaired electron (``sign`` 0) or a charge may move from ``start`` to ``x``, which it reaches from ``before``.
        The other oxygen of a carboxylate, nitro or phosphate group is as good a place for a charge as the one it is on."""
        if sign >= 0:
            return not sign or self.numbers[x] == 6
        return (before != start or self.numbers[x] != self.numbers[start] or len(self.near[x]) > 1 or len(self.near[start]) > 1
                or lewis.charges[start] < -1 or bool(lewis.charges.get(x)))

    def unusual(self, lewis: Lewis, i: int) -> float:
        """How unusual a negative charge on this atom is: least on an amide's nitrogen, then on oxygen and sulfur; more on another
        nitrogen, on carbon (but less in a ring of five), and most on the nitrogen of N⁻=C=C or N⁻=C=N, a nitrile's."""
        near = self.near[i]
        if self.numbers[i] == 6:
            return 1.5 if i in self.in_fives else 2
        if self.numbers[i] != 7:
            return 0
        if len(near) == 1:
            return 0.5 if self.numbers[near[0]] == 7 else 3
        if any(lewis.orders.get(_pair(n, o)) == 2 and self.numbers[n] != 7 and self.numbers[o] == 8 and len(self.near[o]) == 1 for n in near for o in self.near[n]):
            return -1
        return 0.5 if i in self.in_fives else 1

    def aromatic(self, lewis: Lewis, atoms: list[int]) -> int:
        """How many of the atoms are aromatic; -1 if the structure is impossible. In a graphene flake that is asked ring by ring:
        to try all rings joined to larger ones takes a second for each place of an electron."""
        mol, inside = Chem.RWMol(self.part(atoms, {atoms.index(i): c for i, c in lewis.charges.items()})), {i: k for k, i in enumerate(atoms)}
        for (a, b), order in lewis.orders.items():
            mol.GetBondBetweenAtoms(inside[a], inside[b]).SetBondType(BOND_TYPES[order])
        try:
            Chem.SanitizeMol(mol, CHECKS ^ Chem.SanitizeFlags.SANITIZE_SETAROMATICITY)
        except Exception:
            return -1
        large = mol.GetRingInfo().NumRings() > MANY_RINGS
        Chem.SetAromaticity(mol, Chem.AromaticityModel.AROMATICITY_SIMPLE if large else Chem.AromaticityModel.AROMATICITY_RDKIT)
        return sum(a.GetIsAromatic() for a in mol.GetAtoms())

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
        moved[x] -= one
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
        along = self.positions[j] - self.positions[i]
        sides = [[np.cross(along, self.positions[n] - self.positions[at]) for n in self.near[at] if n != other and self.numbers[n] not in METALS]
                 for at, other in ((i, j), (j, i))]
        if self.in_line(i) or self.in_line(j):
            return False
        return any(abs(u @ v) < TWIST * np.linalg.norm(u) * np.linalg.norm(v) for u in sides[0] for v in sides[1])

    def angle(self, a: int, i: int, b: int) -> float:
        u, v = self.positions[a] - self.positions[i], self.positions[b] - self.positions[i]
        return float(np.degrees(np.arccos(np.clip(u @ v / (np.linalg.norm(u) * np.linalg.norm(v)), -1, 1))))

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
        return len(self.numbers) > 1 and 6 in self.numbers and not any(z == 6 and any(self.numbers[n] == 1 for n in self.near[i]) for i, z in enumerate(self.numbers))

    def lacks_hydrogens(self) -> bool:
        """Whether a file without any hydrogen on carbon leaves them out: more than one is missing there, by its bonds' lengths and
        directions. (Of CCl₃ that cannot be told: a radical.)"""
        if not self.without_hydrogens():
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

    def fits(self, lewis: Lewis) -> bool:
        """Whether a structure without hydrogens can be all there is: urea's nitrogens would have unpaired electrons, uric acid's
        double bonds that are not short enough."""
        return (not self.without_hydrogens()
                or (sum(lewis.unpaired.values()) < 2 and all(order < 2 or METALS & {self.numbers[i], self.numbers[j]} or self.shortness(i, j) > 0.5
                                                            for (i, j), order in lewis.orders.items())))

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
        if single is not None and (single.plain or len(atoms) == 1):
            return single
        if contacts and (neutral := self.solve(atoms, 0, contacts)) is not None and not any(q < 0 and self.numbers[i] == 6 for i, q in neutral.charges.items()):
            return neutral
        return self.solve(atoms, None) or single or Lewis({_pair(i, j): 1 for i in atoms for j in self.near[i] if j in atoms})

    def complex(self, atoms: list[int]) -> Lewis:
        """A molecule with metals: each ligand read without them, then bound to them again."""
        out = Lewis()
        metals = [i for i in atoms if self.numbers[i] in METALS]
        used = dict.fromkeys(metals, 0)  # electrons of each metal in plain bonds, those to carbon not counted (η-bound rings)
        rest = [i for i in atoms if i not in used]
        out.orders = {_pair(m, n): 1 for m in metals for n in self.near[m] if n in used}
        for fragment in Chem.GetMolFrags(self.part(rest)):
            ligand = sorted(rest[k] for k in fragment)
            bound = {i: [m for m in self.near[i] if m in used] for i in ligand}
            contacts = [i for i in ligand if bound[i]]
            whole = None if self.bare else _read_off(self.part(ligand + metals), ligand + metals)
            if whole is not None and not any(whole.unpaired.get(i) for i in ligand):
                # Every atom has its valence with single bonds, those to the metals among them: halides, alkyls, η-bound rings.
                out.orders.update({pair: 1 for pair in whole.orders if pair[0] in bound or pair[1] in bound})
                for i in contacts:
                    for m in bound[i]:
                        used[m] += self.numbers[i] != 6
                continue
            lewis = self.molecule(ligand, contacts)
            for start in [i for i, n in lewis.unpaired.items() if n and i not in contacts]:  # an enolate's, on its carbon: to an oxygen
                came = self.resonance(lewis, start)
                end = next((x for x in came if x in contacts and not lewis.unpaired.get(x)), None)
                lewis = lewis if end is None else self.shifted(lewis, came, end)
            if lewis.charge < 0 and contacts and self.numbers[bound[contacts[0]][0]] not in S_BLOCK:
                metal = bound[contacts[0]][0]  # an anion (sulfate) has its electrons from the metal
                out.charges[metal] = out.charges.get(metal, 0) - lewis.charge
            held = [m for m in metals if sum(m in bound[i] for i in contacts if lewis.unpaired.get(i)) > 1]
            for i in contacts:
                self.bind(lewis, i, bound[i], out, used, held)
            out.orders.update(lewis.orders)
            out.unpaired.update(lewis.unpaired)
            out.charges.update(lewis.charges)
        for m in metals:
            electrons = VALENCE_ELECTRONS.get(self.numbers[m])
            if self.numbers[m] in S_BLOCK and electrons and not any(m in pair for pair in out.orders):
                out.charges[m] = electrons  # only donors around it: the ion
            elif electrons and used[m] > electrons:
                out.charges[m] = out.charges.get(m, 0) + electrons - used[m]
        return out

    def bind(self, lewis: Lewis, i: int, metals: list[int], out: Lewis, used: dict[int, int], held: Collection[int]) -> None:
        """Bind atom ``i`` of a ligand to the metals it touches with what it has: its unpaired electrons, then one lone pair.
        An atom with neither (of an η-bound ring) stays unbound, as does a donor beside an s-block metal, unless its ligand holds
        that (``held``): the magnesium of chlorophyll."""
        free, given = lewis.unpaired.get(i, 0), False
        for m in sorted(metals, key=lambda m: (used[m], sum(m in pair for pair in out.orders))):  # Al₂Cl₆: a plain bond for each
            charge = lewis.charges.get(i, 0)
            if free:
                order = min(free, 3) if len(metals) == 1 else 1  # M=O, M=CR₂, M≡N
                out.orders[_pair(i, m)] = order
                used[m] += order * (self.numbers[i] != 6)
                free -= order
            elif given or (self.numbers[m] in S_BLOCK and m not in held):
                continue
            elif charge < 0 or (charge == 0 and self.numbers[i] in HALOGENS | CHALCOGENS | PNICTOGENS):
                given = True
                partner = next((n for n in self.near[i] if lewis.charges.get(n) == 1 and lewis.orders.get(_pair(i, n)) == 3), None)
                if charge == -1 and partner is not None:  # carbon monoxide, an isocyanide: M=C=O
                    out.orders[_pair(i, m)] = lewis.orders[_pair(i, partner)] = 2
                    lewis.charges[i] = lewis.charges[partner] = 0
                else:
                    out.orders[_pair(i, m)] = 1
                    lewis.charges[i] = charge + 1
                    out.charges[m] = out.charges.get(m, 0) - 1
        lewis.unpaired[i] = free

    def ions(self, parts: list[tuple[list[int], Lewis]]) -> None:
        """Halogens and s-block metals on their own among other molecules, or among each other, are ions (salts, ions in
        water), unless something else has unpaired electrons: then a bond is broken in two (H• and Cl•)."""
        lone = [(self.numbers[atoms[0]], atoms[0], lewis) for atoms, lewis in parts if len(atoms) == 1 and self.numbers[atoms[0]] in LONE_IONS]
        others = [(atoms, lewis) for atoms, lewis in parts if len(atoms) > 1 or self.numbers[atoms[0]] not in LONE_IONS]
        salt = len({z in HALOGENS for z, _, _ in lone}) == 2
        if any(lewis.radical for _, lewis in others) or not (salt or any(len(atoms) > 1 for atoms, _ in others)):
            return
        for z, i, lewis in lone:
            lewis.charges, lewis.unpaired = {i: -1 if z in HALOGENS else VALENCE_ELECTRONS[z]}, {}

    def likeliest(self, charge: int | None = None, complete: bool | None = None) -> Lewis:
        """The whole file. ``complete``: whether its hydrogens are all there; None if the structure must tell (``bare`` is set if
        they are not)."""
        self.bare = self.lacks_hydrogens() if complete is None else not complete and self.without_hydrogens()
        lewis = self.read(None if self.bare else charge)
        if complete is None and not self.bare and not self.fits(lewis):
            self.bare = True
            lewis = self.read()
        return lewis

    def read(self, charge: int | None = None) -> Lewis:
        """The whole file as it stands. ``charge``: its total charge, when that is known."""
        parts = [(atoms, self.complex(atoms) if len(atoms) > 1 and any(self.numbers[i] in METALS for i in atoms) else self.molecule(atoms))
                 for atoms in self.pieces]
        self.ions(parts)
        missing = 0 if charge is None else charge - sum(lewis.charge for _, lewis in parts)
        if missing:
            parts = self.charged(parts, missing)
        out = Lewis()
        for _, lewis in parts:
            out.orders.update(lewis.orders)
            out.charges.update(lewis.charges)
            out.unpaired.update(lewis.unpaired)
        self.join(out)
        return out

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

    def charged(self, parts: list[tuple[list[int], Lewis]], missing: int) -> list[tuple[list[int], Lewis]]:
        """The same molecules with the charge the file states: on a metal if there is one, else on the first molecule (one
        with unpaired electrons before the others) that has a structure with it."""
        for atoms, lewis in parts:
            for i in atoms:
                if self.numbers[i] in METALS:
                    lewis.charges[i] = lewis.charges.get(i, 0) + missing
                    return parts
        for k in sorted(range(len(parts)), key=lambda k: not parts[k][1].radical):
            atoms, lewis = parts[k]
            total = lewis.charge + missing
            found = self.solve(atoms, total) if len(atoms) > 1 else _read_off(self.part(atoms, {0: total}), atoms)
            if found is not None and found.charge == total:
                return [*parts[:k], (atoms, found), *parts[k + 1:]]
        return parts


STATED = re.compile(r"(?<![\w.-])(?:total_)?charge\s*[=:]\s*\"?([+-]?\d{1,2})(?![\d.])\"?", re.IGNORECASE)


def stated_charge(title: str) -> tuple[int | None, str]:
    """The charge an XYZ file's second line states (``charge=-1``, as in extended XYZ), and that line without it. The last one
    counts: a molecule's name, which comes first, may hold such words too."""
    matches = list(STATED.finditer(title))
    if not matches:
        return None, title
    match = matches[-1]
    return int(match.group(1)), " ".join((title[: match.start()] + title[match.end() :]).split())


def title_line(name: str, charge: int, *, odd: bool = False) -> str:
    """The second line of an XYZ file: the name, and the charge. One of 0 is left out unless the name says something of the kind
    or the number of electrons is ``odd``: positions alone make a carbon beside a nitrogen the cation, not the radical."""
    return f"{name} charge={charge}" if charge or odd or stated_charge(name)[0] is not None else name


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
