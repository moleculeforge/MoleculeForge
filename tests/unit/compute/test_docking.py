"""Docking a ligand into a receptor of several pieces (mfcompute.sim.dock).

Audit loop 57: every protein read from a PDB file is many pieces — chains, cofactors, ions and a few hundred water molecules —
and the typing library takes one at a time, so docking into one failed with its raw message ("RDKit molecule has 105
fragments. Must have 1."). The pieces are now typed one by one, and the receptor's water is left out, since a rigid water
would only block the site it sits in.
"""

from __future__ import annotations

import pytest

from mfcompute.chem import convert
from mfcompute.jobs import JobContext
from mfcompute.models import DockParams, Molecule
from mfcompute.sim import dock

CROWN = "C1COCCOCCOCCOCCOCCO1"


def built(smiles: str) -> Molecule:
    return convert.parse("smiles", smiles)[0]


def docked(receptor: str, ligand: str = "[NH4+]") -> dict:
    params = DockParams(receptor=built(receptor), ligand=built(ligand), exhaustiveness=1, numModes=2, seed=7)
    return dock.run(params, JobContext("job", lambda *_a, **_k: None))


@pytest.fixture(scope="module")
def with_water() -> dict:
    return docked(f"{CROWN}.O.O.O")


def test_a_receptor_of_several_pieces_can_be_docked_into(with_water: dict) -> None:
    assert [mode["affinity"] for mode in with_water["data"]["modes"]], "Vina returned binding modes"
    assert with_water["properties"]["bestAffinity"]["value"] < 0


def test_the_receptors_water_is_left_out_with_a_word(with_water: dict) -> None:
    codes = {note["code"]: note["params"] for note in with_water["warningCodes"]}
    assert codes["receptorWater"]["count"] == 3
    assert any("water" in text for text in with_water["warnings"])
    assert with_water["data"]["receptorAtomCount"] == len(built(CROWN).atoms)


def test_a_receptor_of_water_alone_is_kept() -> None:
    """Dropping every piece would leave nothing to dock into; a cluster of water is a receptor like any other."""
    out = docked("O.O.O.O")
    assert not any(note["code"] == "receptorWater" for note in out["warningCodes"])
    assert out["data"]["receptorAtomCount"] == 12
