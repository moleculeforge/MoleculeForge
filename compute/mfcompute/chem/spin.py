"""How many electrons of a molecule are unpaired in its ground state. Every calculation has to be told.

An atom's valence electrons that are not in its bonds are lone pairs and, if their number is odd, one unpaired electron. Four
kinds of atoms can keep more of them apart:

* an atom on its own fills its orbitals by Hund's rule (carbon has two, nitrogen three);
* a carbon with two neighbours is a singlet carbene, its last two electrons a lone pair, if one of the neighbours lends it
  electrons (an N-heterocyclic carbene, CCl₂), and a triplet with two unpaired electrons otherwise (CH₂, diphenylcarbene);
  the heavier elements of its group always keep the pair (SnCl₂);
* a nitrogen or phosphorus with one neighbour, a nitrene, has two unpaired electrons unless that neighbour is an amino group;
* a transition metal's d electrons follow its ligands (see ``_metal``).

Electrons of two neighbours pair up as a bond that the drawing leaves out. Two small molecules have two unpaired electrons that
no drawing shows: those with the electrons of B₂ and those with the electrons of O₂ (S₂, SO).
"""

from __future__ import annotations

import re
from collections import deque
from collections.abc import Sequence

from rdkit import Chem

from ..data import elements
from . import shapes
from .lewis import HALOGENS
from .shapes import MAIN_GROUP

#: Unpaired among ten d electrons where strong ligands put two of the five orbitals out of reach, and where none do.
LOW = (0, 1, 2, 3, 2, 1, 0, 1, 2, 1, 0)
HIGH = (0, 1, 2, 3, 4, 5, 4, 3, 2, 1, 0)
#: Ligand atoms that split the d orbitals widely, wherever they stand: H, B, C, Si, P, Ge, As, Sn.
STRONG = {1, 5, 6, 14, 15, 32, 33, 50}
#: Atoms that lend an electron pair to a neighbour short of two electrons.
LENDERS = {7, 8, 15, 16, 33, 34} | HALOGENS
#: Nitrogen, phosphorus and arsenic, which lend their pair to a neighbour with one bond as well (aminonitrene is a singlet).
PNICTOGENS = {7, 15, 33}


def _hund(electrons: int, orbitals: int) -> int:
    return max(0, min(electrons, 2 * orbitals - electrons))


def _left(atom: Chem.Atom) -> int:
    """A main-group atom's valence electrons outside its bonds."""
    return round(MAIN_GROUP[atom.GetAtomicNum()] - atom.GetFormalCharge() - shapes.electrons_used(atom) - atom.GetTotalNumHs())


def _alone(atom: Chem.Atom) -> int:
    """An atom or ion without a neighbour."""
    z, charge = atom.GetAtomicNum(), atom.GetFormalCharge()
    if z in MAIN_GROUP:
        left = _left(atom)
        return left % 2 if left <= 2 else _hund(left - 2, 3)
    if charge == 0:
        shells = re.findall(r"\d([spdf])(\d+)", elements.get(z=z)["electronConfiguration"]["full"])
        return sum(_hund(int(n), 2 * "spdf".index(kind) + 1) for kind, n in shells)
    d = shapes.d_electrons(atom, [])
    return HIGH[min(10, max(0, round(d)))] if d is not None else _f_shell(atom)


def _f_shell(atom: Chem.Atom, sites: list[shapes.Site] | None = None) -> int:
    z = atom.GetAtomicNum()
    core = 54 if z < 86 else 86
    return _hund(round(z - core - atom.GetFormalCharge() - shapes.electrons_used(atom, sites)), 7)


def _aromatic_without(atom: Chem.Atom) -> bool:
    """Whether an atom's ring is aromatic with the empty orbital it has there (cyclopropenylidene, cycloheptatrienylidene)."""
    mol, i = atom.GetOwningMol(), atom.GetIdx()
    for ring in mol.GetRingInfo().AtomRings():
        if i in ring and (len(ring) - 1) % 4 == 2:
            others = set(ring) - {i}
            if all(any(b.GetBondType() == Chem.BondType.DOUBLE and b.GetOtherAtomIdx(a) in others for b in mol.GetAtomWithIdx(a).GetBonds()) for a in others):
                return True
    return False


def _on_a_ring(atom: Chem.Atom) -> bool:
    return any(a.GetIsAromatic() for a in atom.GetNeighbors())


def _saturated(atom: Chem.Atom, centre: int) -> bool:
    """A carbon of an alkyl group, bonded to the atom in question."""
    return (
        atom.GetAtomicNum() == 6
        and atom.GetDegree() + atom.GetTotalNumHs() == 4
        and all(a.GetAtomicNum() in (1, 6) or a.GetIdx() == centre for a in atom.GetNeighbors())
    )


def _lends(atom: Chem.Atom) -> bool:
    return atom.GetAtomicNum() in LENDERS and _left(atom) >= 2


def at_atom(atom: Chem.Atom) -> int:
    """The unpaired electrons of a main-group atom, by itself. The molecule is written with alternating bonds (``written``)."""
    z, left = atom.GetAtomicNum(), _left(atom)
    neighbours = atom.GetDegree() + atom.GetTotalNumHs()
    if not neighbours:
        return _alone(atom)
    if left < 0:
        return left % 2
    near = atom.GetNeighbors()
    bonded = shapes.electrons_used(atom) + atom.GetTotalNumHs()
    if left == 2 and z <= 10 and neighbours == 2 and bonded == 2:  # a carbene, or its relatives BR₂⁻ and NR₂⁺
        paired = any(map(_lends, near)) or _aromatic_without(atom) or (z in (5, 6) and len(near) == 2 and all(_saturated(a, atom.GetIdx()) for a in near)) or (z == 7 and _on_a_ring(atom))
        return 0 if paired else 2
    if left == 4 and neighbours == 1 and bonded == 1:  # a nitrene, or its relatives CR⁻, PR and OR⁺
        # A pair from the neighbour makes a singlet of an aminonitrene, and sulfur lends to nitrogen but not to the larger phosphorus.
        paired = any((a.GetAtomicNum() in PNICTOGENS or (a.GetAtomicNum() == 16 and z in (7, 16))) and _lends(a) for a in near) or (
            atom.GetFormalCharge() > 0 and _on_a_ring(atom)
        )
        return 0 if paired else 2
    return left % 2


def _donated(sites: list[shapes.Site], atom: Chem.Atom) -> float:
    """The electrons a metal's ligands bring, each with its pairs."""
    mol, total = atom.GetOwningMol(), 0.0
    for site in sites:
        order = 1.0 if len(site) > 1 or shapes.gives_a_pair(atom, mol.GetAtomWithIdx(site[0])) else mol.GetBondBetweenAtoms(atom.GetIdx(), site[0]).GetBondTypeAsDouble()
        total += 2 * ((len(site) + 1) // 2) * max(1.0, order)
    return total


def _unsaturated_nitrogen(atom: Chem.Atom) -> bool:
    """The nitrogen of a pyridine, imine or azole; not that of an isothiocyanate or azide ligand, which is a weak one."""
    double = [b.GetOtherAtom(atom) for b in atom.GetBonds() if b.GetBondType() == Chem.BondType.DOUBLE]
    return atom.GetAtomicNum() == 7 and any(a.GetAtomicNum() in (6, 7) and all(b.GetBondType() == Chem.BondType.SINGLE or b.GetOtherAtomIdx(a.GetIdx()) == atom.GetIdx() for b in a.GetBonds()) for a in double)


def _metal(atom: Chem.Atom) -> tuple[int, bool]:
    """The unpaired d electrons of a transition metal with ligands, and whether another number is as likely.

    Strong ligands (carbon and phosphorus donors, cyclopentadienyl and arene rings) and every ligand of a second- or
    third-row metal leave three orbitals within reach: ferrocene and [Ru(NH₃)₆]²⁺ have none unpaired, [Fe(CN)₆]³⁻ one. Others
    leave all five of a first-row metal: [Fe(H₂O)₆]³⁺ has five. A square of ligands empties one orbital more, and so does an
    oxo ligand.
    """
    sites = shapes.sites_of(atom)
    if sites is None:
        return 0, True
    d = shapes.d_electrons(atom, sites)
    if d is None:
        return _f_shell(atom, sites), False
    d = round(d)
    if not 0 < d < 10:
        return 0, False
    open_shells = 3 < d < 9 and atom.GetAtomicNum() < 30
    mol, z = atom.GetOwningMol(), atom.GetAtomicNum()
    donors = [mol.GetAtomWithIdx(site[0]) for site in sites]
    rings = [site for site in sites if shapes.is_ring(site)]
    if any(a.GetAtomicNum() == 7 and any(b.GetAtomicNum() == 8 and b.GetDegree() == 1 for b in a.GetNeighbors()) and a.GetDegree() == 2 for a in donors):
        return d % 2, open_shells  # a nitrosyl, whose own electron is shared with the metal
    first_row = z < 30
    n = len(sites)
    if n == 4 and all(a.GetAtomicNum() == 8 and a.GetDegree() == 1 for a in donors):
        return HIGH[d], open_shells  # a tetrahedron leaves two orbitals alike (FeO₄²⁻)
    double = {a.GetAtomicNum() for a in donors if shapes.multiple_bond(atom, a)}
    if double & {7, 8, 16, 34}:
        return {1: 1, 2: 0, 3: 3 if first_row else 1}.get(d, LOW[d]), open_shells
    if double:
        return d % 2, open_shells  # a carbene ligand
    circle = shapes.Chelation.of(atom, sites).circle()
    if n == 4 and d == 8 and (not first_row or shapes.is_square(atom, sites)) and (z in (28, 29) or not first_row or circle == 4):
        return 0, open_shells
    strong = [a for a, site in zip(donors, sites, strict=True) if a.GetAtomicNum() in STRONG or len(site) > 1 or _is_nitro(a)]
    if first_row:
        oxidation = atom.GetFormalCharge() + shapes.electrons_used(atom, sites)
        fluoride = all(a.GetAtomicNum() == 9 for a in donors)
        low = (
            (bool(rings) and not (z == 25 and len(rings) == len(sites) == 2))  # manganocene stays apart
            or (n > 4 and 2 * len(strong) >= n)
            or (n <= 4 and all(a.GetAtomicNum() == 6 and _is_acceptor(a, atom) for a in donors))
            or (z == 27 and oxidation == 3 and not fluoride and n > 4) or (z in (28, 29) and oxidation >= 3 and not (z == 29 and fluoride))
            or (z in (24, 26) and n == 6 and all(map(_unsaturated_nitrogen, donors)))
        )
        if circle == 4 and not low:
            if n == 4:
                return {6: 2, 7: 1}.get(d, HIGH[d]), open_shells
            axial = [a for a in donors if not a.IsInRing() or not _in_circle(atom, a)]
            low = d == 7 or bool(strong) or (n == 6 and d in (5, 6) and all(a.GetAtomicNum() not in {8} | HALOGENS for a in axial))
        if not low:
            return HIGH[d], open_shells
    total = d + _donated(sites, atom)
    if total in (17, 18):
        return round(total) % 2, open_shells and not strong and z != 27
    return 0 if d == 8 and not first_row else LOW[d], open_shells


def _is_nitro(atom: Chem.Atom) -> bool:
    return bool(atom.GetAtomicNum() == 7 and sum(a.GetAtomicNum() == 8 for a in atom.GetNeighbors()) == 2)


def _is_acceptor(carbon: Chem.Atom, metal: Chem.Atom) -> bool:
    """The carbon of a carbonyl, cyanide or isocyanide ligand."""
    return shapes.gives_a_pair(metal, carbon) or any(b.GetBondType() == Chem.BondType.TRIPLE for b in carbon.GetBonds())


def _in_circle(metal: Chem.Atom, donor: Chem.Atom) -> bool:
    """Whether a donor belongs to small rings with the metal, two of them for a porphyrin's nitrogen."""
    rings = donor.GetOwningMol().GetRingInfo().AtomRings()
    return any({metal.GetIdx(), donor.GetIdx()} <= set(ring) and len(ring) <= shapes.CHELATE for ring in rings)


def written(mol: Chem.Mol) -> Chem.Mol:
    """The molecule with alternating single and double bonds, by which electrons can be counted; aromatic atoms stay marked."""
    out = Chem.Mol(mol)
    Chem.Kekulize(out, clearAromaticFlags=False)
    return out


def by_atom(mol: Chem.Mol) -> list[int]:
    """The unpaired electrons of each atom by itself."""
    mol = written(mol)
    return [at_atom(a) if a.GetAtomicNum() in MAIN_GROUP else _metal(a)[0] if a.GetDegree() else _alone(a) for a in mol.GetAtoms()]


def _pair_up(mol: Chem.Mol, count: list[int]) -> None:
    """Pair electrons of two atoms that a shift of double bonds joins: neighbours, and the ends of a chain of alternating
    bonds (p-quinodimethane drawn as a benzene ring with two CH₂ groups has none unpaired, its meta isomer two)."""
    for start in range(len(count)):
        while count[start]:
            seen, queue, end = {start}, deque([start]), None
            while queue and end is None:
                here = mol.GetAtomWithIdx(queue.popleft())
                for bond in here.GetBonds():
                    beside = bond.GetOtherAtom(here)
                    if beside.GetIdx() in seen or bond.GetBondType() not in (Chem.BondType.SINGLE, Chem.BondType.AROMATIC, Chem.BondType.TRIPLE, Chem.BondType.DOUBLE):
                        continue
                    if count[beside.GetIdx()] and beside.GetIdx() != start:
                        end = beside.GetIdx()
                        break
                    if bond.GetBondType() != Chem.BondType.SINGLE:
                        continue
                    for double in beside.GetBonds():
                        after = double.GetOtherAtomIdx(beside.GetIdx())
                        if double.GetBondType() == Chem.BondType.DOUBLE and after not in seen:
                            seen |= {beside.GetIdx(), after}
                            queue.append(after)
            if end is None:
                break
            count[start] -= 1
            count[end] -= 1


def _small(mol: Chem.Mol, piece: Sequence[int]) -> bool:
    """Whether some atoms are a molecule of two with the valence electrons of B₂ (6) or O₂ (12), or a chain of three with those of
    CCO (14): two electrons are left for two orbitals of the same energy."""
    atoms = [mol.GetAtomWithIdx(i) for i in piece]
    if any(a.GetTotalNumHs() or not 3 <= MAIN_GROUP.get(a.GetAtomicNum(), 0) <= 7 for a in atoms):
        return False
    return (len(atoms), sum(MAIN_GROUP[a.GetAtomicNum()] - a.GetFormalCharge() for a in atoms)) in ((2, 6), (2, 12), (3, 14))


def unpaired(mol: Chem.Mol, *, f_shell: bool = True) -> int:
    """The number of unpaired electrons; without ``f_shell``, those of f orbitals are left out, as a method does that keeps
    them in the atom's core (GFN2-xTB, PM7's sparkles)."""
    count = by_atom(mol)
    f_electrons = [i for i, a in enumerate(mol.GetAtoms()) if a.GetAtomicNum() not in MAIN_GROUP and shapes.d_electrons(a, []) is None]
    f = sum(count[i] for i in f_electrons)
    for i in f_electrons:
        count[i] = 0
    _pair_up(written(mol), count)
    for piece in Chem.GetMolFrags(mol):
        if len(piece) in (2, 3) and _small(mol, piece):
            for i in piece:
                count[i] = 0
            count[piece[0]] = 2
    rest = sum(count)
    electrons = sum(a.GetAtomicNum() + a.GetTotalNumHs() for a in mol.GetAtoms()) - Chem.GetFormalCharge(mol)
    if (rest + f - electrons) % 2:  # a cluster's, or one with a one-electron bond
        rest += -1 if rest else 1
    return rest + f if f_shell else rest


def uncertain(mol: Chem.Mol) -> bool:
    """Whether a first-row metal's ligands could as well leave it another number of unpaired electrons."""
    return any(_metal(a)[1] for a in written(mol).GetAtoms() if a.GetAtomicNum() not in MAIN_GROUP and a.GetDegree())
