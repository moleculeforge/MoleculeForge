"""Bonds in which an atom gives a metal both electrons, as ammonia's nitrogen does in cisplatin.

Molecules here have no kind of bond of their own for these: it is a single bond, with + on the donor and - on the metal.
Carbon monoxide and isocyanides are M=C=O and M=C=N-R, but donors like any other on the metals of the main groups, which have
no d electrons to give back (H₃Al-C≡O), and a double bond that a metal holds side on, as in Zeise's salt, is a single one with
a bond to the metal from each end. Files write all of them as they please: as dative bonds (``N->[Pt]``, newer MOL files), or
as plain ones, which leave ammonia's nitrogen with a bond too many and make RDKit put a hydrogen on the phosphorus of a phosphine.

A methyl group or a hydrogen between two metals, as in (AlMe₃)₂ and diborane, holds both with one pair of electrons. No
structure of two-electron bonds shows that, so it keeps its bond to one of them.

A format without coordinate bonds has them as bonds of any kind (MDL's type 8), and some files have every bond to a metal so: which it
is follows from what the other atom has to give. Hydrogen bonds (type 10) are not kept. A bond of any kind between two atoms that are
neither metals nor boron, as in the pattern of a search, belongs to no molecule: such a file or text is refused.

Oxygen on chlorine, bromine, iodine or xenon with more bonds than RDKit allows these has a single bond and a charge here, as RDKit
itself writes perchloric acid: databases have FClO₃ and XeO₄ with double bonds.

Some molecules are also written with electrons left over that are part of a bond: O₂ as ``[O][O]``, N₂ as ``[N]=[N]``, carbon monoxide
and isocyanides as carbenes, ``[C]=O`` and ``CN=[C]``. They are held as O=O, N≡N, ``[C-]#[O+]`` and ``C[N+]#[C-]``. Others have even bonds
outside aromatic rings (see ``even``).
"""

from __future__ import annotations

import re
from collections import Counter

from rdkit import Chem

from ..data import elements
from ..rpc import CHEMISTRY_ERROR, RpcError
from . import even, large

TABLE = Chem.GetPeriodicTable()
SINGLE, DOUBLE, TRIPLE, AROMATIC, DATIVE = (
    Chem.BondType.SINGLE, Chem.BondType.DOUBLE, Chem.BondType.TRIPLE, Chem.BondType.AROMATIC, Chem.BondType.DATIVE)
HYDROGEN, BORON, CARBON, NITROGEN = 1, 5, 6, 7
OXYGEN, XENON, CROWDED, CHALCOGENS = 8, 54, {17, 35, 53, 54, 85}, {8, 16, 34, 52}
HALOGENS, FOUR_BONDS = {9, 17, 35, 53, 85}, {6, 14, 32}
MAIN_GROUP_METALS = {3, 4, 11, 12, 13, 19, 20, 31, 37, 38, 49, 50, 55, 56, 81, 82, 83, 87, 88}
#: What a SMILES text is made of: atoms, branches and pieces, the numbers of ring closures, and bonds.
TOKEN = re.compile(r"(?P<atom>\[[^\]]*\]|Br|Cl|[BCNOPSFIbcnops*])|(?P<ring>%\(\d+\)|%\d\d|\d)|(?P<part>[().])|(?P<bond>->|<-|.)")


def read_smiles(text: str) -> Chem.Mol | None:
    """The molecule of a SMILES text, not sanitised. RDKit takes a bond of any kind (``~``) at a ring closure, as in the chelate
    ``N1CCN~[Pt]~1``, for a plain one."""
    mol = Chem.MolFromSmiles(text, sanitize=False)
    if mol is None or "~" not in text:
        return mol
    count, here, bond = 0, 0, ""
    branches: list[int] = []
    opened: dict[int, tuple[int, str]] = {}  # ring closures: the atom at one end, and the bond that is stated there
    any_kind: list[tuple[int, int]] = []
    for token in TOKEN.finditer(text):
        kind = token.lastgroup
        if kind == "atom":
            here, count = count, count + 1
        elif kind == "ring":
            number = int(token[0].strip("%()"))
            if number not in opened:
                opened[number] = here, bond
            else:
                other, first = opened.pop(number)
                if "~" in (first, bond):
                    any_kind.append((other, here))
        elif token[0] == "(":
            branches.append(here)
        elif token[0] == ")" and branches:
            here = branches.pop()
        bond = token[0] if kind == "bond" else ""
    for a, b in any_kind if count == mol.GetNumAtoms() else []:
        if (closure := mol.GetBondBetweenAtoms(a, b)) is not None:
            closure.SetBondType(Chem.BondType.UNSPECIFIED)
    return mol


def is_metal(atom: Chem.Atom) -> bool:
    return elements.is_metal(atom.GetSymbol())


def _to_metals(atom: Chem.Atom) -> list[Chem.Bond]:
    return [b for b in atom.GetBonds() if is_metal(b.GetOtherAtom(atom))]


def _stated(bond: Chem.Bond) -> bool:
    """Whether a bond is of a kind that molecules here have. In aromatic rings they have no metals."""
    kind = bond.GetBondType()
    return kind in (SINGLE, DOUBLE, TRIPLE) or (kind == AROMATIC and not (is_metal(bond.GetBeginAtom()) or is_metal(bond.GetEndAtom())))


def _by_hydrogen(bond: Chem.Bond) -> bool:
    """Whether a bond is given as a hydrogen bond. RDKit knows MDL's type 10 in the newer of its two formats alone."""
    return bond.GetBondType() == Chem.BondType.HYDROGEN or (bool(bond.HasProp("_MolFileBondType")) and bond.GetUnsignedProp("_MolFileBondType") == 10)


def _full_boron(atom: Chem.Atom) -> bool:
    """Boron with a fourth bond, as in H₃N-BH₃: it takes a lone pair the way a metal does."""
    return (atom.GetAtomicNum() == BORON and atom.GetFormalCharge() == 0
            and sum(b.GetBondTypeAsDouble() for b in atom.GetBonds()) + atom.GetNumExplicitHs() > 3)


def _used(atom: Chem.Atom, beside: set[int], plain: set[int]) -> float:
    """The valence an atom's hydrogens and bonds take up, those in ``beside`` not counted. An aromatic nitrogen between two
    ring atoms has a double bond to one of them (pyridine) or, in a five-membered ring where nothing else gives the ring two
    electrons, does so itself and is then one of ``plain``."""
    bonds = [b for b in atom.GetBonds() if b.GetIdx() not in beside]
    if atom.GetAtomicNum() == NITROGEN and [b.GetBondType() for b in bonds] == [AROMATIC, AROMATIC]:
        mol, idx = atom.GetOwningMol(), atom.GetIdx()
        ring = {i for r in Chem.GetSymmSSSR(mol) if len(r) == 5 and idx in r and _aromatic(mol, list(r)) for i in r} - {idx}
        if not ring or any(i in plain or _gives_ring_two(mol.GetAtomWithIdx(i)) for i in ring):
            return 3
        plain.add(idx)
        return 2
    return float(sum(b.GetBondTypeAsDouble() for b in bonds)) + atom.GetNumExplicitHs()


def _aromatic(mol: Chem.Mol, ring: list[int]) -> bool:
    """Not so for a chelate ring, which bipyridine closes with its metal."""
    return all(mol.GetBondBetweenAtoms(a, b).GetBondType() == AROMATIC for a, b in zip(ring, ring[1:] + ring[:1], strict=True))


def _gives_ring_two(atom: Chem.Atom) -> bool:
    """Whether an atom of an aromatic ring gives it a lone pair: O, S, and nitrogen with a hydrogen or a substituent."""
    if atom.GetAtomicNum() == NITROGEN:
        return atom.GetNumExplicitHs() > 0 or atom.GetFormalCharge() < 0 or sum(not is_metal(n) for n in atom.GetNeighbors()) > 2
    return atom.GetAtomicNum() in (8, 16, 34, 52)


def beyond_valence(atom: Chem.Atom, plain: set[int] | None = None) -> tuple[int, list[Chem.Bond]]:
    """How many of the atom's single bonds to metals (or to a full boron) its valence has no room for, and all of those bonds.
    It can only have given them a lone pair: a bridging halide has room for one of its two. Carbon and hydrogen have none to
    give, unless they carry a negative charge."""
    charge = atom.GetFormalCharge()
    if is_metal(atom) or charge > 0:
        return 0, []
    bonds = [b for b in atom.GetBonds() if b.GetBondType() == SINGLE and (is_metal(other := b.GetOtherAtom(atom)) or _full_boron(other))]
    if not bonds:
        return 0, []
    used = _used(atom, {b.GetIdx() for b in bonds}, set() if plain is None else plain) - charge
    valence = next((v for v in TABLE.GetValenceList(atom.GetAtomicNum()) if v >= used), None)
    return (0, []) if valence is None else (max(0, len(bonds) - int(valence - used)), bonds)


def _overfull(atom: Chem.Atom) -> float:
    """How many bonds chlorine, bromine, iodine or xenon has where RDKit allows it fewer; else 0."""
    z = atom.GetAtomicNum()
    if z not in CROWDED or atom.GetDegree() < 2 or atom.GetFormalCharge():
        return 0
    count = sum(b.GetBondTypeAsDouble() for b in atom.GetBonds()) + atom.GetNumExplicitHs()
    return count if count > max(TABLE.GetValenceList(z)) else 0


def oxides(mol: Chem.Mol) -> None:
    """X=O of such an atom becomes X⁺–O⁻, in place: FClO₃, C₆H₅ClO₃, IOF₅, XeO₄. Of chlorine dioxide, which has an electron too
    many, one becomes X–O•."""
    for atom in mol.GetAtoms():
        count = _overfull(atom)
        doubled = [b for b in atom.GetBonds() if b.GetBondType() == DOUBLE and b.GetOtherAtom(atom).GetAtomicNum() == OXYGEN
                   and b.GetOtherAtom(atom).GetDegree() == 1 and not b.GetOtherAtom(atom).GetFormalCharge()] if count else []
        for k, bond in enumerate(doubled):
            oxygen = bond.GetOtherAtom(atom)
            bond.SetBondType(SINGLE)
            if k == 0 and count % 2 == (0 if atom.GetAtomicNum() != XENON else 1):
                oxygen.SetNumRadicalElectrons(1)
                oxygen.SetNoImplicit(True)
                continue
            oxygen.SetFormalCharge(-1)
            atom.SetFormalCharge(atom.GetFormalCharge() + 1)


def _open(atom: Chem.Atom) -> bool:
    """Whether an uncharged atom at the end of a chain is written with electrons left over, two on carbon and one on others: without
    the hydrogens it has room for, or with those electrons themselves, as in a MOL file. Carbon that gives them to a metal has another
    bond, as in ``O=[C]->[Fe]``, and need not say that it has no hydrogens."""
    electrons, bonds, left = atom.GetNumRadicalElectrons(), atom.GetDegree(), atom.GetNoImplicit()
    if atom.GetAtomicNum() == CARBON:
        given = [b for b in _to_metals(atom) if not _stated(b)]
        bonds, left = bonds - len(given), left or any(b.GetBondType() == DATIVE for b in given)
    if electrons:
        left = electrons == (2 if atom.GetAtomicNum() == CARBON else 1)
    return bool(left and bonds == 1 and not atom.GetNumExplicitHs() and not atom.GetFormalCharge())


def _half_drawn(bond: Chem.Bond) -> bool:
    """Whether electrons left over at the ends of a bond are part of it (see above). As written, O₂ would get the bond of a
    peroxide and methyl isocyanide's C≡N that of an amine, 1.46 Å for 1.17."""
    a, b = bond.GetBeginAtom(), bond.GetEndAtom()
    if bond.GetBondType() == SINGLE:
        return all(atom.GetAtomicNum() in CHALCOGENS and _open(atom) for atom in (a, b))
    if bond.GetBondType() != DOUBLE:
        return False
    if a.GetAtomicNum() == b.GetAtomicNum() == NITROGEN:
        return _open(a) and _open(b)
    carbon, other = (a, b) if a.GetAtomicNum() == CARBON else (b, a)
    if carbon.GetAtomicNum() != CARBON or not _open(carbon) or other.GetFormalCharge():
        return False
    if other.GetAtomicNum() in CHALCOGENS:
        return other.GetDegree() == 1
    stated = other.GetNoImplicit() or other.GetNumRadicalElectrons()  # otherwise it takes the hydrogen it has room for
    hydrogens = other.GetNumExplicitHs() if stated else max(0, 2 - other.GetDegree())
    return other.GetAtomicNum() == NITROGEN and other.GetDegree() + hydrogens == 2 and not other.GetIsAromatic()


def _complete(bond: Chem.Bond) -> None:
    single, ends = bond.GetBondType() == SINGLE, (bond.GetBeginAtom(), bond.GetEndAtom())
    bond.SetBondType(DOUBLE if single else TRIPLE)
    for atom in ends:
        atom.SetNumRadicalElectrons(0)
        if CARBON in (z := [a.GetAtomicNum() for a in ends]) and len(set(z)) > 1:
            atom.SetFormalCharge(-1 if atom.GetAtomicNum() == CARBON else 1)


def _settle_even(mol: Chem.RWMol) -> set[int]:
    """Give groups that have even bonds outside aromatic rings the single and double ones of one of their forms. Returned are the
    atoms of those bonds."""
    bonds = [b for b in large.bonds(mol) if b.GetBondType() == AROMATIC and _stated(b)]
    pairs = [(b.GetBeginAtomIdx(), b.GetEndAtomIdx()) for b in bonds]
    text = not mol.GetNumConformers()  # it writes the atoms of aromatic rings in lower case, with their hydrogens
    sites: dict[int, even.Site] = {}
    uneven = {atom.GetIdx() for atom in mol.GetAtoms()}.difference(*pairs)
    lacking = any(atom.GetAtomicNum() == CARBON and abs(atom.GetFormalCharge()) + atom.GetNumExplicitHs() + sum(b.GetBondTypeAsDouble() for b in atom.GetBonds()) < 4
                  for atom in map(mol.GetAtomWithIdx, uneven))  # hydrogens
    for idx in {i for pair in pairs for i in pair}:
        atom = mol.GetAtomWithIdx(idx)
        given = {b.GetIdx() for b in atom.GetBonds() if is_metal(other := b.GetOtherAtom(atom)) or (not _stated(b) and other.GetAtomicNum() == BORON) or _full_boron(other)}
        orders = [1.0 if b.GetBondType() == AROMATIC else b.GetBondTypeAsDouble() for b in atom.GetBonds() if b.GetIdx() not in given]
        ring, used = text and atom.GetIsAromatic(), int(sum(orders)) + atom.GetNumExplicitHs()
        double = atom.GetAtomicNum() == CARBON and max(orders, default=0) > 1
        lacking |= atom.GetAtomicNum() == CARBON and used + (not double) + abs(atom.GetFormalCharge()) < 4
        sites[idx] = even.Site(
            atom.GetAtomicNum(), atom.GetFormalCharge(), max(used, 4) if double else used,
            atom.GetNumExplicitHs() + sum(n.GetAtomicNum() == HYDROGEN for n in atom.GetNeighbors()), atom.GetNoImplicit() or ring, bool(given), ring,
            any(b.GetOtherAtom(atom).GetAtomicNum() == NITROGEN and b.GetBondType() == SINGLE for b in atom.GetBonds()))
    whole = any(atom.GetAtomicNum() == HYDROGEN for atom in mol.GetAtoms()) and not lacking
    form = even.form(sites, pairs, whole)
    for k in form.single | form.double:
        bonds[k].SetBondType(DOUBLE if k in form.double else SINGLE)
        bonds[k].SetIsAromatic(False)
    settled = {i for k in form.single | form.double for i in pairs[k]}
    for idx in settled:
        _out_of_rings(mol.GetAtomWithIdx(idx))
    for idx, charge in form.charges.items():
        mol.GetAtomWithIdx(idx).SetFormalCharge(charge)
    for idx in form.hydrogens:
        mol.GetAtomWithIdx(idx).SetNumExplicitHs(1)
    return settled


def _carbene(atom: Chem.Atom) -> bool:
    """Whether a carbon atom whose hydrogens are not stated stands between two atoms that each have a lone pair for it: a carbene, as
    N-heterocyclic ones are, and no CH group."""
    beside = [n for n in atom.GetNeighbors() if not is_metal(n)]
    return (len(beside) == 2 and all(n.GetAtomicNum() in {NITROGEN, 15} | CHALCOGENS and n.GetFormalCharge() <= 0 for n in beside)
            and (not any(b.GetBondType() == AROMATIC for b in atom.GetBonds()) or all(map(_gives_ring_two, beside))))


def _has_pair(atom: Chem.Atom, taker: Chem.Atom, coordinate: bool, settled: bool) -> bool:
    """Whether an atom has electrons to give to another over a bond that takes up none of its valence (``coordinate``: the source says
    that it does). One with a positive charge has given them. Carbon has them as an anion, as a carbene and in a double bond that
    the metal holds side on: ``C~[Fe]`` is a methyl group on iron, not methane. So ``Cl~[Pt]`` is a chloride, not HCl. An atom whose
    hydrogens are stated, or known (``settled``), and that has room for one bond more has an electron of its own for it: ``[OH]~[Cu]``."""
    z, charge = atom.GetAtomicNum(), atom.GetFormalCharge()
    if charge or z in (HYDROGEN, BORON):
        return bool(charge < 0)
    used = _used(atom, {b.GetIdx() for b in atom.GetBonds() if not _stated(b)}, set())
    room = next((v for v in TABLE.GetValenceList(z) if v >= used), used) - used
    if z not in FOUR_BONDS:
        return bool(room != 1 or not (settled or atom.GetNoImplicit() or z in HALOGENS))
    held = {n.GetIdx() for n in taker.GetNeighbors()}
    if beside := [b for b in atom.GetBonds() if b.GetOtherAtomIdx(atom.GetIdx()) in held]:
        return any(b.GetBondType() != SINGLE for b in beside)
    return bool(room > 1 if atom.GetNoImplicit() else _carbene(atom) or (coordinate and used == 2))


def _out_of_rings(atom: Chem.Atom) -> None:
    """An atom that has lost its last aromatic bond is no aromatic one."""
    if not any(b.GetBondType() == AROMATIC for b in atom.GetBonds()):
        atom.SetIsAromatic(False)


def _set(mol: Chem.RWMol, idx: int, kind: Chem.BondType) -> None:
    """Make a bond one of this kind, in its place: the labels of isomers go by the order of an atom's bonds. A new one, as that of a
    search pattern stays one whatever its kind; for it RDKit would take a hydrogen from each end."""
    old = mol.GetBondWithIdx(idx)
    hydrogens = [(atom, atom.GetNumExplicitHs()) for atom in (old.GetBeginAtom(), old.GetEndAtom())]
    pair = Chem.MolFromSmiles("CC")
    bond = pair.GetBondWithIdx(0)
    bond.SetBondType(kind)
    bond.SetBondDir(old.GetBondDir())
    mol.ReplaceBond(idx, bond)
    for atom, count in hydrogens:
        atom.SetNumExplicitHs(count)
        _out_of_rings(atom)


def _unstated(mol: Chem.RWMol, settled: set[int]) -> set[int]:
    """Give the bonds of any kind, and those of kinds that molecules here do not have, the kind they are of: single or coordinate to
    a metal, to boron and from hydrogen, by what the other atom has to give, and between two metals single, or triple for a
    quadruple one. A hydrogen keeps one bond. Returned are the coordinate ones in which the atom named second is the donor."""
    for a, b, held in [(b.GetBeginAtomIdx(), b.GetEndAtomIdx(), _by_hydrogen(b)) for b in large.bonds(mol) if not _stated(b)]:
        ends = mol.GetAtomWithIdx(a), mol.GetAtomWithIdx(b)
        contact = held and sum(map(is_metal, ends)) != 1
        if contact or any(atom.GetAtomicNum() == HYDROGEN and atom.GetDegree() > 1 for atom in ends):
            mol.RemoveBond(a, b)
    second = set()
    for bond in [b for b in large.bonds(mol) if not _stated(b)]:
        idx, donor, taker, kind = bond.GetIdx(), bond.GetBeginAtom(), bond.GetEndAtom(), bond.GetBondType()
        coordinate = kind == DATIVE
        first, last = (2 if is_metal(atom) else 1 if atom.GetAtomicNum() == BORON else 0 for atom in (donor, taker))
        turned = first > last and not (coordinate and last)  # a metal can give boron a pair
        if turned:
            donor, taker, first, last = taker, donor, last, first
        if first == 2:
            if not coordinate:
                _set(mol, idx, TRIPLE if kind == Chem.BondType.QUADRUPLE else SINGLE)
        elif kind == Chem.BondType.QUADRUPLE:
            continue
        elif any(atom.GetAtomicNum() == HYDROGEN and not atom.GetFormalCharge() for atom in (donor, taker)):
            _set(mol, idx, SINGLE)
        elif (coordinate or last) and _has_pair(donor, taker, coordinate, donor.GetIdx() in settled):
            _set(mol, idx, DATIVE)
            if turned:
                second.add(idx)
        else:
            _set(mol, idx, SINGLE if last else Chem.BondType.ZERO)
    return second


def _side_on(mol: Chem.RWMol) -> None:
    """C=C and C≡C held side on, and rings held by all their atoms: the bond has one electron pair less where both ends are
    bound to one metal and would have a bond too many. Where the hydrogens are not stated, nothing is ever too many: ferrocene's ten
    carbons would have two between them. There it is so for all that are bound to one metal three or more in a row."""
    bound: dict[int, set[int]] = {}
    full, free = set(), set()
    for atom in mol.GetAtoms():
        if atom.GetAtomicNum() != CARBON or not (metals := _to_metals(atom)):
            continue
        idx, given = atom.GetIdx(), sum(b.GetBondType() == DATIVE for b in metals)
        bound[idx] = {b.GetOtherAtomIdx(idx) for b in metals}
        total = sum(1 if b.GetBondType() == DATIVE else b.GetBondTypeAsDouble() for b in atom.GetBonds()) + atom.GetNumExplicitHs()
        if not atom.GetNoImplicit() and not atom.GetFormalCharge():
            free.add(idx)
            total = max(total, 4 + given)  # its hydrogens fill the valence that its other bonds leave
        if total + abs(atom.GetFormalCharge()) > 4:
            full.add(idx)
    held = []
    for bond in large.bonds(mol):
        a, b = ends = bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()
        common = bound.get(a, set()) & bound.get(b, set())
        if common and bond.GetBondType() in (DOUBLE, TRIPLE, AROMATIC):
            beside = {n.GetIdx() for i in ends for n in mol.GetAtomWithIdx(i).GetNeighbors()}.difference(ends)
            if full.issuperset(ends) or ((full | free).issuperset(ends) and any(common & bound.get(n, set()) for n in beside)):
                held.append(bond)
    for bond in held:
        bond.SetBondType(DOUBLE if bond.GetBondType() == TRIPLE else SINGLE)
        bond.SetIsAromatic(False)
    for idx in {i for b in held for i in (b.GetBeginAtomIdx(), b.GetEndAtomIdx())}:
        atom = mol.GetAtomWithIdx(idx)
        _out_of_rings(atom)
        for bond in _to_metals(atom):
            bond.SetBondType(SINGLE)


def _carbonyls(mol: Chem.RWMol) -> None:
    """M-C≡O, however its charges are written, becomes M=C=O, M-C≡N-R becomes M=C=N-R, and M-N≡O becomes M-N=O. On a metal of the
    main groups the first two stay as they are."""
    for bond in large.bonds(mol):
        inner, outer = sorted((bond.GetBeginAtom(), bond.GetEndAtom()), key=lambda a: int(a.GetAtomicNum()))
        pair, charges = (inner.GetAtomicNum(), outer.GetAtomicNum()), (inner.GetFormalCharge(), outer.GetFormalCharge())
        bound = _to_metals(inner)
        if bond.GetBondType() != TRIPLE or not bound or outer.GetDegree() != {(6, 7): 2, (6, 8): 1, (7, 8): 1}.get(pair):
            continue
        nitrosyl = pair == (7, 8)
        if charges not in ((0, 0), (0, 1) if nitrosyl else (-1, 1)):
            continue
        if not nitrosyl and len(bound) == 1 and (metal := bound[0].GetOtherAtom(inner)).GetAtomicNum() in MAIN_GROUP_METALS:
            bound[0].SetBondType(SINGLE)
            metal.SetFormalCharge(metal.GetFormalCharge() + sum(charges) - 1)
            inner.SetFormalCharge(0)
            outer.SetFormalCharge(1)
            continue
        bond.SetBondType(DOUBLE)
        for held in bound:
            held.SetBondType(SINGLE if nitrosyl or len(bound) > 1 else DOUBLE)
        inner.SetFormalCharge(0)
        outer.SetFormalCharge(0)
        metal = bound[0].GetOtherAtom(inner)
        metal.SetFormalCharge(metal.GetFormalCharge() + sum(charges))  # M-N≡O⁺


def state(mol: Chem.Mol) -> Chem.Mol:
    """The molecule with its bonds to metals, and of oxygen to halogens and xenon, as molecules here hold them (see above). It
    need not be sanitised."""
    if not (any(is_metal(a) or a.GetAtomicNum() == BORON or _overfull(a) for a in mol.GetAtoms())
            or any(b.GetBondType() == AROMATIC or not _stated(b) or _half_drawn(b) for b in large.bonds(mol))):
        return mol
    rw = Chem.RWMol(mol)
    settled = _settle_even(rw)
    for bond in large.bonds(rw):
        if _half_drawn(bond):
            _complete(bond)
    oxides(rw)
    second = _unstated(rw, settled)
    _side_on(rw)
    _carbonyls(rw)
    taken: Counter[int] = Counter()  # lone pairs each metal has been given

    def give(donor: Chem.Atom, bond: Chem.Bond) -> None:
        metal = bond.GetOtherAtom(donor)
        bond.SetBondType(SINGLE)
        donor.SetFormalCharge(donor.GetFormalCharge() + 1)
        metal.SetFormalCharge(metal.GetFormalCharge() - 1)
        taken[metal.GetIdx()] += 1

    for bond in large.bonds(rw):
        if bond.GetBondType() == DATIVE:
            give(bond.GetEndAtom() if bond.GetIdx() in second else bond.GetBeginAtom(), bond)
        elif not _stated(bond):
            a, b = sorted((bond.GetBeginAtomIdx() + 1, bond.GetEndAtomIdx() + 1))
            detail = f"the bond between atoms {a} and {b} is neither single, double, triple nor aromatic"
            raise RpcError(CHEMISTRY_ERROR, f"The structure is not chemically valid: {detail}", {"code": "SANITIZE_FAILED", "detail": detail})
    plain: set[int] = set()
    for atom in rw.GetAtoms():
        idx = atom.GetIdx()
        count, bonds = beyond_valence(atom, plain)
        shares = atom.GetAtomicNum() in (HYDROGEN, CARBON) and atom.GetFormalCharge() == 0
        for _ in range(count):
            if shares:
                bond = max(bonds, key=lambda b: (b.GetOtherAtom(atom).GetDegree(), b.GetIdx()))
                rw.RemoveBond(idx, bond.GetOtherAtomIdx(idx))
                bonds = beyond_valence(atom, plain)[1]
            else:  # the bridging halides of Al₂Cl₆: one lone pair for each metal
                bond = min(bonds, key=lambda b: (taken[b.GetOtherAtomIdx(idx)], b.GetIdx()))
                bonds.remove(bond)
                give(atom, bond)
    return rw.GetMol()
