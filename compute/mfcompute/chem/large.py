"""What RDKit takes seconds over for a structure of many thousand atoms, such as an entry of the Protein Data Bank: the same
results in a time that grows with the number of atoms, not with its square."""

from __future__ import annotations

import json
from collections.abc import Iterator

from rdkit import Chem

from ..rpc import CHEMISTRY_ERROR, RpcError

#: InChI names no molecule with more atoms than this, those hydrogens among them that are atoms, and takes seconds to say so.
INCHI_LIMIT = 1024
#: From here on a SMILES is put together piece by piece.
MANY = 1000
#: The most rings and atoms of a network of rings, in which each shares atoms with others: a sheet of graphene of 5,000 atoms, a
#: diamond of 2,900. To open such a one takes 35 s and 2.7 GB, nearly all for RDKit's search for the smallest rings; of one twice
#: as large that takes four times as much, and of a sheet of 20,000 atoms more memory than most computers have. The fewer number is
#: for networks with over eight bonds for each atom, more than solid metals have: a hundred atoms bonded to forty others each took
#: all there was.
MOST_RINGS, MOST_DENSE_RINGS, LARGEST_NETWORK = 2_500, 500, 10_000


def bonds(mol: Chem.Mol) -> list[Chem.Bond]:
    """The bonds of a molecule in their order. RDKit's own iterator counts its way to each of them from the first one on."""
    if mol.GetNumBonds() < MANY:
        return list(mol.GetBonds())
    found = (bond for atom in mol.GetAtoms() for bond in atom.GetBonds() if bond.GetBeginAtomIdx() == atom.GetIdx())
    return sorted(found, key=Chem.Bond.GetIdx)


def _networks(near: list[list[int]]) -> Iterator[tuple[int, int]]:
    """How many atoms and bonds each network of rings has: what stays together where every bond that is in no ring is cut. Of each
    atom ``near`` has the neighbours."""
    seen, back = [-1] * len(near), [0] * len(near)  # when each atom is come to, and the first of those that it leads back to
    network = [-1] * len(near)
    count = 0
    for start in range(len(near)):
        if seen[start] >= 0:
            continue
        way, open_ = [(start, -1, iter(near[start]))], [start]
        seen[start] = back[start] = count
        count += 1
        while way:
            atom, before, ahead = way[-1]
            for other in ahead:
                if seen[other] < 0:
                    seen[other] = back[other] = count
                    count += 1
                    way.append((other, atom, iter(near[other])))
                    open_.append(other)
                    break
                if other != before:
                    back[atom] = min(back[atom], seen[other])
            else:
                way.pop()
                if before >= 0:
                    back[before] = min(back[before], back[atom])
                if back[atom] == seen[atom]:  # nothing leads back past it
                    atoms = [open_.pop()]
                    while atoms[-1] != atom:
                        atoms.append(open_.pop())
                    for i in atoms:
                        network[i] = atom
                    yield len(atoms), sum(network[k] == atom for i in atoms for k in near[i]) // 2


def refuse_networks(mol: Chem.Mol) -> None:
    """Refuse a structure whose rings RDKit would run out of memory over (see ``MOST_RINGS``), before it looks for them."""
    if mol.GetNumBonds() > MOST_DENSE_RINGS:
        refuse_rings([[n.GetIdx() for n in atom.GetNeighbors()] for atom in mol.GetAtoms()])


def refuse_rings(near: list[list[int]]) -> None:
    for atoms, bonds_ in _networks(near):
        rings, limit = bonds_ - atoms + 1, MOST_DENSE_RINGS if bonds_ > 8 * atoms else MOST_RINGS
        if rings > limit or atoms > LARGEST_NETWORK:
            raise RpcError(CHEMISTRY_ERROR, f"{atoms:,} atoms form one network of {rings:,} rings; the most is {LARGEST_NETWORK:,} atoms and {limit:,} rings",
                           {"code": "TOO_MANY_RINGS", "atomCount": atoms, "rings": rings, "atomLimit": LARGEST_NETWORK, "limit": limit})


def inchi(mol: Chem.Mol, options: str = "") -> str:
    """The standard InChI, or no text for a structure with too many atoms. Those of the hydrogens say nothing it does not know."""
    if mol.GetNumHeavyAtoms() > INCHI_LIMIT:
        return ""
    named = mol if mol.GetNumAtoms() <= INCHI_LIMIT else Chem.RemoveHs(mol)
    if named.GetNumAtoms() > INCHI_LIMIT:
        return ""
    return str(Chem.MolToInchi(named, options=options) or "")  # type: ignore[no-untyped-call]


def pieces(mol: Chem.Mol) -> list[tuple[Chem.RWMol, tuple[int, ...]]]:
    """The separate molecules of a structure, without coordinates, each with the numbers its atoms have there. RDKit copies all
    the atoms for each of them, which takes 10 s for a protein of six chains in its crystal water, and goes through all the rings,
    which takes minutes for a thousand molecules of decalin."""
    numbers = Chem.GetMolFrags(mol)
    out = [Chem.RWMol() for _ in numbers]
    place: dict[int, tuple[int, int]] = {}  # of each atom: its piece, and its number there
    for number, atoms in enumerate(numbers):
        for i in atoms:
            place[i] = number, out[number].AddAtom(mol.GetAtomWithIdx(i))
    labelled: list[tuple[Chem.Bond, Chem.Bond]] = []
    for bond in bonds(mol):  # in their order, which the labels of the atoms' stereochemistry refer to
        (number, begin), (_, end) = place[bond.GetBeginAtomIdx()], place[bond.GetEndAtomIdx()]
        out[number].AddBond(begin, end, bond.GetBondType())
        copied = out[number].GetBondBetweenAtoms(begin, end)
        copied.SetIsAromatic(bond.GetIsAromatic())
        copied.SetBondDir(bond.GetBondDir())  # beside a double bond it says on which side a group lies
        if len(bond.GetStereoAtoms()) == 2:
            labelled.append((bond, copied))
    for bond, copied in labelled:
        copied.SetStereoAtoms(*(place[i][1] for i in bond.GetStereoAtoms()))
        copied.SetStereo(bond.GetStereo())
    for piece in out:
        piece.UpdatePropertyCache(strict=False)
        piece.SetIntProp("_StereochemDone", 1)  # else RDKit looks for the labels in the drawing, and there is none
    return list(zip(out, numbers, strict=True))


def written_order(mol: Chem.Mol) -> list[int]:
    """The atoms of a molecule in the order in which its SMILES, just written, has them."""
    order: list[int] = json.loads(mol.GetProp("_smilesAtomOutputOrder").replace(",]", "]"))
    return order


def smiles(mol: Chem.Mol) -> str:
    """RDKit's canonical SMILES; of a large structure put together from those of its pieces, which gives the same text."""
    if mol.GetNumAtoms() < MANY:
        return str(Chem.MolToSmiles(mol))
    return ".".join(sorted(Chem.MolToSmiles(piece) for piece, _ in pieces(mol)))
