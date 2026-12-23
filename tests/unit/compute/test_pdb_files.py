"""Structures from the Protein Data Bank (mfcompute.chem.pdb).

Audit loop 57: a PDB file holds positions, residue names and, for its ligands, a few CONECT records, and RDKit's reader kept
only those, so 1ERE opened as 11,376 atoms with 138 bonds — its hormone saturated, its ions carrying hydrogens. The reader
here bonds the standard residues from their atoms' names, everything else from CONECT records or distances, and works the
orders out from the geometry; it keeps one position per atom and the first model of several.

The files below are written here from structures built by RDKit, so that the test needs no entry from the data bank.
"""

from __future__ import annotations

import pytest
from rdkit import Chem

from mfcompute.chem import convert, pdb
from mfcompute.models import Molecule
from mfcompute.rpc import RpcError

#: Each atom of a line: its name, residue, chain, residue number, position, occupancy and alternative-position label.
Line = tuple[str, str, str, int, tuple[float, float, float], float, str]


#: Atom names that are an element of two letters, which a file writes from the first column of the name's four.
TWO_LETTER = {"ZN", "FE", "MG", "MN", "CU", "NA", "CL", "SE"}


def line(n: int, atom: Line, kind: str = "ATOM") -> str:
    name, residue, chain, seq, (x, y, z), occupancy, alt = atom
    element = name[:2] if name in TWO_LETTER else name[0]
    wide = f"{name:<4}" if len(name) == 4 or len(element) == 2 else f" {name:<3}"
    return (f"{kind:<6}{n:>5} {wide}{alt:1}{residue:>3} {chain:1}{seq:>4}    "
            f"{x:8.3f}{y:8.3f}{z:8.3f}{occupancy:6.2f}  0.00          {element.strip().upper():>2}")


def pdb_text(atoms: list[Line], extra: str = "", kinds: dict[int, str] | None = None) -> str:
    kinds = kinds or {}
    body = [line(i + 1, atom, kinds.get(i, "ATOM")) for i, atom in enumerate(atoms)]
    return "\n".join([*body, extra, "END", ""])


def named(smiles: str, names: list[str], residue: str, chain: str = "A", seq: int = 1, occupancy: float = 1.0,
          alt: str = " ", shift: tuple[float, float, float] = (0.0, 0.0, 0.0)) -> list[Line]:
    """A molecule built from its SMILES, with the atom names of a PDB residue; its hydrogens are left out, as in X-ray data."""
    molecule = convert.parse("smiles", smiles)[0]
    heavy = [a for a in molecule.atoms if a.el != "H"]
    assert len(heavy) == len(names), (smiles, len(heavy), names)
    return [(name, residue, chain, seq, (a.x + shift[0], a.y + shift[1], a.z + shift[2]), occupancy, alt)
            for name, a in zip(names, heavy, strict=True)]


#: Alanine and glycine, as a dipeptide: the SMILES is written in the order of the PDB's atom names.
ALA = ["N", "CA", "CB", "C", "O"]
GLY = ["N", "CA", "C", "O", "OXT"]
DIPEPTIDE = named("NC(C)C(=O)NCC(=O)O", [*ALA, *GLY], "ALA")
PEPTIDE: list[Line] = [(name, "ALA", "A", 1, *rest) if i < len(ALA) else (name, "GLY", "A", 2, *rest)  # type: ignore[misc]
                       for i, (name, _residue, _chain, _seq, *rest) in enumerate(DIPEPTIDE)]


def read(text: str) -> Molecule:
    return convert.parse("pdb", text)[0]


def rdkit_of(text: str) -> Chem.Mol:
    return convert.to_rdkit(read(text))


def orders(mol: Chem.Mol) -> dict[tuple[str, str], str]:
    """Each bond by the names of the atoms it joins (the file's order), with its order."""
    out = {}
    for bond in mol.GetBonds():
        a, b = (mol.GetAtomWithIdx(i) for i in (bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()))
        out[tuple(sorted((a.GetSymbol() + str(a.GetIdx()), b.GetSymbol() + str(b.GetIdx()))))] = str(bond.GetBondType())
    return out


def test_a_peptide_is_bonded_by_the_names_of_its_atoms() -> None:
    """Without hydrogens the distances alone would tie CA to O and leave the chain in pieces."""
    mol = rdkit_of(pdb_text(PEPTIDE))
    heavy = [a for a in mol.GetAtoms() if a.GetAtomicNum() > 1]
    assert len(heavy) == 10
    assert len(Chem.GetMolFrags(mol)) == 1
    doubles = [b for b in mol.GetBonds() if b.GetBondType() == Chem.BondType.DOUBLE]
    assert len(doubles) == 2  # both C=O, and the amide's C–N single
    assert all({b.GetBeginAtom().GetSymbol(), b.GetEndAtom().GetSymbol()} == {"C", "O"} for b in doubles)


def with_hydrogens(smiles: str, names: list[str], residue: str, leave_out: tuple[str, ...] = ()) -> list[Line]:
    """A residue with the hydrogens of its file, named after the atom each hangs on; ``leave_out``: heavy atoms to leave bare."""
    molecule = convert.parse("smiles", smiles)[0]
    heavy = {a.i: name for a, name in zip([a for a in molecule.atoms if a.el != "H"], names, strict=True)}
    hydrogens = {a.i for a in molecule.atoms if a.el == "H"}
    beside = {b.a: b.b for b in molecule.bonds if b.a in hydrogens} | {b.b: b.a for b in molecule.bonds if b.b in hydrogens}
    out, seen = [], dict.fromkeys(names, 0)
    for atom in molecule.atoms:
        if atom.el == "H":
            on = heavy[beside[atom.i]]
            if on in leave_out:
                continue
            seen[on] += 1
            name = f"H{on[1:]}{seen[on]}"
        else:
            name = heavy[atom.i]
        out.append((name, residue, "A", 1, (atom.x, atom.y, atom.z), 1.0, " "))
    return out


def test_the_hydrogens_a_residue_has_settle_its_charges() -> None:
    """Alanine with its three hydrogens on the nitrogen and none on the OXT is the zwitterion it is in water."""
    atoms = with_hydrogens("[NH3+]C(C)C(=O)[O-]", [*ALA, "OXT"], "ALA")
    mol = rdkit_of(pdb_text(atoms))
    assert Chem.GetFormalCharge(mol) == 0
    assert sum(a.GetFormalCharge() == -1 and a.GetSymbol() == "O" for a in mol.GetAtoms()) == 1
    assert sum(a.GetFormalCharge() == 1 and a.GetSymbol() == "N" for a in mol.GetAtoms()) == 1


def test_an_acid_with_its_hydrogen_keeps_it() -> None:
    """The same residue, written with the hydrogen on its OXT, is the acid: the file's hydrogens are not second-guessed."""
    atoms = with_hydrogens("NC(C)C(=O)O", [*ALA, "OXT"], "ALA")
    mol = rdkit_of(pdb_text(atoms))
    assert Chem.GetFormalCharge(mol) == 0
    assert not any(a.GetFormalCharge() for a in mol.GetAtoms())


def test_a_file_without_hydrogens_leaves_an_acid_neutral() -> None:
    """X-ray data has no hydrogens and so cannot say: the structure comes as the acid, not as an invented anion."""
    mol = rdkit_of(pdb_text(PEPTIDE))
    assert Chem.GetFormalCharge(mol) == 0
    assert not any(a.GetFormalCharge() for a in mol.GetAtoms())


def test_one_position_for_each_atom() -> None:
    """Of two alternative positions the better-occupied one is kept; both would be two atoms on top of each other."""
    both = [*named("NC(C)C(=O)O", [*ALA, "OXT"], "ALA", occupancy=0.4, alt="B", shift=(0.4, 0.0, 0.0)),
            *named("NC(C)C(=O)O", [*ALA, "OXT"], "ALA", occupancy=0.6, alt="A")]
    assert pdb.count(pdb.one_place(pdb_text(both))) == 6
    molecule = read(pdb_text(both))
    assert len([a for a in molecule.atoms if a.el != "H"]) == 6


def test_the_first_model_of_several() -> None:
    """An NMR entry holds 10 or 20 models of the same molecule; opening them all would be ten molecules in one place."""
    one = named("NC(C)C(=O)O", [*ALA, "OXT"], "ALA")
    far = named("NC(C)C(=O)O", [*ALA, "OXT"], "ALA", shift=(8.0, 0.0, 0.0))
    text = "MODEL        1\n" + pdb_text(one).replace("\nEND\n", "\nENDMDL\n")
    text += "MODEL        2\n" + pdb_text(far).replace("\nEND\n", "\nENDMDL\n") + "END\n"
    molecule = read(text)
    assert len([a for a in molecule.atoms if a.el != "H"]) == 6
    assert max(a.x for a in molecule.atoms) < 8.0


def test_a_chain_of_one_atom_each_is_refused() -> None:
    """A Cα trace is a course of the chain, not a structure: its atoms are 3.8 Å apart and nothing can be built from them."""
    trace = [("CA", "ALA", "A", i + 1, (3.8 * i, 0.0, 0.0), 1.0, " ") for i in range(8)]
    with pytest.raises(RpcError) as caught:
        read(pdb_text(trace))
    assert caught.value.data["code"] == "PDB_TRACE"


def test_a_ligands_bonds_come_from_its_own_records() -> None:
    """A ligand is no standard residue: its CONECT records say what is bonded, and the lengths say with how many electrons."""
    ring = named("O=C(O)c1ccccc1", ["O", "C", "OXT", "C1", "C2", "C3", "C4", "C5", "C6"], "BEZ", seq=1)
    joins = [(2, 1), (2, 3), (2, 4), (4, 5), (5, 6), (6, 7), (7, 8), (8, 9), (9, 4)]
    conect = "\n".join(f"CONECT{a:>5}{b:>5}" for a, b in joins)
    mol = rdkit_of(pdb_text(ring, extra=conect, kinds=dict.fromkeys(range(9), "HETATM")))
    assert Chem.MolToSmiles(Chem.RemoveHs(mol)) in ("O=C(O)c1ccccc1", "O=C([O-])c1ccccc1")
    assert sum(b.GetIsAromatic() for b in mol.GetBonds()) == 6


def test_a_ligand_without_records_is_bonded_by_its_distances() -> None:
    ring = named("O=C(O)c1ccccc1", ["O", "C", "OXT", "C1", "C2", "C3", "C4", "C5", "C6"], "BEZ", seq=1)
    mol = rdkit_of(pdb_text(ring, kinds=dict.fromkeys(range(9), "HETATM")))
    assert sum(b.GetIsAromatic() for b in mol.GetBonds()) == 6


def test_an_ion_has_the_charge_it_always_has() -> None:
    """Zinc came in as a neutral atom with hydrogens on it."""
    atoms = [*PEPTIDE, ("ZN", "ZN", "A", 3, (0.0, 0.0, 6.0), 1.0, " ")]
    mol = rdkit_of(pdb_text(atoms, kinds={len(PEPTIDE): "HETATM"}))
    zinc = next(a for a in mol.GetAtoms() if a.GetSymbol() == "Zn")
    assert zinc.GetFormalCharge() + sum(n.GetFormalCharge() for n in zinc.GetNeighbors()) == 2
    assert zinc.GetTotalNumHs() == 0


def test_water_comes_as_its_own_molecules() -> None:
    waters = [("O", "HOH", "A", 10 + i, (0.0, 3.5 * i, 9.0), 1.0, " ") for i in range(3)]
    molecule = read(pdb_text([*PEPTIDE, *waters], kinds={len(PEPTIDE) + i: "HETATM" for i in range(3)}))
    mol = convert.to_rdkit(molecule)
    assert len(Chem.GetMolFrags(mol)) == 4
    assert sum(a.GetSymbol() == "O" and a.GetTotalNumHs() == 2 for a in mol.GetAtoms()) == 3


def test_the_atoms_are_counted_before_the_file_is_read() -> None:
    """A file of a million atoms must be refused by its line count, not after RDKit has built it."""
    text = pdb_text(PEPTIDE)
    assert pdb.count(text) == len(PEPTIDE)
    assert pdb.count(text.replace("ATOM  ", "HETATM")) == len(PEPTIDE)
    assert pdb.count("REMARK  ATOM is not an atom here\nEND\n") == 0
