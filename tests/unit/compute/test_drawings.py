"""Audit loop 57: the app's own 2D sketch shows the molecule it was made from.

It drew every cis double bond as trans (maleic acid as fumaric acid), left out the wedges of ring centres such as those of
cis,trans-1,3,5-cyclohexanetriol, and left RDKit switched to another drawing engine for everything that came after it.
"""

from __future__ import annotations

import itertools
import json
import math
from pathlib import Path
from typing import Any

import pytest
from rdkit import Chem
from rdkit.Chem import rdDepictor

from mfcompute.chem import convert, depict
from mfcompute.models import Atom, Bond, Molecule

DRAWINGS = json.loads((Path(__file__).resolve().parents[2] / "fixtures" / "drawings.json").read_text(encoding="utf-8"))


def named(rows: list[list[str]]) -> dict[str, Any]:
    return {"argnames": "smiles", "argvalues": [smiles for _, smiles in rows], "ids": [name for name, _ in rows]}


def opened(smiles: str) -> Molecule:
    return convert.parse("smiles", smiles)[0]


def drawn(molecule: Molecule, *, explicit_h: bool) -> Molecule:
    """The sketch, as a molecule of its own: without the hydrogens that it does not show, and with nothing said about them."""
    rd = convert.to_rdkit(molecule)
    layout = depict.layout_2d(rd)
    wedges = {w["bond"]: w for w in depict.wedges(rd, layout, explicit_h=explicit_h)}
    shown = [a.i for a in molecule.atoms if explicit_h or a.el != "H" or a.isotope]
    number = {i: k for k, i in enumerate(shown)}
    bonds = []
    for k, bond in enumerate(molecule.bonds):
        if bond.a in number and bond.b in number:
            wedge = wedges.get(k)
            a, b = (bond.b, bond.a) if wedge and wedge["from"] == bond.b else (bond.a, bond.b)
            bonds.append(Bond(a=number[a], b=number[b], order=bond.order, stereo=wedge["kind"] if wedge else "none"))
    atoms = [molecule.atoms[i].model_copy(update={"i": k, "x": layout[i][0], "y": layout[i][1], "z": 0.0, "hCount": None}) for i, k in number.items()]
    return molecule.model_copy(update={"atoms": atoms, "bonds": bonds})


def as_read(sketch: Molecule) -> str:
    return convert.parse("mol", convert.write("mol", [sketch]), embed3d=False)[0].meta.smiles


@pytest.mark.parametrize(**named(DRAWINGS["read back"]))
def test_a_sketch_shows_the_isomer(smiles: str) -> None:
    molecule = opened(smiles)
    assert molecule.meta.smiles == Chem.CanonSmiles(smiles)
    assert as_read(drawn(molecule, explicit_h=True)) == molecule.meta.smiles
    if not smiles.startswith("[H]"):
        assert as_read(drawn(molecule, explicit_h=False)) == molecule.meta.smiles


@pytest.mark.parametrize(**named(DRAWINGS["no wedges"]))
def test_no_wedges_where_they_say_nothing(smiles: str) -> None:
    rd = convert.to_rdkit(opened(smiles))
    layout = depict.layout_2d(rd)
    assert depict.wedges(rd, layout, explicit_h=True) == depict.wedges(rd, layout, explicit_h=False) == []


def test_a_layout_changes_nothing_for_the_next_one() -> None:
    """Which engine draws is a switch for the whole process: whoever turns it on turns it off again."""
    flat = [(a.x, a.y) for a in convert.parse("smiles", "OC1CCCCC1", embed3d=False)[0].atoms]
    assert not rdDepictor.GetPreferCoordGen()
    depict.layout_2d(convert.to_rdkit(opened("C1=C/CCCCCC/1")))
    assert not rdDepictor.GetPreferCoordGen()
    assert [(a.x, a.y) for a in convert.parse("smiles", "OC1CCCCC1", embed3d=False)[0].atoms] == flat


def test_a_sketch_of_what_cannot_be() -> None:
    """A carbon with five bonds is drawn like any other: its atoms neither in one place nor in one line."""
    atoms = [Atom(i=k, el="C", x=math.cos(k), y=math.sin(k), z=0.3 * k) for k in range(6)]
    molecule = opened("C").model_copy(update={"atoms": atoms, "bonds": [Bond(a=0, b=k, order="single") for k in range(1, 6)]})
    layout = depict.layout_2d(convert.to_rdkit(molecule, sanitize=False))
    assert min(math.dist(p, q) for p, q in itertools.combinations(layout, 2)) > 0.5
    assert max(p[1] for p in layout) - min(p[1] for p in layout) > 0.5 < max(p[0] for p in layout) - min(p[0] for p in layout)
