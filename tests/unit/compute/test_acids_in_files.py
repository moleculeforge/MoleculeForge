"""Audit round 59: acids in XYZ files that leave the hydrogens out.

Trifluoroacetic, oxalic or carbonic acid was opened as the acid or as its ion depending on the order of the atoms in the file: only
the bond that happened to be written as the double one was looked at. Triflic acid was always opened as the triflate ion, and
pentachlorophenol as a radical.
"""

from __future__ import annotations

import itertools
import json
import random
from pathlib import Path

import pytest
from rdkit import Chem
from rdkit.Chem import AllChem

from mfcompute.chem import convert

ROWS = json.loads((Path(__file__).parents[2] / "fixtures" / "acids.json").read_text(encoding="utf-8"))["rows"]


def orders(atoms: list[str], most: int = 24) -> list[tuple[str, ...]]:
    """Every order of up to four atoms, some of more."""
    if len(atoms) <= 4:
        return list(itertools.permutations(atoms))
    chance = random.Random(59)
    return [tuple(chance.sample(atoms, len(atoms))) for _ in range(most)]


def read(atoms: tuple[str, ...]) -> str:
    [molecule] = convert.parse("xyz", f"{len(atoms)}\n\n" + "\n".join(atoms) + "\n")
    return molecule.meta.smiles


@pytest.mark.parametrize(("smiles", "atoms"), [row[1:] for row in ROWS], ids=[row[0] for row in ROWS])
def test_an_acid_and_its_ion_are_told_apart_in_any_order_of_the_atoms(smiles: str, atoms: str) -> None:
    assert {read(order) for order in orders(atoms.split("; "))} == {smiles}


@pytest.mark.parametrize("smiles", [
    "O=C([O-])[O-]", "O=C([O-])C(=O)[O-]", "O=C([O-])C(F)(F)F", "O=S(=O)([O-])C(F)(F)F", "S=C([S-])[S-]", "O=[N+]([O-])[O-]", "O=S(=O)([O-])[O-]", "O=P([O-])([O-])[O-]", "O=[O+][O-]",
    "O=[N+]([O-])C([N+](=O)[O-])([N+](=O)[O-])[N+](=O)[O-]", "O=[N+]([O-])c1c(Cl)c(Cl)c(Cl)c(Cl)c1Cl",
])  # fmt: skip
@pytest.mark.parametrize("relaxed", [False, True])
def test_an_ion_stays_one_where_a_force_field_gave_its_bonds_different_lengths(smiles: str, relaxed: bool) -> None:
    """UFF makes carbonate's 1.26 and 1.39 Å long, as if one of its bonds were double."""
    mol = Chem.MolFromSmiles(smiles)
    assert AllChem.EmbedMolecule(mol, randomSeed=7) == 0
    if relaxed:
        AllChem.UFFOptimizeMolecule(mol)
    rows = [f"{a.GetSymbol()} {x:.5f} {y:.5f} {z:.5f}" for a, (x, y, z) in zip(mol.GetAtoms(), mol.GetConformer().GetPositions(), strict=True)]
    assert {read(order) for order in orders(rows, 12)} == {smiles}


def test_a_bond_that_is_being_made_is_no_hydroxyl_group() -> None:
    """Sulfur dioxide and an oxygen atom 1.95 Å away from it, as in a transition state (S–OH is 1.57)."""
    met = read(("S 0 0 0", "O 1.24 0.72 0", "O -1.24 0.72 0", "O 0 -0.6 1.855"))
    assert not any(atom.GetTotalNumHs() for atom in Chem.MolFromSmiles(met).GetAtoms())


def test_an_ion_with_its_own_hydrogen_stays_one() -> None:
    """Bicarbonate with its hydrogen, by GFN2-xTB."""
    [ion] = convert.parse("xyz", "5\n\nO 1.153 -0.664 -0.165\nC -0.102 0.054 0.015\nO 0.008 1.272 -0.107\nO -1.059 -0.661 0.257\nH 1.80 0.03 -0.24\n")
    assert ion.meta.smiles == "O=C([O-])O"
