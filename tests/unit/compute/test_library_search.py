"""Audit round 60: the library's search. In the web edition no name with a hyphen, a comma or a bracket was found when typed in full
("L-Alanine", "1,3-Butadiene", "(S)-Nicotine"), nor most SMILES. The desktop did not find Vietnamese names without their accents,
Russian ones by "е" for "ё", nor a word inside a Chinese, Japanese, Korean or Thai name. Both now compare words by one rule
(tests/fixtures/library_search.json holds it; library-search.test.ts checks the web edition)."""

import json
import sqlite3
import time
from pathlib import Path

import pytest

from mfcompute.chem import convert
from mfcompute.data.library import LibraryStore, words
from mfcompute.models import LibraryListParams, LibrarySaveParams

ROOT = Path(__file__).resolve().parents[3]
BUNDLE = ROOT / "data" / "molecules" / "library.json"
CASES = json.loads((ROOT / "tests" / "fixtures" / "library_search.json").read_text(encoding="utf-8"))


def names(store: LibraryStore, query: str, **more) -> list[str]:
    return [item["name"] for item in store.list(LibraryListParams(query=query, **more))["items"]]


@pytest.fixture
def library(tmp_path):
    """The built-in library, and saved molecules with the names of the fixture."""
    store = LibraryStore(tmp_path / "library.sqlite", BUNDLE)
    for k, name in enumerate(CASES["names"]):
        molecule = convert.parse("smiles", "C" * (k + 11), embed3d=False)[0].model_copy(update={"name": name})
        store.save(LibrarySaveParams(molecule=molecule, tags=["ผ้าไหม", "own"]))
    yield store
    store.close()


@pytest.mark.parametrize("text", CASES["words"])
def test_words(text):
    assert words(text) == CASES["words"][text]


@pytest.mark.parametrize("query", CASES["found"])
def test_what_is_typed_finds_the_saved_molecules(library, query):
    assert names(library, query, source="user") == CASES["found"][query]


def test_every_entry_is_found_by_its_name_its_formula_and_its_smiles(library):
    entries = library.list(LibraryListParams(limit=500, source="prebuilt"))["items"]
    assert len(entries) == 187
    for entry in entries:
        for text in (entry["name"], entry["name"].upper(), entry["formula"], entry["smiles"]):
            assert entry["name"] in names(library, text), text


def test_tags_and_families_are_searched_but_a_phrase_stays_in_one_of_them(library):
    assert sorted(names(library, "ไหม")) == sorted(CASES["names"])
    assert names(library, "hydrocarbon own nuoc") == ["Nước cất"]
    assert names(library, "own-hydrocarbon") == []  # the tag's last word and the family's first


def test_long_texts_are_searched_without_an_error(library):
    started = time.monotonic()
    assert names(library, " ".join(f"word{k}" for k in range(20_000))) == []
    assert names(library, "C" * 200_000) == []
    assert names(library, "own " * 5_000, source="user") != []
    assert time.monotonic() - started < 20


def test_a_library_of_an_older_version_is_searched_too(tmp_path, library):
    """Versions before 2.0.0 write no words, and they can be used again on the same library in between."""
    path = tmp_path / "library.sqlite"
    library.close()
    old = sqlite3.connect(path)
    old.executescript("DROP TABLE molecule_words;"
                      "CREATE VIRTUAL TABLE molecules_fts USING fts5(id UNINDEXED, name, formula, smiles, tags, category, tokenize='unicode61');")
    old.close()
    store = LibraryStore(path, BUNDLE)
    assert names(store, "酸", source="user") == ["水杨酸"]
    assert "Water" in names(store, "water")
    store.close()

    old = sqlite3.connect(path)
    old.execute("UPDATE molecules SET name = 'Khí hiếm', updated = updated + 1 WHERE name = '水杨酸'")
    old.execute("UPDATE molecules SET tags = '{broken', updated = updated + 1 WHERE name = 'アセトン'")
    old.execute("DELETE FROM molecules WHERE name = 'Énergie'")
    old.commit()
    old.close()
    store = LibraryStore(path, BUNDLE)
    count = store._conn.execute("SELECT (SELECT COUNT(*) FROM molecule_words), (SELECT COUNT(*) FROM molecules)").fetchone()
    assert count[0] == count[1]
    found = {q: [r[0] for r in store._conn.execute("SELECT m.name FROM molecules m JOIN molecule_words w ON w.id = m.id WHERE instr(w.words, ?)", (words(q),))]
             for q in ("khi hiem", "酸", "セト", "energie")}
    assert found == {"khi hiem": ["Khí hiếm"], "酸": [], "セト": ["アセトン"], "energie": []}
    store.close()


def test_a_deleted_molecule_leaves_no_words(library):
    entry = library.list(LibraryListParams(query="nuoc"))["items"][0]
    library.delete(entry["id"])
    assert names(library, "nuoc") == []
    assert library._conn.execute("SELECT COUNT(*) FROM molecule_words WHERE id = ?", (entry["id"],)).fetchone()[0] == 0
