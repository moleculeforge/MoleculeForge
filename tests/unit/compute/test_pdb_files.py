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
TWO_LETTER = {"ZN", "FE", "MG", "MN", "CU", "NA", "CL", "SE", "CO", "RH", "PT", "MO", "BE", "AL", "OS"}


def line(n: int, atom: Line, kind: str = "ATOM") -> str:
    name, residue, chain, seq, (x, y, z), occupancy, alt = atom
    element = name[:2] if name.rstrip("0123456789") in TWO_LETTER else name[0]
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


@pytest.mark.parametrize(("numbers", "bonds"), [
    (("99998", "99999", "A0000"), 2), (("1869e", "1869f", "186a0"), 2), (("*****", "*****", "*****"), 1), (("99999", "*****", "*****"), 1),
], ids=["hybrid-36", "hexadecimal", "stars", "stars after 99,999"])
def test_atoms_past_number_99999(numbers: tuple[str, str, str], bonds: int) -> None:
    """Five columns hold no larger number, and programs write something else there, which RDKit does not read. The C–O bond is too
    long to be one by its length: it is there if the file's list of bonds was understood."""
    atoms = [("C1", 0.0, 0.0), ("C2", 1.53, 0.0), ("O1", 2.0, 1.95)]
    text = "".join(f"HETATM{number} {name:<4s} LIG A   1    {x:8.3f}{y:8.3f}{0.0:8.3f}  1.00  0.00           {name[0]}\n"
                   for number, (name, x, y) in zip(numbers, atoms, strict=True))
    first, second, third = numbers
    molecule = read(f"{text}CONECT{first}{second}\nCONECT{second}{first}{third}\nEND\n")
    assert ([a.el for a in molecule.atoms], len(molecule.bonds)) == (["C", "C", "O"], bonds)


def test_a_damaged_list_of_bonds_leaves_the_others() -> None:
    """One line with something else than numbers was enough for an internal error."""
    ring = named("O=C(O)c1ccccc1", ["O", "C", "OXT", "C1", "C2", "C3", "C4", "C5", "C6"], "BEZ", seq=1)
    lines = [f"CONECT{a:>5}{b:>5}" for a, b in [(2, 1), (2, 3), (2, 4), (4, 5), (5, 6), (6, 7), (7, 8), (8, 9), (9, 4)]]
    whole = read(pdb_text(ring, extra="\n".join(lines)))
    for damage in ("CONECT x 2    3", "CONECT", "CONECT    2  1.5", "CONECT   77    3", "CONECTORS OF THE TWO"):
        damaged = read(pdb_text(ring, extra="\n".join([*lines, damage])))
        assert damaged.bonds == whole.bonds, damage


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


#: Small molecules of PDB files by residue, atom by atom along a line (Å): alone, and with an iron(II) ion beside the first atom.
SMALL: list[tuple[str, list[tuple[str, float]], float, str, str]] = [
    ("CMO", [("C", 0.0), ("O", 1.13)], 1.80, "[C-]#[O+]", "[Fe+2]=C=O"),
    ("NO", [("N", 0.0), ("O", 1.15)], 1.80, "[N]=O", "[Fe+2]N=O"),
    ("OXY", [("O", 0.0), ("O", 1.40)], 1.95, "O=O", "[Fe+][O+]=O"),  # longer than it can be, as in many entries
    ("CYN", [("C", 0.0), ("N", 1.15)], 1.90, "[C-]#N", "[Fe+]C#N"),
    ("AZI", [("N", 0.0), ("N", 1.18), ("N", 2.36)], 1.95, "[N-]=[N+]=[N-]", "[Fe+]N=[N+]=[N-]"),
    ("SCN", [("S", 0.0), ("C", 1.65), ("N", 2.82)], 2.30, "[S-]C#N", "[Fe+]SC#N"),
    ("PEO", [("O", 0.0), ("O", 1.46)], 1.95, "OO", "[Fe+]OO"),
    ("LIG", [("N", 0.0), ("N", 1.45)], 2.00, "NN", "[Fe+][NH2+]N"),  # by its length alone, where N₂ has 1.10
    ("LIG", [("N", 0.0), ("O", 1.45)], 2.00, "NO", "[Fe+][NH2+]O"),
    ("LIG", [("N", 0.0), ("N", 1.10)], 1.80, "N#N", "[Fe+][N+]#N"),
    ("LIG", [("N", 0.0), ("C", 1.20), ("O", 2.40)], 1.95, "[N-]=C=O", "[Fe+]N=C=O"),
]


def in_a_line(residue: str, atoms: list[tuple[str, float]], iron: float | None) -> str:
    """The SMILES of such a molecule from a file without CONECT records, the iron ion ``iron`` Å from its first atom."""
    lines: list[Line] = [(f"{el}{k}", residue, "A", 1, (0.0, 0.0, z), 1.0, " ") for k, (el, z) in enumerate(atoms, 1)]
    if iron is not None:
        lines.append(("FE", "FE2", "A", 2, (0.0, 0.0, -iron), 1.0, " "))
    return read(pdb_text(lines, kinds=dict.fromkeys(range(len(lines)), "HETATM"))).meta.smiles


@pytest.mark.parametrize(("residue", "atoms", "distance", "alone", "bound"), SMALL, ids=lambda v: v if isinstance(v, str) else "")
def test_small_molecules_alone_and_on_a_metal(residue: str, atoms: list[tuple[str, float]], distance: float, alone: str, bound: str) -> None:
    """The carbon monoxide of myoglobin (1MBC) lay beside the haem's iron as C#[O+], its carbon atom with a hydrogen: the file does
    not say that it is bound."""
    def same(smiles: str) -> str:
        return convert.parse("smiles", smiles)[0].meta.smiles

    assert in_a_line(residue, atoms, None) == same(alone)
    assert in_a_line(residue, atoms, distance) == same(bound)
    assert in_a_line(residue, atoms, 3.2) == same(f"{alone}.[Fe+2]")


@pytest.mark.parametrize(("residue", "metal", "element", "length", "others", "expected"), [
    ("NCO", "CO", "N", 1.96, [], "[NH3+][Co-3]([NH3+])([NH3+])([NH3+])([NH3+])[NH3+]"),
    ("RHD", "RH", "N", 2.07, [], "[NH3+][Rh-3]([NH3+])([NH3+])([NH3+])([NH3+])[NH3+]"),
    ("OHX", "OS", "N", 1.80, [], "[NH3+][Os-3]([NH3+])([NH3+])([NH3+])([NH3+])[NH3+]"),  # as near as a nitride, but six of them
    ("LIG", "CO", "O", 2.09, [], "[OH2+][Co-4]([OH2+])([OH2+])([OH2+])([OH2+])[OH2+]"),
    ("CPT", "PT", "N", 2.05, ["CL1", "CL2"], "[NH3+][Pt-2]([NH3+])(Cl)Cl"),
    ("LIG", "MO", "O", 1.77, [], None),
], ids=["hexaamminecobalt(III)", "hexaamminerhodium(III)", "hexaammineosmium(III)", "hexaaquacobalt(II)", "cisplatin", "molybdate"])
def test_an_atom_alone_on_a_metal_is_ammonia_or_water(residue: str, metal: str, element: str, length: float, others: list[str], expected: str | None) -> None:
    """Such files have no hydrogens: cisplatin came with two nitrogen atoms bound by three bonds each. An oxide is nearer."""
    ways = [(1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)]
    names = [f"{element}1", f"{element}2", *others] if others else [f"{element}{k}" for k in range(1, 7)]
    if others:
        ways = [(1, 0, 0), (0, 1, 0), (-1, 0, 0), (0, -1, 0)]
    if expected is None:
        ways, names = [(0.577 * a, 0.577 * b, 0.577 * a * b) for a in (1, -1) for b in (1, -1)], names[:4]
    lengths = [2.33 if name.startswith("CL") else length for name in names]
    lines: list[Line] = [(metal, residue, "A", 1, (0.0, 0.0, 0.0), 1.0, " ")]
    lines += [(name, residue, "A", 1, (r * x, r * y, r * z), 1.0, " ") for name, r, (x, y, z) in zip(names, lengths, ways, strict=True)]
    found = rdkit_of(pdb_text(lines, kinds=dict.fromkeys(range(len(lines)), "HETATM")))
    if expected is None:
        assert sorted(str(b.GetBondType()) for b in found.GetBonds()) == ["DOUBLE", "DOUBLE", "SINGLE", "SINGLE"]
        assert Chem.GetFormalCharge(found) == -2
        return
    wanted = convert.to_rdkit(convert.parse("smiles", expected)[0])
    assert Chem.MolToSmiles(Chem.RemoveHs(found), isomericSmiles=False) == Chem.MolToSmiles(Chem.RemoveHs(wanted), isomericSmiles=False)


@pytest.mark.parametrize(("residue", "centre", "end", "length", "ends", "expected"), [
    ("BEF", "BE", "F", 1.55, 3, "[F][Be-]([F])[F]"),
    ("MGF", "MG", "F", 1.82, 3, "[F][Mg-]([F])[F]"),
    ("AF3", "AL", "F", 1.65, 3, "[F][Al]([F])[F]"),
    ("BF4", "BE", "F", 1.55, 4, "[F][Be-2]([F])([F])[F]"),
    ("ALF", "AL", "F", 1.80, 4, "[F][Al-]([F])([F])[F]"),
    ("BO3", "B", "O", 1.37, 3, "OB(O)O"),
    ("BO4", "B", "O", 1.48, 4, "O[B-](O)(O)O"),
    ("PO4", "P", "O", 1.54, 4, "O=P([O-])([O-])[O-]"),
    ("SO4", "S", "O", 1.49, 4, "O=S(=O)([O-])[O-]"),
])
def test_what_enzymes_hold_in_place_of_a_phosphate(residue: str, centre: str, end: str, length: float, ends: int, expected: str) -> None:
    """Audit loop 57: the beryllium fluoride of myosin's and many ATPases' structures was refused, with the whole file: beryllium had
    three bonds and no charge, more than RDKit allows. Magnesium's three had no charge, and boric acid three."""
    ways = ([(1, 0, 0), (-0.5, 0.866, 0), (-0.5, -0.866, 0)] if ends == 3
            else [(0.577 * a, 0.577 * b, 0.577 * a * b) for a in (1, -1) for b in (1, -1)])
    lines: list[Line] = [(centre, residue, "A", 1, (0.0, 0.0, 0.0), 1.0, " ")]
    lines += [(f"{end}{k}", residue, "A", 1, (length * x, length * y, length * z), 1.0, " ") for k, (x, y, z) in enumerate(ways, 1)]
    found = read(pdb_text(lines, kinds=dict.fromkeys(range(len(lines)), "HETATM")))
    assert found.meta.smiles == convert.parse("smiles", expected)[0].meta.smiles


def test_a_metal_behind_an_oxygen_is_not_bound_to_the_atom_that_holds_it() -> None:
    """Audit loop 57: tungstates with a phosphorus or a tellurium in the middle were refused for its fifth or seventh bond."""
    ways = [(0.577 * a, 0.577 * b, 0.577 * a * b) for a in (1, -1) for b in (1, -1)]
    x, y, z = ways[0]
    beside = (0.707, -0.707, 0.0)  # at right angles to the first oxygen: tungsten is 3.1 Å from phosphorus and 2.2 Å from that
    tungsten = tuple(2.32 * a + 2.06 * b for a, b in zip((x, y, z), beside, strict=True))
    lines: list[Line] = [("P1", "LIG", "A", 1, (0.0, 0.0, 0.0), 1.0, " ")]
    lines += [(f"O{k}", "LIG", "A", 1, (1.54 * a, 1.54 * b, 1.54 * c), 1.0, " ") for k, (a, b, c) in enumerate(ways, 1)]
    lines.append(("W1", "LIG", "A", 1, (tungsten[0], tungsten[1], tungsten[2]), 1.0, " "))
    found = rdkit_of(pdb_text(lines, kinds=dict.fromkeys(range(len(lines)), "HETATM")))
    phosphorus = next(a for a in found.GetAtoms() if a.GetSymbol() == "P")
    assert sorted(n.GetSymbol() for n in phosphorus.GetNeighbors()) == ["O"] * 4
    assert next(a for a in found.GetAtoms() if a.GetSymbol() == "W").GetDegree() == 1


def test_the_far_oxygen_on_a_haems_iron_is_not_bound_to_it() -> None:
    """Oxygen stands on iron with one of its atoms. The records of some files list a bond to both, which made a ring of three."""
    lines: list[Line] = [("FE", "FE2", "A", 2, (0.0, 0.0, 0.0), 1.0, " "), ("O1", "OXY", "A", 1, (0.0, 0.0, 1.85), 1.0, " "),
                         ("O2", "OXY", "A", 1, (1.05, 0.0, 2.55), 1.0, " ")]
    records = "CONECT    1    2    3\nCONECT    2    1    3\nCONECT    3    1    2"
    assert read(pdb_text(lines, records, dict.fromkeys(range(3), "HETATM"))).meta.smiles == read(pdb_text(lines, "", dict.fromkeys(range(3), "HETATM"))).meta.smiles
    assert sorted(rdkit_of(pdb_text(lines, records, dict.fromkeys(range(3), "HETATM"))).GetAtomWithIdx(k).GetDegree() for k in range(3)) == [1, 1, 2]


def test_oxalate_has_its_double_bonds_to_oxygen() -> None:
    """It came as ethenetetrol, C=C between its carbon atoms: they lie in one plane with their oxygens."""
    atoms = named("O=C([O-])C(=O)[O-]", ["O1", "C1", "O2", "C2", "O3", "O4"], "OXL")
    found = rdkit_of(pdb_text(atoms, kinds=dict.fromkeys(range(6), "HETATM")))
    assert Chem.MolToSmiles(Chem.RemoveHs(found)) == "O=C(O)C(=O)O"
