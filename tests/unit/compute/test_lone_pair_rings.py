"""Audit round 58: RDKit counts the lone pairs of a ring, and took white phosphorus, P₄S₃ and triaziridine for aromatic.

Audit round 59: it marks the triple bond of benzyne aromatic too, and the app kept that alone: saved in any format, benzyne came
back as benzene."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from mfcompute.chem import convert, descriptors, validate
from mfcompute.models import Molecule

DRAWINGS = json.loads((Path(__file__).resolve().parents[2] / "fixtures" / "drawings.json").read_text(encoding="utf-8"))
ROWS = DRAWINGS["aromatic"]


def aromatic(molecule: Molecule) -> int:
    return sum(bond.order == "aromatic" for bond in molecule.bonds)


@pytest.mark.parametrize(("smiles", "canonical", "bonds"), [row[1:] for row in ROWS], ids=[row[0] for row in ROWS])
def test_a_ring_of_lone_pairs_is_not_aromatic(smiles: str, canonical: str, bonds: int) -> None:
    """Built, drawn, checked, and written to files and read again: a ring needs a double bond to be aromatic."""
    flat = convert.parse("smiles", smiles, embed3d=False)[0]
    built = convert.parse("smiles", smiles)[0]
    again = [convert.parse(fmt, convert.write(fmt, [built]))[0] for fmt in ("mol", "smiles", "inchi")]
    for molecule in (flat, built, validate.sanitize(built)["molecule"], *again):
        assert aromatic(molecule) == bonds
    assert [m.meta.smiles for m in (flat, built)] == [canonical, canonical]
    assert (descriptors.compute(built)["aromaticRingCount"]["value"] > 0) == (bonds > 0)


def test_what_follows_from_it() -> None:
    """The logP of pentaphenylcyclopentaphosphane, (PhP)₅, was 12.7."""
    molecule = convert.parse("smiles", "P1(c2ccccc2)P(c2ccccc2)P(c2ccccc2)P(c2ccccc2)P1c1ccccc1", embed3d=False)[0]
    assert (aromatic(molecule), descriptors.compute(molecule)["logP"]["value"]) == (30, 8.612)


def test_a_double_bond_keeps_its_label_beside_such_a_ring() -> None:
    smiles = "CP1P(C)P1/C=C/c1ccccc1"
    assert convert.parse("smiles", smiles, embed3d=False)[0].meta.smiles == smiles


@pytest.mark.parametrize(("smiles", "canonical", "formula"), [row[1:] for row in DRAWINGS["arynes"]], ids=[row[0] for row in DRAWINGS["arynes"]])
def test_the_triple_bond_of_benzyne_is_kept(smiles: str, canonical: str, formula: str) -> None:
    flat = convert.parse("smiles", smiles, embed3d=False)[0]
    built = convert.parse("smiles", smiles)[0]
    assert [m.meta.smiles for m in (flat, built)] == [canonical, canonical]
    for molecule in (flat, built, validate.sanitize(built)["molecule"], *(convert.parse(fmt, convert.write(fmt, [built]))[0] for fmt in ("mol", "sdf", "smiles", "pdb"))):
        assert (molecule.formula, molecule.meta.inchikey) == (formula, built.meta.inchikey)
        assert sum(bond.order == "triple" for bond in molecule.bonds) == 1
    for fmt in ("inchi", "xyz"):  # neither says which of its drawings is meant
        again = convert.parse(fmt, convert.write(fmt, [built]))[0]
        assert (again.formula, again.meta.inchikey) == (formula, built.meta.inchikey)
