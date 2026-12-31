"""One label for each way of arranging four, five or six ligands around an atom (@SP1, @TB5, @OH12 in SMILES).

Such a label counts the ligands in the order in which the text has them, and of like ones RDKit writes either first: the cis
isomer of [Co(NH₃)₄Cl₂]⁺ had 20 SMILES, by the order of its atoms in the file it came from, all right and none the same. Of two
metals that share two ligands RDKit writes labels that say something else (@, as for a tetrahedron). Here RDKit writes the text
without them, and each gets the smallest number that says what it said.
"""

from __future__ import annotations

import collections
import functools
import itertools
import re
from collections.abc import Callable, Iterator

from rdkit import Chem

from . import large
from .shapes import FORMS, NUMBER, numbers, ways

#: The ligand that a square pyramid or a T lacks, which RDKit counts after all others.
NONE = -1

#: The most ends of a ligand, and the most centres of a molecule, that are tried in each other's place.
MOST_ENDS, MOST_CENTRES = 6, 4

#: An atom in a SMILES that RDKit has written, and what it consists of.
ATOM = re.compile(r"\[[^\]]*\]|Br|Cl|[BCNOPSFIbcnops*]")
SYMBOL = re.compile(r"(\d*)([A-Z][a-z]?|[a-z]+|\*)(.*)")

End = tuple[int, int]  # a centre and a neighbour of it
Move = dict[End, End]
Places = tuple[int, ...]  # for each neighbour of an atom, in the order of its bonds, a corner


def _around(atom: Chem.Atom) -> list[int]:
    near = [n.GetIdx() for n in atom.GetNeighbors()]
    return near + [NONE] * (len(FORMS[atom.GetChiralTag()].corners) - len(near))


def is_centre(atom: Chem.Atom) -> bool:
    """Whether an atom has a label that this module reads: for a form that no more than one ligand is missing from."""
    form = FORMS.get(atom.GetChiralTag())
    if form is None or not atom.HasProp(NUMBER):
        return False
    return bool(atom.GetTotalDegree() == atom.GetDegree() and 0 <= len(form.corners) - atom.GetDegree() <= 1)


def _moves(mol: Chem.Mol, near: dict[int, list[int]], kinds: list[int]) -> Iterator[Move]:
    """Ways of putting ligands, and their ends, in each other's place that leave the molecule as it is without the labels, from
    which all others follow. ``near``: the neighbours of each centre. ``kinds``: a number for each atom, the same for those
    that nothing tells apart."""
    far: dict[int, dict[int, int]] = {}  # from an end, the bonds to each atom of its ligand
    ligands: dict[object, list[End]] = {}
    for centre, others in near.items():
        for start in others:
            steps, queue = {start: 0}, collections.deque([start] if start != NONE and start not in near else [])
            while queue:
                here = queue.popleft()
                for n in mol.GetAtomWithIdx(here).GetNeighbors():
                    if n.GetIdx() not in near and n.GetIdx() not in steps:
                        steps[n.GetIdx()] = steps[here] + 1
                        queue.append(n.GetIdx())
            far[start] = steps
            ligands.setdefault((centre, NONE) if start == NONE else frozenset((centre, start)) if start in near else min(steps), []).append((centre, start))
    all_ends = [ends for ends in ligands.values() if len(ends) <= MOST_ENDS]

    def kind(i: int) -> int:
        return NONE if i == NONE else kinds[i]

    def seen(ends: list[End]) -> list[list[int]]:
        steps = [far[start] for _, start in ends]
        return sorted([kind(i), *(s.get(i, NONE) for s in steps)] for i in steps[0])

    def laid(one: list[End], other: list[End], sent: dict[int, int]) -> Iterator[Move]:
        """Ligand on ligand, where each centre goes to one of its kind."""
        view = seen(one)
        for turned in itertools.permutations(other) if len(one) == len(other) else ():
            if all(sent[a] == b and kind(p) == kind(q) for (a, p), (b, q) in zip(one, turned, strict=True)) and seen(list(turned)) == view:
                yield dict(zip(one, turned, strict=True))

    for order in itertools.permutations(near) if len(near) <= MOST_CENTRES else [tuple(near)]:
        sent = dict(zip(near, order, strict=True))
        if any(kinds[a] != kinds[b] or mol.GetAtomWithIdx(a).GetChiralTag() != mol.GetAtomWithIdx(b).GetChiralTag() for a, b in sent.items()):
            continue
        if order == tuple(near):  # one ligand turned, or two of them exchanged
            for one, other in itertools.combinations_with_replacement(all_ends, 2):
                found = laid(one, other, sent)
                yield from (found if one is other else ({**move, **{b: a for a, b in move.items()}} for move in itertools.islice(found, 1)))
            continue
        left, whole = list(ligands.values()), {}
        for one in ligands.values():
            move = next((move for other in left if len(other) <= MOST_ENDS for move in laid(one, other, sent)), None)
            if move is None:
                break
            left.remove(next(ends for ends in left if ends[0] in move.values()))
            whole.update(move)
        else:
            yield whole


def _reached(start: Places, moves: list[Move], moved: Callable[[Places, Move], Places]) -> list[Places]:
    found = [start]
    for state in found:  # it grows while it is read
        for move in moves:
            if (other := moved(state, move)) not in found:
                found.append(other)
    return found


def _spelt(text: str, atoms: list[tuple[int, int]], labels: dict[int, str]) -> str:
    """A SMILES with these labels on atoms of it, by their places in it."""
    parts, end = [], 0
    for place, (start, stop) in enumerate(atoms):
        if place in labels:
            isotope, symbol, rest = SYMBOL.fullmatch(text[start:stop].strip("[]")).groups()  # type: ignore[union-attr]
            parts += [text[end:start], f"[{isotope}{symbol}@{labels[place]}{rest}]"]
            end = stop
    return "".join([*parts, text[end:]])


def smiles(mol: Chem.Mol) -> str:
    """The canonical SMILES of a structure, with the smallest numbers that say how the ligands of its centres are arranged."""
    return large.smiles(mol) if mol.GetNumAtoms() >= large.MANY else written(mol)[0]


def written(mol: Chem.Mol) -> tuple[str, list[int]]:
    """That SMILES, and the atoms in its order: of ligands that nothing tells apart either may stand for the other."""
    if not any(is_centre(atom) for atom in mol.GetAtoms()):
        return str(Chem.MolToSmiles(mol)), large.written_order(mol)
    bare = Chem.Mol(mol)
    for atom in bare.GetAtoms():
        if is_centre(atom):
            atom.SetChiralTag(Chem.ChiralType.CHI_UNSPECIFIED)
    text = str(Chem.MolToSmiles(bare))
    order = large.written_order(bare)
    centres = {i: place for place, i in enumerate(order) if is_centre(mol.GetAtomWithIdx(i))}
    near = {i: _around(mol.GetAtomWithIdx(i)) for i in centres}
    forms = {i: mol.GetAtomWithIdx(i).GetChiralTag() for i in centres}

    # What the labels would say here: for each centre and number, the corner of each neighbour, and the other way round.
    atoms = [found.span() for found in ATOM.finditer(text)]
    corner: dict[int, dict[int, dict[int, int]]] = {i: {} for i in centres}
    spelling: dict[int, dict[int, int]] = {i: {} for i in centres}
    for number in range(1, 1 + max(len(ways(tag)) for tag in forms.values())):
        asked = {i: place for i, place in centres.items() if number in ways(forms[i])}
        read = Chem.MolFromSmiles(_spelt(text, atoms, {place: f"{FORMS[forms[i]].name}{number}" for i, place in asked.items()}), sanitize=False)
        for i, place in asked.items():
            atom = read.GetAtomWithIdx(place)
            others = [order[n] if n != NONE else NONE for n in _around(atom)]
            corner[i][number] = dict(zip(others, ways(forms[i])[atom.GetUnsignedProp(NUMBER)], strict=True))
            spelling[i][numbers(forms[i])[tuple(corner[i][number][n] for n in near[i])]] = number

    def moved(state: Places, move: Move) -> Places:
        there: dict[int, dict[int, int]] = {i: {} for i in centres}
        for i, number in zip(centres, state, strict=True):
            for n, place in corner[i][number].items():
                centre, other = move.get((i, n), (i, n))
                there[centre][other] = place
        return tuple(spelling[i][numbers(forms[i])[tuple(there[i][n] for n in near[i])]] for i in centres)

    moves = list(_moves(bare, near, list(Chem.CanonicalRankAtoms(bare, breakTies=False))))
    alone = [[move for move in moves if {i for a, b in move.items() if a != b for i, _ in (a, b)} == {centre}] for centre in centres]
    joint = [move for move in moves if len({i for a, b in move.items() if a != b for i, _ in (a, b)}) > 1]

    @functools.cache
    def lowest(place: int, number: int) -> int:
        """What is left to say of one centre when its own ligands may change places."""
        start = tuple(number if k == place else 1 for k in range(len(centres)))
        return min(state[place] for state in _reached(start, alone[place], moved))

    def settled(state: Places) -> Places:
        return tuple(lowest(place, number) for place, number in enumerate(state))

    stated = tuple(spelling[i][mol.GetAtomWithIdx(i).GetUnsignedProp(NUMBER)] for i in centres)
    best = min(_reached(settled(stated), joint, lambda state, move: settled(moved(state, move))))
    return _spelt(text, atoms, {place: f"{FORMS[forms[i]].name}{number}" for (i, place), number in zip(centres.items(), best, strict=True)}), order
