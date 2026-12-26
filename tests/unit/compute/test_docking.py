"""Docking a ligand into a receptor of several pieces (mfcompute.sim.dock).

Audit loop 57: every protein read from a PDB file is many pieces — chains, cofactors, ions and a few hundred water molecules —
and the typing library takes one at a time, so docking into one failed with its raw message ("RDKit molecule has 105
fragments. Must have 1."). The pieces are now typed one by one, and the receptor's water is left out, since a rigid water
would only block the site it sits in.
"""

from __future__ import annotations

import pytest
from rdkit import rdBase

from mfcompute.chem import convert
from mfcompute.jobs import JobContext
from mfcompute.models import DockParams, Molecule
from mfcompute.rpc import RpcError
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


@pytest.mark.parametrize("letter", ["\N{SUPERSCRIPT TWO}", "é", "漢", "🙂"])
def test_a_damaged_file_is_still_refused_politely_after_a_docking(letter: str) -> None:
    """Meeko sends RDKit's log through Python's when it is imported. There, a message that quotes half of a letter written in
    several bytes raises, and the next file that was damaged like this ended in "SystemError" instead of a refusal."""
    dock._typed(convert.to_rdkit(built("CO")))
    for column in range(9):  # the count of atoms is read three bytes at a time: some of these cut the letter in two
        atoms = ["    0.0000    0.0000    0.0000 C   0  0", "    1.4000    0.0000    0.0000 O   0  0"]
        with pytest.raises(RpcError) as refused:
            convert.parse("mol", "\n".join(["name", "  made", "", f"{' ' * column}{letter}  0", *atoms, "M  END", ""]))
        assert refused.value.data == {"code": "PARSE_FAILED", "format": "mol"}, f"column {column}"


def test_a_damaged_file_is_refused_politely_after_docking() -> None:
    """The typing library switches RDKit's log on for the whole program when it is loaded, and sends it through Python's. What
    RDKit says of this file quotes half of a letter, and that ended the reading of it in an "internal error"."""
    rdBase.LogToPythonLogger()  # as loading it does, which another test may have done before
    dock._typed(convert.to_rdkit(built("CCO")))
    assert "enabled" not in rdBase.LogStatus()
    with pytest.raises(RpcError) as refused:
        convert.parse("mol", "name\n  made\n\n  2  \N{SUPERSCRIPT TWO}  0\n    0.0000    0.0000    0.0000 C   0  0\nM  END\n")
    assert refused.value.data["code"] == "PARSE_FAILED"
