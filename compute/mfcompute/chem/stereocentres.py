"""Which atoms are stereocentres, and which of them define an isomer.

RDKit has two ways to find them. The older one finds none in the decalins or in inositol until they are labelled, the newer one
four in adamantane and eight in cubane, and both take the phosphorus atoms of ATP for some. In a small cage there is nothing to
choose: its bridgeheads can only point out of it, and turn over together or not at all. The labels they get from coordinates say
nothing in amantadine or tropane, but in camphor, where both turned over give the other enantiomer, they do.
"""

from __future__ import annotations

import collections
import functools
import itertools
from collections.abc import Iterable, Iterator
from typing import NamedTuple

from rdkit import Chem

from . import large, shapes

Unit = tuple[int, ...]

TETRAHEDRAL = _CW, _CCW = Chem.ChiralType.CHI_TETRAHEDRAL_CW, Chem.ChiralType.CHI_TETRAHEDRAL_CCW

#: Both bridgeheads of a cage with no more atoms than this between them, in its three bridges together, point out of it. In that
#: of ingenol, which has nine, one points in.
SMALL_CAGE = 8

#: The most work of turning units over where nothing simpler says whether they define an isomer: their number by that of those
#: turned over with them, by that of the atoms (about 1 s). In a larger molecule, as a polymer of cyclohexane rings is, RDKit's
#: word is taken: each such centre defines an isomer, and the bridgeheads of a cage do not.
MOST_WORK = 50_000

#: Atoms of these elements at the end of a bond pass protons and charges to each other: N, O, S, Se, Te.
_PASSING = {7, 8, 16, 34, 52}


def exchanges(atom: Chem.Atom) -> bool:
    """Whether two neighbours of an atom are alike but for a proton or a charge that they pass to each other, as the P=O and P–OH
    of a phosphate: such an atom is no stereocentre. InChI has the same rule."""
    ends = [(n.GetAtomicNum(), n.GetIsotope()) for n in atom.GetNeighbors()
            if n.GetAtomicNum() in _PASSING and sum(k.GetAtomicNum() > 1 for k in n.GetNeighbors()) == 1]
    return len(set(ends)) < len(ends)


def _parity(numbers: list[int]) -> int:
    """1 where it takes an even number of exchanges to sort these numbers, -1 where it takes an odd one."""
    return -1 if sum(p > q for p, q in itertools.combinations(numbers, 2)) % 2 else 1


def _turn(atom: Chem.Atom, inside: list[int]) -> int:
    """1 where these three neighbours and what is left, seen in this order, go round an atom as those it has do in RDKit's own
    order, else −1. A hydrogen that is no atom, or a lone pair, is the last in RDKit's."""
    order = [n.GetIdx() for n in atom.GetNeighbors()]
    return _parity([order.index(i) for i in inside] + [next((k for k, i in enumerate(order) if i not in inside), 3)])


def _braced(near: dict[int, set[int]], i: int, k: int) -> tuple[list[int], list[int]] | None:
    """The neighbours of two bonded centres, each other first, where three rings of five or six atoms go through their bond. Two
    bonds of such a ring never point away from each other, seen along the third between them. So one bond of either centre, in
    two of the rings, lies between two of the other's, and the rest of its bonds go round the same way."""

    def ring(p: int, r: int) -> int:
        """How many atoms the smallest ring with these two and the bond has, up to six."""
        if p == r or p in near[r]:
            return 3 if p == r else 4
        from_p, from_r = near[p] - {i}, near[r] - {k}
        return 5 if from_p & from_r else 6 if any(near[a] & from_r for a in from_p) else 0

    size = {(p, r): ring(p, r) for p in sorted(near[i] - {k}) for r in sorted(near[k] - {i})}
    for (p, r), (q, s) in itertools.permutations(size, 2):
        if p != q and r != s and min(size[p, r], size[p, s], size[q, s]) > 4 and not size[q, r]:
            return [k, p, q], [i, r, s]
    return None


def _cages(mol: Chem.Mol, centres: set[int]) -> dict[int, list[tuple[int, int]]]:
    """For each centre those that turn over with it, and whether their labels are the same (1) or not (−1): the bridgeheads of a
    small cage (norbornane, tropane, adamantane), two that rings of three or four atoms share (cubane), on which these always
    lie cis, and two with three rings on their bond (diamantane). Seen from outside, the bridges go round the one the other way
    than round the other."""
    tied: dict[int, list[tuple[int, int]]] = {i: [] for i in centres}
    rings = [ring for ring in map(set, mol.GetRingInfo().AtomRings()) if len(centres & ring) > 1]
    if len(rings) < 2:
        return tied
    near = {a.GetIdx(): {n.GetIdx() for n in a.GetNeighbors()} for a in mol.GetAtoms()}

    def tie(i: int, k: int, from_i: list[int], from_k: list[int]) -> None:
        same = -_turn(mol.GetAtomWithIdx(i), from_i) * _turn(mol.GetAtomWithIdx(k), from_k)
        tied[i].append((k, same))
        tied[k].append((i, same))

    through: dict[int, list[int]] = {i: [] for i in centres}
    for k, ring in enumerate(rings):
        for i in ring & centres:
            through[i].append(k)
    for p, q in sorted({pair for some in through.values() for pair in itertools.combinations(some, 2)}):
        one, other, shared = rings[p], rings[q], rings[p] & rings[q]
        ends = [i for i in sorted(shared & centres) if len(shared & near[i]) == 1]
        if len(ends) == 2 and (max(len(one), len(other)) <= 4 if len(shared) == 2 else len(one | other) - 2 <= SMALL_CAGE):
            tie(*ends, *([min(near[i] & part) for part in (shared, one - shared, other - shared)] for i in ends))
    for i in sorted(centres):
        for k in sorted(near[i] & centres):
            if i < k and len(set(through[i]) & set(through[k])) > 1 and k not in dict(tied[i]) and (ways := _braced(near, i, k)):
                tie(i, k, *ways)
    return tied


def _ranks(mol: Chem.Mol) -> list[int]:
    """Of what kind each atom is, those alike that nothing but a label could tell apart."""
    return list(Chem.CanonicalRankAtoms(mol, breakTies=False, includeChirality=False))


def _kinds(mol: Chem.Mol, centres: Iterable[int]) -> dict[int, list[int]]:
    """Of what kind the neighbours of each centre are."""
    rank = _ranks(mol)
    return {i: [rank[n.GetIdx()] for n in mol.GetAtomWithIdx(i).GetNeighbors()] for i in centres}


def _units(tied: dict[int, list[tuple[int, int]]], kinds: dict[int, list[int]]) -> list[Unit]:
    """The centres, those together that turn over together, without those that have three neighbours of one kind, as the carbons
    of dodecahedrane do. RDKit's SMILES has no label for these, not even where one would tell the in,out isomer of a large cage
    with three equal bridges from its others."""
    units: list[Unit] = []
    left = set(tied)
    for start in sorted(tied):
        if start in left:
            unit = _spread({start: 1}, tied, start)
            left.difference_update(unit)
            if any(max(map(kinds[i].count, kinds[i])) < 3 for i in unit):
                units.append(tuple(sorted(unit)))
    return units


def _telling(mol: Chem.Mol, units: list[Unit], others: list[Unit], *, unsure: bool = False) -> Iterator[Unit]:
    """Those of these units whose labels define an isomer: turned over, they make the molecule another compound. A centre with
    four different neighbours always does, unless one of its kind that goes the other way round turns over with it (tropane).
    For the rest the canonical SMILES says so. In a ring with three such centres (1,3,5-cyclohexanetriol) turning one over can
    give the same compound seen from another side, but not when one of the ``others`` is turned over as well. ``unsure``: what
    is said of the cages of a molecule that is too large for this."""
    rank = _ranks(mol)

    def differs(unit: Unit) -> bool:
        ways: collections.Counter[int] = collections.Counter()
        for atom in map(mol.GetAtomWithIdx, unit):
            around = [*(rank[n.GetIdx()] for n in atom.GetNeighbors()), -1][:4]
            if len(set(around)) == 4:
                ways[rank[atom.GetIdx()]] += _parity(around) * (1 if atom.GetChiralTag() == _CW else -1)
        return any(ways.values())

    @functools.cache
    def smiles(*turned: Unit) -> str:
        copy = Chem.Mol(mol)
        for i in itertools.chain(*turned):
            copy.GetAtomWithIdx(i).InvertChirality()
        Chem.AssignStereochemistry(copy, cleanIt=True, force=True)
        return Chem.MolToSmiles(copy)

    left = []
    for unit in units:
        if differs(unit):
            yield unit
        else:
            left.append(unit)
    small = len(left) * len(others) * mol.GetNumAtoms() <= MOST_WORK
    for unit in left:
        if (smiles(unit) != smiles() or any(smiles(unit, other) != smiles(other) for other in others if other != unit)) if small else unsure or len(unit) == 1:
            yield unit


def _molecules(mol: Chem.Mol) -> Iterator[tuple[Chem.Mol, list[list[int]]]]:
    """The separate molecules of a structure that can have a stereocentre, without their hydrogens, each different one once, with
    the numbers its atoms have in the structure, for each time it is there."""
    bare = Chem.Mol(mol)
    for atom in bare.GetAtoms():
        atom.SetIntProp("_was", atom.GetIdx())
    bare = Chem.RemoveHs(bare, sanitize=False)
    found: dict[str, tuple[Chem.Mol, list[list[int]]]] = {}
    for piece, atoms in large.pieces(bare):
        if len(atoms) > 3:
            Chem.GetSymmSSSR(piece)  # for the SMILES and what is asked of the piece later: numbered anew, it keeps them
            smiles = Chem.MolToSmiles(piece)
            order = large.written_order(piece)
            if smiles not in found:
                found[smiles] = Chem.RenumberAtoms(piece, order), []
            found[smiles][1].append([bare.GetAtomWithIdx(atoms[i]).GetIntProp("_was") for i in order])
    yield from found.values()


def defining(mol: Chem.Mol) -> set[int]:
    """The atoms of a molecule labelled from its coordinates whose labels define an isomer."""
    out: set[int] = set()
    for piece, places in _molecules(mol):
        if centres := {a.GetIdx() for a in piece.GetAtoms() if a.GetChiralTag() in TETRAHEDRAL}:
            units = _units(_cages(piece, centres), _kinds(piece, centres))
            out.update(place[i] for i in itertools.chain(*_telling(piece, units, units)) for place in places)
    return out


class _Centres(NamedTuple):
    #: A copy with a label on every atom that can be a stereocentre, its own, or what follows from those in a cage, or any.
    mol: Chem.Mol
    units: list[Unit]
    #: Those with four different neighbours, a lone pair being one.
    differ: set[int]
    #: Those of cages.
    caged: set[int]


def _own(mol: Chem.Mol, atoms: Iterable[int]) -> dict[int, int]:
    """The labels that these atoms have, 1 or -1."""
    return {i: 1 if tag == _CW else -1 for i in atoms if (tag := mol.GetAtomWithIdx(i).GetChiralTag()) in TETRAHEDRAL}


def _spread(label: dict[int, int], tied: dict[int, list[tuple[int, int]]], start: int) -> list[int]:
    """The centres that turn over with this one, which has a label, given the labels that follow from it where they have none."""
    unit = {start: None}  # in the order they are reached
    queue = collections.deque(unit)
    while queue:
        i = queue.popleft()
        for k, same in tied[i]:
            if k not in unit:
                label.setdefault(k, same * label[i])
                unit[k] = None
                queue.append(k)
    return list(unit)


def _centres(mol: Chem.Mol) -> _Centres:
    """The atoms of a molecule that can be stereocentres, stated or not."""
    copy = Chem.Mol(mol)
    every = Chem.FindMolChiralCenters(mol, includeUnassigned=True, includeCIP=False, useLegacyImplementation=False)  # type: ignore[no-untyped-call]
    # RDKit offers silicon and phosphorus for one even where they have two hydrogens that are no atoms, or four (SiH₄).
    found = [i for i, _ in every if (atom := mol.GetAtomWithIdx(i)).GetTotalNumHs() < 2 and not exchanges(atom)]
    if not found:
        return _Centres(copy, [], set(), set())
    label = _own(mol, found)
    tied = _cages(mol, set(found))
    done: set[int] = set()
    for start in [*label, *found]:
        if start not in done:
            label.setdefault(start, 1)
            done.update(_spread(label, tied, start))
    for i, way in label.items():
        copy.GetAtomWithIdx(i).SetChiralTag(_CW if way > 0 else _CCW)
    idle = shapes.alike_from_both_sides(copy)
    for i in idle:
        copy.GetAtomWithIdx(i).SetChiralTag(Chem.ChiralType.CHI_UNSPECIFIED)
    kinds = _kinds(mol, found)
    differ = {i for i in found if len(set(kinds[i])) == len(kinds[i]) and mol.GetAtomWithIdx(i).GetTotalNumHs(includeNeighbors=True) < 2}
    units = [unit for unit in _units(tied, kinds) if not set(idle).issuperset(unit)]
    return _Centres(copy, units, differ.difference(idle), {i for i, others in tied.items() if others})


def count(mol: Chem.Mol) -> int:
    """How many stereocentres a structure has, stated or not: the atoms with four different neighbours, and those that define an
    isomer though two of their neighbours are alike (the decalins, inositol)."""
    total = 0
    for piece, places in _molecules(mol):
        copy, units, differ, _ = _centres(piece)
        total += len(places) * len(differ.union(*_telling(copy, [unit for unit in units if not differ.issuperset(unit)], units)))
    return total


def _state(mol: Chem.Mol) -> str:
    copy, units, differ, _ = _centres(mol)
    alone = {unit for unit in units if len(unit) == 1 and differ.issuperset(unit)}  # each of these defines an isomer
    rest = [unit for unit in units if unit not in alone]

    def is_open(unit: Unit) -> bool:
        return all(mol.GetAtomWithIdx(i).GetChiralTag() not in TETRAHEDRAL for i in unit)

    left = [unit for unit in rest if is_open(unit)]
    if any(map(is_open, alone)) or any(_telling(copy, left, left)):
        return "partial"
    return "defined" if alone or any(_telling(copy, [unit for unit in rest if not is_open(unit)], units)) else "none"


def stated(mol: Chem.Mol) -> str:
    """Whether a structure's own labels say which isomer it is ("defined") or leave a centre open ("partial"); "none" where there
    is nothing to say."""
    states = {_state(piece) for piece, _ in _molecules(mol)}
    return next((state for state in ("partial", "defined") if state in states), "none")


def nothing_to_choose(mol: Chem.Mol) -> bool:
    """Whether a structure has a small cage whose bridgeheads define no isomer (norbornane, amantadine), labelled or not."""
    rings = mol.GetRingInfo()
    shared = {a.GetIdx() for a in mol.GetAtoms() if not a.GetIsAromatic() and rings.NumAtomRings(a.GetIdx()) > 1}
    if not any(_cages(mol, shared).values()):
        return False
    for piece, _ in _molecules(mol):
        copy, units, _, cages = _centres(piece)
        if cages.difference(*_telling(copy, [unit for unit in units if len(unit) > 1], units, unsure=True)):
            return True
    return False


def settle_cages(mol: Chem.Mol) -> None:
    """Label the bridgeheads of a small cage together: all of them where the label of one defines an isomer (camphor, quinine),
    none where there is nothing to choose (norbornane, amantadine). RDKit has them as they were typed, or on all that it finds in
    coordinates, so that one molecule had several SMILES. Labels that no cage can have together stay as they are."""
    rings = mol.GetRingInfo()
    if not any(a.GetChiralTag() in TETRAHEDRAL and rings.NumAtomRings(a.GetIdx()) > 1 for a in mol.GetAtoms()):
        return
    caged: set[int] = set()
    telling: set[int] = set()
    for piece, places in _molecules(mol):
        copy, units, _, cages = _centres(piece)
        said = {i for i in itertools.chain(*_telling(copy, [unit for unit in units if len(unit) > 1], units, unsure=True))
                if copy.GetAtomWithIdx(i).GetChiralTag() in TETRAHEDRAL}
        for place in places:
            caged.update(place[i] for i in cages)
            telling.update(place[i] for i in said)
    tied, own = _cages(mol, caged), _own(mol, sorted(caged))
    done: set[int] = set()
    for start in own:
        if start in done:
            continue
        label = {start: own[start]}
        unit = _spread(label, tied, start)
        done.update(unit)
        if all(own.get(i, label[i]) == label[i] for i in unit):
            for i in unit:
                mol.GetAtomWithIdx(i).SetChiralTag(Chem.ChiralType.CHI_UNSPECIFIED if i not in telling else _CW if label[i] > 0 else _CCW)
    Chem.AssignStereochemistry(mol, cleanIt=True, force=True)
