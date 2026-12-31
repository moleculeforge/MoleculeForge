"""Bond orders and formal charges for a molecule of which only the bonded pairs of atoms are known, hydrogens among them.

Each atom has places for further bonds: those its usual valence leaves (one for a carbon with three neighbours, two for a
nitrile's), and some beyond it (one for a nitrogen with three neighbours, which then is N⁺). Two places of bonded atoms that
meet make their bond one order higher. A place that is left open, or used beyond the usual valence, has a cost: little for O⁻
and N⁺, much for a carbon without its four bonds. The structure of least cost is a matching of greatest weight in the graph of
all places. As the weights belong to the places and not to the bonds, it is found by taking the places in the order of their
weight, each along an alternating path (Edmonds' blossom algorithm; the sets of places a matching can fill form a matroid).

Groups of atoms with places next to each other are solved one by one, each for several charges of its own, and then put
together for the charge of the whole.

RDKit's ``DetermineBondOrders`` tries combinations of valences until one fits; for about one molecule in fifty, any with three
nitro groups on a benzene ring among them, it finds none or a wrong one.

Where the hydrogens are not known either, only short bonds can be multiple ones, and a place left open holds a hydrogen.
"""

from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from itertools import combinations, pairwise, product
from typing import NamedTuple

Pair = tuple[int, int]

HALOGENS = {9, 17, 35, 53, 85}
CHALCOGENS = {8, 16, 34, 52}
HEAVY_CHALCOGENS = CHALCOGENS - {8}
HEAVY_PNICTOGENS = {15, 33, 51}
#: The outer electrons of the heavier atoms that can use lone pairs for further bonds.
OUTER = {**dict.fromkeys((14, 32, 50, 82), 4), **dict.fromkeys((15, 33, 51, 83), 5), **dict.fromkeys((16, 34, 52, 84), 6), **dict.fromkeys((17, 35, 53, 85), 7), **dict.fromkeys((36, 54, 86), 8)}
#: From how many neighbours on such an atom may have done so, by its outer electrons, and how many of these it has used at least.
CENTRAL = {4: 3, 5: 4, 6: 3, 7: 2, 8: 2}
USED = {4: 2, 5: 3, 6: 2, 7: 1, 8: 2}
OTHER_PAIRS = 60.0  # what it costs such an atom to have another number of lone pairs than its shape shows, or than is usual
#: Four bonds, but less at home with a charge or an unpaired electron than nitrogen or oxygen.
TETRAVALENT = {6: 40.0, 14: 30.0, 32: 30.0}

TRIPLE = 1.4  # how short a triple bond is, where a double one is 1 and a single one 0
#: How short a nitrogen's bond to carbon, inside an unsaturated ring and elsewhere, or an oxygen's is before a double bond is likelier
#: than a hydrogen: beside a ring or a C=O group an amine's bond is short as well. On an aromatic ring, a phenol's and an aniline's
#: are likelier than a quinone's.
IN_RING, AMIDINE, IMINE, ON_RING, KETONE, QUINONE, NEVER = 0.45, 0.4, 0.75, 1.1, 0.75, 0.95, 1.3
AMIDE = 10.0  # what an amide's oxygen without its double bond costs at least, and an acid's costs more than its length says
CERTAIN = 30.0  # what it costs to leave a place open that is sure to be filled
ENOUGH = 1e6  # the weight of a place that is always filled, by a bond or by its stand-in
#: What shifts the balance between structures with more and with less charge.
TILTS = (0.0, 7.0, -9.0, 9.5, -14.0, 11.0, -20.0, 14.0, -26.0, 20.0, -33.0, 26.0, -39.0, 33.0, -45.0, 45.0)
APART = 20.0  # for each charge of a group
IN_ALL = 7.0  # for each charge of the whole, where the charge is not known
CARBENE = 45.0  # what a carbon with a lone pair costs less than one with two unpaired electrons
#: For an electron taken from the lone pair of an atom with this many neighbours at most: the radical cations of amines, sulfides,
#: water. A second one costs as much again.
LONE_PAIRS = {**dict.fromkeys(HEAVY_PNICTOGENS, (40.0, 3)), 7: (40.0, 3), **dict.fromkeys(HEAVY_CHALCOGENS, (42.0, 2)), 8: (60.0, 2), **dict.fromkeys(HALOGENS, (70.0, 1))}
#: For a charge on carbon in place of an unpaired electron: C⁻≡O⁺ has one, but C⁺≡C–O⁻ is C=C=O with a lone pair.
OWN = {-1: 8.0, 0: 0.0, 1: 35.0}


def pair(a: int, b: int) -> Pair:
    return (a, b) if a < b else (b, a)


@dataclass
class Lewis:
    """A Lewis structure: bond orders, and the charges and unpaired electrons of its atoms."""

    orders: dict[Pair, int] = field(default_factory=dict)
    charges: dict[int, int] = field(default_factory=dict)
    unpaired: dict[int, int] = field(default_factory=dict)

    @property
    def charge(self) -> int:
        return sum(self.charges.values())

    @property
    def radical(self) -> bool:
        return any(self.unpaired.values())

    @property
    def plain(self) -> bool:
        return not self.radical and not any(self.charges.values())


class Place(NamedTuple):
    """Room for one more bond: what it costs, and the charge that comes with it, left open and used."""

    atom: int
    open_cost: float = 0.0
    open_charge: int = 0
    used_cost: float = 0.0
    used_charge: int = 0
    free: bool = False  # left open, it is an unpaired electron, a cation or an anion: a carbon's

    def weight(self, tilt: float, unpaired: float | None = None) -> float:
        """What filling it is worth. ``unpaired``: what an electron alone costs there more than two, if it holds one when open."""
        if unpaired is not None:
            left = self.open_cost + (unpaired if self.open_charge < 0 else 0.0)
        else:
            left = self.open_cost - abs(tilt) if self.free else self.open_cost + tilt * self.open_charge
        return left - self.used_cost - tilt * self.used_charge


class Kind(NamedTuple):
    """One way an atom can bind: the charge its number of neighbours gives it, and its places."""

    charge: int
    places: list[Place]
    lonely: int = 0  # valences no bond can use: the fourth of a carbon with one neighbour
    cost: float = 0.0


class Solution(NamedTuple):
    """The places of a group and which of them meet, with the atoms' charges and lonely valences beside them."""

    cost: float
    charge: int
    places: list[Place]
    mates: list[int | None]
    charges: dict[int, int]
    lonely: dict[int, int]

    @property
    def filled(self) -> int:
        return sum(mate is not None for mate in self.mates)


class Choice(NamedTuple):
    """A solution, with the places whose electron is unpaired although they would hold a pair, and those of free charge."""

    cost: float
    solution: Solution
    radicals: tuple[int, ...]
    signs: tuple[int, ...]
    sign: int


class Shape(NamedTuple):
    """What the positions of the heavy atoms tell where the hydrogens are left out."""

    short: Mapping[Pair, float]  # the bonds that can be multiple ones, with 1 for the length of a double bond and 0 for a single one's
    linear: Collection[int]  # the atoms with two neighbours in a line
    sure: Collection[int]  # carbon atoms that have a multiple bond
    quinoid: Collection[int]  # those of rings of six carbon atoms with single bonds to their neighbours in the ring


class Skeleton:
    """Atoms and which are bonded."""

    def __init__(self, numbers: Sequence[int], near: Sequence[Sequence[int]], rings: Iterable[Collection[int]] = (), pyramids: Collection[int] = (),
                 pairs: Mapping[int, int] | None = None, *, seldom: bool = False) -> None:
        """``pairs``: how many lone pairs the shape of an atom among halogens shows. ``seldom``: whether a heavier atom may have
        lone pairs or an unpaired electron beside any other atoms too, as in (CH₃)₃PO⁻."""
        self.numbers, self.near, self.pyramids, self.pairs, self.seldom = numbers, near, pyramids, pairs or {}, seldom
        self.rings = [set(ring) for ring in rings]
        self.fixed: dict[int, int] = {}  # the charges of the atoms that can bind in one way only

    # -- what each atom may do ------------------------------------------------------------------------------------------

    def _asks(self, i: int, *, carbon: bool = False) -> bool:
        """Whether an atom beside a heavier one is there for a double bond to it: a single oxygen, an imide's nitrogen."""
        z, degree = self.numbers[i], len(self.near[i])
        return (z in CHALCOGENS and degree == 1) or (z == 7 and degree <= 2) or (carbon and z == 6 and degree == 3 and not any(i in r for r in self.rings))

    def kinds(self, i: int) -> list[Kind] | None:
        """The ways an atom can bind, the usual one first; None for one this table does not hold."""
        z, near = self.numbers[i], self.near[i]
        usual, outer, count, halogens = self._usual(i), OUTER.get(z, 0), len(near), sum(self.numbers[n] in HALOGENS for n in near)
        if not outer or count < CENTRAL[outer] or (not self.seldom and (any(map(self._asks, near)) or (i not in self.pairs and halogens < max(2, count - 1)))):
            return usual
        if z in {17, 35, 36, 86} and halogens + sum(self.numbers[n] in {7, 15, *CHALCOGENS} for n in near) < 2:
            return usual
        # TeCl₆²⁻ keeps a lone pair and TeF₆ none, ICl₂⁻ three and ICl₂⁺ two: by its charge, if the shape does not tell.
        ways = {pairs: Kind(q, [], cost=OTHER_PAIRS) for pairs in range(4) if -4 <= (q := outer - count - 2 * pairs) <= 1 and outer - 2 * pairs >= USED[outer]
                and not (z == 14 and pairs and count > 3)}
        if count <= outer and z not in {17, 35, 36, 86}:  # SF₅ and SF₆⁻ have an unpaired electron
            ways[-1] = Kind((outer - count) % 2 - 1, [], lonely=1, cost=OTHER_PAIRS)
        if self.seldom and (outer, count) == (6, 4):  # (CH₃)₂S(=O)O⁻, a sulfone with an electron more
            ways[-2] = Kind(0, [Place(i, 12.0, 1)], lonely=1, cost=OTHER_PAIRS)
        shown = ways.pop(self.pairs[i], None) if i in self.pairs else None
        if shown is None:
            return [*(usual or []), *(way for way in ways.values() if way.lonely or way.charge not in {k.charge for k in usual or []})]
        return [shown._replace(cost=0.0), *ways.values(), *(k._replace(cost=OTHER_PAIRS) for k in usual or [] if k.places)]

    def _usual(self, i: int) -> list[Kind] | None:
        z, near = self.numbers[i], self.near[i]
        degree = len(near)
        if z == 1:
            return [Kind(0, [])] if degree == 1 else None
        if z in TETRAVALENT:
            if degree > 4:
                return [Kind(4 - degree, [])] if z != 6 and degree <= 6 else None
            return [Kind(0, [Place(i, open_cost=TETRAVALENT[z], free=True)] * min(2, 4 - degree), lonely=max(0, 2 - degree))]
        if z == 5:
            return [Kind(-1, [])] if degree == 4 else [Kind(0, [Place(i, open_cost=30.0, free=True)] * (3 - degree))] if degree < 4 else None
        if z == 7:
            extra = Place(i, used_cost=8.0, used_charge=1)
            return [None, [Kind(0, [Place(i, 11.0, -1), Place(i, 30.0, -1)])], [Kind(0, [Place(i, 12.0, -1), extra])],
                    [Kind(0, [extra])], [Kind(1, [])]][degree] if degree <= 4 else None
        if z == 8:
            extra = Place(i, used_cost=28.0, used_charge=1)
            return [None, [Kind(0, [Place(i, 10.0, -1), extra])], [Kind(0, [extra])], [Kind(1, [])]][degree] if degree <= 3 else None
        if z in HEAVY_CHALCOGENS:
            return self._sulfur(i)
        if z in HEAVY_PNICTOGENS:
            return self._phosphorus(i)
        if z in HALOGENS or z in {36, 54, 86}:
            return self._halogen(i)
        return None

    def _sulfur(self, i: int) -> list[Kind] | None:
        near, more = self.near[i], Place(i, 12.0, 1)
        asked = sum(self._asks(n, carbon=len(near) == 4) for n in near)
        if len(near) == 1:
            return [Kind(0, [Place(i, 9.0, -1), Place(i, used_cost=30.0, used_charge=1)])]
        if len(near) == 2:
            two = Kind(0, [Place(i, used_cost=29.0, used_charge=1)])
            if asked < 2:
                return [two]
            return [two, Kind(0, [more] * 2)] if any(i in ring for ring in self.rings) else [Kind(0, [more] * 2), two]
        if len(near) == 3:
            flat = asked == 3 and i not in self.pyramids  # SO₃, and not the sulfite ion
            return [Kind(1, [])] if not asked else [Kind(0, [more] * 3), Kind(0, [more])] if flat else [Kind(0, [more])]
        if len(near) == 4:
            return [Kind(0, [more] * 2)] if asked > 1 else [Kind(1, [Place(i, 12.0, -1)])] if asked else [Kind(0, [])]
        if len(near) == 5:
            return [Kind(0, [more])] if asked else [Kind(-1, [])]
        return [Kind(0, [])] if len(near) == 6 else None

    def _phosphorus(self, i: int) -> list[Kind] | None:
        near, more = self.near[i], Place(i, 12.0, 1)
        if len(near) < 3:
            return [Kind(0, [Place(i, 20.0, -1), Place(i, 30.0, -1)][len(near) - 1:])] if near else None
        if len(near) == 3:
            three = Kind(0, [])
            return [Kind(0, [more] * 2), three] if sum(map(self._asks, near)) > 1 and i not in self.pyramids else [three]
        return {4: [Kind(0, [more])], 5: [Kind(0, [])], 6: [Kind(-1, [])]}.get(len(near))

    def _halogen(self, i: int) -> list[Kind] | None:
        """A halogen or noble gas with several neighbours has an odd or even number of bonds, up to seven or eight."""
        near, most = self.near[i], 7 if self.numbers[i] in HALOGENS else 8
        if len(near) == 1:
            return [Kind(0, [], lonely=most - 7)]  # XeF is a radical
        if not 1 < len(near) <= most:
            return None
        asked = min(sum(map(self._asks, near)), most - len(near))
        if (len(near) + asked - most) % 2 == 0:
            return [Kind(0, [Place(i, 6.0, -1)] * asked)]
        if asked:  # chlorine dioxide, chlorite; with one more bond the chloryl cation
            return [Kind(0, [*[Place(i, 6.0, -1)] * (asked - 1), Place(i, used_cost=28.0, used_charge=1)])]
        return [Kind(-1 if all(self.numbers[n] in HALOGENS for n in near) else 1, [])] if most == 7 else None

    # -- the cheapest structure -----------------------------------------------------------------------------------------

    def solve(self, charge: int | None, prefer: Collection[int] = ()) -> Lewis | None:
        """The structure with this total charge that costs least; None if there is none. Without a charge the cheapest of all: a
        carboxylate and a guanidinium are ions, a nitroxide and a phenoxyl radical are not. Where an electron stays unpaired, it
        is on an atom of ``prefer`` rather than on another."""
        kinds = [self.kinds(i) for i in range(len(self.numbers))]
        if any(k is None for k in kinds):
            return None
        known = [k for k in kinds if k is not None]
        groups = self._groups(known)
        among = {i for group in groups for i in group}
        self.fixed = {i: k[0].charge for i, k in enumerate(known) if i not in among}
        lewis = Lewis({pair(i, j): 1 for i, near in enumerate(self.near) for j in near}, dict(self.fixed))
        missing = None if charge is None else charge - lewis.charge
        taken = [(0.0, -1), *self._lone_pairs(known)[:missing or 0]] if missing and missing > 0 else [(0.0, -1)]
        table = [self._choices(group, known, prefer, TILTS[:1]) for group in groups]
        plain = [0 in choices and choices[0].cost == 0 for choices in table]
        table = [{0: choices[0]} if done else self._choices(group, known, prefer) for group, choices, done in zip(groups, table, plain, strict=True)]
        found = self._best(table, missing, lewis.charge, taken)
        if (found is None or len(taken) > 1) and any(plain):  # a quinone's dianion: a group that could do without a charge has one
            found = self._best([self._choices(group, known, prefer) for group in groups], missing, lewis.charge, taken)
        if found is None:
            return None
        chosen, pairs = found
        for choice in chosen:
            self._write(choice, lewis)
        for _, i in pairs:
            lewis.charges[i], lewis.unpaired[i] = lewis.charges.get(i, 0) + 1, lewis.unpaired.get(i, 0) + 1
        lewis.charges = {i: q for i, q in lewis.charges.items() if q}
        lewis.unpaired = {i: n for i, n in lewis.unpaired.items() if n}
        return lewis

    def _lone_pairs(self, kinds: list[list[Kind]]) -> list[tuple[float, int]]:
        """The atoms a lone pair can lose an electron from, and what it costs, the cheapest first."""
        out = [(LONE_PAIRS[z][0], i) for i, z in enumerate(self.numbers) if z in LONE_PAIRS and len(self.near[i]) <= LONE_PAIRS[z][1] and not kinds[i][0].charge]
        return sorted(out)

    def _best(self, table: list[dict[int, Choice]], charge: int | None, fixed: int, taken: list[tuple[float, int]]) -> tuple[list[Choice], list[tuple[float, int]]] | None:
        """A choice for each group, and the lone pairs that lose an electron, for this charge in all."""
        ways = []
        for k in range(len(taken)):
            found = self._together(table, None if charge is None else charge - k, fixed)
            if found is not None:
                charged = {place.atom for c in found for place, mate in zip(c.solution.places, c.solution.mates, strict=True) if place.used_charge and mate is not None}
                pairs = [(cost, i) for cost, i in taken[1:] if i not in charged][:k]
                if len(pairs) == k:
                    ways.append((sum(c.cost for c in found) + sum(cost for cost, _ in pairs), k, found, pairs))
        return min(ways, key=lambda way: way[:2])[2:] if ways else None

    def _groups(self, kinds: list[list[Kind]]) -> list[list[int]]:
        """The atoms with places, in groups of neighbours."""
        having = {i for i, options in enumerate(kinds) if len(options) > 1 or any(k.places or k.lonely for k in options)}
        out, seen = [], set()
        for start in sorted(having):
            if start in seen:
                continue
            seen.add(start)
            group = [start]
            for i in group:
                new = [j for j in self.near[i] if j in having and j not in seen]
                seen.update(new)
                group.extend(new)
            out.append(sorted(group))
        return out

    def _choices(self, group: list[int], kinds: list[list[Kind]], prefer: Collection[int], tilts: Iterable[float] = TILTS) -> dict[int, Choice]:
        """For each charge a group can have, its cheapest way."""
        out: dict[int, Choice] = {}
        several = sorted((i for i in group if len(kinds[i]) > 1), key=lambda i: kinds[i][1].cost)[:4]
        for picks in product(*(range(len(kinds[i])) for i in several)):
            picked = dict(zip(several, picks, strict=True))
            way = {i: kinds[i][picked.get(i, 0)] for i in group}
            solved: dict[float, Solution] = {}
            for tilt in tilts:
                solved[tilt] = self._match(way, tilt, prefer, start=solved[min(solved, key=lambda t: abs(t - tilt))] if solved else None)
            for sign in (1, -1):
                for near, far in pairwise(sorted((tilt for tilt in solved if tilt * sign >= 0), key=abs)):
                    self._first_changes(way, prefer, solved, near, far)
            solutions = list(solved.values())
            if len(solved) > 1:  # the best place for an electron pair is not the best for one electron: DPPH's is on the nitrogen
                solutions += [self._match(way, tilt, prefer, start=solved[0.0], unpaired=True) for tilt in (0.0, APART)]
                solutions.append(self._match({i: self._uncharged(i, kind) for i, kind in way.items()}, 0.0, prefer))
            for solution in solutions:
                self._charges(solution, prefer, out)
        return out

    def _uncharged(self, i: int, kind: Kind) -> Kind:
        """An atom without the places that make an amine, an ether or a C=O a cation. No tilt leaves them open where an anion that has
        them costs little more, and the radical beside an imide's nitrogen is never seen between its cation and that."""
        if self.numbers[i] == 7 and (len(self.near[i]) < 3 or any(self.numbers[n] == 8 and len(self.near[n]) == 1 for n in self.near[i])):
            return kind  # an azide's, a nitro group's
        return kind._replace(places=[place for place in kind.places if not place.used_charge])

    def _first_changes(self, way: dict[int, Kind], prefer: Collection[int], solved: dict[float, Solution], near: float, far: float) -> None:
        """Atoms that are alike give up their bonds at almost the same tilt, all of a benzene ring's: find the first ones to do so,
        for a radical cation has only two of them open."""
        for _ in range(4):
            if abs(solved[near].filled - solved[far].filled) <= 2 and abs(solved[near].charge - solved[far].charge) <= 2:
                return
            low, high = near, far
            while abs(high - low) > 2e-5:
                middle = (low + high) / 2
                solved[middle] = self._match(way, middle, prefer, start=solved[low])
                same = solved[middle].filled == solved[near].filled and solved[middle].charge == solved[near].charge
                low, high = (middle, high) if same else (low, middle)
            near = high

    def _charges(self, solution: Solution, prefer: Collection[int], out: dict[int, Choice]) -> None:
        """The charges a solution can have: a carbon's open place is of either sign or none, an O⁻ can be O•."""
        opened = [k for k, mate in enumerate(solution.mates) if mate is None]
        inside = {place.atom for place in solution.places} | set(solution.charges)
        beside = sum(self.fixed.get(n, 0) for n in {n for i in inside for n in self.near[i]} - inside)  # the boron's of borane carbonyl
        free = [k for k in opened if solution.places[k].free]
        pairs = sorted((k for k in opened if solution.places[k].open_charge < 0 and not solution.places[k].free),
                       key=lambda k: (solution.places[k].atom not in prefer, self._unpaired_cost(solution.places[k].atom)))
        spare = [*free, *(-1 - i for i, n in solution.lonely.items() for _ in range(n))]
        for count in range(len(pairs) + 1):
            cost = solution.cost + sum(self._unpaired_cost(solution.places[k].atom) for k in pairs[:count])
            for sign in range(-len(spare), len(spare) + 1):
                total = solution.charge + count + sign
                here = cost + APART * (abs(total + beside) - abs(beside)) + OWN[(sign > 0) - (sign < 0)] * abs(sign)
                if total not in out or here < out[total].cost - 1e-9:
                    out[total] = Choice(here, solution, tuple(pairs[:count]), tuple(spare[:abs(sign)]), sign)

    def _unpaired_cost(self, i: int) -> float:
        """What it costs more to have an unpaired electron on an atom than a negative charge."""
        beside = self.near[i][0] if self.near[i] else i
        z, oxygens = self.numbers[beside], sum(self.numbers[n] in CHALCOGENS and len(self.near[n]) == 1 for n in self.near[beside])
        if self.numbers[i] != 8:
            return 30.0 if self.numbers[i] in CHALCOGENS and oxygens > 1 else 8.0  # of a dithiocarbamate, a thiosulfate
        if z in OUTER and sum(self.numbers[n] in HALOGENS for n in self.near[beside]) > 3:
            return 30.0  # of TeF₅O⁻, IF₄O⁻
        # A nitro group's oxygen is not a radical, though nitrogen dioxide's is: an atom with two terminal oxygens and a
        # neighbour besides them (a nitro or a chlorate group) keeps its charge instead.
        loose = oxygens < 2 or oxygens == len(self.near[beside])
        if len(self.near[beside]) < 4 and (z == 8 or (z in {7, *HALOGENS} and oxygens < 3 and loose)):
            return 10.0  # a peroxyl radical, a nitroxide, nitrogen dioxide, chlorine dioxide
        return 30.0 if oxygens > 1 or (len(self.near[beside]) > 3 and z == 7) else 15.0  # of a carboxylate, a sulfate, an amine oxide

    @staticmethod
    def _together(table: list[dict[int, Choice]], charge: int | None, fixed: int) -> list[Choice] | None:
        """One choice for each group, of least cost for this charge in all, or for any (``fixed``: that of the other atoms)."""
        ways: list[dict[int, tuple[float, int]]] = [{0: (0.0, 0)}]  # after each group: a total, its cost and the group's own charge
        for choices in table:
            new: dict[int, tuple[float, int]] = {}
            for total, (cost, _) in ways[-1].items():
                for q, choice in choices.items():
                    if total + q not in new or cost + choice.cost < new[total + q][0] - 1e-9:
                        new[total + q] = (cost + choice.cost, q)
            ways.append(new)
        if charge is None:
            charge = min(ways[-1], key=lambda total: ways[-1][total][0] + IN_ALL * abs(total + fixed), default=0)
        if charge not in ways[-1]:
            return None
        out = []
        for choices, way in zip(reversed(table), reversed(ways), strict=False):
            out.append(choices[way[charge][1]])
            charge -= way[charge][1]
        return out[::-1]

    @staticmethod
    def _write(choice: Choice, lewis: Lewis) -> None:
        solution = choice.solution
        lewis.charges.update(solution.charges)
        lewis.unpaired.update(solution.lonely)
        for k, (place, mate) in enumerate(zip(solution.places, solution.mates, strict=True)):
            i = place.atom
            if mate is not None:
                if k < mate:
                    lewis.orders[pair(i, solution.places[mate].atom)] += 1
                lewis.charges[i] = lewis.charges.get(i, 0) + place.used_charge
            elif place.free or k in choice.radicals:
                lewis.unpaired[i] = lewis.unpaired.get(i, 0) + 1
            else:
                lewis.charges[i] = lewis.charges.get(i, 0) + place.open_charge
        for k in choice.signs:
            i = solution.places[k].atom if k >= 0 else -1 - k
            lewis.charges[i] = lewis.charges.get(i, 0) + (1 if choice.sign > 0 else -1)
            lewis.unpaired[i] -= 1

    # -- without hydrogens ----------------------------------------------------------------------------------------------

    def bare(self, shape: Shape, prefer: Collection[int] = ()) -> Lewis:
        """The structure of the heavy atoms alone. Those of ``prefer`` are bound to something else and rather have single bonds."""
        lewis = Lewis({pair(i, j): 1 for i, near in enumerate(self.near) for j in near})
        some = {i for bond in shape.short for i in bond}
        rings = [ring for ring in self.rings if all(i in some for i in ring if self.numbers[i] == 6)]  # those that can be aromatic
        way = {i: self._room(i, shape, rings) for i in range(len(self.numbers))}
        for a, b, c, d in self._tetrapyrroles():  # two of the nitrogens, opposite each other, have a hydrogen or a bond of their own to the metal
            choices = [way | {i: Kind(0, []) for i in own} | {i: Kind(0, [Place(i, open_cost=CERTAIN, free=True)]) for i in others}
                       for own, others in (((a, c), (b, d)), ((b, d), (a, c)))]
            way = min(choices, key=lambda choice: self._match(choice, 0.0, prefer, shape.short).cost)
        self._write(Choice(0.0, self._match(way, 0.0, prefer, shape.short), (), (), 0), lewis)
        for i in [i for i, q in lewis.charges.items() if q > 0 and self.numbers[i] == 7]:  # of a nitro group, a nitrone or a pyridine's
            oxides = [n for n in self.near[i] if self.numbers[n] == 8 and len(self.near[n]) == 1]  # oxide: however long, no hydroxyl group
            if oxides and not any(lewis.charges.get(n) for n in oxides) and (single := [n for n in oxides if lewis.orders[pair(i, n)] == 1]):
                lewis.charges[single[0]] = -1
        return Lewis(lewis.orders, {i: q for i, q in lewis.charges.items() if q})

    def _tetrapyrroles(self) -> list[tuple[int, int, int, int]]:
        """The four nitrogens of each porphyrin, chlorin or phthalocyanine, one after the other around the ring: in rings of five that
        an atom each joins to the next."""
        inner = {i for ring in self.rings if len(ring) == 5 for i in ring if self.numbers[i] == 7 and len(self.near[i]) == 2}
        after = {i: {n for a in self.near[i] for x in self.near[a] if x != i for b in self.near[x] if b != a for n in self.near[b] if n in inner and n != i} for i in inner}
        out = []
        for a in sorted(inner):
            for b, d in combinations(sorted(after[a]), 2):
                out += [(a, b, c, d) for c in after[b] & after[d] if a < min(b, c, d) and c not in after[a]]
        return out

    def _room(self, i: int, shape: Shape, rings: Sequence[Collection[int]]) -> Kind:
        """The places the lengths of an atom's bonds speak for: the shorter the bond, the more they do."""
        short, linear, sure, quinoid = shape
        z, near = self.numbers[i], self.near[i]
        lengths = {n: short[pair(i, n)] for n in near if pair(i, n) in short}
        best = max(lengths.values(), default=0.0)
        place = Place(i, open_cost=10 * best + 10 * (i in sure), free=True)
        on_nitrogen = len(near) == 1 and self.numbers[near[0]] == 7
        at_an_end = len(near) == 1 and near[0] in linear and len(self.near[near[0]]) == 2  # of a line of atoms
        if z == 8 and on_nitrogen and len(self.near[near[0]]) == 4:  # an amine oxide's
            return Kind(-1, [])
        if not lengths and not (z == 7 and len(near) == 4) and (z in {6, 7, 8} or len(near) < 3):
            return Kind(0, [])
        if z == 6:
            alone = len(near) == 1 and len(self.near[near[0]]) == 1 and self.numbers[near[0]] in {7, 8}
            if best > TRIPLE and (alone or (on_nitrogen and near[0] in linear)):  # of carbon monoxide or cyanide, or an isocyanide's
                return Kind(-1, [place] * 2)
            return Kind(0, [place] * (0 if len(near) > 3 else 2 if i in linear or (len(near) == 1 and best > TRIPLE) else 1))
        if z == 7:
            oxide = any(self.numbers[n] == 8 and len(self.near[n]) == 1 for n in lengths)
            if len(near) > 3 or (len(near) == 3 and oxide) or i in linear:  # ammonium, nitro, N-oxide, the middle one of an azide
                return Kind(1, [place] * max(0, 4 - len(near)))
            if len(near) == 3:
                return Kind(0, [Place(i, used_cost=5.0, used_charge=1)])
            if at_an_end and (on_nitrogen or all(self.numbers[n] == 8 and len(self.near[n]) == 1 for n in self.near[near[0]] if n != i)):
                return Kind(0, [place, Place(i, open_cost=3.0, open_charge=-1)])  # an azide's or a diazo compound's last, or a cyanate's
            if len(near) == 1 and best > TRIPLE:
                return Kind(0, [place] * 2)
            if any(i in ring for ring in rings):
                return Kind(0, [place._replace(open_cost=max(10 * (s - (0.3 if self.numbers[n] != 6 else IN_RING)) for n, s in lengths.items()))])
            return Kind(0, [place._replace(open_cost=max(10 * (s - 0.3) if self.numbers[n] != 6 else 25 * (s - self._imine(i, n, rings, quinoid)) for n, s in lengths.items()))])
        if z == 8:
            if at_an_end or (on_nitrogen and len(self.near[near[0]]) > 2):
                return Kind(0, [place._replace(open_charge=-1, free=False)])
            if len(near) == 1 and best > TRIPLE and len(self.near[near[0]]) == 1:  # carbon monoxide
                return Kind(1, [place] * 2)
            if len(near) > 1:
                return Kind(0, [])
            at = near[0]
            on_benzene = at not in quinoid and any(at in ring and len(ring) == 6 and all(self.numbers[n] == 6 for n in ring) for ring in rings)
            cost = 20 * (best - (QUINONE if on_benzene else {6: KETONE, 7: 0.3}.get(self.numbers[at], 0.0)))
            if self.numbers[at] == 6 and sum(self.numbers[n] == 8 and len(self.near[n]) == 1 for n in self.near[at]) > 1:
                return Kind(0, [place._replace(open_cost=cost + AMIDE)])  # an acid has its double bond there, not between two of them
            return Kind(0, [place._replace(open_cost=max(cost, AMIDE) if self._amide(at, rings) else cost)])
        if z in HEAVY_CHALCOGENS and at_an_end:  # a thiocyanate's
            return Kind(0, [place._replace(open_charge=-1, free=False)])
        if len(near) == 1 or (z in HEAVY_PNICTOGENS and len(near) == 2):
            return Kind(0, [place] if z in HEAVY_CHALCOGENS | HEAVY_PNICTOGENS else [])
        known = self.kinds(i) if z not in TETRAVALENT and (z != 5 or len(near) == 4) else None
        return known[0] if known else Kind(0, [])

    def _amide(self, c: int, rings: Sequence[Collection[int]]) -> bool:
        """Whether a carbon atom with an oxygen at its end has a nitrogen that no double bond can go to: with three neighbours, or not
        in a ring that can be aromatic."""
        return self.numbers[c] == 6 and any(self.numbers[n] == 7 and (len(self.near[n]) == 3 or not any(n in ring for ring in rings)) for n in self.near[c])

    def _imine(self, i: int, c: int, rings: Sequence[Collection[int]], quinoid: Collection[int]) -> float:
        """How short the bond of a nitrogen outside of rings to this carbon atom is if it is a double one: hardly ever where that has an
        oxygen at its end (C(OH)=N), seldom on an aromatic ring of six without a nitrogen of three neighbours next to it, but one of
        an amidine's or a guanidine's is."""
        others = [n for n in self.near[c] if n != i]
        if any(self.numbers[n] == 8 and len(self.near[n]) == 1 for n in others):
            return NEVER
        around = [ring for ring in rings if c in ring]
        if not around and any(self.numbers[n] == 7 for n in others):
            return AMIDINE
        amine = any(len(ring) == 6 for ring in around) and c not in quinoid and not any(self.numbers[n] == 7 and len(self.near[n]) == 3 for n in others)
        return ON_RING if amine else IMINE

    def _match(self, way: dict[int, Kind], tilt: float, prefer: Collection[int], short: Mapping[Pair, float] | None = None, start: Solution | None = None, unpaired: bool = False) -> Solution:
        """The places that meet, at least cost. Of places as good as each other those of ``prefer`` are left open, then the last.
        ``start``: the solution at another tilt, which this one differs little from. ``unpaired``: an open place holds one electron,
        not two."""
        places = [place for i in way for place in way[i].places]
        of: dict[int, list[int]] = {}
        for k, place in enumerate(places):
            of.setdefault(place.atom, []).append(k)
        reach = [[other for n in self.near[place.atom] if short is None or pair(place.atom, n) in short for other in of.get(n, ())] for place in places]
        seconds = {k for ks in of.values() for k in ks[1:]}  # of a triple bond one part opens before the other
        order = [0.2 * (place.atom in prefer) + 1e-4 * (k + len(places) * (k in seconds)) for k, place in enumerate(places)]
        own = [place.weight(tilt, self._unpaired_cost(place.atom) if unpaired else None) for place in places]
        weights = [w - after if w >= 0 else w + after for w, after in zip(own, order, strict=True)]
        # A place that is better left open gets a stand-in to be filled with, which the gain belongs to.
        first: list[int | None] = list(start.mates) if start else [None] * len(places)
        for k in range(len(places)):
            if weights[k] < 0:
                if start and first[k] is None:
                    first[k] = len(reach)
                first.append(k if first[k] == len(reach) else None)
                reach[k].append(len(reach))
                reach.append([k])
                weights.append(-weights[k])
                weights[k] = ENOUGH - k
        mates = matching(reach, weights, first)
        met = [m if m is not None and m < len(places) else None for m in mates[:len(places)]]
        cost = sum(kind.cost for kind in way.values()) + sum(p.open_cost if m is None else p.used_cost for p, m in zip(places, met, strict=True))
        cost -= CARBENE * sum(self.numbers[i] == 6 and len(self.near[i]) == 2 and all(met[k] is None for k in ks) and any(self.numbers[n] not in {1, 6} for n in self.near[i])
                              for i, ks in of.items())
        charges = {i: kind.charge for i, kind in way.items()}
        charge = sum(charges.values()) + sum((0 if p.free else p.open_charge) if m is None else p.used_charge for p, m in zip(places, met, strict=True))
        return Solution(cost, charge, places, met, charges, {i: kind.lonely for i, kind in way.items() if kind.lonely})


def matching(reach: Sequence[Sequence[int]], weights: Sequence[float], start: Iterable[int | None] = (), roots: Iterable[int] | None = None) -> list[int | None]:
    """The partner of each vertex in a matching whose filled vertices weigh most (weights of 0 or more). ``start``: a matching to
    begin with. Each vertex it leaves out, or each of these ``roots``, is taken in once, if need be in the place of the lightest one
    it can replace."""
    size = len(reach)
    mate = [-1 if m is None else m for m in start] or [-1] * size
    for root in sorted(range(size) if roots is None else roots, key=lambda v: -weights[v]):
        if mate[root] < 0:
            parent, base, outer = [-1] * size, list(range(size)), [False] * size
            outer[root] = True
            queue, end = [root], -1

            def meeting(a: int, b: int, base: list[int] = base, parent: list[int] = parent) -> int:
                """The first common vertex of two ways back to the root."""
                on = set()
                while True:
                    a = base[a]
                    on.add(a)
                    if mate[a] < 0:
                        break
                    a = parent[mate[a]]
                while base[b] not in on:
                    b = parent[mate[base[b]]]
                return base[b]

            for v in queue:
                for w in reach[v]:
                    if base[v] == base[w] or mate[v] == w:
                        continue
                    if w == root or (mate[w] >= 0 and parent[mate[w]] >= 0):  # an odd circle: every vertex of it can be an end
                        top = meeting(v, w)
                        inside: set[int] = set()
                        for a, child in ((v, w), (w, v)):
                            while base[a] != top:
                                inside.update((base[a], base[mate[a]]))
                                parent[a] = child
                                child = mate[a]
                                a = parent[mate[a]]
                        for u in range(size):
                            if base[u] in inside:
                                base[u] = top
                                if not outer[u]:
                                    outer[u] = True
                                    queue.append(u)
                    elif parent[w] < 0:
                        parent[w] = v
                        if mate[w] < 0:
                            end = w
                            break
                        outer[mate[w]] = True
                        queue.append(mate[w])
                if end >= 0:
                    break
            if end < 0:  # none is free: take the place of a lighter one
                lighter = min(queue, key=lambda u: weights[u])
                if weights[lighter] >= weights[root]:
                    continue
                end = mate[lighter]
                mate[lighter] = -1
            while end >= 0:
                before = parent[end]
                after = mate[before]
                mate[before], mate[end] = end, before
                end = after
    return [m if m >= 0 else None for m in mate]
