"""Torsions that RDKit's force fields have no term for.

In a chain of double bonds with nothing between them, each bond's π electrons stand across those of the next. So the groups
at the two ends of an allene, a ketenimine or a carbodiimide are at right angles to each other, and those of a butatriene lie
in one plane. Neither MMFF94 nor UFF has a term for that, as no four atoms in a row have an angle to turn by: what the groups
do to each other then decided, and 1,3-dichloroallene came out flat, where its two mirror images pass into each other.
"""

from __future__ import annotations

import math
from collections.abc import Iterator
from itertools import pairwise

from rdkit import Chem

from .xyz import METALS

Torsion = tuple[int, int, int, int]

#: How strongly two double bonds in a row hold the groups at their ends at right angles (kcal/mol for each pair of groups), and
#: what every further double bond leaves of that. Turning one end of 2,3-pentadiene, with four pairs, by 10 to 30° takes as much
#: as 29 kcal/mol do in all (B3LYP/def2-SVP), of N-methylketenimine, with two, 14 to 16, of dimethylcarbodiimide, with one, 7,
#: and of hexa-2,3,4-triene, with four and three double bonds, 22.
ACROSS, FURTHER = 7.0, 0.8


def cumulated(mol: Chem.Mol) -> Iterator[tuple[int, int, int]]:
    """The chains of double bonds with nothing between them: the first atom, the last one and the number of bonds. Those with a
    bend are not among them (sulfur has a lone pair there: SO₂, sulfur diimides), nor those that end at a metal (its vinylidene
    complexes)."""
    double = Chem.BondType.DOUBLE

    def straight(atom: Chem.Atom) -> bool:
        return atom.GetAtomicNum() in (5, 6, 7) and [b.GetBondType() for b in atom.GetBonds()] == [double, double]

    for atom in mol.GetAtoms():
        if straight(atom) or atom.GetAtomicNum() in METALS:
            continue
        for bond in atom.GetBonds():
            before, here, bonds = atom, bond.GetOtherAtom(atom), 1
            while bond.GetBondType() == double and straight(here):
                before, here, bonds = here, next(n for n in here.GetNeighbors() if n.GetIdx() != before.GetIdx()), bonds + 1
            if bonds > 1 and atom.GetIdx() < here.GetIdx() and here.GetAtomicNum() not in METALS:
                yield atom.GetIdx(), here.GetIdx(), bonds


def across(mol: Chem.Mol) -> Iterator[tuple[Torsion, float]]:
    """The torsions between the groups at the ends of such chains, each with its V₂ (kcal/mol) as MMFF94 has it,
    V₂/2 · (1 − cos 2φ): above zero where the groups lie in one plane, below it where they are at right angles."""
    for first, last, bonds in cumulated(mol):
        strength = ACROSS * FURTHER ** (bonds - 2) * (1 if bonds % 2 else -1)
        ends = [[b.GetOtherAtomIdx(end) for b in mol.GetAtomWithIdx(end).GetBonds() if b.GetBondType() != Chem.BondType.DOUBLE] for end in (first, last)]
        for one in ends[0]:
            for other in ends[1]:
                if len({one, first, last, other}) == 4:
                    yield (one, first, last, other), strength


#: The step (degrees) between the bounds of ``wave``: small enough for it to be within 0.3 % of its height everywhere.
STEP = 15


def wave(height: float, folds: int = 2) -> list[tuple[float, float]]:
    """height/2 · (1 − cos nφ), MMFF94's V₂ for two folds, out of what RDKit can add to a force field: parabolas that set out from
    a torsion of ±bound, as (bound in degrees, force constant per squared degree). Their sum has the slope of the wave at every
    bound, times what makes its height right."""
    step, half = math.radians(STEP), math.radians(STEP) * folds / 2
    slope = [height * folds / 2 * math.sin(folds * math.radians(bound)) * math.tan(half) / half for bound in range(0, 181, STEP)]
    curve = [0.0, *((b - a) / step for a, b in pairwise(slope))]
    return [(float(n * STEP), (after - before) / 2 * math.radians(1) ** 2) for n, (before, after) in enumerate(pairwise(curve))]
