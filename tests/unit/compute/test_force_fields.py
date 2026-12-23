"""Audit loop 57: force fields where their tables or their minimisers have gaps.

RDKit's minimiser raises an error when no force acts at the start, so Minimise and Properties failed for Cl₂ at its rest
length; and RDKit's MMFF94 gives a double or triple bond that its table lacks the length of a single one (CO₂ 1.41 Å).
"""

from __future__ import annotations

import numpy as np
import pytest
from rdkit import Chem
from rdkit.Chem import rdForceFieldHelpers
from test_shapes import job, places, read

from mfcompute.models import MinimizeParams, Molecule
from mfcompute.sim import forcefield, minimize, mmff_bonds


def length(molecule: Molecule, bond: int = 0) -> float:
    at = places(molecule)
    return float(np.linalg.norm(at[molecule.bonds[bond].a] - at[molecule.bonds[bond].b]))


@pytest.mark.parametrize(("smiles", "measured"), [
    ("ClCl", 1.988), ("BrBr", 2.281), ("II", 2.666), ("N#N", 1.098), ("[H][H]", 0.741), ("[H]F", 0.917), ("[H]Cl", 1.275),
])
def test_two_atoms_at_rest_or_not(smiles: str, measured: float) -> None:
    """Minimised twice: from where it opens, and from where that ended, with no force left at all."""
    molecule = read(smiles)
    for _ in range(3):
        result = minimize.run(MinimizeParams(molecule=molecule), job())
        assert result["converged"] is True
        molecule = result["geometry"]
        assert length(molecule) == pytest.approx(measured, abs=0.06), length(molecule)
    stretched = molecule.model_copy(update={"atoms": [molecule.atoms[0], molecule.atoms[1].model_copy(update={"x": molecule.atoms[1].x + 0.3})]})
    assert length(minimize.run(MinimizeParams(molecule=stretched), job())["geometry"]) == pytest.approx(length(molecule), abs=0.002)


@pytest.mark.parametrize(("smiles", "measured"), [
    ("O=C=O", 1.160), ("S=C=S", 1.553), ("O=C=S", 1.156), ("O=S=O", 1.431), ("[C-]#N", 1.177), ("[N-]=[N+]=O", 1.128), ("O=[N+]=O", 1.150),
    ("C#[N+][O-]", 1.150), ("S=S", 1.889), ("CN=C=S", 1.434),
])
def test_bonds_that_mmff94_lacks(smiles: str, measured: float) -> None:
    molecule = minimize.run(MinimizeParams(molecule=read(smiles), method="MMFF94"), job())["geometry"]
    assert length(molecule) == pytest.approx(measured, abs=0.07), length(molecule)


def test_the_bonds_supplied_are_those_missing() -> None:
    """A row stands for the pair of types it is under, is only used where RDKit has none, and gives a plausible bond."""
    for (low, high), (force, rest) in mmff_bonds.BONDS.items():
        assert low <= high and 2 < force < 20 and 1.05 < rest < 2.1, (low, high)
    for smiles in ("CCO", "c1ccccc1", "CC(=O)NC", "C#C", "C[N+](=O)[O-]", "CS(C)(=O)=O"):
        mol = Chem.AddHs(Chem.MolFromSmiles(smiles))
        assert not mmff_bonds.missing(mol), smiles
    carbon_dioxide = Chem.MolFromSmiles("O=C=O")
    own = rdForceFieldHelpers.MMFFGetMoleculeProperties(carbon_dioxide)
    assert mmff_bonds.missing(carbon_dioxide) and mmff_bonds.stretch(carbon_dioxide, own, 0, 1) == (0, 16.19, 1.160)


@pytest.mark.parametrize(("smiles", "mmff94", "uff"), [
    ("CCO", True, True), ("FS(F)(F)F", False, False), ("FS(F)(F)(F)(F)F", False, False), ("O=S(=O)=O", False, True), ("[CH3-]", False, True),
    ("[CH2]", False, True), ("C[Si-](F)(F)(F)F", False, True), ("P#P", False, True), ("F[Xe](F)(F)F", False, False), ("OB(O)O", False, True), ("C=[CH]", False, True),
])
def test_what_each_force_field_is_used_for(smiles: str, mmff94: bool, uff: bool) -> None:
    from mfcompute.chem import convert

    mol = convert.to_rdkit(read(smiles))
    assert (forcefield.covers(mol, "MMFF94"), forcefield.covers(mol, "UFF")) == (mmff94, uff)
