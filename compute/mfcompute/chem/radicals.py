"""Radical or ion: which of the two a molecule with all its hydrogens and an odd number of electrons is, if its file does not say.

``Skeleton.solve`` goes by what each atom costs, and that is right for most: a carboxylate and an ammonium are ions, a nitroxide and
a diphenylaminyl are radicals. What it cannot see, the rest of the molecule tells:

* **The length of a bond.** A cation has a double bond where the radical has an unpaired electron beside oxygen, sulfur or nitrogen:
  acetone with a proton on it has its C–O at 1.28 Å, the radical with a hydrogen on it at 1.37 Å. An acylium or a diazonium ion has
  a triple bond. Where several atoms share the charge, as the nitrogens of methylene blue do, or where it is in a ring that the
  cation alone has aromatic (pyridinium, the flavylium of plant dyes), each of those bonds is longer, but still shorter than in the
  radical. Beside a benzene ring that the ring shares two atoms with (acridinium, xanthylium) this depends on who calculated the
  geometry; there the bonds of the benzene ring tell, which are long and short in turn in the cation alone. A carbanion is nearer to
  the phosphorus or sulfur of a P=O or SO₂ group beside it than a radical is, and so is the nitrogen of a sulfonamide's ion.
* **A ring that only the ion has aromatic,** where there is no such bond: tropylium, cyclopentadienide, tetrazolate.
* **Dyes** whose negative charge two oxygens share over a nitrogen or a carbon between their rings: resorufin, fluorescein.
* **Acids** that are mostly met as their anions: with their hydrogen between two C=O, C≡N, SO₂ or NO₂ groups (acetylacetone,
  phthalimide, saccharin), and nitrophenols.

Nothing of the kind tells a phenolate from a phenoxyl radical, or a benzyl cation from a benzyl radical. Those are taken for radicals,
and whoever opens the file is told so.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

import numpy as np

from .lewis import CHALCOGENS, Lewis, pair

if TYPE_CHECKING:
    from .xyz import Reader

#: Å, half way between a bond in the radical and in the cation, by its two elements and its order in the cation.
HALFWAY = {(6, 7, 2): 1.325, (6, 8, 2): 1.31, (6, 16, 2): 1.65, (7, 7, 2): 1.325, (6, 7, 3): 1.2, (7, 7, 3): 1.125, (6, 8, 3): 1.145}
SHARED = {7: 1.365, 16: 1.71}  # the same for a double bond where like atoms share the charge: on one carbon, or a dye's nitrogens
AROMATIC = {7: 1.37, 8: 1.355, 16: 1.74}  # for such an atom's bonds, on average, in a ring that only the cation has aromatic
IN_TURN = 0.015  # Å, by how much the bonds of a benzene ring at such a ring are longer and shorter in turn; twice as much if there is one at each side
ON_RING = 1.35  # and where the carbon is in a flat ring that the nitrogen is not part of: the bond in a benzyl radical's amino group
DRAWN = {15: 1.745, 16: 1.735}  # and for a carbanion's bond to the phosphorus of a P=O or the sulfur of an SO₂ group: 1.70 Å, a radical's 1.77
AMIDE = 0.165  # Å, by how much a sulfonamide ion's S–N bond is longer than the S=O bonds beside it at most: 0.08 to 0.16, a radical's 0.17 to 0.25
EQUAL = 0.04  # Å, by how much the bonds of a ring of carbon atoms differ at most in its aromatic ion


def settled(reader: Reader, lewis: Lewis, atoms: list[int]) -> Lewis:
    """The likelier one of a molecule's radical and its ions, of which ``lewis`` is one."""
    lone = _lone(lewis)
    if lone is not None:
        for step, likelier in ((1, _cation), (-1, _anion)):
            ion = reader.solve(atoms, lewis.charge + step)
            if ion is not None and not ion.radical and likelier(reader, ion, lewis, lone, atoms):
                return ion
    elif not lewis.radical and any(_iminium(reader, lewis, i) for i in lewis.charges):
        radical = reader.solve(atoms, lewis.charge - 1)
        lone = _lone(radical) if radical else None
        if radical and lone is not None and _cation(reader, lewis, radical, lone, atoms) is False:
            return radical
    elif not lewis.radical and lewis.charge < 0 and any(q < 0 and reader.numbers[i] == 6 for i, q in lewis.charges.items()) and any(
            reader.numbers[i] == 16 and reader.oxides(i) == 2 for i in atoms):
        radical = reader.solve(atoms, lewis.charge + 1)
        lone = _lone(radical) if radical else None
        if radical and lone is not None and _drawn(reader, radical, lone) and not _anion(reader, lewis, radical, lone, atoms):
            return radical
    return lewis


def _lone(lewis: Lewis) -> int | None:
    """The only atom with unpaired electrons."""
    lone = [i for i, n in lewis.unpaired.items() if n]
    return lone[0] if len(lone) == 1 else None


def _iminium(reader: Reader, lewis: Lewis, i: int) -> bool:
    """Whether an atom is the nitrogen of C=N⁺ or C≡N⁺, and not a nitronate's or a nitrone's, which has an O⁻ beside it."""
    around = reader.near[i] if lewis.charges.get(i, 0) > 0 and reader.numbers[i] == 7 else []
    return any(lewis.orders.get(pair(i, n), 0) > 1 and reader.numbers[n] == 6 for n in around) and not any(lewis.charges.get(n, 0) < 0 for n in around)


def _length(reader: Reader, i: int, j: int) -> float:
    return float(np.linalg.norm(reader.positions[i] - reader.positions[j]))


def _together(reader: Reader, *atoms: int) -> bool:
    """Whether these atoms are in one ring."""
    return any(set(atoms) <= set(ring) for ring in reader.rings)


def _passed(came: dict[int, tuple[int, int] | None], end: int) -> list[int]:
    """The atoms that a charge passes on its way to this one, the last first: those between the places where it can be."""
    middles = []
    while (step := came[end]) is not None:
        end, middle = step
        middles.append(middle)
    return middles


# -- cations ------------------------------------------------------------------------------------------------------------------


def _cation(reader: Reader, ion: Lewis, radical: Lewis, at: int, atoms: list[int]) -> bool | None:
    """Whether a molecule is a cation rather than the radical with its electron at ``at``; None if nothing tells."""
    numbers, near, came = reader.numbers, reader.near, reader.resonance(radical, at)
    gain = reader.aromatic(ion, atoms) - reader.aromatic(radical, atoms)
    aromatic = gain > 0
    charged = [i for i, q in ion.charges.items() if q > radical.charges.get(i, 0)]
    for x, y in [(i, n) for i in charged for n in near[i] if n in came]:  # the bonds that are of a higher order in the cation
        kind, order = numbers[x], ion.orders.get(pair(x, y), 0)
        halfway = HALFWAY.get((*pair(kind, numbers[y]), order))
        if halfway is None or (kind == 7 and len(near[x]) != 5 - order) or (numbers[y] == 7 and order == 2 and not aromatic):  # a pyrazole's N–N is as short
            continue
        alike = [n for n in near[y] if numbers[n] == kind and len(near[n]) == len(near[x])]
        lengths = [_length(reader, y, n) for n in alike]
        if (order, numbers[y]) == (2, 6) and numbers[at] in {6, 7}:  # beside a phenoxyl radical's oxygen an amino group is as near as in an ion
            sharing = _sharing(reader, ion, atoms)
            if len(sharing) > len(alike):
                halfway, lengths = SHARED[7], [_length(reader, i, n) for i, n in sharing.items()]
            elif len(alike) > 1:
                halfway = SHARED.get(kind, halfway)
            elif aromatic and _together(reader, x, y):
                ends = [n for n in near[x] if n in came]
                turns = _in_turn(reader, x, ends)
                if turns is not None:
                    return turns
                halfway, lengths = AROMATIC.get(kind, halfway), [sum(_length(reader, x, n) for n in ends) / len(ends)]
            elif _quinoid(reader, x, y):
                halfway = ON_RING
        return min(lengths) < halfway
    if not aromatic:
        return None if gain == 0 else False
    return (_equal(reader, at, 7) if all(numbers[i] == 6 for i in charged) else numbers[at] == 6) or None


def _sharing(reader: Reader, ion: Lewis, atoms: list[int]) -> dict[int, int]:
    """The nitrogen atoms that can bear a cation's charge, and the carbon atom that each has a double bond to when it does."""
    shared = {i: n for i in ion.charges if _iminium(reader, ion, i) for n in reader.near[i] if ion.orders.get(pair(i, n), 0) > 1}
    bearing = list(shared)
    for i in atoms if bearing else []:
        if reader.numbers[i] == 7 and len(reader.near[i]) == 3 and not ion.charges.get(i):
            came = reader.resonance(ion, i)
            for end in bearing:
                if end in came:
                    shared[i] = _passed(came, end)[-1]
    return shared


def _in_turn(reader: Reader, x: int, ends: list[int]) -> bool | None:
    """Whether the benzene rings that share a bond with the ring of ``x`` and hold one of its neighbours ``ends`` have longer and
    shorter bonds in turn, as in naphthalene and anthracene. They do in a cation that has that ring aromatic too, and hardly in the
    radical. None if there is no such ring but one that is part of a larger system."""
    beside, turns = 0, []
    for ring in reader.rings:
        shared = {i for other in reader.rings if x in other and any(n in ring for n in ends if n in other) for i in other if i in ring}
        if len(shared) != 2 or len(ring) != 6 or not all(reader.numbers[i] == 6 and len(reader.near[i]) == 3 for i in ring):
            continue
        beside += 1
        if sum(len({*ring} & {*other}) == 2 for other in reader.rings) == 1:
            first = next(k for k, i in enumerate(ring) if {i, ring[k - 1]} == shared)
            _, a, b, c, d, e = (_length(reader, ring[(first + k) % 6], ring[(first + k - 1) % 6]) for k in range(6))
            turns.append((a + c + e) / 3 - (b + d) / 2)
    return min(turns) > IN_TURN * beside if turns else None


def _quinoid(reader: Reader, x: int, y: int) -> bool:
    """Whether ``y`` is in a flat ring that its nitrogen neighbour ``x`` is not part of."""
    return reader.numbers[x] == 7 and any(y in ring and x not in ring and all(len(reader.near[i]) < 4 for i in ring) for ring in reader.rings)


def _equal(reader: Reader, at: int, size: int) -> bool:
    """Whether an atom is in a ring of so many carbon atoms, joined to no other, whose bonds have one length. In the radical they are
    short and long in turn, as its electron has two orbitals of one energy to choose from (Jahn and Teller)."""
    for ring in (ring for ring in reader.rings if at in ring):
        if len(ring) == size and all(reader.numbers[i] == 6 for i in ring) and not any(len({*ring} & {*other}) > 1 for other in reader.rings if other != ring):
            lengths = [_length(reader, i, ring[k - 1]) for k, i in enumerate(ring)]
            return max(lengths) - min(lengths) < EQUAL
    return False


# -- anions -------------------------------------------------------------------------------------------------------------------


def _anion(reader: Reader, ion: Lewis, radical: Lewis, at: int, atoms: list[int]) -> bool:
    """Whether a molecule is an anion rather than the radical with its electron at ``at``."""
    numbers, near = reader.numbers, reader.near
    new = [i for i, q in ion.charges.items() if q < radical.charges.get(i, 0)]
    if not new:
        return False
    start = min(new, key=reader.of_nitro)
    came, benzene = reader.resonance(ion, start), _benzene(reader, ion, atoms)
    if any(reader.of_nitro(i) for i in came) and any(numbers[i] == 8 and [numbers[n] for n in near[i]] == [6] for i in came):
        return True
    if any(length < limit for length, limit in _drawn(reader, radical, at)):
        return True
    phenolate = numbers[start] == 8 and [numbers[n] for n in near[start]] == [6]
    for i in came:  # where else the charge can be without a loss to a benzene ring
        far = phenolate and numbers[i] == 8 and len(near[i]) == 1 and any(_bridge(reader, n) for n in _passed(came, i))
        if (far or _between(reader, i)) and _benzene(reader, reader.shifted(ion, came, i, -1), atoms) >= benzene:
            return True
    if reader.aromatic(ion, atoms) <= reader.aromatic(radical, atoms):
        return False
    return _equal(reader, at, 5) or any(at in ring and len(ring) == 5 and sum(numbers[i] == 7 for i in ring) > 2 for ring in reader.rings)


def _drawn(reader: Reader, radical: Lewis, at: int) -> list[tuple[float, float]]:
    """How close the atoms that can have a radical's electron are to an SO₂ group's sulfur or a P=O's phosphorus, and how close at
    most if they have a pair of electrons: a carbon by the length of that bond, a nitrogen by how much longer it is than the S=O."""
    numbers, near, found = reader.numbers, reader.near, []
    for i in reader.resonance(radical, at):
        for n in near[i]:
            oxides = [_length(reader, n, o) for o in near[n] if numbers[o] == 8 and len(near[o]) == 1]
            if len(near[n]) == 4 and numbers[n] in DRAWN and len(oxides) > numbers[n] - 15:
                if numbers[i] == 6:
                    found.append((_length(reader, i, n), DRAWN[numbers[n]]))
                elif (numbers[i], len(near[i]), numbers[n]) == (7, 2, 16):
                    found.append((_length(reader, i, n) - sum(oxides) / len(oxides), AMIDE))
    return found


def _bridge(reader: Reader, i: int) -> bool:
    """Whether an atom is the middle of a dye: the nitrogen of resorufin and the indophenols, or a carbon that is in no ring of six
    carbon atoms, as in fluorescein and phenol red. That of galvinoxyl, a radical kept in bottles, has a hydrogen and is in no ring."""
    kinds, rings = sorted(reader.numbers[n] for n in reader.near[i]), [ring for ring in reader.rings if i in ring]
    if reader.numbers[i] != 6:
        return (reader.numbers[i], kinds) == (7, [6, 6])
    return kinds == ([1, 6, 6] if rings and 1 in kinds else [6, 6, 6]) and not any(len(ring) == 6 and all(reader.numbers[n] == 6 for n in ring) for ring in rings)


def _benzene(reader: Reader, lewis: Lewis, atoms: list[int]) -> int:
    """How many rings of six carbon atoms are aromatic."""
    aromatic, _ = reader.aromatics(lewis, atoms) or (set[int](), None)
    return sum(len(ring) == 6 and aromatic.issuperset(ring) and all(reader.numbers[i] == 6 for i in ring) for ring in reader.rings)


def _between(reader: Reader, i: int) -> bool:
    """Whether an atom is a nitrogen or carbon with room for a lone pair between two C=O, C≡N, SO₂ or NO₂ groups."""
    numbers, near = reader.numbers, reader.near
    if (numbers[i], len(near[i])) not in {(7, 2), (6, 3)}:
        return False
    acyl = [n for n in near[i] if numbers[n] == 6 and any(numbers[o] in CHALCOGENS | {7} and len(near[o]) == 1 for o in near[n])]
    return len(acyl) + sum(numbers[n] in {7, 16} and reader.oxides(n) > 1 for n in near[i]) > 1
