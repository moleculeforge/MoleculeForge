"""Audit loop 57: which atoms are stereocentres, and whether a molecule says which isomer it is.

The bridgeheads of adamantane counted as four centres left open, so that saxagliptin and rimantadine showed none of their wedges;
so did the phosphorus atoms of ATP. The web edition found none in the decalins or in inositol, stated or not.
"""

from __future__ import annotations

import json
import random
from pathlib import Path

import pytest
from rdkit import Chem

from mfcompute.chem import convert, descriptors, stereocentres

DRAWINGS = json.loads((Path(__file__).resolve().parents[2] / "fixtures" / "drawings.json").read_text(encoding="utf-8"))


def shuffled(mol: Chem.Mol, seed: int) -> Chem.Mol:
    order = list(range(mol.GetNumAtoms()))
    random.Random(seed).shuffle(order)
    return Chem.RenumberAtoms(mol, order)


@pytest.mark.parametrize(("smiles", "state", "count"), [row[1:] for row in DRAWINGS["stated"]], ids=[row[0] for row in DRAWINGS["stated"]])
def test_the_state_and_the_number(smiles: str, state: str, count: int) -> None:
    """Whatever the order of the atoms, and whether or not the hydrogens are some of them."""
    skeleton = Chem.MolFromSmiles(smiles)
    whole = Chem.AddHs(skeleton)
    for mol in (skeleton, whole, shuffled(skeleton, 1), shuffled(whole, 2), shuffled(whole, 3)):
        assert (stereocentres.stated(mol), stereocentres.count(mol)) == (state, count)
    assert descriptors.compute_rdkit(whole)["stereocenters"]["value"] == count


@pytest.mark.parametrize("smiles", [row[1] for row in DRAWINGS["stated"]], ids=[row[0] for row in DRAWINGS["stated"]])
def test_a_molecule_opened_flat_keeps_what_it_states(smiles: str) -> None:
    """It had no wedges of its own: saved as a file, it was any isomer."""
    flat = convert.parse("smiles", smiles, embed3d=False)[0]
    again = convert.parse("mol", convert.write("mol", [flat]), embed3d=False)[0]
    assert again.meta.smiles == flat.meta.smiles
    if "@" in smiles:
        assert again.meta.stereo == flat.meta.stereo != "none"


@pytest.mark.parametrize(("labelled", "plain"), [
    ("CCO[P@](=O)(O)OC", "CCOP(=O)(O)OC"),
    ("CCO[P@@](=O)([O-])OC", "CCOP(=O)([O-])OC"),
    ("C[P@](=O)(O)c1ccccc1", "CP(=O)(O)c1ccccc1"),
    ("O=[S@](O)c1ccccc1", "O=S(O)c1ccccc1"),
])
@pytest.mark.parametrize("embed3d", [True, False])
def test_a_label_says_nothing_where_a_proton_moves(labelled: str, plain: str, embed3d: bool) -> None:
    molecule = convert.parse("smiles", labelled, embed3d=embed3d)[0]
    assert (molecule.meta.smiles, molecule.meta.stereo) == (Chem.CanonSmiles(plain), "none")


def test_a_label_stays_where_the_two_differ() -> None:
    """In a phosphorothioate, or where an oxygen is another isotope, as chemists use to follow an enzyme."""
    for smiles in ("CCO[P@](=S)(O)OC", "CCO[P@](=[18O])(O)OC", "CC[S@](C)=O"):
        molecule = convert.parse("smiles", smiles)[0]
        assert (molecule.meta.smiles, molecule.meta.stereo) == (Chem.CanonSmiles(smiles), "defined")


@pytest.mark.parametrize("fmt", ["xyz", "pdb"])
def test_a_structure_read_from_coordinates_has_its_stereochemistry(fmt: str) -> None:
    """The interface draws wedges only where it knows where they come from; for these it did not."""
    alanine = convert.parse("smiles", "C[C@H](N)C(=O)O")[0]
    again = convert.parse(fmt, convert.write(fmt, [alanine]))[0]
    assert (again.meta.smiles, again.meta.stereo) == (alanine.meta.smiles, "coordinates")


def test_the_result_of_a_calculation_has_its_stereochemistry() -> None:
    alanine = convert.parse("smiles", "C[C@H](N)C(=O)O")[0]
    again = convert.from_coordinates([a.el for a in alanine.atoms], [(a.x, a.y, a.z) for a in alanine.atoms], 0)
    assert (again.meta.smiles, again.meta.stereo) == (alanine.meta.smiles, "coordinates")
