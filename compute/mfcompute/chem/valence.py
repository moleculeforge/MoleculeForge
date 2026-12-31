"""How many bonds an atom may have: RDKit's rules, and the atoms with more than those allow.

RDKit takes a charged atom for the element with as many electrons, and lets that have the numbers of bonds its table lists: one for
chlorine and bromine, up to six for xenon, none for krypton and radon. So it refuses chlorine trifluoride, iodine heptafluoride and the
tribromide ion, whose middle atom would be krypton, and with them the octahedra of the lead and bismuth halides, for Pb⁴⁻ and Bi³⁻
would be radon. These atoms have room for their bonds all the same: a heavier atom of groups 13 to 18 can use its lone pairs for
them one after the other, two electrons at a time, so that what its bonds and its charge leave of its outer electrons is a whole
number of pairs: two for ClF₃, three for Br₃⁻, one for PbI₆⁴⁻, none for IF₇. A radical has an electron more: SF₆⁻, KrF.
"""

from __future__ import annotations

from rdkit import Chem

TABLE = Chem.GetPeriodicTable()
#: The most bonds such an atom has, by the period of its element: SF₆ and AsF₆⁻; IF₈⁻ and TeF₈²⁻; the nitrates of lead and bismuth.
MOST = {**dict.fromkeys(range(15, 18), 6), **dict.fromkeys(range(31, 37), 6), **dict.fromkeys(range(49, 55), 8), **dict.fromkeys(range(81, 87), 10)}
#: The atoms that draw electrons or give a pair of them. These elements have more bonds only beside two of them at least, as in C₆H₅BrF₂,
#: Br₃⁻ or SF₅⁻, and chlorine and bromine without a negative charge only beside two of oxygen, fluorine and chlorine: any other is a mistake.
DRAWING = {7, 8, 9, 15, 16, 17, 34, 35, 53, 85}
SPARING = {16, 17, 34, 35, 36, 53, 54, 85, 86}
HARD = {8, 9, 17}


def has_room(atom: Chem.Atom, bonds: int | None = None) -> bool:
    """Whether an atom that has more bonds than RDKit's table allows can have them, or this number of ``bonds``."""
    z, bonds = atom.GetAtomicNum(), atom.GetValence(Chem.ValenceType.EXPLICIT) if bonds is None else bonds
    left, beside = TABLE.GetNOuterElecs(z) - atom.GetFormalCharge() - bonds, [n.GetAtomicNum() for n in atom.GetNeighbors()]
    if bonds > MOST.get(z, 0) or left < 0:
        return False
    if left % 2:  # a halogen with two bonds or four is a mistake too, for ClF₂ is hardly ever meant
        return DRAWING.issuperset(beside) and z not in (17, 35, 53, 85)
    if z in (17, 35) and atom.GetFormalCharge() >= 0:
        return sum(n in HARD for n in beside) > 1
    return z not in SPARING or sum(n in DRAWING for n in beside) > 1


def most(atom: Chem.Atom) -> int | None:
    """The most bonds an atom that has too many could have; None where no table says."""
    z, charge = atom.GetAtomicNum(), atom.GetFormalCharge()
    like = z - charge if TABLE.GetNOuterElecs(z) >= 3 or charge < 0 else z
    listed = list(TABLE.GetValenceList(max(1, min(118, like))))
    if not listed or -1 in listed:
        return None
    return next((n for n in range(atom.GetValence(Chem.ValenceType.EXPLICIT) - 1, max(listed), -1) if has_room(atom, n)), max(listed))


def exceeded(mol: Chem.Mol) -> list[int]:
    """The atoms with more bonds than they can have. Their numbers of bonds are counted anew for it."""
    found = [p.GetAtomIdx() for p in Chem.DetectChemistryProblems(mol) if p.GetType() == "AtomValenceException"]
    if found:
        mol.UpdatePropertyCache(strict=False)
    return [i for i in found if not has_room(mol.GetAtomWithIdx(i))]


def perceive(mol: Chem.Mol, steps: int = Chem.SanitizeFlags.SANITIZE_ALL) -> None:
    """RDKit's check and perception of a molecule, or the ``steps`` of it that are asked for, in place."""
    try:
        Chem.SanitizeMol(mol, steps)
    except Chem.AtomValenceException:
        if exceeded(mol):
            raise
        Chem.SanitizeMol(mol, steps ^ Chem.SanitizeFlags.SANITIZE_PROPERTIES)


def skeleton(mol: Chem.Mol) -> Chem.Mol:
    """The molecule without the hydrogens that can be left out, not perceived anew. Those of an atom for which no table lists a valence,
    as of cobalt in HCo(CO)₄, are counted: nothing else would say afterwards that they were there."""
    counted = Chem.Mol(mol)
    for atom in counted.GetAtoms():
        if TABLE.GetDefaultValence(atom.GetAtomicNum()) < 0:
            atom.SetNoImplicit(True)
    return Chem.RemoveHs(counted, sanitize=False)
