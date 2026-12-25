"""Audit loop 48: stored data that is damaged, and two copies of the app at once.

A results cache that SQLite could not read made every property calculation fail, and a cache that could not be
written threw away a finished calculation; a library file that SQLite could not read (a crash or a failing disk
mid-write) made every library request fail, and damage it did not report could list no saved molecules at all.
"""

from __future__ import annotations

import contextlib
import json
import os
import sqlite3
import threading
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from mfcompute import paths
from mfcompute.chem import convert
from mfcompute.data import library
from mfcompute.data.library import LibraryStore, is_damage, open_store
from mfcompute.models import LibraryListParams, LibrarySaveParams
from mfcompute.rpc import RpcError
from mfcompute.sim import properties

ROOT = Path(__file__).resolve().parents[3]
BUNDLE = ROOT / "data" / "molecules" / "library.json"
PAGE = 4096


@pytest.fixture
def data_dir(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[Path]:
    monkeypatch.setenv("MF_DATA_DIR", str(tmp_path))
    paths.user_dir.cache_clear()
    yield tmp_path
    paths.user_dir.cache_clear()


def _connect(target: Path | str, **kwargs: Any) -> contextlib.closing[sqlite3.Connection]:
    """A connection closed when its block ends: a sqlite3 connection's own block only ends a transaction, and
    Windows cannot rename a file that is still open (the damaged library is set aside by renaming it)."""
    return contextlib.closing(sqlite3.connect(target, **kwargs))


def _sqlite_error(cls: type[sqlite3.Error], message: str, code: int) -> sqlite3.Error:
    err = cls(message)
    err.sqlite_errorcode = code  # type: ignore[attr-defined]
    return err


# -- the results cache -----------------------------------------------------------------------------------


def test_a_damaged_results_cache_is_replaced_not_fatal(data_dir: Path) -> None:
    cache = data_dir / "results-cache.sqlite"
    cache.write_bytes(b"this is not a database " * 200)
    assert properties._cached("key") is None, "a cache SQLite cannot read is passed by"
    assert not cache.exists(), "and removed: it is only a cache"
    properties._keep("key", {"properties": {"x": 1}})
    assert properties._cached("key") == {"properties": {"x": 1}}, "a new one is started"


def test_a_cache_that_cannot_be_written_costs_nothing_but_time(data_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    properties._keep("kept", {"a": 1})
    full = _sqlite_error(sqlite3.OperationalError, "database or disk is full", 13)
    monkeypatch.setattr(properties, "_open_cache", lambda: (_ for _ in ()).throw(full))
    properties._keep("lost", {"b": 2})  # no exception: the finished result is still returned
    assert properties._cached("lost") is None
    monkeypatch.undo()
    assert properties._cached("kept") == {"a": 1}, "a cache that is only busy or full is left as it is"


def test_a_cache_held_by_another_copy_is_waited_for_then_passed_by_never_removed(data_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    properties._keep("k", {"a": 1})
    locked = _sqlite_error(sqlite3.OperationalError, "database is locked", 5)
    monkeypatch.setattr(properties, "_open_cache", lambda: (_ for _ in ()).throw(locked))
    assert properties._cached("k") is None
    assert (data_dir / "results-cache.sqlite").exists()


def test_a_damaged_cache_entry_is_a_miss(data_dir: Path) -> None:
    properties._keep("k", {"a": 1})
    with _connect(data_dir / "results-cache.sqlite") as conn, conn:
        conn.execute("UPDATE results SET payload = '{\"trunc' WHERE key = 'k'")
        conn.execute("INSERT INTO results VALUES ('list', 0, '[1, 2]')")
    assert properties._cached("k") is None
    assert properties._cached("list") is None, "only an object is a result"


def test_property_calculations_run_with_a_damaged_cache(data_dir: Path) -> None:
    (data_dir / "results-cache.sqlite").write_bytes(b"SQLite format 2\x00" + b"\x01" * 2000)
    water = convert.parse("smiles", "O", name="water")[0]
    from mfcompute.jobs import JobContext
    from mfcompute.models import PropertiesParams

    out = properties.run(PropertiesParams(molecule=water, level="fast"), JobContext("j"))
    assert out["properties"]["molecularWeight"]["value"] == pytest.approx(18.015, abs=0.01)
    again = properties.run(PropertiesParams(molecule=water, level="fast"), JobContext("j2"))
    assert {"code": "cached", "params": {}} in again["warningCodes"], "the new cache serves the next run"


def test_a_result_is_kept_for_the_structure_and_not_for_its_inchikey(data_dir: Path) -> None:
    """Audit round 58 (1.0.x too): the cache knew a molecule by its InChIKey, which its conformers share, and its tautomers. Gauche butane,
    run after the anti form, got that one's energies and its geometry."""
    from rdkit import Chem
    from rdkit.Chem import AllChem, rdMolTransforms

    from mfcompute.jobs import JobContext
    from mfcompute.models import Molecule, PropertiesParams

    def run(molecule: Molecule) -> tuple[dict, bool]:
        out = properties.run(PropertiesParams(molecule=molecule, level="fast"), JobContext("j"))
        return out, {"code": "cached", "params": {}} in out["warningCodes"]

    butane = Chem.AddHs(Chem.MolFromSmiles("CCCC"))
    AllChem.EmbedMolecule(butane, randomSeed=7)
    energy = {}
    for angle in (180.0, 60.0):
        rdMolTransforms.SetDihedralDeg(butane.GetConformer(), 0, 1, 2, 3, angle)
        out, cached = run(convert.from_rdkit(butane, name="butane"))
        found = rdMolTransforms.GetDihedralDeg(convert.to_rdkit(out["geometry"]).GetConformer(), 0, 1, 2, 3)
        assert not cached and abs(found - angle) < 10
        energy[angle] = out["properties"]["potentialEnergy"]["value"]
    assert energy[60.0] - energy[180.0] == pytest.approx(0.78, abs=0.03)  # MMFF94, kcal/mol

    neutral, zwitterion = (convert.parse("smiles", smiles)[0] for smiles in ("NCC(=O)O", "[NH3+]CC(=O)[O-]"))
    assert neutral.meta.inchikey == zwitterion.meta.inchikey
    first, second = run(neutral)[0], run(zwitterion)[0]
    assert abs(first["properties"]["dipoleMoment"]["value"] - second["properties"]["dipoleMoment"]["value"]) > 2 or first["geometry"].bonds != second["geometry"].bonds

    # The same structure under another name: the kept result, with the name that it has now.
    again, cached = run(neutral.model_copy(update={"id": "now", "name": "Glycine", "props": {"note": "mine"}}))
    assert cached and again["properties"]["molecularWeight"] == first["properties"]["molecularWeight"]
    assert (again["geometry"]["id"], again["geometry"]["name"], again["geometry"]["props"]) == ("now", "Glycine", {"note": "mine"})
    Molecule.model_validate(again["geometry"])


# -- the library -----------------------------------------------------------------------------------------


def _library_with_saved(db: Path, smiles: list[str]) -> str:
    """A library holding ``smiles`` as saved molecules and one favourite built-in molecule; returns its id."""
    from mfcompute.chem import depict

    store = LibraryStore(db, BUNDLE)
    for smi in smiles:
        molecule = convert.parse("smiles", smi, name=f"mine {smi}")[0]
        layout = depict.layout_2d(convert.to_rdkit(molecule))
        store.save(LibrarySaveParams(molecule=molecule, layout2d=layout, overwrite=True))
    favourite = str(store.list(LibraryListParams(source="prebuilt", limit=1))["items"][0]["id"])
    store.favorite(favourite, True)
    store.close()
    return favourite


SAVED = ["CCO", "CCN", "c1ccccc1O", "CCCCCCCCCCCCCCCCCCCCO", "OCC(O)C(O)CO"]


def test_a_library_file_that_is_not_a_database_is_set_aside_and_a_new_one_started(data_dir: Path) -> None:
    db = data_dir / "library.sqlite"
    damaged = b"SQLite format 2\x00" + os.urandom(8000)
    db.write_bytes(damaged)
    store = open_store(db, BUNDLE)
    listing = store.list(LibraryListParams(source="prebuilt", limit=1))
    assert listing["total"] > 100, "the built-in molecules are back"
    assert listing["recovered"]["kept"] == 0
    aside = Path(listing["recovered"]["file"])
    assert aside.parent == data_dir and aside.name.startswith("library-damaged-") and aside.suffix == ".sqlite"
    assert aside.read_bytes() == damaged, "the damaged file is kept as it was, never deleted"
    assert store.save(LibrarySaveParams(molecule=convert.parse("smiles", "CCO", name="new")[0], overwrite=True))["saved"]


def test_saved_molecules_and_favourites_are_read_back_from_a_damaged_index(data_dir: Path) -> None:
    db = data_dir / "library.sqlite"
    favourite = _library_with_saved(db, SAVED)
    with _connect(db) as conn, conn:
        # edited since: the first saved is now the most recent, unlike the order the rows were written in
        conn.execute("UPDATE molecules SET updated = 2000000000 - rowid WHERE source = 'user'")
        root = conn.execute("SELECT rootpage FROM sqlite_master WHERE name = 'idx_molecules_category'").fetchone()[0]
    data = bytearray(db.read_bytes())
    data[(root - 1) * PAGE:root * PAGE] = os.urandom(PAGE)
    db.write_bytes(bytes(data))
    with pytest.raises(library.LibraryDamaged):  # SQLite's own check finds it, before anything is written to it
        LibraryStore(db, BUNDLE, check=True)
    with _connect(f"{db.as_uri()}?mode=ro", uri=True) as conn:
        drawings = dict(conn.execute("SELECT name, layout2d FROM molecules WHERE source = 'user'").fetchall())
        recent = [r[0] for r in conn.execute("SELECT name FROM molecules WHERE source = 'user' ORDER BY updated DESC")]
    store = open_store(db, BUNDLE)
    mine = store.list(LibraryListParams(source="user"))
    assert sorted(item["name"] for item in mine["items"]) == sorted(f"mine {s}" for s in SAVED)
    assert mine["recovered"]["kept"] == len(SAVED)
    assert [i["id"] for i in store.list(LibraryListParams(favoritesOnly=True))["items"]] == [favourite]
    assert store.list(LibraryListParams(query="mine"))["total"] == len(SAVED), "search works again (its index is rebuilt)"
    assert [i["name"] for i in store.list(LibraryListParams(source="user", sort="recent"))["items"]] == recent, "in the order they were saved"
    for item in mine["items"]:
        entry = store.load(item["id"])
        assert entry["molecule"]["atoms"] and entry["layout2d"] == json.loads(drawings[item["name"]]), "each comes back whole, with its drawing"


def test_saved_molecules_on_undamaged_pages_survive_damage_to_the_table(data_dir: Path) -> None:
    db = data_dir / "library.sqlite"
    _library_with_saved(db, SAVED)
    with _connect(db) as conn:
        try:
            pages = conn.execute("SELECT pageno FROM dbstat WHERE name = 'molecules' AND pagetype = 'leaf' ORDER BY pageno").fetchall()
        except sqlite3.OperationalError:
            pytest.skip("this SQLite has no dbstat table to find a page of the molecules table")
        saved_pages = {conn.execute("SELECT rowid FROM molecules WHERE id = ?", (r[0],)).fetchone()[0]
                       for r in conn.execute("SELECT id FROM molecules WHERE source = 'user'")}
    assert saved_pages and len(pages) > 3
    # a leaf page of built-in molecules in the middle of the table: a scan straight through stops there
    victim = pages[len(pages) // 2][0]
    data = bytearray(db.read_bytes())
    data[(victim - 1) * PAGE:victim * PAGE] = os.urandom(PAGE)
    db.write_bytes(bytes(data))
    store = open_store(db, BUNDLE)
    mine = store.list(LibraryListParams(source="user"))
    assert mine["total"] == len(SAVED), "the saved molecules on other pages are read row by row"


@pytest.mark.skipif(not Path("/proc/self/fd").is_dir(), reason="reads the open files from /proc")
def test_a_damaged_file_is_not_left_open(data_dir: Path) -> None:
    """Windows cannot rename a file this process still has open: a failed open closes it before it is set aside."""
    db = data_dir / "library.sqlite"
    db.write_bytes(b"not a database" * 400)
    with pytest.raises(sqlite3.DatabaseError):
        LibraryStore(db, BUNDLE, check=True)
    held = [os.readlink(f"/proc/self/fd/{fd}") for fd in os.listdir("/proc/self/fd") if os.path.exists(f"/proc/self/fd/{fd}")]
    assert str(db) not in held


def test_an_undamaged_library_opens_as_it_is(data_dir: Path) -> None:
    db = data_dir / "library.sqlite"
    _library_with_saved(db, SAVED)
    before = db.read_bytes()
    store = open_store(db, BUNDLE)
    listing = store.list(LibraryListParams(source="user"))
    assert listing["total"] == len(SAVED) and "recovered" not in listing
    assert not list(data_dir.glob("library-damaged-*"))
    store.close()
    assert db.read_bytes() == before


def test_a_damaged_library_another_copy_holds_open_is_reported_and_left_alone(data_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    db = data_dir / "library.sqlite"
    damaged = b"\x00" * 100 + os.urandom(4000)
    db.write_bytes(damaged)

    def refuse(*_: Any) -> None:
        raise PermissionError("The process cannot access the file because it is being used by another process")

    monkeypatch.setattr(library.os, "replace", refuse)
    with pytest.raises(RpcError) as err:
        open_store(db, BUNDLE)
    assert err.value.data["code"] == "LIBRARY_DAMAGED_IN_USE"
    assert "another process" in err.value.data["detail"]
    assert db.read_bytes() == damaged


def test_damage_found_during_a_request_is_named_and_the_next_request_recovers(data_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(library, "_STORE", None)  # this test's own store, and none left behind for others
    store = library.STORE()
    malformed = _sqlite_error(sqlite3.DatabaseError, "database disk image is malformed", 11)

    class Failing:
        def execute(self, *_: Any) -> Any:
            raise malformed

    real = store._conn
    store._conn = Failing()  # type: ignore[assignment]
    with pytest.raises(RpcError) as err:
        store.list(LibraryListParams())
    assert err.value.data == {"code": "LIBRARY_DAMAGED"}
    assert store.damaged
    store._conn = real
    fresh = library.STORE()
    assert fresh is not store and not fresh.damaged
    assert fresh.list(LibraryListParams(limit=1))["total"] > 100
    fresh.close()


def test_only_unreadable_files_count_as_damage() -> None:
    assert is_damage(_sqlite_error(sqlite3.DatabaseError, "file is not a database", 26))
    assert is_damage(_sqlite_error(sqlite3.DatabaseError, "database disk image is malformed", 11))
    assert is_damage(library.LibraryDamaged("Tree 3 page 3"))
    assert not is_damage(_sqlite_error(sqlite3.OperationalError, "database is locked", 5)), "another copy writing"
    assert not is_damage(_sqlite_error(sqlite3.OperationalError, "database or disk is full", 13))
    assert not is_damage(_sqlite_error(sqlite3.OperationalError, "attempt to write a readonly database", 8))
    assert not is_damage(_sqlite_error(sqlite3.IntegrityError, "CHECK constraint failed", 19))
    assert not is_damage(ValueError("x"))


def test_the_recovery_notice_lasts_a_week(data_dir: Path) -> None:
    db = data_dir / "library.sqlite"
    db.write_bytes(b"garbage" * 1000)
    store = open_store(db, BUNDLE)
    assert store.recovery_notice() is not None
    with store._conn:
        row = store._conn.execute("SELECT value FROM meta WHERE key='recovered'").fetchone()
        notice = json.loads(row[0])
        notice["at"] -= library.RECOVERY_NOTICE_DAYS * 86400 + 1
        store._conn.execute("UPDATE meta SET value = ? WHERE key = 'recovered'", (json.dumps(notice),))
    assert store.recovery_notice() is None
    assert "recovered" not in store.list(LibraryListParams(limit=1))


def test_two_copies_of_the_app_save_to_one_library_at_once(data_dir: Path) -> None:
    """Each copy of the app has its own engine and connection to the same file; SQLite's lock makes them wait
    their turn (up to five seconds), never fail, and each sees what the other saved."""
    db = data_dir / "library.sqlite"
    first, second = LibraryStore(db, BUNDLE), LibraryStore(db, BUNDLE)
    errors: list[BaseException] = []

    def save_chains(store: LibraryStore, lengths: range) -> None:
        try:
            for n in lengths:
                store.save(LibrarySaveParams(molecule=convert.parse("smiles", "C" * n + "O", name=f"chain {n}")[0], overwrite=True))
        except BaseException as exc:  # reported below
            errors.append(exc)

    threads = [threading.Thread(target=save_chains, args=(first, range(1, 16))),
               threading.Thread(target=save_chains, args=(second, range(16, 31)))]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors, errors
    for store in (first, second):
        names = {i["name"] for i in store.list(LibraryListParams(source="user"))["items"]}
        assert names == {f"chain {n}" for n in range(1, 31)}
        store.close()
