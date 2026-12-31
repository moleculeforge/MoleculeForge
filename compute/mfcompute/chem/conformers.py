"""Which 3D form (conformer) of a molecule a calculation starts from.

ETKDG builds one of the many forms of a flexible molecule by chance, and a minimisation keeps the one it is given: half of
the saturated six-membered rings began, and stayed, as twist-boats, 6 kcal/mol above the chair. So several forms are built
and relaxed, the lowest in energy is kept, a ring of it that is still no chair is tried as both chairs, and each of its bonds
is turned to where its other minima are: chance alone seldom brings up the lowest form of a molecule with four such bonds.
How many are tried depends on the size of the molecule alone, not on the time they take: a molecule gets the same coordinates
on every computer.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Sequence
from itertools import combinations

import numpy as np
from rdkit import Chem
from rdkit.Chem import rdMolTransforms

from . import reference

#: A torsion angle to hold: its four atoms and the angle in degrees.
Turn = tuple[tuple[int, int, int, int], float]
#: Takes the molecule downhill in place, the given torsion angles held, and returns the energy in kcal/mol: infinity where
#: that made another isomer of it, None where no force field describes it.
Settle = Callable[[Sequence[Turn]], float | None]

MOST_FORMS = 20  # built by chance, and as many again by turning the bonds of the best
WORK = 25_000  # forms × atoms²: half a second for most drugs, and one form from 112 atoms on
SAME = 0.1  # kcal/mol; closer than this, two forms count as one
ENOUGH = 3  # times that a rigid molecule is built
SKIPPED = 3  # forms that could not be built, after which no more are tried
RINGS_UP_TO = 150  # atoms; above, a ring takes seconds to try


def count(atoms: int, most: int = MOST_FORMS) -> int:
    """How many forms of a molecule with so many atoms are built by chance."""
    return max(1, min(most, WORK // atoms**2))


def compared(atoms: int) -> int:
    """How many forms are looked at, at most."""
    forms = count(atoms)
    return 2 * forms if forms > 1 else 1


def flat_lone_pairs(mol: Chem.Mol) -> list[int]:
    """The oxygen, nitrogen and sulfur atoms whose lone pair fills the empty orbital of a boron (or aluminium) with three
    neighbours, or of a carbene, or goes to a sulfur that holds a metal (a dithiocarbamate's, a thiourea's): they lie flat with
    it, though RDKit has them as in an ether or an amine. (The hydrogens must be atoms.)"""
    def is_open(atom: Chem.Atom) -> bool:
        if atom.GetAtomicNum() == 6 and any(b.GetBondType() == Chem.BondType.DOUBLE and _heavier_oxygen(b.GetOtherAtom(atom)) for b in atom.GetBonds()):
            return True
        return reference.is_carbene(atom) or (atom.GetAtomicNum() in (5, 13, 31, 49) and atom.GetDegree() == 3 and atom.GetFormalCharge() == 0)

    def _heavier_oxygen(atom: Chem.Atom) -> bool:  # with one neighbour more than in a thioamide
        return atom.GetAtomicNum() in (16, 34, 52) and atom.GetDegree() > 1

    return [a.GetIdx() for a in mol.GetAtoms() if a.GetAtomicNum() in (7, 8, 16) and a.GetFormalCharge() == 0
            and a.GetHybridization() == Chem.HybridizationType.SP3 and any(map(is_open, a.GetNeighbors()))]


#: A bond to turn about, by four atoms, and the angles in degrees from one of its minima to the others.
Rotor = tuple[tuple[int, int, int, int], tuple[float, ...]]


#: Phosphorus, sulfur and the elements below them.
_HEAVY = frozenset({15, 16, 33, 34, 51, 52})


def _turns(bond: Chem.Bond) -> bool:
    """Whether turning a bond gives forms of one molecule and no isomers: a single one, or a double one to an atom of
    ``_HEAVY`` with more than two neighbours, in an ylide or a sulfoximine, or two beside each other as in N=S=N, N=S=O and
    C=S=O, for which no text has a label."""
    if bond.GetBondType() == Chem.BondType.DOUBLE:
        return any(a.GetAtomicNum() in _HEAVY and (a.GetDegree() > 2 or sum(b.GetBondType() == Chem.BondType.DOUBLE for b in a.GetBonds()) > 1)
                   for a in (bond.GetBeginAtom(), bond.GetEndAtom()))
    return bool(bond.GetBondType() == Chem.BondType.SINGLE)


def rotors(mol: Chem.Mol) -> list[Rotor]:
    """The bonds that make another form of the molecule when turned: not those in rings, and not those of a methyl group and
    the like, whose three ends are the same. (The hydrogens must be atoms.)"""
    alike = list(Chem.CanonicalRankAtoms(mol, breakTies=False))
    flat = flat_lone_pairs(mol)
    found: list[Rotor] = []
    for bond in mol.GetBonds():
        ends = bond.GetBeginAtom(), bond.GetEndAtom()
        if bond.IsInRing() or not _turns(bond) or any(a.GetHybridization() == Chem.HybridizationType.SP for a in ends):
            continue
        near, far = ([n.GetIdx() for n in a.GetNeighbors() if n.GetIdx() != b.GetIdx()] for a, b in (ends, ends[::-1]))
        if near and far and not any(len(side) == 3 and len({alike[i] for i in side}) == 1 for side in (near, far)):
            saturated = any(a.GetHybridization() == Chem.HybridizationType.SP3 and a.GetIdx() not in flat for a in ends)
            found.append(((near[0], ends[0].GetIdx(), ends[1].GetIdx(), far[0]), (120.0, 240.0) if saturated else (180.0,)))
    return found


def folds(mol: Chem.Mol) -> bool:
    """Whether a ring of the molecule can fold: two saturated atoms in a row, in a ring of four atoms or more."""
    return any(bond.IsInRing() and not bond.IsInRingSize(3) and all(a.GetHybridization() == Chem.HybridizationType.SP3 for a in (bond.GetBeginAtom(), bond.GetEndAtom()))
               for bond in mol.GetBonds())


#: kcal/mol, from SCS-MP2/def2-TZVP energies of the forms of eight hydrazines, and of boric acid and its methyl esters.
CROSSED, FACING = 2.0, 5.0


def lone_pairs(mol: Chem.Mol) -> float:
    """What a force field does not know about lone pairs, in kcal/mol, added where forms are compared. Those of two nitrogen
    atoms in a row are at right angles: hydrazine with them opposite each other is 3 kcal/mol higher and no form of its own,
    but MMFF94 has it 2 kcal/mol lower. And the O–H groups of a boric or boronic acid do not point at each other, which UFF
    takes for as good as anything else."""
    at = mol.GetConformer().GetPositions()
    conf, total = mol.GetConformer(), 0.0
    for bond in mol.GetBonds():
        ends = bond.GetBeginAtom(), bond.GetEndAtom()
        if all(a.GetAtomicNum() == 7 and a.GetDegree() == 3 and a.GetFormalCharge() == 0 for a in ends):
            axis = at[ends[1].GetIdx()] - at[ends[0].GetIdx()]
            axis /= np.linalg.norm(axis)
            across = []
            for a in ends:
                rays = [at[n.GetIdx()] - at[a.GetIdx()] for n in a.GetNeighbors()]
                p, q, r = (ray / np.linalg.norm(ray) for ray in rays)
                pair = np.cross(q - p, r - p)  # at right angles to a flat nitrogen, the lone pair's direction at a pyramid
                pair -= pair.dot(axis) * axis
                across.append(pair / max(float(np.linalg.norm(pair)), 1e-9))
            total += CROSSED * 2 * float(across[0].dot(across[1])) ** 2
    for boron in mol.GetAtoms():
        if boron.GetAtomicNum() == 5 and boron.GetDegree() == 3:
            arms = [(o.GetIdx(), n.GetIdx()) for o in boron.GetNeighbors() if o.GetAtomicNum() == 8 and o.GetDegree() == 2 and not o.IsInRing()
                    for n in o.GetNeighbors() if n.GetIdx() != boron.GetIdx()]
            for (o, end), (other, its) in combinations(arms, 2):
                inside = [math.cos(math.radians(rdMolTransforms.GetDihedralDeg(conf, x, y, boron.GetIdx(), z))) for x, y, z in ((end, o, other), (its, other, o))]
                total += FACING * max(0.0, inside[0]) * max(0.0, inside[1])
    return total


def saturated_rings(mol: Chem.Mol) -> list[tuple[int, ...]]:
    """The six-membered rings of single bonds, which are chairs unless something keeps them from it."""
    def single(a: int, b: int) -> bool:
        return bool(mol.GetBondBetweenAtoms(a, b).GetBondType() == Chem.BondType.SINGLE)

    return [ring for ring in mol.GetRingInfo().AtomRings() if len(ring) == 6 and all(single(ring[k - 1], ring[k]) for k in range(6))]


def _around(ring: tuple[int, ...]) -> list[tuple[int, int, int, int]]:
    return [(ring[k - 3], ring[k - 2], ring[k - 1], ring[k]) for k in range(6)]


def _torsions(mol: Chem.Mol, ring: tuple[int, ...]) -> list[float]:
    conf = mol.GetConformer()
    return [rdMolTransforms.GetDihedralDeg(conf, *four) for four in _around(ring)]


def is_chair(mol: Chem.Mol, ring: tuple[int, ...]) -> bool:
    turns = _torsions(mol, ring)
    return min(map(abs, turns)) > 20 and all(turns[k - 1] * turns[k] < 0 for k in range(6))


def undecided(mol: Chem.Mol) -> list[tuple[int, ...]]:
    """The saturated rings that are flat or nearly: a drawing does not say which form they have. (Their torsion angles add up
    to 0° in a drawing, 240° in a boat and 330° in a chair.)"""
    return [ring for ring in saturated_rings(mol) if sum(map(abs, _torsions(mol, ring))) < 120]


def fused(mol: Chem.Mol) -> bool:
    """Whether a saturated atom is in two rings or more. A drawing without wedges does not say how they are joined there, and
    the forces on a flat one join them anyhow: an epoxide's ring trans, which costs 38 kcal/mol, and cubane in a tangle."""
    rings = mol.GetRingInfo()
    return any(rings.NumAtomRings(a.GetIdx()) > 1 and a.GetHybridization() == Chem.HybridizationType.SP3 for a in mol.GetAtoms())


def to_chairs(mol: Chem.Mol, rings: list[tuple[int, ...]], settle: Settle, energy: float, favour: float = 0.0) -> float:
    """Try each of ``rings`` that is no chair as both chairs, and keep what is lower in energy, or a chair that is higher by less
    than ``favour`` (kcal/mol); returns the energy."""
    for _ in range(2):  # a ring fused to another may turn only after that has
        turned = False
        for ring in rings:
            if is_chair(mol, ring):
                continue
            conf = mol.GetConformer()
            start = conf.GetPositions()
            low, limit, kept = energy, energy + favour, start
            for sign in (55.0, -55.0):
                conf.SetPositions(start)
                if settle([(four, sign if k % 2 else -sign) for k, four in enumerate(_around(ring))]) in (None, math.inf):
                    continue  # another isomer: a chair turns a ring fused trans to a cyclopropane over
                now = settle(())
                if now is not None and now < (limit if is_chair(mol, ring) else low) - 0.01:
                    low, limit, kept, turned = now, now, conf.GetPositions(), True
            conf.SetPositions(kept)
            energy = low
        if not turned:
            break
    return energy


def turn_bonds(mol: Chem.Mol, bonds: Sequence[Rotor], settle: Settle, low: float, tries: int) -> None:
    """Turn each bond of ``mol``, whose energy is ``low``, to its other minima, keep what is lower, and go on until no turn
    leads lower or there have been so many ``tries``."""
    conf = mol.GetConformer()
    best = conf.GetPositions()
    waiting = list(bonds)
    while waiting and tries > 0:
        four, turns = waiting.pop(0)
        start = best
        for turn in turns[:tries]:
            tries -= 1
            conf.SetPositions(start)
            rdMolTransforms.SetDihedralDeg(conf, *four, rdMolTransforms.GetDihedralDeg(conf, *four) + turn)
            energy = settle(())
            if energy is not None and energy < low - SAME:
                low, best = energy, conf.GetPositions()
                waiting = [bond for bond in bonds if bond[0] != four]
    conf.SetPositions(best)


def lowest(mol: Chem.Mol, build: Callable[[int], bool], settle: Settle, forms: int) -> bool:
    """Give ``mol`` the lowest of so many forms and, if there are several, of as many made from the best of them by turning
    its bonds. ``build`` makes the n-th in place, False where it cannot. The result is False where there is none: it could not
    make the first, or the forces make another isomer of each, as where the labels join a cyclopropane trans to two more rings."""
    low, hits, skipped = math.inf, 0, 0
    bonds = rotors(mol) if forms > 1 else []
    enough = forms if bonds or folds(mol) else ENOUGH
    kept: Chem.Conformer | None = None
    for n in range(max(forms, ENOUGH)):
        if n >= forms and kept is not None:
            break
        if not build(n):
            skipped += 1
            if kept is None or skipped == SKIPPED:
                break
            continue
        energy = settle(())
        if energy == math.inf:
            continue
        if kept is None or (energy is not None and energy < low - SAME):
            low, hits, kept = math.inf if energy is None else energy, 1, Chem.Conformer(mol.GetConformer())
        elif energy is not None and energy < low + SAME:
            hits += 1
        if energy is None or hits == enough:
            break
    if kept is None:
        return False
    mol.RemoveAllConformers()  # there is none after a form that could not be built
    mol.AddConformer(kept, assignId=True)
    if low < math.inf and mol.GetNumAtoms() <= RINGS_UP_TO:  # some force field describes it
        low = to_chairs(mol, saturated_rings(mol), settle, low)
        turn_bonds(mol, bonds, settle, low, forms)
    return True
