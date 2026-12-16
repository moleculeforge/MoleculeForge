"""Errors a person can meet carry a code, so the interface shows them in the reader's language
(ui/src/lib/errors.ts; ui/scripts/check-i18n.mjs checks every code has a translation using only the
parameters sent with it). Audit loop 47 found these still sent English only."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from rdkit import Chem
from rdkit.Chem import AllChem

from mfcompute.data import elements
from mfcompute.data.library import LibraryStore
from mfcompute.qc import engine
from mfcompute.rpc import CHEMISTRY_ERROR, CONFLICT, INVALID_PARAMS, NOT_FOUND, RpcError
from mfcompute.sim import openmm_mmff

ROOT = Path(__file__).resolve().parents[3]


@pytest.fixture
def store(tmp_path: Path) -> LibraryStore:
    return LibraryStore(tmp_path / "library.sqlite", ROOT / "data" / "molecules" / "library.json")


def test_a_molecule_gone_from_the_library_is_named_by_code(store: LibraryStore) -> None:
    for action in (lambda: store.load("user-gone"), lambda: store.delete("user-gone"), lambda: store.favorite("user-gone", True)):
        with pytest.raises(RpcError) as err:
            action()
        assert (err.value.code, err.value.data) == (NOT_FOUND, {"code": "LIBRARY_NOT_FOUND", "id": "user-gone"})


def test_built_in_molecules_cannot_be_deleted_and_say_so_by_code(store: LibraryStore) -> None:
    row = store._conn.execute("SELECT id FROM molecules WHERE source = 'prebuilt' LIMIT 1").fetchone()
    with pytest.raises(RpcError) as err:
        store.delete(row["id"])
    assert (err.value.code, err.value.data) == (CONFLICT, {"code": "LIBRARY_READ_ONLY", "id": row["id"]})
    assert store.load(row["id"])["id"] == row["id"], "still there"


@pytest.mark.parametrize(("z", "symbol"), [(0, None), (119, None), (None, "Xx"), (None, "")])
def test_an_unknown_element_is_named_by_code(z: int | None, symbol: str | None) -> None:
    with pytest.raises(RpcError) as err:
        elements.get(z=z, symbol=symbol)
    assert (err.value.code, err.value.data) == (NOT_FOUND, {"code": "ELEMENT_NOT_FOUND", "z": z, "symbol": symbol})


@pytest.mark.parametrize("checkpoint", ["", "../../etc/passwd", "ABCDEF" * 6, "0" * 31, "0" * 33])
def test_a_checkpoint_never_stored_here_reads_as_a_wavefunction_no_longer_kept(checkpoint: str) -> None:
    """An id that is not one this engine writes (a document from elsewhere, or a forged request) never names a
    file, and the person is told what they can do about it: run the calculation again."""
    with pytest.raises(RpcError) as err:
        engine.checkpoint_path(checkpoint)
    assert err.value.code == INVALID_PARAMS
    assert err.value.data == {"code": "QC_WAVEFUNCTION_GONE"}


def test_a_structure_mmff_cannot_parametrise_is_named_by_code(monkeypatch: pytest.MonkeyPatch) -> None:
    """MMFF94 has parameters for every bond it can type; the check guards RDKit's answer all the same, and both of
    its failures carry the code the interface translates (the typing failure always did)."""
    mol = Chem.AddHs(Chem.MolFromSmiles("CO"))
    AllChem.EmbedMolecule(mol, randomSeed=7)
    real = AllChem.MMFFGetMoleculeProperties

    class NoBondParameters:
        def __init__(self, props: Any) -> None:
            self._props = props

        def GetMMFFBondStretchParams(self, *_: Any) -> None:
            return None

        def __getattr__(self, name: str) -> Any:
            return getattr(self._props, name)

    monkeypatch.setattr(AllChem, "MMFFGetMoleculeProperties", lambda m, **kw: NoBondParameters(real(m, **kw)))
    with pytest.raises(RpcError) as err:
        openmm_mmff.build_system(mol)
    assert (err.value.code, err.value.data) == (CHEMISTRY_ERROR, {"code": "NO_FF_PARAMS", "atoms": [0, 1]})
    monkeypatch.setattr(AllChem, "MMFFGetMoleculeProperties", lambda m, **kw: None)
    with pytest.raises(RpcError) as err:
        openmm_mmff.build_system(mol)
    assert (err.value.code, err.value.data) == (CHEMISTRY_ERROR, {"code": "NO_FF_PARAMS"})
