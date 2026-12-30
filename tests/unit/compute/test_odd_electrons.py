"""Audit round 60: radicals and ions in XYZ files that do not state their charge.

The atoms of protonated acetone are also those of the radical with a hydrogen on acetone's oxygen, those of the pyrylium ion those
of a radical, and so on. Which one a file was opened as depended on what single atoms cost, and at times on their order: the
diazonium, acylium and pyridinium ions of a calculation came back as radicals, amino-substituted radicals as ions, dyes as either.
The lengths of the bonds and the rings now tell (mfcompute.chem.radicals), and where nothing does, whoever opens the file is told
what was assumed.
"""

from __future__ import annotations

import json
import random
from pathlib import Path

import pytest
from rdkit import Chem
from rdkit.Chem import AllChem

from mfcompute.chem import convert, spin
from mfcompute.handlers import chem_convert_format
from mfcompute.jobs import JobContext
from mfcompute.models import ConvertParams, Molecule

_CALCULATED = json.loads((Path(__file__).parents[2] / "fixtures" / "odd_electrons.json").read_text(encoding="utf-8"))
#: The atoms of radicals and ions, by the way each is to be drawn.
ROWS: dict[str, str] = dict(_CALCULATED["rows"])
#: The same by B3LYP, most of whose bonds are longer: acridinium's C–N measures 1.381 Å, 1.363 Å by GFN2-xTB.
B3LYP: dict[str, str] = dict(_CALCULATED["b3lyp"])

#: Ions of which positions alone say nothing: they are read as radicals.
SEEM_RADICALS = ["[O-]c1ccccc1", "C[O-]", "C[S-]", "[CH2-]c1ccccc1", "[CH2+]c1ccccc1", "C[C+](C)C", "C=C(C)[O-]", "[CH2-]S(C)=O", "F[C+](F)F"]
#: Radicals read as the ion of the same atoms, which is met far more often.
SEEM_IONS = {"CC(=O)[CH]C(C)=O": -1, "[O]c1ccc([N+](=O)[O-])cc1": -1, "C[CH][N+](=O)[O-]": -1, "[CH2][N+](=O)[O-]": -1, "[O]C(=O)[O-]": -2}
#: Without hydrogens and without a charge, a molecule that lacks nothing looks like another: the neutral one, or one that lacks them.
WITHOUT_HYDROGENS = [smiles for smiles, atoms in ROWS.items() if "H " not in atoms and Chem.GetFormalCharge(Chem.MolFromSmiles(smiles))]
TOLD = [smiles for smiles in ROWS if smiles not in {*SEEM_RADICALS, *SEEM_IONS, *WITHOUT_HYDROGENS}]

#: Its carbon atoms alone: hydrogens are added to them, and none of those comes off or goes on for a charge.
BENZENE = "; ".join(f"C {x} {y} 0" for x, y in ((1.39, 0), (0.695, 1.204), (-0.695, 1.204), (-1.39, 0), (-0.695, -1.204), (0.695, -1.204)))


def file(atoms: str, title: str = "", turn: int = 0) -> str:
    """The atoms as an XYZ file, in the order they have or in another."""
    rows = atoms.split("; ")
    return "\n".join([str(len(rows)), title, *(random.Random(turn).sample(rows, len(rows)) if turn else rows), ""])


def read(text: str) -> Molecule:
    [molecule] = convert.parse("xyz", text)
    return molecule


def state(molecule: Molecule) -> tuple[int, int]:
    """Its charge and its number of unpaired electrons."""
    return sum(atom.charge for atom in molecule.atoms), spin.unpaired(convert.to_rdkit(molecule))


def drawn(molecule: Molecule) -> str:
    """Where its charges, unpaired electrons and multiple bonds are."""
    mol = Chem.MolFromSmiles(molecule.meta.smiles)
    Chem.RemoveStereochemistry(mol)
    return Chem.CanonSmiles(Chem.MolToSmiles(mol))


def expected(smiles: str) -> tuple[int, int]:
    mol = Chem.MolFromSmiles(smiles)
    return Chem.GetFormalCharge(mol), spin.unpaired(mol)


@pytest.mark.parametrize("smiles", TOLD)
def test_a_radical_and_its_ion_are_told_apart_in_any_order_of_the_atoms(smiles: str) -> None:
    molecules = [read(file(ROWS[smiles], turn=turn)) for turn in range(4)]
    assert {(state(molecule), drawn(molecule)) for molecule in molecules} == {(expected(smiles), Chem.CanonSmiles(smiles))}


@pytest.mark.parametrize("smiles", SEEM_RADICALS)
def test_an_ion_that_nothing_tells_from_a_radical_is_read_as_the_radical(smiles: str) -> None:
    assert state(read(file(ROWS[smiles]))) == (0, 1)


@pytest.mark.parametrize("smiles", list(SEEM_IONS))
def test_some_radicals_are_read_as_the_ion_that_is_met_more_often(smiles: str) -> None:
    assert state(read(file(ROWS[smiles]))) == (SEEM_IONS[smiles], 0)


@pytest.mark.parametrize("smiles", list(ROWS))
def test_the_charge_a_file_states_is_always_met(smiles: str) -> None:
    charge, unpaired = expected(smiles)
    text = file(ROWS[smiles], f"charge={charge}", turn=1)
    molecule = read(text)
    assert (state(molecule), len(molecule.atoms)) == ((charge, unpaired), ROWS[smiles].count(";") + 1)
    assert drawn(molecule) == Chem.CanonSmiles(smiles)
    assert convert.assumed(text, molecule) is None


@pytest.mark.parametrize("smiles", B3LYP)
def test_the_limits_hold_for_geometries_of_another_method(smiles: str) -> None:
    charge, unpaired = expected(smiles)
    stated = read(file(B3LYP[smiles], f"charge={charge}"))
    assert (state(stated), drawn(stated)) == ((charge, unpaired), Chem.CanonSmiles(smiles))
    if smiles not in {*SEEM_RADICALS, *SEEM_IONS}:
        molecules = [read(file(B3LYP[smiles], turn=turn)) for turn in range(3)]
        assert {(state(molecule), drawn(molecule)) for molecule in molecules} == {((charge, unpaired), Chem.CanonSmiles(smiles))}


@pytest.mark.parametrize("smiles", [
    "Nc1ccc(S(N)(=O)=O)cc1[N+](=O)[O-]", "Nc1ccc(S(=O)(=O)c2ccc([N+](=O)[O-])cc2)cc1", "CN1c2ccccc2S(=O)(=O)c2cc([N+](=O)[O-])ccc21",
    "CN(C)c1ccc(S(=O)(=O)C=[N+]=[N-])cc1", "[C-]#[N+]CS(=O)(=O)c1ccc(C)cc1", "Nc1c([N+](=O)[O-])cc(P(C)(C)=O)cc1[N+](=O)[O-]",
    "Nc1ccc(S(=O)(=O)[O-])cc1", "Nc1ccc(S(=O)(=O)NCC(=O)[O-])cc1", "CS(=O)(=O)[CH-]S(C)(=O)=O",
])  # fmt: skip
def test_a_molecule_that_lacks_no_electron_loses_none(smiles: str) -> None:
    """The rule for a carbanion beside an SO₂ group made radical cations of neutral molecules with a nitro group, in some orders of their atoms."""
    mol = Chem.AddHs(Chem.MolFromSmiles(smiles))
    assert AllChem.EmbedMolecule(mol, randomSeed=4) == 0
    AllChem.UFFOptimizeMolecule(mol)
    rows = "; ".join(f"{atom.GetSymbol()} {x:.4f} {y:.4f} {z:.4f}" for atom, (x, y, z) in zip(mol.GetAtoms(), mol.GetConformer().GetPositions(), strict=True))
    molecules = [read(file(rows, turn=turn)) for turn in range(12)]
    assert {(state(molecule), drawn(molecule)) for molecule in molecules} == {(expected(smiles), Chem.CanonSmiles(smiles))}


def test_a_radical_beside_another_stays_one() -> None:
    """Nitrophenoxyl and a hydrogen atom, or a methyl radical: a bond between them has been broken. Alone it is read as the ion."""
    alone = ROWS["[O]c1ccc([N+](=O)[O-])cc1"]
    for other in ("H 0 0 9", "C 0 0 9; H 1.08 0 9; H -0.54 0.935 9; H -0.54 -0.935 9"):
        assert state(read(file(f"{alone}; {other}"))) == (0, 2)


def test_a_salt_is_read_as_its_ions() -> None:
    [found] = {read(file(f"{ROWS['C[n+]1ccccc1']}; Cl 0 0 5", turn=turn)).meta.smiles for turn in range(4)}
    assert Chem.CanonSmiles(found) == Chem.CanonSmiles("C[n+]1ccccc1.[Cl-]")


@pytest.mark.parametrize("smiles", ["CCCCn1cc[n+](C)c1", "CN(C)C(N)=[NH2+]", "CCN(C=CC=[N+](C)C)CC", "CC(=O)[N-]C(=O)C(C)(C)C", "C[C](C)c1ccccc1"])
def test_one_ion_is_drawn_in_one_way_whatever_its_conformer(smiles: str) -> None:
    """Which nitrogen of an imidazolium ion has the charge is a matter of drawing, not of a hundredth of an Å."""
    mol = Chem.AddHs(Chem.MolFromSmiles(smiles))
    found = set()
    for turn, conformer in enumerate(AllChem.EmbedMultipleConfs(mol, 6, randomSeed=5)):
        places = mol.GetConformer(conformer).GetPositions()
        rows = "; ".join(f"{atom.GetSymbol()} {x:.4f} {y:.4f} {z:.4f}" for atom, (x, y, z) in zip(mol.GetAtoms(), places, strict=True))
        found.add(drawn(read(file(rows, f"charge={Chem.GetFormalCharge(mol)}", turn))))
    assert found == {Chem.CanonSmiles(smiles)}


@pytest.mark.parametrize(("smiles", "charge", "stated"), [
    ("CC(=O)O", -1, "CC(=O)[O-]"), ("Oc1ccccc1", -1, "[O-]c1ccccc1"), ("CN(C)C", 1, "C[NH+](C)C"), ("c1ccncc1", 1, "c1cc[nH+]cc1"),
    ("c1c[nH]cn1", 1, "c1c[nH+]c[nH]1"), ("O=C1NC(=O)c2ccccc21", -1, "O=C1[N-]C(=O)c2ccccc21"), ("OC(=O)C(=O)O", -1, "O=C([O-])C(=O)O"),
    ("NCCc1ccc(O)c(O)c1", 1, "[NH3+]CCc1ccc(O)c(O)c1"), ("NC(CCCNC(N)=N)C(=O)O", 1, "NC(CCCNC(N)=[NH2+])C(=O)O"), ("NC(CCCNC(N)=N)C(=O)O", 2, "[NH3+]C(CCCNC(N)=[NH2+])C(=O)O"),
    ("CCCCN.F[B-](F)(F)F", 0, "CCCC[NH3+].F[B-](F)(F)F"), ("C[N+](C)(C)CC(=O)O", 0, "C[N+](C)(C)CC(=O)[O-]"), ("COP(=O)(O)OP(=O)(O)O", -2, "COP(=O)([O-])OP(=O)([O-])O"), ("OC(=O)CC(O)(CC(=O)O)C(=O)O", -3, "O=C([O-])CC(O)(CC(=O)[O-])C(=O)[O-]"),
    ("OP(=O)(O)CP(=O)(O)O", -2, "O=P([O-])(O)CP(=O)([O-])O"), ("C[N+](C)(C)CC(=O)O", 1, "C[N+](C)(C)CC(=O)O"), ("Nc1ccc(cc1)[N+](=O)[O-]", 1, "[NH3+]c1ccc([N+](=O)[O-])cc1"),
])  # fmt: skip
def test_a_file_that_leaves_the_hydrogens_out_can_state_a_charge_too(smiles: str, charge: int, stated: str) -> None:
    """The strongest acids lose a proton, or the strongest bases take one up. The charge used to be ignored."""
    rows = []
    for k, part in enumerate(Chem.GetMolFrags(Chem.AddHs(Chem.MolFromSmiles(smiles)), asMols=True)):
        assert AllChem.EmbedMolecule(part, randomSeed=7) == 0
        AllChem.UFFOptimizeMolecule(part)
        rows += [f"{a.GetSymbol()} {x + 9 * k:.4f} {y:.4f} {z:.4f}" for a, (x, y, z) in zip(part.GetAtoms(), part.GetConformer().GetPositions(), strict=True) if a.GetAtomicNum() > 1]
    text = file("; ".join(rows), f"charge={charge}", 1)
    molecule = read(text)
    assert (drawn(molecule), convert.assumed(text, molecule)) == (Chem.CanonSmiles(stated), None)


@pytest.mark.parametrize(("atoms", "title", "told"), [
    ("O 0 0 0; H 0.96 0 0; H -0.24 0.93 0", "water", None),
    (ROWS["[O]c1ccccc1"], "", {"charge": 0, "unpaired": 1}),
    (ROWS["[O-]c1ccccc1"], "phenolate charge=-1", None),
    ("O 0 0 0; O 1.21 0 0", "oxygen", {"charge": 0, "unpaired": 2}),
    ("O 0 0 0; O 1.21 0 0", "charge=0", None),
    (ROWS["C[NH3+]"], "", {"charge": 1, "unpaired": 0}),
    (ROWS["C[NH3+]"], "charge=1", None),
    (BENZENE, "charge=1", {"charge": 0, "unpaired": 0, "stated": 1}),
])  # fmt: skip
@pytest.mark.parametrize("ends", ["\n", "\r\n", "\r"])
def test_what_was_assumed_of_a_file_is_told(atoms: str, title: str, told: dict[str, int] | None, ends: str) -> None:
    for before in ("\ufeff", "\ufeff\n", "\n\n"):
        text = (before + file(atoms, title)).replace("\n", ends)
        assert convert.assumed(text, read(text)) == told


def test_only_what_an_xyz_file_leaves_open_is_told() -> None:
    """Not where whoever opens it says what charge it has, and not of a format that states the charge."""
    def opened(source: str, data: str, charge: int = 0) -> dict[str, object]:
        out = chem_convert_format(ConvertParams.model_validate({"source": source, "target": "molecule", "data": data, "charge": charge}), JobContext("j"))
        return {key: value for key, value in out.items() if key != "molecules"}

    atoms = file(ROWS["C[NH3+]"])
    assert opened("xyz", atoms) == {"assumed": {"charge": 1, "unpaired": 0}}
    assert opened("xyz", atoms, charge=1) == {}
    for source in ("mol", "sdf", "smiles"):
        assert opened(source, convert.write(source, [read(atoms)])) == {}


@pytest.mark.parametrize("smiles", ["C[N+](=O)[O-]", "O=[N+]([O-])c1ccccc1", "CC=[N+](C)[O-]", "[O-][n+]1ccccc1", "CN(C)O", "O=C1CCC(=O)N1O"])
def test_the_length_of_a_bond_does_not_make_a_nitro_group_a_cation(smiles: str) -> None:
    """In a geometry by UFF one of a nitro group's bonds is as long as that to a hydroxyl group, 1.37 Å. Without the hydrogens it
    was read as one, on a nitrogen with a positive charge."""
    mol = Chem.AddHs(Chem.MolFromSmiles(smiles))
    assert AllChem.EmbedMolecule(mol, randomSeed=7) == 0
    AllChem.UFFOptimizeMolecule(mol)
    rows = [f"{atom.GetSymbol()} {x:.4f} {y:.4f} {z:.4f}" for atom, (x, y, z) in zip(mol.GetAtoms(), mol.GetConformer().GetPositions(), strict=True) if atom.GetAtomicNum() > 1]
    assert drawn(read(file("; ".join(rows)))) == Chem.CanonSmiles(smiles)
