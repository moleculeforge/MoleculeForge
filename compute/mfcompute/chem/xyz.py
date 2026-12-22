"""The molecules behind an XYZ file, which holds elements and positions and nothing else.

Bonds follow from the distances (RDKit's ``DetermineConnectivity``). Bond orders and formal charges are those
that give every atom a normal valence (``DetermineBondOrders``, after xyz2mol), but only for a given total
charge, which the file seldom states. Each molecule in it (each set of bonded atoms) is therefore read as
neutral, unless it has groups that always carry a charge: the nitrogen of an ammonium has four neighbours, a
carboxylate two oxygens of one each. A molecule with an odd number of electrons keeps one unpaired.

A metal's bonds are not of that kind, so its ligands are read without it and joined to it again: through an
unpaired electron (a plain bond), or a lone pair (one that leaves the donor with + and the metal with -). The
complex as a whole is taken as neutral, which is as much as its atoms and their positions tell.
"""

from __future__ import annotations

import re
from collections import deque
from collections.abc import Collection, Iterable
from dataclasses import dataclass, field

import numpy as np
from rdkit import Chem
from rdkit.Chem import rdDetermineBonds

#: Steps of the bond-order search, times atoms: about half a second. The right charge needs few; at a wrong one the
#: search grows without end (half a minute for a peptide with two protonated lysines, far longer for a bigger one).
SEARCH_LIMIT = 2_500_000

HALOGENS = {9, 17, 35, 53, 85}
CHALCOGENS = {8, 16, 34, 52}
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
METALS = {*VALENCE_ELECTRONS, *range(21, 32), *range(39, 51), *range(57, 84), *range(87, 104)}
LONE_IONS = HALOGENS | S_BLOCK

BOND_TYPES = {1: Chem.BondType.SINGLE, 2: Chem.BondType.DOUBLE, 3: Chem.BondType.TRIPLE}

Pair = tuple[int, int]


def _pair(a: int, b: int) -> Pair:
    return (a, b) if a < b else (b, a)


@dataclass
class Lewis:
    """A Lewis structure for some of the file's atoms: bond orders, and the charges and unpaired electrons it has."""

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


def neighbour_charges(mol: Chem.Mol) -> dict[int, int]:
    """Charges atoms have for their number of neighbours alone, whatever the bond orders."""
    out: dict[int, int] = {}
    for atom in mol.GetAtoms():
        z, degree, neighbours = atom.GetAtomicNum(), atom.GetDegree(), atom.GetNeighbors()
        charge = 0
        if (z, degree) in {(7, 4), (8, 3), (15, 4), (16, 3), (33, 4), (34, 3)}:  # ammonium, oxonium, phosphonium, sulfonium
            oxide = any(n.GetAtomicNum() == 8 and n.GetDegree() == 1 for n in neighbours)  # R₃N⁺–O⁻, R₃P=O, R₂S=O
            charge = 0 if oxide else 1
        elif (z, degree) in {(5, 4), (14, 5), (15, 6), (33, 6), (51, 6)}:  # borate, SiF₅⁻, PF₆⁻
            charge = -1
        elif (z, degree) == (14, 6):  # SiF₆²⁻
            charge = -2
        elif z in HALOGENS and degree and degree % 2 == 0 and all(n.GetAtomicNum() in HALOGENS for n in neighbours):
            charge = -1  # I₃⁻, ICl₄⁻: the neutral ones have an odd number (ICl, IF₅)
        if charge:
            out[atom.GetIdx()] = charge
    return out


def _pyridinium(mol: Chem.Mol, ring: Iterable[int]) -> bool:
    """A six-membered ring of flat atoms with one nitrogen, which has a third neighbour, and no C=O or N–O."""
    atoms = [mol.GetAtomWithIdx(i) for i in ring]
    return (sorted(a.GetAtomicNum() for a in atoms) == [6, 6, 6, 6, 6, 7] and all(a.GetDegree() == 3 for a in atoms)
            and not any(n.GetDegree() == 1 and n.GetAtomicNum() in CHALCOGENS for a in atoms for n in a.GetNeighbors()))


def group_charge(mol: Chem.Mol) -> int:
    """The total charge of the groups that always carry one: those of ``neighbour_charges``, and carboxylate, carbonate,
    nitrate, phosphates, sulfate, sulfonate, chlorate, perchlorate, amidinium (imidazolium, thiazolium), guanidinium and
    pyridinium."""
    total = sum(neighbour_charges(mol).values())
    neutral = {15: 1, 33: 1, 16: 2, 34: 2, 17: 3, 35: 3, 53: 3}  # terminal oxygens a neutral four-coordinate atom holds
    for atom in mol.GetAtoms():
        z, degree, neighbours = atom.GetAtomicNum(), atom.GetDegree(), atom.GetNeighbors()
        oxygens = sum(1 for n in neighbours if n.GetAtomicNum() == 8 and n.GetDegree() == 1)
        if degree == 4 and z in neutral:
            total -= max(0, oxygens - neutral[z])
        elif degree == 3 and z == 6 and oxygens > 1:
            total -= oxygens - 1
        elif degree == 3 and oxygens == 3 and z in {7, 17, 35, 53}:
            total -= 1
        elif degree == 3 and z == 6 and all(n.GetDegree() > 1 or n.GetAtomicNum() == 1 for n in neighbours):
            nitrogens = [n.GetDegree() for n in neighbours if n.GetAtomicNum() == 7]
            others = sum(1 for n in neighbours if n.GetAtomicNum() in CHALCOGENS and n.GetDegree() == 2)
            total += len(nitrogens) + others > 1 and nitrogens != [] and set(nitrogens) == {3}
    return total + sum(1 for ring in Chem.GetSymmSSSR(mol) if len(ring) == 6 and _pyridinium(mol, ring))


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
    """Two atoms of boron, or of a metal with three electrons for bonds, that other atoms hold together have no bond of their
    own (diborane, Al₂Cl₆, (AlMe₃)₂). A hydrogen between two borons belongs to one of them (see ``donors``)."""
    for a, b in [(b.GetBeginAtomIdx(), b.GetEndAtomIdx()) for b in mol.GetBonds()]:
        if any(mol.GetAtomWithIdx(i).GetAtomicNum() not in GROUP_13 for i in (a, b)):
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


class Reader:
    """The atoms of one XYZ block, and which are bonded."""

    def __init__(self, mol: Chem.Mol) -> None:
        skeleton = Chem.RWMol(mol)
        rdDetermineBonds.DetermineConnectivity(skeleton)
        self.numbers: list[int] = [a.GetAtomicNum() for a in mol.GetAtoms()]
        _divide_bridges(skeleton, mol.GetConformer().GetPositions())
        self.near: list[list[int]] = [[n.GetIdx() for n in a.GetNeighbors()] for a in skeleton.GetAtoms()]
        self.pieces: list[list[int]] = [sorted(piece) for piece in Chem.GetMolFrags(skeleton)]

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

    def odd(self, atoms: list[int], charge: int) -> bool:
        return (sum(self.numbers[i] for i in atoms) - charge) % 2 == 1

    def solve(self, atoms: list[int], charge: int, prefer: Collection[int] = ()) -> Lewis | None:
        """The structure with this total charge. An odd electron is paired for the search and taken away again after it: from
        an atom of ``prefer`` if one is negative, else from the negative atom least at home with its charge (carbon before
        nitrogen before oxygen), but not from one that a positive neighbour balances (a nitro group's) if there is another."""
        mol, odd = self.part(atoms), self.odd(atoms, charge)
        try:
            rdDetermineBonds.DetermineBondOrders(mol, charge=charge - odd, embedChiral=False, maxIterations=max(100, SEARCH_LIMIT // len(atoms)))
        except Exception:  # no such structure, or none found within the limit
            return None
        if odd:
            negative = [a for a in mol.GetAtoms() if a.GetFormalCharge() < 0]
            if not negative:
                return None
            atom = min(negative, key=lambda a: (atoms[a.GetIdx()] not in prefer, any(n.GetFormalCharge() > 0 for n in a.GetNeighbors()),
                                                a.GetAtomicNum(), a.GetIdx()))
            atom.SetFormalCharge(atom.GetFormalCharge() + 1)
        for atom in mol.GetAtoms():
            atom.SetNoImplicit(True)
            if atom.GetAtomicNum() in {16, 34} and atom.GetFormalCharge() == 1:  # S⁺–O⁻ of a sulfoxide: written S=O
                oxide = next((n for n in atom.GetNeighbors() if n.GetAtomicNum() == 8 and n.GetFormalCharge() == -1 and n.GetDegree() == 1), None)
                if oxide is not None:
                    atom.SetFormalCharge(0)
                    oxide.SetFormalCharge(0)
                    mol.GetBondBetweenAtoms(atom.GetIdx(), oxide.GetIdx()).SetBondType(Chem.BondType.DOUBLE)
        found = _read_off(mol, atoms)
        return self.most_aromatic(found, atoms) if found is not None and odd and not prefer else found

    def most_aromatic(self, lewis: Lewis, atoms: list[int]) -> Lewis:
        """Of the places resonance gives an unpaired electron, the one that leaves most of the molecule aromatic: a benzyl
        radical's is on the CH₂, not in the ring."""
        start = next((i for i, n in lewis.unpaired.items() if n), None)
        if start is None:
            return lewis
        best, most = lewis, self.aromatic(lewis, atoms)
        came = self.resonance(lewis, start)
        for x in came:
            if x != start and (n := self.aromatic(form := self.shifted(lewis, came, x), atoms)) > most:
                best, most = form, n
        return best

    def aromatic(self, lewis: Lewis, atoms: list[int]) -> int:
        """How many of the atoms are aromatic; -1 if the structure is impossible."""
        mol, inside = Chem.RWMol(self.part(atoms, {atoms.index(i): c for i, c in lewis.charges.items()})), {i: k for k, i in enumerate(atoms)}
        for (a, b), order in lewis.orders.items():
            mol.GetBondBetweenAtoms(inside[a], inside[b]).SetBondType(BOND_TYPES[order])
        try:
            Chem.SanitizeMol(mol, CHECKS)
        except Exception:
            return -1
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
    def shifted(lewis: Lewis, came: dict[int, Pair | None], x: int) -> Lewis:
        """The structure with the unpaired electron moved to ``x``."""
        out = Lewis(dict(lewis.orders), dict(lewis.charges), dict(lewis.unpaired))
        out.unpaired[x] = out.unpaired.get(x, 0) + 1
        while (step := came[x]) is not None:
            before, middle = step
            out.orders[_pair(middle, x)] -= 1
            out.orders[_pair(before, middle)] += 1
            x = before
        out.unpaired[x] -= 1
        return out

    def molecule(self, atoms: list[int], contacts: Collection[int] = ()) -> Lewis:
        """A molecule without metals. With ``contacts`` it is a ligand, bound to a metal through these atoms: rather neutral,
        with an unpaired electron for that bond, than the ion it is on its own."""
        single = _read_off(self.part(atoms), atoms)
        if single is not None and (single.plain or len(atoms) == 1):
            return single
        neutral = self.solve(atoms, 0, contacts)
        if neutral is not None:
            carbanion = any(charge < 0 and self.numbers[i] == 6 for i, charge in neutral.charges.items())
            if neutral.plain or (contacts and not carbanion):
                return neutral
        part = self.part(atoms)
        groups = group_charge(part)
        if groups and not self.odd(atoms, groups) and (ion := self.solve(atoms, groups)) is not None:
            return ion
        for found in (neutral, _read_off(self.part(atoms, neighbour_charges(part)), atoms), self.halogen_oxide(atoms), single):
            if found is not None:
                return found
        return Lewis({_pair(i, j): 1 for i in atoms for j in self.near[i] if j in atoms})

    def halogen_oxide(self, atoms: list[int]) -> Lewis | None:
        """Chlorine dioxide and its like, a radical: Cl⁺ with O⁻ and O•."""
        k = max(range(len(atoms)), key=lambda k: len(self.near[atoms[k]]))
        ends = [e for e, i in enumerate(atoms) if e != k and self.numbers[i] == 8 and len(self.near[i]) == 1]
        if self.numbers[atoms[k]] not in HALOGENS or len(ends) != len(atoms) - 1:
            return None
        return _read_off(self.part(atoms, {k: len(ends) - 1, **dict.fromkeys(ends[1:], -1)}), atoms)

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
            whole = _read_off(self.part(ligand + metals), ligand + metals)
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
            for i in contacts:
                self.bind(lewis, i, bound[i], out, used)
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

    def bind(self, lewis: Lewis, i: int, metals: list[int], out: Lewis, used: dict[int, int]) -> None:
        """Bind atom ``i`` of a ligand to the metals it touches with what it has: its unpaired electrons, then one lone pair.
        An atom with neither (of an η-bound ring) stays unbound, as does a donor beside an s-block ion."""
        free, given = lewis.unpaired.get(i, 0), False
        for m in sorted(metals, key=lambda m: (used[m], sum(m in pair for pair in out.orders))):  # Al₂Cl₆: a plain bond for each
            charge = lewis.charges.get(i, 0)
            if free:
                order = min(free, 3) if len(metals) == 1 else 1  # M=O, M=CR₂, M≡N
                out.orders[_pair(i, m)] = order
                used[m] += order * (self.numbers[i] != 6)
                free -= order
            elif given or self.numbers[m] in S_BLOCK:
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

    def read(self, charge: int | None = None) -> Lewis:
        """The whole file. ``charge``: its total charge, when that is known."""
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
        return out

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


def title_line(name: str, charge: int) -> str:
    """The second line of an XYZ file: the name, and the charge unless it is 0 and the name says nothing of the kind."""
    return f"{name} charge={charge}" if charge or stated_charge(name)[0] is not None else name


def perceive(block: str, charge: int | None = None) -> Chem.Mol | None:
    """The molecules of one XYZ block, not yet sanitised; None if the text is no XYZ block. ``charge``: its total charge, when
    that is known."""
    mol = Chem.MolFromXYZBlock(block)
    if mol is None:
        return None
    reader = Reader(mol)
    lewis = reader.read(charge)
    # Without a single hydrogen, and with several valences open, the file leaves the hydrogens out: they are implied.
    implied = len(reader.numbers) > 1 and 6 in reader.numbers and 1 not in reader.numbers and sum(lewis.unpaired.values()) > 1
    out = Chem.RWMol(mol)
    for atom in out.GetAtoms():
        atom.SetFormalCharge(lewis.charges.get(atom.GetIdx(), 0))
        atom.SetNoImplicit(not implied)
    for (a, b), order in sorted(lewis.orders.items()):
        out.AddBond(a, b, BOND_TYPES[order])
    return out.GetMol()
