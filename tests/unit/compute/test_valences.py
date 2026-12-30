"""Audit round 60: main-group atoms that use lone pairs for more bonds than their octet has.

RDKit's table of valences knows neither chlorine trifluoride nor the tribromide ion nor the octahedra of lead(II) and bismuth(III).
So the app refused the SMILES of these, opened TeCl₆²⁻, PbI₆⁴⁻ or the ammonia adduct of iodine chloride from an XYZ file with another
charge, even where the file stated the right one, and could not read the InChI of TeCl₄ at all. How many bonds such an atom can have
is now counted from its electrons (mfcompute.chem.valence), and how many lone pairs it has kept follows from its shape and the
lengths of its bonds (mfcompute.chem.xyz). Atoms with an odd electron beside four pairs or more had the shape they have without it.
"""

from __future__ import annotations

import json
import math
import random
from pathlib import Path

import numpy as np
import pytest
from rdkit import Chem
from rdkit.Chem import AllChem

from mfcompute.chem import convert, spin, valence, validate
from mfcompute.handlers import chem_validate_bonds
from mfcompute.jobs import JobContext
from mfcompute.models import Molecule, ValidateParams
from mfcompute.rpc import RpcError

_TABLE = json.loads((Path(__file__).parents[2] / "fixtures" / "main_group.json").read_text(encoding="utf-8"))
#: Species, each as it is to be drawn, with its atoms: "crystals", "adducts", "gfn2" and "b3lyp".
SPECIES: dict[tuple[str, str], str] = {(kind, smiles): atoms for kind, rows in _TABLE.items() if kind[0] != "$" for smiles, atoms in rows}

#: What some of them are read as where the file does not state the charge. Their positions are also those of these (radicals and ions by
#: GFN2-xTB, whose bonds are not as long as they are), or the species is far rarer than what it is taken for.
OTHERWISE = {
    ("adducts", "[CH3][Bi-][CH3]"): "[CH3][Bi][CH3]",
    ("adducts", "[CH3][Sb-][CH3]"): "[CH3][Sb][CH3]",
    ("adducts", "F[Xe][n+]1ccccc1"): "F[Xe]N1C=C[CH]C=C1",
    ("adducts", "O=[Se]([O-])[n+]1ccccc1"): "O=[Se]([O-])N1C=C[CH]C=C1",
    ("adducts", "C[Si](C)(C)[n+]1ccccc1"): "C[Si](C)(C)N1C=C[CH]C=C1",
    ("adducts", "C[As+](C)(C)[NH3+]"): "C[As-](C)(C)[NH3+]",
    ("adducts", "[CH3][Sb+]([CH3])([CH3])[NH3+]"): "[CH3][Sb-]([CH3])([CH3])[NH3+]",
    ("gfn2", "[CH3][Bi-][CH3]"): "[CH3][Bi][CH3]",
    ("gfn2", "[CH3][Sb-][CH3]"): "[CH3][Sb][CH3]",
    ("gfn2", "[F][Sn-]([F])[F]"): "[F][Sn]([F])[F]",
    ("gfn2", "[F][Pb-]([F])[F]"): "[F][Pb]([F])[F]",
    ("gfn2", "[F][Ge]([F])[F]"): "[F][Ge-]([F])[F]",
    ("gfn2", "[Cl][Pb]([Cl])[Cl]"): "[Cl][Pb-]([Cl])[Cl]",
    ("gfn2", "[CH3][Pb]([Cl])[Cl]"): "[CH3][Pb-]([Cl])[Cl]",
    ("gfn2", "F[S](F)(F)(F)F"): "F[S-](F)(F)(F)F",
    ("gfn2", "F[Se](F)(F)(F)F"): "F[Se-](F)(F)(F)F",
    ("gfn2", "F[Te](F)(F)(F)F"): "F[Te-](F)(F)(F)F",
    ("gfn2", "F[I](F)(F)F"): "F[I-](F)(F)F",
    ("gfn2", "C[P](C)(C)Cl"): "C[P-](C)(C)Cl",
    ("gfn2", "F[P-](F)(F)(F)F"): "FP(F)(F)(F)F",
    ("gfn2", "Cl[I]Cl"): "Cl[I+]Cl",
    ("b3lyp", "F[Te](F)(F)(F)F"): "F[Te-](F)(F)(F)F",
    ("b3lyp", "F[P-](F)(F)(F)F"): "FP(F)(F)(F)F",
    ("b3lyp", "F[S-](F)(F)(F)(F)F"): "FS(F)(F)(F)(F)F",
    ("b3lyp", "Cl[I]Cl"): "Cl[I+]Cl",
}


def file(atoms: str, title: str = "", turn: int = 0) -> str:
    """The atoms as an XYZ file, in the order they have or in another."""
    rows = atoms.split("; ")
    return "\n".join([str(len(rows)), title, *(random.Random(turn).sample(rows, len(rows)) if turn else rows), ""])


def read(text: str, kind: str = "xyz") -> Molecule:
    [molecule] = convert.parse(kind, text)
    return molecule


def drawn(smiles: str) -> str:
    """A SMILES without its labels for isomers. RDKit's own reading of it would refuse some."""
    mol = Chem.MolFromSmiles(smiles, sanitize=False)
    for atom in mol.GetAtoms():
        atom.SetChiralTag(Chem.ChiralType.CHI_UNSPECIFIED)
    mol.UpdatePropertyCache(strict=False)
    Chem.AssignRadicals(mol)
    return Chem.MolToSmiles(mol)


def state(molecule: Molecule) -> tuple[str, int, int]:
    """How a molecule is drawn, its charge and its number of unpaired electrons."""
    return drawn(molecule.meta.smiles), sum(atom.charge for atom in molecule.atoms), spin.unpaired(convert.to_rdkit(molecule))


def charge(smiles: str) -> int:
    return sum(atom.GetFormalCharge() for atom in Chem.MolFromSmiles(smiles, sanitize=False).GetAtoms())


def codes(molecule: Molecule) -> set[str]:
    return {issue.code for issue in validate.sanitize(molecule)["issues"]}


def corners(molecule: Molecule) -> list[float]:
    """The angles between the bonds of its first atom that has several, from the smallest."""
    mol = convert.to_rdkit(molecule)
    centre = max(mol.GetAtoms(), key=lambda atom: atom.GetDegree())
    places = np.array([(a.x, a.y, a.z) for a in molecule.atoms])
    along = [places[n.GetIdx()] - places[centre.GetIdx()] for n in centre.GetNeighbors()]
    units = [v / np.linalg.norm(v) for v in along]
    return sorted(round(float(np.degrees(np.arccos(np.clip(a @ b, -1, 1))))) for i, a in enumerate(units) for b in units[:i])


# ---------------------------------------------------------------------------
# From positions
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("kind", "smiles"), SPECIES)
def test_a_species_is_known_by_its_positions(kind: str, smiles: str) -> None:
    """In any order of its atoms: with its charge, and without."""
    atoms, wanted = SPECIES[kind, smiles], charge(smiles)
    stated = {state(read(file(atoms, f"charge={wanted}", turn)))[:2] for turn in range(3)}
    assert stated == {(smiles, wanted)}
    alone = {state(read(file(atoms, turn=turn)))[0] for turn in range(4)}
    assert alone == {OTHERWISE.get((kind, smiles), smiles)}


def test_the_exceptions_are_species_of_the_table() -> None:
    assert set(OTHERWISE) < set(SPECIES)
    assert not any(kind == "crystals" for kind, _ in OTHERWISE)


@pytest.mark.parametrize("smiles", [
    "[BH3-]C#[O+]", "[BH3-]C#[N+]C", "[BH3-][NH3+]", "[BH3-][n+]1ccccc1", "[BH3-][O+]1CCCC1", "[BH3-][S+](C)C", "[BH3-][PH3+]", "[BH3-]C#N", "F[B-](F)(F)[NH3+]",
    "F[B-](F)(F)[n+]1ccccc1", "F[B-](F)(F)[N+]#CC", "F[B-](F)(F)[O+]=C(C)C", "Cl[Al-](Cl)(Cl)[O+]=C(C)c1ccccc1", "[AlH3-][NH3+]", "[O+]#C[B-](C(F)(F)F)(C(F)(F)F)C(F)(F)F",
])  # fmt: skip
def test_donors_on_boron_and_aluminium(smiles: str) -> None:
    """Borane carbonyl was drawn B=C=O from its positions."""
    built = read(smiles, "smiles")
    rows = [f"{a.el} {a.x:.4f} {a.y:.4f} {a.z:.4f}" for a in built.atoms]
    assert {state(read(file("; ".join(rows), turn=turn))) for turn in range(3)} == {state(built)}
    assert charge(smiles) == state(built)[1]


@pytest.mark.parametrize("smiles", [
    "C1C2CC1C2", "C1C[SiH2]1", "O=S1(=O)CC1", "C1CP1(=O)C", "CC1(C)C[Si]1(C)C", "C[P+]1(C)CC1", "FC(F)(F)S(=O)(=O)C(F)(F)F", "ClP(Cl)(=O)c1ccccc1", "O=P(F)(F)F", "O=S(=O)(Cl)Cl",
    "CS(=O)(=O)N", "C[S+](C)(C)=O", "C[Si](C)(C)Cl", "Cl[Si](Cl)(Cl)Cl", "Cl[P+](Cl)(Cl)Cl", "FC(F)(F)[I+]c1ccccc1", "O=I(=O)c1ccccc1", "CC(=O)OI(OC(C)=O)c1ccccc1",
])  # fmt: skip
def test_atoms_that_look_crowded_but_are_not(smiles: str) -> None:
    """Rings of three and four atoms draw their neighbours to one side, as a lone pair would; sulfones and phosphates lean a little."""
    built = read(smiles, "smiles")
    rows = [f"{a.el} {a.x:.4f} {a.y:.4f} {a.z:.4f}" for a in built.atoms]
    assert {state(read(file("; ".join(rows), turn=turn))) for turn in range(3)} == {state(built)}


# ---------------------------------------------------------------------------
# Charges that only an unusual structure has
# ---------------------------------------------------------------------------

STATED = [
    ("C[P+](C)(C)C", 0, "C[P](C)(C)C", 1), ("C[P+](C)(C)O", 0, "C[P](C)(C)O", 1), ("C[As+](C)(C)C", 0, "C[As](C)(C)C", 1), ("CP(C)(C)=O", -1, "C[P](C)(C)[O-]", 1),
    ("CP(C)(C)=O", 1, "CP(C)(C)=[O+]", 1), ("CS(C)=O", -1, "C[S](C)[O-]", 1), ("CS(C)=O", 1, "CS(C)=[O+]", 1), ("CS(=O)(=O)C", -1, "C[S](C)(=O)[O-]", 1),
    ("CS(=O)(=O)C", 1, "CS(C)(=O)=[O+]", 1), ("O=S1(=O)CCCC1", -1, "O=[S]1([O-])CCCC1", 1), ("O=S(=O)(F)F", -1, "O=[S]([O-])(F)F", 1), ("ClP(Cl)(Cl)=O", -1, "[O-][P](Cl)(Cl)Cl", 1),
    ("O=S(=O)([O-])C(F)(F)F", -2, "O=[S]([O-])([O-])C(F)(F)F", 1), ("O=S(=O)([O-])[O-]", -3, "O=[S]([O-])([O-])[O-]", 1), ("F[Si](F)(F)F", -1, "F[Si-](F)(F)F", 1),
    ("C[Se](C)(=O)=O", -1, "C[Se](C)(=O)[O-]", 1), ("FS(F)(F)(F)(F)F", -1, "F[S-](F)(F)(F)(F)F", 1),
    # what has a usual structure with the charge gets that
    ("C[P+](C)(C)CC(=O)[O-]", 0, "C[P+](C)(C)CC(=O)[O-]", 0), ("C[S+](C)CCC(=O)[O-]", 0, "C[S+](C)CCC(=O)[O-]", 0), ("CS(C)=O", 0, "CS(C)=O", 0),
]  # fmt: skip


@pytest.mark.parametrize(("smiles", "total", "wanted", "unpaired"), STATED)
def test_the_charge_a_file_states_is_met_by_an_unusual_structure(smiles: str, total: int, wanted: str, unpaired: int) -> None:
    """The radical anion of a sulfone or of a fluorinated sulfonate and phosphoranyl radicals opened as the molecule or the cation. A sulfone's
    radical cation was drawn with a triple bond, S≡O⁺."""
    built = read(smiles, "smiles")
    atoms = "; ".join(f"{a.el} {a.x:.4f} {a.y:.4f} {a.z:.4f}" for a in built.atoms)
    for turn in range(3):
        text = file(atoms, f"charge={total}", turn)
        found = read(text)
        assert state(found) == (drawn(wanted), total, unpaired)
        assert convert.assumed(text, found) is None


@pytest.mark.parametrize(("smiles", "total"), [("C", -1), ("CSSC", -1), ("ClC(Cl)(Cl)Cl", -1), ("C[N+](C)(C)C", 0)])
def test_a_charge_that_no_structure_shows_is_reported(smiles: str, total: int) -> None:
    """An electron in an antibonding orbital has no place in a drawing: whoever opens such a file is told."""
    built = read(smiles, "smiles")
    text = file("; ".join(f"{a.el} {a.x:.4f} {a.y:.4f} {a.z:.4f}" for a in built.atoms), f"charge={total}")
    found = read(text)
    assert state(found) == state(built)
    assert convert.assumed(text, found)


@pytest.mark.parametrize("smiles", [
    "C[P](C)(C)O", "C[P](C)(C)Cl", "C[P](C)(C)C", "Cl[P](Cl)(Cl)Cl", "F[P](F)(F)F", "O[P](c1ccccc1)(c1ccccc1)c1ccccc1", "F[S](F)(F)(F)F", "F[Se](F)(F)(F)F", "F[I](F)(F)F",
    "Cl[I]Cl", "F[S](F)F", "F[P-](F)(F)(F)F", "F[S-](F)(F)(F)(F)F", "F[Xe-](F)[NH3+]", "Cl[I-][NH3+]", "Cl[Te-2](Cl)(Cl)(Cl)([NH3+])[NH3+]", "F[Xe]",
])  # fmt: skip
def test_what_the_app_writes_it_reads_as_the_same(smiles: str) -> None:
    """The title of an XYZ file states the charge wherever positions alone would leave it open: neutral adducts came back with another."""
    built = read(smiles, "smiles")
    text = convert.write("xyz", [built])
    assert f"charge={charge(smiles)}" in text.splitlines()[1]
    assert state(read(text)) == state(built)


def test_a_plain_molecules_file_states_no_charge() -> None:
    built = read("F[Kr]F", "smiles")
    text = convert.write("xyz", [built])
    assert "charge" not in text.splitlines()[1]
    assert state(read(text)) == state(built)


def test_a_species_no_usual_structure_fits_is_read_all_the_same() -> None:
    """Two molecules of ammonia on XeF, with an odd number of electrons: the reader refused the app's own file. It opens as the
    cation, which has a structure, and with the notice that this is not the charge the file states."""
    built = read("F[Xe-2]([NH3+])[NH3+]", "smiles")
    text = convert.write("xyz", [built])
    found = read(text)
    assert state(found) == (drawn("F[Xe-]([NH3+])[NH3+]"), 1, 0)
    assert convert.assumed(text, found)


# ---------------------------------------------------------------------------
# From text
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("smiles", "angles"), [
    ("FCl(F)F", [90, 90, 180]), ("FBr(F)F", [90, 90, 180]), ("FBr(F)(F)(F)F", [90] * 8 + [180] * 2), ("FCl(F)(F)(F)F", [90] * 8 + [180] * 2), ("F[Br-](F)(F)F", [90] * 4 + [180] * 2),
    ("F[Cl-]F", [180]), ("Br[Br-]Br", [180]), ("F[Kr]F", [180]), ("F[Br-](F)(F)(F)(F)F", [90] * 12 + [180] * 3), ("Cl[Se-2](Cl)(Cl)Cl", [90] * 4 + [180] * 2),
    ("Cl[Se-2](Cl)(Cl)(Cl)(Cl)Cl", [90] * 12 + [180] * 3), ("I[Pb-4](I)(I)(I)(I)I", [90] * 12 + [180] * 3), ("Cl[Bi-3](Cl)(Cl)(Cl)(Cl)Cl", [90] * 12 + [180] * 3),
    ("FI(F)(F)(F)(F)(F)F", [72] * 5 + [90] * 10 + [144] * 5 + [180]), ("FBr(F)c1ccccc1", [90, 90, 180]), ("[F-].F[Cl+]F", None),
])  # fmt: skip
def test_molecules_with_more_bonds_than_rdkit_allows(smiles: str, angles: list[float] | None) -> None:
    molecule = read(smiles, "smiles")
    assert state(molecule)[:2] == (drawn(smiles), charge(smiles))
    assert not codes(molecule) & {"VALENCE_EXCEEDED", "CHARGE_UNUSUAL"}
    assert not [issue.code for issue in validate.geometry_issues(molecule)]
    if angles is not None:
        assert max(abs(a - b) for a, b in zip(corners(molecule), angles, strict=True)) <= 3
    again = read(convert.write("mol", [molecule]), "mol")
    assert state(again) == state(molecule)


def test_eight_fluorines_around_xenon_do_not_touch() -> None:
    """XeF₈²⁻, a square antiprism, opened as a tangle."""
    found = corners(read("F[Xe-2](F)(F)(F)(F)(F)(F)F", "smiles"))
    assert len(found) == 28 and found[0] > 65


@pytest.mark.parametrize("smiles", ["FClF", "CBrC", "CBr(C)C", "NBr(C)C", "CCl(C)O", "F[Kr](C)C", "O=C=[Al](Cl)(Cl)Cl", "CI(C)(C)(C)(C)C", "C[N](C)(C)(C)C", "FC(F)(F)(F)F"])
def test_a_bond_too_many_is_still_a_mistake(smiles: str) -> None:
    with pytest.raises(RpcError):
        read(smiles, "smiles")


def test_validation_counts_as_reading_does() -> None:
    """A drawing with a bond too many on bromine is corrected as before; chlorine trifluoride has none."""
    fine = read("FCl(F)F", "smiles")
    result = chem_validate_bonds(ValidateParams(molecule=fine), JobContext("test", emit=lambda *_: None))
    assert (result["status"], result["fixes"]) == ("valid", [])
    wrong = fine.model_copy(update={"atoms": [a.model_copy(update={"el": "Br" if a.el == "Cl" else "C"}) for a in fine.atoms]})
    [issue] = [i for i in validate.chemistry_issues(wrong)[0] if i.code == "VALENCE_EXCEEDED"]
    assert issue.params["element"] == "Br"
    octahedron = Chem.MolFromSmiles("F[Se](F)(F)(F)(F)(F)F", sanitize=False)
    assert valence.exceeded(octahedron) == [1]
    assert valence.most(octahedron.GetAtomWithIdx(1)) == 6


INCHIS = [
    ("InChI=1S/Cl4Te/c1-5(2,3)4", "Cl[Te](Cl)(Cl)Cl"), ("InChI=1S/Cl4Se/c1-5(2,3)4", "Cl[Se](Cl)(Cl)Cl"), ("InChI=1S/Cl4Se/c1-5(2,3)4/q-2", "Cl[Se-2](Cl)(Cl)Cl"),
    ("InChI=1S/ClFO3/c2-1(3,4)5", "[O-][Cl+3]([O-])([O-])F"), ("InChI=1S/O4Xe/c1-5(2,3)4", "[O-][Xe+4]([O-])([O-])[O-]"), ("InChI=1S/Br3/c1-3-2/q-1", "Br[Br-]Br"),
    ("InChI=1S/I3/c1-3-2/q-1", "I[I-]I"), ("InChI=1S/ClF3/c2-1(3)4", "FCl(F)F"), ("InChI=1S/BrF5/c2-1(3,4,5)6", "FBr(F)(F)(F)F"), ("InChI=1S/F7I/c1-8(2,3,4,5,6)7", "FI(F)(F)(F)(F)(F)F"),
    ("InChI=1S/Cl6Te/c1-7(2,3,4,5)6/q-2", "Cl[Te-2](Cl)(Cl)(Cl)(Cl)Cl"), ("InChI=1S/CF3/c2-1(3)4/q+1", "F[C+](F)F"), ("InChI=1S/Cl2I/c1-3-2/q+1", "Cl[I+]Cl"),
    # these were right, and the state of each piece is
    ("InChI=1S/C2H4O2.Na/c1-2(3)4;/h1H3,(H,3,4);/q;+1/p-1", "CC(=O)[O-].[Na+]"), ("InChI=1S/C4H12N.BrH/c1-5(2,3)4;/h1-4H3;1H/q+1;/p-1", "C[N+](C)(C)C.[Br-]"),
    ("InChI=1S/F6P/c1-7(2,3,4,5)6/q-1", "F[P-](F)(F)(F)(F)F"), ("InChI=1S/F4S/c1-5(2,3)4", "FS(F)(F)F"), ("InChI=1S/2ClH.Mg/h2*1H;/q;;+2/p-2", "[Cl-].[Cl-].[Mg+2]"),
]  # fmt: skip


@pytest.mark.parametrize(("inchi", "smiles"), INCHIS)
def test_the_inchi_of_an_atom_with_more_bonds_than_usual(inchi: str, smiles: str) -> None:
    """The InChI library answers with a triple bond to one chlorine of TeCl₄, without the charge of SeCl₄²⁻, with F⁺ in CF₃⁺."""
    molecule = read(inchi, "inchi")
    assert state(molecule)[:2] == (Chem.CanonSmiles(drawn(smiles)) if "." in smiles else drawn(smiles), charge(smiles))
    assert convert.write("inchi", [molecule]).strip() == inchi


def test_the_charge_of_an_inchi() -> None:
    of = convert._inchi_charge
    assert [of(inchi) for inchi, _ in INCHIS] == [charge(smiles) for _, smiles in INCHIS]
    assert of("InChI=1S/2C2H4O2.Zn/c2*1-2(3)4;/h2*1H3,(H,3,4);/q;;+2/p-2") == 0
    assert of("InChI=1S/3BrH.2K/h3*1H;;/q;;;2*+1/p-3") == -1


def test_a_salt_of_an_ion_that_rdkit_refuses() -> None:
    """Each piece is placed by itself, for which RDKit checks it once more by its own rules."""
    molecule = read("Br[Br-]Br.CCCC[N+](CCCC)(CCCC)CCCC", "smiles")
    assert state(molecule) == (drawn("Br[Br-]Br.CCCC[N+](CCCC)(CCCC)CCCC"), 0, 0)
    assert not [issue.code for issue in validate.geometry_issues(molecule)]


def test_the_rings_of_other_molecules_stay_aromatic() -> None:
    """RDKit's perception goes on where its check of the valences has stopped."""
    molecule = read("FCl(F)c1ccccc1", "smiles")
    assert sum(bond.order == "aromatic" for bond in molecule.bonds) == 6
    mol = Chem.AddHs(Chem.MolFromSmiles("Cn1ccc(I(Cl)Cl)c1"))
    assert AllChem.EmbedMolecule(mol, randomSeed=1) == 0


@pytest.mark.parametrize(("drawn_so", "smiles", "ends", "known", "electrons"), [
    ("[O][O]", "O=O", (0, 1), 1.208, 2), ("[S][S]", "S=S", (0, 1), 1.889, 2), ("[N]=[N]", "N#N", (0, 1), 1.098, 0), ("[C]=O", "[C-]#[O+]", (0, 1), 1.128, 0),
    ("CN=[C]", "C[N+]#[C-]", (1, 2), 1.166, 0), ("[C]=NC1CCCCC1", "[C-]#[N+]C1CCCCC1", (0, 1), 1.166, 0),
])
def test_electrons_left_over_at_a_bond_are_part_of_it(drawn_so: str, smiles: str, ends: tuple[int, int], known: float, electrons: int) -> None:
    """ChEBI has triplet oxygen as [O][O], which opened with a peroxide's bond of 1.47 Å; methyl isocyanide written as a carbene had
    a C≡N bond of 1.46 Å. Known lengths: Huber & Herzberg; Costain, J. Chem. Phys. 29, 864 (1958)."""
    molecule = read(drawn_so, "smiles")
    assert state(molecule) == (drawn(smiles), 0, electrons)
    one, other = (molecule.atoms[i] for i in ends)
    assert math.dist((one.x, one.y, one.z), (other.x, other.y, other.z)) == pytest.approx(known, abs=0.012)
