"""Groups written with even bonds, neither single nor double: a carboxylate, a nitro group or guanidinium in the files of many programs,
some of which write every conjugated bond so.

Molecules here have even bonds in aromatic rings alone. Outside them a group gets the single and double bonds of one of its forms, which is
a matching: each carbon atom has one double bond, and of the atoms that bear a lone pair oxygen comes before sulfur and that before
nitrogen, as in an amide. The atoms of sulfones, phosphates and nitro groups have as many as their valence allows with the oxygen at
their ends. A carbon atom that no other is left for has one with a nitrogen atom that has three bonds, a cation then: guanidinium.

Most files that are drawings leave hydrogens out, so that an atom without a double bond may have one. Which nitrogen atoms of aromatic
rings have one follows from Hückel's rule then: they give their ring two electrons, not one, so that a ring of five has one of them
(pyrrole, imidazole), and one of six none (pyridine) but for each carbon atom that has its double bond outside the ring and gives it
none (pyridone, guanine, uracil). Oxygen beside a ring has a double bond where that leaves the ring its electrons, and otherwise in
quinones. In a file with all its hydrogens as many double bonds as can be are right.
"""

from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping, Sequence
from typing import NamedTuple

from rdkit import Chem

from .lewis import matching

TABLE = Chem.GetPeriodicTable()
BORON, CARBON, NITROGEN, OXYGEN, CHALCOGENS, PNICTOGENS, FOUR_BONDS = 5, 6, 7, 8, {8, 16, 34, 52}, {7, 15, 33, 51}, {6, 14, 32}
#: The numbers of bonds that these have with oxygen beside those of the table. RDKit then writes the charges of nitro groups, and
#: ``donors`` those of perchlorates.
MORE = {7: [5], 17: [3, 5, 7], 35: [3, 5, 7], 53: [7]}
#: How much a place for a double bond asks to be filled. Those of carbon and of cations have to be.
ON_CARBON, NEEDED, ON_OXYGEN, ON_CHALCOGEN, IN_RING, ON_NITROGEN = 100, 90, 60, 55, 50, 30
#: By how much less nitrogen in a ring does beside a metal, as the only one to give a ring of five two electrons, and beside a C=O
#: group. A tenth is for what else speaks for a hydrogen (see ``_weigh``).
BOUND, IN_FIVE, LACTAM, HINT = 10, 6, 5, 0.1


class Site(NamedTuple):
    """An atom with even bonds."""

    z: int
    charge: int
    used: int  # the valence that its hydrogens and its bonds take up: an even bond's is one, that of a bond to a metal none; four for
    #            a carbon atom with a double bond that is no even one, as the rest are hydrogens
    hydrogens: int = 0  # those that are stated
    settled: bool = False  # whether it is stated that there are no others
    bound: bool = False  # whether it is beside a metal, which it can give a lone pair
    ring: bool = False  # whether it is written as an atom of an aromatic ring, as in SMILES
    amino: bool = False  # whether it has a nitrogen atom at a single bond


class Rings(NamedTuple):
    """Rings that share atoms."""

    atoms: set[int]
    bonds: list[int]
    ends: list[int]  # the bonds from them to oxygen and its like that have no other
    small: list[set[int]]  # the rings
    givers: int  # how many of their atoms give them two electrons, where none gives them no electron

    def shared(self, i: int) -> bool:
        """Whether an atom is in two of the rings."""
        return sum(i in ring for ring in self.small) > 1


class Form(NamedTuple):
    """What becomes of even bonds, by their places in the list."""

    single: set[int]
    double: set[int]
    charges: dict[int, int]  # the charges that atoms have now, where another one was stated
    hydrogens: set[int]  # the atoms of rings that have a hydrogen which is not stated


def groups(bonds: Sequence[tuple[int, int]]) -> list[tuple[list[int], list[int], set[int]]]:
    """The connected groups of these bonds: the atoms and the bonds of each, and those of its bonds that are in no ring."""
    near: dict[int, list[tuple[int, int]]] = {}
    for k, (a, b) in enumerate(bonds):
        near.setdefault(a, []).append((b, k))
        near.setdefault(b, []).append((a, k))
    found = []
    depth: dict[int, int] = {}
    back: dict[int, int] = {}  # the least depth that an atom, or one that comes after it, has a bond to
    for root in near:
        if root in depth:
            continue
        depth[root] = back[root] = 0
        atoms, loose, way = [root], set(), [(root, -1, iter(near[root]))]
        while way:
            atom, came, rest = way[-1]
            for other, k in rest:
                if k != came and other in depth:
                    back[atom] = min(back[atom], depth[other])
                elif k != came:
                    depth[other] = back[other] = len(way)
                    atoms.append(other)
                    way.append((other, k, iter(near[other])))
                    break
            else:
                way.pop()
                if way:
                    before = way[-1][0]
                    back[before] = min(back[before], back[atom])
                    if back[atom] > depth[before]:
                        loose.add(came)
        found.append((atoms, sorted({k for i in atoms for _, k in near[i]}), loose))
    return found


def smallest(near: Mapping[int, Sequence[int]], bonds: Iterable[tuple[int, int]]) -> list[set[int]]:
    """A smallest ring for each of these bonds, each ring once."""
    found: dict[frozenset[int], set[int]] = {}
    for a, b in bonds:
        before = {a: a}
        way = [a]
        for i in way:
            for n in near[i]:
                if n not in before and (i, n) != (a, b):
                    before[n] = i
                    way.append(n)
            if b in before:
                break
        ring = [b]
        while ring[-1] != a:
            ring.append(before[ring[-1]])
        found.setdefault(frozenset(ring), set(ring))
    return list(found.values())


def givers(rings: Iterable[Collection[int]]) -> int:
    """How many atoms give two electrons to rings that share atoms, where all others give one, for each ring to have six. In porphyrins
    and their like the large ring in the middle counts, which has 18."""
    sizes = [len(ring) for ring in rings]
    if large := [size for size in sizes if size > 7]:
        return sum((2 - size) % 4 for size in large)
    return sizes.count(5) - sizes.count(7) - sizes.count(3)


class _Group:
    def __init__(self, sites: Mapping[int, Site], bonds: Sequence[tuple[int, int]], own: Sequence[int], loose: Collection[int], whole: bool) -> None:
        self.bonds, self.own, self.loose, self.whole = bonds, own, loose, whole
        self.near: dict[int, list[int]] = {}
        for k in own:
            for i, other in (bonds[k], bonds[k][::-1]):
                self.near.setdefault(i, []).append(other)
        self.sites = {i: sites[i] for i in sorted(self.near)}
        self.ring = {i for k in own if k not in loose for i in bonds[k]}
        self.charges = self._moved()
        self.atom: list[int] = []  # of each place for a double bond
        self.weight: list[float] = []
        for i in self.sites:
            self._add(i, *self._places(i))
        self.mate: list[int | None] = [None] * len(self.atom)

    def _add(self, i: int, count: int, weight: float) -> None:
        self.atom += [i] * count
        self.weight += [weight] * count

    def _at_end(self, i: int) -> bool:
        """Whether an atom is an uncharged oxygen or its like that has no other bond."""
        site = self.sites[i]
        return site.z in CHALCOGENS and site.used == 1 and not site.charge

    def _ends(self, i: int) -> int:
        return sum(map(self._at_end, self.near[i]))

    def _cations(self, atoms: Iterable[int]) -> list[int]:
        """The uncharged nitrogen atoms among these, those with most hydrogens first."""
        return sorted((i for i in atoms if self.sites[i].z == NITROGEN and not self.sites[i].charge and self.sites[i].used <= 3),
                      key=lambda i: (-self.sites[i].hydrogens, i))

    def _moved(self) -> dict[int, int]:
        """The charge of guanidinium is on nitrogen, also where it is stated on carbon. A nitro group's is often not stated at all."""
        moved = {}
        for i, site in self.sites.items():
            if site.z == CARBON and site.charge == 1 and (beside := self._cations(self.near[i])):
                moved.update({i: 0, beside[0]: 1})
            elif (site.z == NITROGEN and not site.charge and site.used == 3 and self._ends(i) == 1
                  and any(self.sites[n].z == OXYGEN and self.sites[n].charge == -1 for n in self.near[i])):
                moved[i] = 1
        self.sites.update({i: self.sites[i]._replace(charge=charge) for i, charge in moved.items()})
        return moved

    def _hydroxy(self, i: int) -> bool:
        """Whether an atom may be the nitrogen of an N-oxide or that of N-OH in a ring of a drawing, as in 1-hydroxybenzotriazole."""
        site = self.sites[i]
        return not self.whole and i in self.ring and site.z == NITROGEN and site.used == 3 and not site.charge and self._ends(i) == 1

    def _beyond(self, i: int) -> bool:
        """Whether an atom can have more bonds than the table says, with oxygen."""
        site = self.sites[i]
        return not site.charge and (self._ends(i) > 0 or (site.z == NITROGEN and site.used == 4))

    def _allowed(self, i: int) -> list[int]:
        site = self.sites[i]
        like = site.z - site.charge
        return (list(TABLE.GetValenceList(like)) if 0 < like <= 118 else []) + (MORE.get(site.z, []) if self._beyond(i) else [])

    def _places(self, i: int) -> tuple[int, int]:
        """How many double bonds an atom can have, and how much it asks for them."""
        z, charge, used, _, settled, bound, *_ = self.sites[i]
        ends, allowed = self._ends(i), self._allowed(i)
        if z == BORON and not charge and i in self.ring:
            return 0, 0
        if self._hydroxy(i):
            return 1, IN_RING
        if ends and z != CARBON:
            count = max((d for d in range(min(len(self.near[i]), ends + 1) + 1) if used + d in allowed), default=0)
        else:
            count = min(1, next((v for v in allowed if v >= used), used) - used)
        if z in FOUR_BONDS or z == BORON:
            return count, ON_CARBON if z - charge in FOUR_BONDS else 3
        if charge:
            return count, NEEDED if charge > 0 else 5
        if self._beyond(i):
            return count, NEEDED
        if i in self.ring:
            return count, IN_RING - BOUND * bound if z in PNICTOGENS and not settled else ON_CARBON
        return count, (ON_OXYGEN if z == OXYGEN else ON_CHALCOGEN if z in CHALCOGENS else ON_NITROGEN + used) - 15 * bound

    def rings(self) -> list[Rings]:
        """The systems of rings that share atoms."""
        inner = [k for k in self.own if k not in self.loose]
        near: dict[int, list[int]] = {}
        for k in inner:
            for i, other in (self.bonds[k], self.bonds[k][::-1]):
                near.setdefault(i, []).append(other)
        found: list[Rings] = []
        seen: set[int] = set()
        for start in sorted(near):
            if start in seen:
                continue
            atoms = {start: None}
            for i in (way := [start]):
                way += [n for n in near[i] if n not in atoms]
                atoms.update(dict.fromkeys(near[i]))
            seen.update(atoms)
            bonds = [k for k in inner if self.bonds[k][0] in atoms]
            ends = [k for k in self.own if k in self.loose and any(i in atoms for i in self.bonds[k]) and any(map(self._at_end, self.bonds[k]))]
            small = smallest(near, [self.bonds[k] for k in bonds])
            found.append(Rings(set(atoms), bonds, ends, small, givers(small)))
        return found

    def _free(self, least: float = 0) -> list[int]:
        return [p for p, m in enumerate(self.mate) if m is None and self.weight[p] >= least]

    def _fill(self, bonds: Iterable[int], places: Collection[int], without: Collection[int] = ()) -> None:
        """Fill these places as far as can be over these bonds, in the stead of others that ask less if need be. Of its neighbours an atom
        takes oxygen before nitrogen and that before carbon."""
        of: dict[int, list[int]] = {}
        for p, i in enumerate(self.atom):
            if p not in without:
                of.setdefault(i, []).append(p)
        reach: list[list[int]] = [[] for _ in self.atom]
        for k in bonds:
            a, b = (of.get(i, []) for i in self.bonds[k])
            if len(a) < 2 or len(b) < 2:  # no triple bond between two atoms that have room for one
                for p in a:
                    reach[p] += b
                for p in b:
                    reach[p] += a
        self.mate = matching([sorted(r, key=lambda p: (self.weight[p] > NEEDED, -self.weight[p], p)) for r in reach], self.weight, self.mate, places)

    def _outside(self, rings: Rings) -> set[int]:
        """The atoms of rings that have a double bond outside them."""
        return {i for i in rings.atoms if self.sites[i].z in FOUR_BONDS and self.sites[i].used == 4} | {
            self.atom[p] for p, m in enumerate(self.mate) if m is not None and self.atom[p] in rings.atoms and self.atom[m] not in rings.atoms}

    def _surplus(self, rings: Rings) -> int:
        """How many atoms more give these rings two electrons than Hückel's rule has them do."""
        filled, outside = {self.atom[p] for p, m in enumerate(self.mate) if m is not None}, self._outside(rings)
        total = -rings.givers - len(outside)
        for i in rings.atoms - filled - outside:
            z, charge, used, *_ = self.sites[i]
            total -= charge if z in FOUR_BONDS else 1 + charge if z == BORON else 1 if used > 3 else -1
        return total

    def _beside(self, rings: Rings) -> dict[int, int]:
        """The oxygen atoms and their like at carbon atoms of rings, and these."""
        return {i: n for k in rings.ends for i, n in (self.bonds[k], self.bonds[k][::-1]) if n in rings.atoms and self.sites[n].z == CARBON}

    def _ketones(self, rings: Rings, beside: Mapping[int, int]) -> dict[int, int]:
        """The oxygen atoms on rings that hardly ever have a hydrogen, and their carbon atoms: those between two atoms of two rings, as in
        anthraquinone and fluorenone, and the two of imides and anhydrides. Not in rings with other nitrogen, as in uracil: there one of
        them at a time takes the double bond from it."""
        found = {}
        for ring in rings.small:
            on = {i: n for i, n in beside.items() if n in ring}
            pyridine = {i for i in ring if self.sites[i].z == NITROGEN and i in self.atom}
            for m in ring:
                near = {i: n for i, n in on.items() if n in self.near[m]}
                if self.sites[m].z != CARBON and len(near) == 2 and pyridine <= {m}:
                    found.update(near)
            if not pyridine:
                found.update({i: n for i, n in on.items() if all(rings.shared(m) for m in self.near[n] if m != i)})
        return found

    def _weigh(self, rings: Rings, nitrogen: Mapping[int, float], root: int | None = None) -> None:
        """What nitrogen in rings asks for a double bond, the other being a hydrogen, with one of these places (``root``) about to be filled.
        A ring of five has first to have one that gives it two electrons. Of two that are alike otherwise the hydrogen is on the one
        beside an atom of two rings, as in 1H-indazole, or beside more nitrogen, as in 1H-1,2,4-triazole; not on the one beside the
        C-NH₂ of cytosine; and where N3 of a purine has a lone pair in the plane, on N9 beside it, as in adenine, but on N7 where N3 has
        a hydrogen, as in xanthine."""
        outside, filled = self._outside(rings), {self.atom[p] for p in nitrogen if self.mate[p] is not None or p == root}
        fives = [ring for ring in rings.small if len(ring) == 5 and all(i in self.atom or i in outside or self.sites[i].z == BORON for i in ring)]
        for p, base in nitrogen.items():
            i = self.atom[p]
            others = {self.atom[q] for q in nitrogen if q != p} - filled  # that have a hydrogen
            hints = 0
            for n in self.near[i]:
                if n in rings.atoms and self.sites[n].z == CARBON:
                    beyond = [m for m in self.near[n] if self.sites[m].z == NITROGEN and not any({i, m} <= ring for ring in rings.small)]
                    across = [m for m in beyond if m in rings.atoms]
                    hints += 2 * rings.shared(n) + sum(1 if m in filled else -1 for m in across) - (self.sites[n].amino or len(across) < len(beyond))
                hints += n in rings.atoms and self.sites[n].z == NITROGEN
            alone = any(i in ring and others.isdisjoint(ring) for ring in fives)
            self.weight[p] = base - (IN_FIVE if alone else LACTAM if not outside.isdisjoint(self.near[i]) else 0) - HINT * hints

    def _far(self, start: int) -> dict[int, int]:
        """How many bonds each atom is away from this one."""
        away = {start: 0}
        for i in (way := [start]):
            for n in self.near[i]:
                if n not in away:
                    away[n] = away[i] + 1
                    way.append(n)
        return away

    def _exchange(self, rings: Rings, places: Iterable[int], nitrogen: Mapping[int, float], bonds: list[int]) -> None:
        """Fill places in rings and beside them at the cost of others that ask less, or, while more atoms give the rings two electrons
        than Hückel's rule has, with another of these places: the furthest nitrogen, as the hydrogens of a porphyrin are apart."""
        for p in places:
            self._weigh(rings, nitrogen, p if p in nitrogen else None)
            if self.mate[p] is None and self._surplus(rings) > 0:
                away = self._far(self.atom[p])
                for q in sorted((q for q in nitrogen if self.mate[q] is None and q != p), key=lambda q: -away[self.atom[q]]):
                    if self.mate[p] is None:
                        self._fill(bonds, [p], [r for r in self._free() if r not in (p, q)])
            self._fill(bonds, [p], [r for r in self._free() if r != p])

    def _quinones(self, rings: Rings, beside: Mapping[int, int], nitrogen: Collection[int]) -> None:
        """Give two oxygen atoms on a ring their double bonds, first on rings between others and not on two that share atoms. Those at
        neighbouring atoms are a catechol's, but for rings of four and of five with another element, as in isatin. ``nitrogen``: where
        none of the rings may have any."""
        shared = [sum(not ring.isdisjoint(other) for other in rings.small) for ring in rings.small]
        done: list[set[int]] = [ring for ring in rings.small if len(ring & {beside[i] for i in beside if self._filled(i)}) > 1]
        for at in sorted(range(len(shared)), key=lambda at: -shared[at]):
            ring = rings.small[at]
            if ring.isdisjoint(nitrogen) and all(ring.isdisjoint(other) for other in done):
                on = [p for p, i in enumerate(self.atom) if beside.get(i) in ring and self.mate[p] is None]
                close = len(ring) == 4 or (len(ring) == 5 and any(self.sites[i].z != CARBON for i in ring))
                for p in on:
                    ends = [q for q in on if close or beside[self.atom[q]] not in self.near[beside[self.atom[p]]]]
                    self._fill(rings.bonds + rings.ends, [p], [q for q in self._free() if q != p and q not in ends])
                    if self.mate[p] is not None:
                        done.append(ring)
                        break

    def _filled(self, i: int) -> bool:
        return any(self.mate[p] is not None for p, n in enumerate(self.atom) if n == i)

    def _settle(self, rings: Rings) -> None:
        """Give double bonds to nitrogen in rings and to oxygen beside them."""
        nitrogen = {p: self.weight[p] for p, i in enumerate(self.atom) if i in rings.atoms and self.weight[p] in (IN_RING, IN_RING - BOUND)}
        beside, mixed = self._beside(rings), {i for ring in rings.small if any(self.sites[n].z != CARBON for n in ring) for i in ring}
        oxygen = sorted((p for p, i in enumerate(self.atom) if i in beside), key=lambda p: (-self.weight[p], beside[self.atom[p]] not in mixed))
        around, ketones = rings.bonds + rings.ends, self._ketones(rings, beside)
        self._exchange(rings, nitrogen, nitrogen, rings.bonds)
        sure = [p for p in oxygen if self.atom[p] in ketones]
        ends = sure + [p for p in nitrogen if set(self.near[self.atom[p]]).isdisjoint(ketones.values())]
        for p in sure:
            self._fill(around, [p], [q for q in self._free() if q != p and q not in ends])
        self._quinones(rings, beside, {self.atom[p] for p in nitrogen})
        self._exchange(rings, oxygen, nitrogen, around)
        self._quinones(rings, beside, ())
        self._exchange(rings, nitrogen, nitrogen, rings.bonds)

    def _draw(self) -> None:
        """Fill the places of a drawing, whose hydrogens are not known: ring by ring with as little of the nitrogen as can be, then
        what is left of carbon, then oxygen and its like and N=N outside rings."""
        systems = self.rings()
        for rings in systems:
            beside = self._beside(rings)
            ketones = self._ketones(rings, beside)
            fixed = {i for i in rings.atoms if i not in self.atom and self.sites[i].used < 4}
            likely = {i for ring in rings.small if not ring.isdisjoint(fixed) for i in ring}.intersection(beside.values())
            for p, i in enumerate(self.atom):
                self.weight[p] -= (i in likely) + (i in ketones.values())
            for p in [p for p in self._free(NEEDED) if self.atom[p] in rings.atoms]:
                self._fill(rings.bonds, [p], [q for q in self._free() if self.weight[q] < NEEDED])
                self._fill(rings.bonds, [p])
        for p in self._free(NEEDED):  # by nitrogen beside it, or in the stead of it, before other nitrogen
            self._fill(self.own, [p], [q for q in self._free() if self.sites[self.atom[q]].z == NITROGEN and self.weight[q] < NEEDED
                                       and self.atom[q] not in self.near[self.atom[p]]])
            self._fill(self.own, [p])
        chains = [k for k in self.loose if self.ring.isdisjoint(self.bonds[k])]
        self._fill(chains, [p for p in self._free() if self.sites[self.atom[p]].z in CHALCOGENS])
        azo = [k for k in chains if all(self.sites[i].z == NITROGEN and self.sites[i].used > 1 for i in self.bonds[k])]
        self._fill(azo, [p for p in self._free() if self.sites[self.atom[p]].z == NITROGEN])
        for rings in systems:
            self._settle(rings)

    def solve(self) -> None:
        """Fill the places, over all bonds at once where no hydrogen is left out."""
        if self.whole:
            self._fill(self.own, self._free())
        else:
            self._draw()
        if lacking := [p for p in self._free(ON_CARBON) if self.sites[self.atom[p]].z == CARBON]:
            left, first = [p for p in self._free() if p not in lacking], len(self.atom)
            for i in self._cations(i for i, site in self.sites.items() if site.used == 3):
                self._add(i, 1, 0)
                self.mate.append(None)
            self._fill(self.own, lacking, left)
            self.charges.update({self.atom[p]: 1 for p in range(first, len(self.atom)) if self.mate[p] is not None})

    def double(self) -> set[int]:
        """The bonds that are double. An atom with too many of them for some number of bonds that it can have leaves one to an oxygen."""
        pairs = [{self.atom[p], self.atom[m]} for p, m in enumerate(self.mate) if m is not None and p < m]
        for i, site in self.sites.items():
            total = site.used + sum(i in pair for pair in pairs)
            if self._ends(i) and total not in (allowed := self._allowed(i)) and total > min(allowed, default=0):
                pairs = [pair for pair in pairs if pair != next((p for p in pairs if i in p and any(self._at_end(n) for n in p - {i})), None)]
        oxides = [{i, n} for i in self.sites if self._hydroxy(i) and self._filled(i) for n in self.near[i] if self._at_end(n)]
        return {k for k in self.own if set(self.bonds[k]) in pairs + oxides}


def form(sites: Mapping[int, Site], bonds: Sequence[tuple[int, int]], whole: bool) -> Form:
    """The single and double bonds of groups with even ones, and what goes with them. Rings keep theirs. ``whole``: whether the
    molecule is given with all its hydrogens."""
    found = Form(set(), set(), {}, set())
    for atoms, own, loose in groups(bonds):
        ring = {i for k in own if k not in loose for i in bonds[k]}
        lone = {i for i in ring if sites[i].used == 2 and not (sites[i].settled or sites[i].bound)  # pyrrole, the cyclopentadienide ion
                and (sites[i].z in {CARBON} if sites[i].charge else sites[i].z in {BORON, *PNICTOGENS})}
        if not (loose or lone) or any(sites[i].ring for i in atoms if i not in ring):
            continue
        group = _Group(sites, bonds, own, loose, whole)
        group.solve()
        double = group.double() & loose
        found.double.update(double)
        found.single.update(loose - double)
        found.charges.update(group.charges)
        found.hydrogens.update(lone - {group.atom[p] for p, m in enumerate(group.mate) if m is not None})
    return found
