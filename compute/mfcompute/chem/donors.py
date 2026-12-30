"""Bonds in which an atom gives a metal both electrons, as ammonia's nitrogen does in cisplatin.

Molecules here have no kind of bond of their own for these: it is a single bond, with + on the donor and - on the metal.
Carbon monoxide and isocyanides are M=C=O and M=C=N-R, but donors like any other on the metals of the main groups, which have
no d electrons to give back (H₃Al-C≡O), and a double bond that a metal holds side on, as in Zeise's salt, is a single one with
a bond to the metal from each end. Files write all of them as they please: as dative bonds (``N->[Pt]``, newer MOL files), or
as plain ones, which leave ammonia's nitrogen with a bond too many and make RDKit put a hydrogen on the phosphorus of a phosphine.

A methyl group or a hydrogen between two metals, as in (AlMe₃)₂ and diborane, holds both with one pair of electrons. No
structure of two-electron bonds shows that, so it keeps its bond to one of them.

A format without coordinate bonds has them as bonds of any kind (MDL's type 8). Hydrogen bonds (type 10) are not kept.

Oxygen on chlorine, bromine, iodine or xenon with more bonds than RDKit allows these has a single bond and a charge here, as RDKit
itself writes perchloric acid: databases have FClO₃ and XeO₄ with double bonds.

Some molecules are also written with electrons left over that are part of a bond: O₂ as ``[O][O]``, N₂ as ``[N]=[N]``, carbon monoxide
and isocyanides as carbenes, ``[C]=O`` and ``CN=[C]``. They are held as O=O, N≡N, ``[C-]#[O+]`` and ``C[N+]#[C-]``.
"""

from __future__ import annotations

from collections import Counter

from rdkit import Chem

from ..data import elements
from . import large

TABLE = Chem.GetPeriodicTable()
SINGLE, DOUBLE, TRIPLE, AROMATIC, DATIVE = (
    Chem.BondType.SINGLE, Chem.BondType.DOUBLE, Chem.BondType.TRIPLE, Chem.BondType.AROMATIC, Chem.BondType.DATIVE)
HYDROGEN, BORON, CARBON, NITROGEN = 1, 5, 6, 7
UNSTATED = {Chem.BondType.UNSPECIFIED, Chem.BondType.ZERO, Chem.BondType.HYDROGEN}
OXYGEN, XENON, CROWDED, CHALCOGENS = 8, 54, {17, 35, 53, 54, 85}, {8, 16, 34, 52}
MAIN_GROUP_METALS = {3, 4, 11, 12, 13, 19, 20, 31, 37, 38, 49, 50, 55, 56, 81, 82, 83, 87, 88}


def is_metal(atom: Chem.Atom) -> bool:
    return elements.is_metal(atom.GetSymbol())


def _to_metals(atom: Chem.Atom) -> list[Chem.Bond]:
    return [b for b in atom.GetBonds() if is_metal(b.GetOtherAtom(atom))]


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
    the hydrogens it has room for, or with those electrons themselves, as in a MOL file."""
    electrons = atom.GetNumRadicalElectrons()
    left = electrons == (2 if atom.GetAtomicNum() == CARBON else 1) if electrons else atom.GetNoImplicit()
    return bool(left and atom.GetDegree() == 1 and not atom.GetNumExplicitHs() and not atom.GetFormalCharge())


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


def _unstated(mol: Chem.RWMol) -> None:
    for bond in [b for b in large.bonds(mol) if b.GetBondType() in UNSTATED]:
        a, b, kind = bond.GetBeginAtom(), bond.GetEndAtom(), bond.GetBondType()
        donor, metal = (b, a) if is_metal(a) else (a, b)
        coordinate = is_metal(metal) and not is_metal(donor)
        if coordinate or kind == Chem.BondType.HYDROGEN:
            mol.RemoveBond(a.GetIdx(), b.GetIdx())
        if coordinate:
            mol.AddBond(donor.GetIdx(), metal.GetIdx(), DATIVE)


def _side_on(mol: Chem.RWMol) -> None:
    """C=C and C≡C held side on, and rings held by all their atoms: the bond has one electron pair less where both ends are
    bound to one metal and would have a bond too many."""
    metals: dict[int, set[int]] = {}
    for atom in mol.GetAtoms():
        total = sum(1 if b.GetBondType() == DATIVE else b.GetBondTypeAsDouble() for b in atom.GetBonds()) + atom.GetNumExplicitHs()
        if atom.GetAtomicNum() == CARBON and total + abs(atom.GetFormalCharge()) > 4 and (bound := _to_metals(atom)):
            metals[atom.GetIdx()] = {b.GetOtherAtomIdx(atom.GetIdx()) for b in bound}
    held = [b for b in large.bonds(mol) if b.GetBondType() in (DOUBLE, TRIPLE, AROMATIC)
            and metals.get(b.GetBeginAtomIdx(), set()) & metals.get(b.GetEndAtomIdx(), set())]
    for bond in held:
        bond.SetBondType(DOUBLE if bond.GetBondType() == TRIPLE else SINGLE)
        bond.SetIsAromatic(False)
    for idx in {i for b in held for i in (b.GetBeginAtomIdx(), b.GetEndAtomIdx())}:
        atom = mol.GetAtomWithIdx(idx)
        atom.SetIsAromatic(any(b.GetBondType() == AROMATIC for b in atom.GetBonds()))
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
            or any(b.GetBondType() == Chem.BondType.HYDROGEN or _half_drawn(b) for b in large.bonds(mol))):
        return mol
    rw = Chem.RWMol(mol)
    for bond in large.bonds(rw):
        if _half_drawn(bond):
            _complete(bond)
    oxides(rw)
    _unstated(rw)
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
            give(bond.GetBeginAtom(), bond)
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
