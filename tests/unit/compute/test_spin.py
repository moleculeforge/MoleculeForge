"""How many electrons are unpaired in a molecule's ground state (mfcompute.chem.spin), which xtb, PM7 and DFT compute it with.

Audit loop 57: RDKit's count of open valences was taken for it, so that every carbene, SiX2, GeX2 and SnX2 was computed as a
triplet, O2 as a singlet and every metal complex without unpaired electrons. tests/fixtures/spins.json holds ground states known
from measurements and high-level calculations; tests/unit/lite/spin.test.ts reads it for the web edition.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from rdkit import Chem

from mfcompute.chem import convert, spin, validate
from mfcompute.models import Molecule

SPINS: dict[str, list[tuple[str, int]]] = json.loads(
    (Path(__file__).resolve().parents[2] / "fixtures" / "spins.json").read_text(encoding="utf-8"))

IME = "CN1C=CN(C)[C]1"
FERROCENE = "C12C3C4C5C1[Fe]23456789C1C6C7C8C91"


def read(smiles: str) -> Molecule:
    return convert.parse("smiles", smiles, embed3d=False)[0]


def reported(smiles: str) -> list[tuple[str, int | None]]:
    """The check's words on open valences: their code and the number of electrons they state."""
    issues = validate.sanitize(read(smiles))["issues"]
    return [(i.code, (i.params or {}).get("radicals")) for i in issues if i.code in ("RADICAL", "LONE_PAIR", "UNDERSATURATED")]


@pytest.mark.parametrize("kind", sorted(SPINS))
def test_known_ground_states(kind: str) -> None:
    wrong = {}
    for smiles, known in SPINS[kind]:
        mol = convert.to_rdkit(read(smiles))
        counted = spin.unpaired(mol), spin.unpaired(Chem.AddHs(mol))
        if counted != (known, known):
            wrong[smiles] = (known, counted)
    assert not wrong


def test_the_count_has_the_parity_of_the_electrons() -> None:
    for rows in SPINS.values():
        for smiles, _known in rows:
            mol = Chem.AddHs(convert.to_rdkit(read(smiles)))
            electrons = sum(a.GetAtomicNum() - a.GetFormalCharge() for a in mol.GetAtoms())
            assert (spin.unpaired(mol) - electrons) % 2 == 0, smiles


@pytest.mark.parametrize(("smiles", "with_f", "without"), [("Cl[Gd](Cl)Cl", 7, 0), ("Cl[Eu](Cl)Cl", 6, 0), ("[O]", 2, 2), ("Cl[Fe](Cl)Cl", 5, 5)])
def test_f_electrons_are_left_out_for_methods_that_keep_them_in_the_core(smiles: str, with_f: int, without: int) -> None:
    mol = convert.to_rdkit(read(smiles))
    assert (spin.unpaired(mol), spin.unpaired(mol, f_shell=False)) == (with_f, without)


@pytest.mark.parametrize(("smiles", "several"), [
    ("Cl[Fe](Cl)Cl", True), ("[OH2+][Fe-4]([OH2+])([OH2+])([OH2+])([OH2+])[OH2+]", True), ("Cl[Ni-2](Cl)(Cl)Cl", True),
    (FERROCENE, False), ("O=C=[Fe](=C=O)(=C=O)(=C=O)=C=O", False), ("Cl[Ti](Cl)(Cl)Cl", False), ("Cl[Cu]Cl", False), ("CC", False),
    ("[NH3+][Co-3]([NH3+])([NH3+])([NH3+])([NH3+])[NH3+]", False), ("Cl[Pt-2](Cl)([NH3+])[NH3+]", False), (IME, False),
])
def test_which_metals_can_have_several_spin_states(smiles: str, several: bool) -> None:
    assert spin.uncertain(convert.to_rdkit(read(smiles))) is several


@pytest.mark.parametrize(("smiles", "words"), [
    ("[CH3]", [("RADICAL", 1)]), ("[CH2]", [("RADICAL", 2)]), ("[CH]", [("RADICAL", 1)]), ("[N]", [("RADICAL", 3)]), ("[C]", [("RADICAL", 2)]),
    (IME, [("LONE_PAIR", None)]), ("F[C]F", [("LONE_PAIR", None)]), ("Cl[Sn]Cl", [("LONE_PAIR", None)]), ("[BH]", [("LONE_PAIR", None)]),
    ("[CH2]C[CH2]", [("RADICAL", 1), ("RADICAL", 1)]), ("[O][O]", []), ("O=O", []), ("Cl[Fe](Cl)Cl", []), ("Cl[Cu]Cl", []), ("[C-]#[O+]", []), ("CCO", []),
])
def test_the_check_tells_a_lone_pair_from_unpaired_electrons(smiles: str, words: list[tuple[str, int | None]]) -> None:
    assert reported(smiles) == words


@pytest.mark.parametrize(("smiles", "electrons"), [("O=O", 2), ("CCO", 0), ("[CH3]", 1), (IME, 0), ("Cl[Fe](Cl)Cl", 5), ("[O-]S(=O)(=O)[O-]", 0)])
def test_the_check_counts_the_unpaired_electrons_of_the_whole_structure(smiles: str, electrons: int) -> None:
    assert validate.sanitize(read(smiles))["unpaired"] == electrons


def test_the_check_counts_nothing_in_an_invalid_structure() -> None:
    pentavalent = read("C(C)(C)(C)C")
    pentavalent.atoms[0].hCount = 1
    answer = validate.sanitize(pentavalent)
    assert (answer["valid"], answer["unpaired"]) == (False, None)
