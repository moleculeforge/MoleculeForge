"""Which 3D form (conformer) of a molecule a calculation starts from.

ETKDG builds one of the many forms of a flexible molecule by chance, and a minimisation keeps the one it is given: half of
the saturated six-membered rings began, and stayed, as twist-boats, 6 kcal/mol above the chair. So several forms are built
and relaxed, the lowest in energy is kept, and a ring of it that is still no chair is tried as both chairs. Their number
depends on the size of the molecule alone, not on the time they take: a molecule gets the same coordinates on every computer.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Sequence

from rdkit import Chem
from rdkit.Chem import rdMolTransforms

#: A torsion angle to hold: its four atoms and the angle in degrees.
Turn = tuple[tuple[int, int, int, int], float]
#: Takes the molecule downhill in place, the given torsion angles held, and returns the energy in kcal/mol: infinity where
#: that made another isomer of it, None where no force field describes it.
Settle = Callable[[Sequence[Turn]], float | None]

MOST_FORMS = 20
WORK = 25_000  # forms × atoms²: half a second for most drugs, and one form from 112 atoms on
SAME = 0.1  # kcal/mol; closer than this, two forms count as one
ENOUGH = 3  # times the lowest form has come up: a rigid molecule has no other
SKIPPED = 3  # forms that could not be built, after which no more are tried
RINGS_UP_TO = 150  # atoms; above, a ring takes seconds to try


def count(atoms: int, most: int = MOST_FORMS) -> int:
    """How many forms of a molecule with so many atoms are built."""
    return max(1, min(most, WORK // atoms**2))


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
                settle([(four, sign if k % 2 else -sign) for k, four in enumerate(_around(ring))])
                now = settle(())
                if now is not None and now < (limit if is_chair(mol, ring) else low) - 0.01:
                    low, limit, kept, turned = now, now, conf.GetPositions(), True
            conf.SetPositions(kept)
            energy = low
        if not turned:
            break
    return energy


def lowest(mol: Chem.Mol, build: Callable[[int], bool], settle: Settle, forms: int) -> bool:
    """Give ``mol`` the lowest of so many forms. ``build`` makes the n-th in place, False where it cannot; the result is
    False where it could not make the first."""
    low, hits, skipped = math.inf, 0, 0
    kept: Chem.Conformer | None = None
    for n in range(forms):
        if not build(n):
            skipped += 1
            if kept is None or skipped == SKIPPED:
                break
            continue
        energy = settle(())
        if kept is None or (energy is not None and energy < low - SAME):
            low, hits, kept = math.inf if energy is None else energy, 1, Chem.Conformer(mol.GetConformer())
        elif energy is not None and energy < low + SAME:
            hits += 1
        if energy is None or hits == ENOUGH:
            break
    if kept is None:
        return False
    mol.RemoveAllConformers()  # there is none after a form that could not be built
    mol.AddConformer(kept, assignId=True)
    if low < math.inf and mol.GetNumAtoms() <= RINGS_UP_TO:
        to_chairs(mol, saturated_rings(mol), settle, low)
    return True
