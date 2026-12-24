"""What RDKit takes seconds over for a structure of many thousand atoms, such as an entry of the Protein Data Bank: the same
results in a time that grows with the number of atoms, not with its square."""

from __future__ import annotations

import json

from rdkit import Chem

#: InChI names no molecule with more atoms than this, those hydrogens among them that are atoms, and takes seconds to say so.
INCHI_LIMIT = 1024
#: From here on a SMILES is put together piece by piece.
MANY = 1000


def bonds(mol: Chem.Mol) -> list[Chem.Bond]:
    """The bonds of a molecule in their order. RDKit's own iterator counts its way to each of them from the first one on."""
    if mol.GetNumBonds() < MANY:
        return list(mol.GetBonds())
    found = (bond for atom in mol.GetAtoms() for bond in atom.GetBonds() if bond.GetBeginAtomIdx() == atom.GetIdx())
    return sorted(found, key=Chem.Bond.GetIdx)


def inchi(mol: Chem.Mol, options: str = "") -> str:
    """The standard InChI, or no text for a structure with too many atoms. Those of the hydrogens say nothing it does not know."""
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
