"""Persistent molecule library (SQLite): bundled prebuilt molecules and user molecules."""

from __future__ import annotations

import contextlib
import functools
import hashlib
import itertools
import json
import logging
import math
import os
import re
import sqlite3
import threading
import time
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
from pydantic import ValidationError

from .. import paths
from ..chem import convert
from ..chem.xyz import METALS
from ..jobs import JobContext
from ..models import (
    LibraryExportParams,
    LibraryImportParams,
    LibraryListParams,
    LibrarySaveParams,
    Molecule,
    single_line,
)
from ..progress import say
from ..rpc import CONFLICT, INTERNAL_ERROR, INVALID_PARAMS, NOT_FOUND, RpcError
from .categorize import CATEGORIES, CATEGORY_IDS, categorize

#: The marks of a mirror image, a sugar's form, a straight chain or a nitrogen atom, which people leave out or write: "ibuprofen" is
#: (S)-Ibuprofen in the library, "glucose" beta-D-Glucose, "n-hexane" Hexane, "dimethylformamide" N,N-Dimethylformamide.
NAME_FORM = re.compile(r"(?<![\w,-])(?:\([rs]\)|[ld]|beta-d|n(?:,n)?)-")
#: Words beside a substance's name that the library's names go without.
_KIND = {"anion", "cation", "compound", "gas", "ion", "liquid", "molecule", "solution"}


def comparable(text: str) -> str:
    """How names are compared: NFKC, case-folded, with single spaces."""
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", text)).casefold()


def name_words(name: str) -> list[str]:
    """The words of a substance's name that tell it from others: "chloride ion" is Chloride."""
    return [word for word in re.findall(r"\w+", NAME_FORM.sub("", comparable(name))) if word not in _KIND]


#: Letters that take accents (Latin and Cyrillic), and those of scripts written without spaces between words (Thai to Khmer, Chinese,
#: Japanese; Korean, whose names of substances run together). Ranges as in ui/src/lib/search.ts.
_ACCENTED = re.compile("[\u00c0-\u024f\u1e00-\u1eff\u0400-\u04ff]")
_UNSPACED = re.compile("[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\U00020000-\U0003ffff]")


def words(text: str) -> str:
    """The words of a text as the library's search compares them, a space before each; ``words`` in ui/src/lib/search.ts for the web
    edition. Lower case, no accents on Latin and Cyrillic letters, wide and other forms of a character as the plain one. A letter of a
    script without spaces is a word of its own, so what is typed is found wherever it stands in a name: "酸" in "水杨酸"."""
    def plain(letter: re.Match[str]) -> str:
        parts = unicodedata.normalize("NFD", letter[0])
        return "d" if parts == "đ" else "".join(c for c in parts if unicodedata.category(c)[0] != "M")

    out, before = [], ""
    for ch in _ACCENTED.sub(plain, "".join(c.lower() for c in unicodedata.normalize("NFKC", text))):
        kind = unicodedata.category(ch)[0]
        if kind == "M":  # stays with its letter
            out += [ch] if before else []
            continue
        kind = "" if kind not in "LN" else "alone" if _UNSPACED.match(ch) else "spaced"
        out += [ch] if kind == before == "spaced" else [" ", ch] if kind else []
        before = kind
    return "".join(out)


Entries = list[dict[str, Any]]
#: By InChIKey: each entry that has it (id, name and source), the elements of its atoms and where they are.
Places = dict[str, list[tuple[dict[str, Any], list[str], np.ndarray]]]
#: Å. Rounding, as in an SDF file, moves an atom by less.
SAME_PLACE = 0.01


def _placed(molecule: dict[str, Any]) -> tuple[list[str], np.ndarray]:
    atoms = molecule["atoms"]
    return [a["el"] for a in atoms], np.array([(a["x"], a["y"], a["z"]) for a in atoms], dtype=float).reshape(-1, 3)


def _opposite(molecule: dict[str, Any]) -> list[tuple[str, ...]]:
    """The pairs of ligand atoms that stand opposite each other at a metal: what cisplatin and transplatin differ in."""
    (elements, at), pairs = _placed(molecule), []
    for metal in (i for i, el in enumerate(elements) if convert.element_number(el) in METALS):
        around = [bond["b"] if bond["a"] == metal else bond["a"] for bond in molecule["bonds"] if metal in (bond["a"], bond["b"])]
        for j, k in itertools.combinations(around, 2):
            u, v = at[j] - at[metal], at[k] - at[metal]
            if u @ v < -0.7 * np.linalg.norm(u) * np.linalg.norm(v):  # over 134°
                pairs.append(tuple(sorted((elements[j], elements[k]))))
    return sorted(pairs)


SCHEMA = """
CREATE TABLE IF NOT EXISTS molecules (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    formula TEXT NOT NULL,
    inchikey TEXT,
    smiles TEXT,
    category TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('prebuilt', 'user')),
    created TEXT NOT NULL,
    updated REAL NOT NULL,
    favorite INTEGER NOT NULL DEFAULT 0,
    tags TEXT NOT NULL DEFAULT '[]',
    molecule TEXT NOT NULL,
    layout2d TEXT,
    descriptors TEXT,
    wedges TEXT
);
CREATE INDEX IF NOT EXISTS idx_molecules_inchikey ON molecules(inchikey);
CREATE INDEX IF NOT EXISTS idx_molecules_category ON molecules(category);
CREATE TABLE IF NOT EXISTS molecule_words (id TEXT PRIMARY KEY, updated REAL NOT NULL, words TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
"""

log = logging.getLogger(__name__)

# SQLite's primary result codes for a file it cannot read as a database: damaged pages, or no database at all.
# Anything else (a lock held by another copy of the app, a full disk, a read-only folder) is not damage.
_SQLITE_CORRUPT, _SQLITE_NOTADB = 11, 26
# How long the reader is told about a library that was set aside (library.list's "recovered").
RECOVERY_NOTICE_DAYS = 7


class LibraryDamaged(Exception):
    """SQLite's own check found the library file damaged."""


def is_damage(exc: BaseException) -> bool:
    return isinstance(exc, LibraryDamaged) or (
        isinstance(exc, sqlite3.DatabaseError) and (getattr(exc, "sqlite_errorcode", 0) & 0xFF) in (_SQLITE_CORRUPT, _SQLITE_NOTADB))


def _guarded[**P, R](method: Callable[P, R]) -> Callable[P, R]:
    """A library request that finds the file damaged marks the store so: the next request opens it again, sets
    the damaged file aside and starts a new library (open_store); this one says what happened."""
    @functools.wraps(method)
    def wrapper(*args: P.args, **kwargs: P.kwargs) -> R:
        try:
            return method(*args, **kwargs)
        except Exception as exc:
            if not is_damage(exc):
                raise
            store = args[0]
            if isinstance(store, LibraryStore):
                store.damaged = True
            log.warning("library file damaged: %s", exc)
            raise RpcError(INTERNAL_ERROR, "The library file is damaged", {"code": "LIBRARY_DAMAGED"}) from None
    return wrapper


# Fixed SQL fragments chosen by a validated enum (never built from user text).
_WEIGHT = "json_extract(m.descriptors, '$.molecularWeight')"
ORDER = {
    "default": "m.source DESC, m.name COLLATE NOCASE",
    "name": "m.name COLLATE NOCASE",
    "recent": "m.updated DESC, m.name COLLATE NOCASE",
    "weight": f"{_WEIGHT} IS NULL, {_WEIGHT}, m.name COLLATE NOCASE",
}


def _valid_layout(layout: Any, n_atoms: int) -> bool:
    """A 2D layout is kept only if it has one finite (x, y) pair per atom; otherwise the UI lays it out."""
    return (isinstance(layout, list) and len(layout) == n_atoms and all(
        isinstance(p, list) and len(p) == 2 and all(isinstance(v, (int, float)) and math.isfinite(v) for v in p) for p in layout))


# What an imported entry may bring along with its molecule (as the web edition takes it, ui/src/lite/engine/library.ts).
MAX_TAGS, MAX_TAG_LENGTH = 32, 64


@dataclass(frozen=True)
class ImportedEntry:
    """A molecule of a library file, with the 2D drawing, tags and favourite mark a JSON export keeps for it."""

    molecule: Molecule
    layout2d: list[list[float]] | None = None
    tags: list[str] = field(default_factory=list)
    favorite: bool = False


def _imported_layout(value: Any, atoms: int) -> list[list[float]] | None:
    """A 2D drawing as an export wrote it: one finite [x, y] per atom, else None (a new one is drawn)."""
    if not isinstance(value, list) or len(value) != atoms:
        return None
    points: list[list[float]] = []
    for point in value:
        # NaN and the infinities fail the comparison, so the bound also refuses numbers that are not finite.
        if (not isinstance(point, list) or len(point) != 2
                or not all(isinstance(v, (int, float)) and not isinstance(v, bool) and abs(v) < 1e6 for v in point)):
            return None
        points.append([float(point[0]), float(point[1])])
    return points


def _imported_tags(value: Any) -> list[str]:
    """Tags as an export wrote them: single-line text of up to 64 characters each, at most 32, no repeats."""
    tags: list[str] = []
    for tag in value if isinstance(value, list) else []:
        text = single_line(tag)[:MAX_TAG_LENGTH] if isinstance(tag, str) else ""
        if text and text not in tags and len(tags) < MAX_TAGS:
            tags.append(text)
    return tags


def imported_entries(data: str) -> list[ImportedEntry]:
    """The entries of a library JSON file (an export, or a list of molecules): each molecule validated as the web
    edition validates it, so neither imports half a molecule, with the drawing, tags and favourite mark an export
    kept for it (left out where they are not as an export writes them)."""
    molecules = imported_molecules(data)
    payload = json.loads(data)
    items = payload["molecules"] if isinstance(payload, dict) and "molecules" in payload else payload
    entries: list[ImportedEntry] = []
    for molecule, item in zip(molecules, items, strict=True):
        extra = item if isinstance(item, dict) and "molecule" in item else {}
        entries.append(ImportedEntry(molecule, _imported_layout(extra.get("layout2d"), len(molecule.atoms)),
                                     _imported_tags(extra.get("tags")), extra.get("favorite") is True))
    return entries


def imported_molecules(data: str) -> list[Molecule]:
    """The molecules of a library JSON file (an export, or a list of molecules), validated as the web
    edition validates them (ui/src/lite/engine/library.ts), so neither imports half a molecule."""
    try:
        payload = json.loads(data)
    except (ValueError, RecursionError):
        raise RpcError(INVALID_PARAMS, "The file is not valid JSON", {"code": "IMPORT_NOT_JSON"}) from None
    items = payload["molecules"] if isinstance(payload, dict) and "molecules" in payload else payload
    if not isinstance(items, list):
        raise RpcError(INVALID_PARAMS, "The file holds no list of molecules", {"code": "IMPORT_NO_MOLECULES"})
    if len(items) > convert.MAX_RECORDS:
        raise RpcError(INVALID_PARAMS, f"The file has more than {convert.MAX_RECORDS:,} molecules; split it into smaller files",
                       {"code": "TOO_MANY_RECORDS", "format": "json", "limit": convert.MAX_RECORDS})
    molecules: list[Molecule] = []
    for index, item in enumerate(items):
        candidate = item["molecule"] if isinstance(item, dict) and "molecule" in item else item
        try:
            molecule = Molecule.model_validate(candidate)
        except ValidationError as exc:
            issue = exc.errors()[0]
            where = ".".join(str(part) for part in issue["loc"])
            detail = f"{where}: {issue['msg']}" if where else str(issue["msg"])
            raise RpcError(INVALID_PARAMS, f"Molecule {index + 1} in the file is not valid: {detail}",
                           {"code": "IMPORT_INVALID_MOLECULE", "position": index + 1, "detail": detail}) from None
        self_bond = next((bond for bond in molecule.bonds if bond.a == bond.b), None)
        if self_bond is not None:
            detail = f"bond {self_bond.a}-{self_bond.b} does not join two atoms"
            raise RpcError(INVALID_PARAMS, f"Molecule {index + 1} in the file is not valid: {detail}",
                           {"code": "IMPORT_INVALID_MOLECULE", "position": index + 1, "detail": detail})
        molecules.append(molecule)
    return molecules


class LibraryStore:
    def __init__(self, db_path: Path, bundle_path: Path, *, check: bool = False) -> None:
        """Open (or create) the library at ``db_path``. With ``check``, SQLite's quick check runs first and a
        damaged file raises LibraryDamaged before anything is written to it."""
        self._lock = threading.Lock()
        self.damaged = False
        self._conn = sqlite3.connect(db_path, check_same_thread=False)
        try:
            self._conn.row_factory = sqlite3.Row
            if check:
                problems = [str(row[0]) for row in self._conn.execute("PRAGMA quick_check(3)").fetchall()]
                if problems != ["ok"]:
                    raise LibraryDamaged(" ".join(" ".join(problems).split())[:300])
            self._conn.executescript(SCHEMA)
            columns = {row["name"] for row in self._conn.execute("PRAGMA table_info(molecules)")}
            if "wedges" not in columns:  # databases created before stereo wedges were stored
                with contextlib.suppress(sqlite3.OperationalError):  # another app instance migrated first
                    self._conn.execute("ALTER TABLE molecules ADD COLUMN wedges TEXT")
                self._conn.execute("DELETE FROM meta WHERE key='prebuiltVersion'")
            self._bundle_path = bundle_path
            self._sync_prebuilt()
            self._sync_words()
        except BaseException:
            self._conn.close()  # a file still open here could not be set aside on Windows
            raise

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # -- prebuilt molecules ----------------------------------------------------------------
    def _sync_prebuilt(self) -> None:
        if not self._bundle_path.exists():
            return
        raw = self._bundle_path.read_bytes()
        bundle = json.loads(raw.decode("utf-8"))
        # Keyed on the content hash, not just the version label, so any corrected bundle shipped
        # with an update replaces the stored prebuilt set (favourites are kept).
        version = f"{bundle.get('version')}+{hashlib.sha256(raw).hexdigest()[:16]}"
        row = self._conn.execute("SELECT value FROM meta WHERE key='prebuiltVersion'").fetchone()
        if row and row["value"] == version:
            return
        with self._lock, self._conn:
            favourites = {r["id"] for r in self._conn.execute("SELECT id FROM molecules WHERE source='prebuilt' AND favorite=1")}
            self._conn.execute("DELETE FROM molecules WHERE source='prebuilt'")
            for entry in bundle["molecules"]:
                mol = entry["molecule"]
                self._insert(mol, layout=entry.get("layout2d"), tags=entry.get("tags", []), descriptors=entry.get("descriptors"),
                             favorite=mol["id"] in favourites, wedges=entry.get("wedges"))
            self._conn.execute("INSERT OR REPLACE INTO meta VALUES ('prebuiltVersion', ?)", (version,))

    def _sync_words(self) -> None:
        """Make the words of every entry agree with it: versions before 2.0.0 keep none (and fill an index that nothing reads here,
        molecules_fts)."""
        with self._lock, self._conn:
            self._conn.execute("DELETE FROM molecule_words WHERE id NOT IN (SELECT id FROM molecules)")
            for row in self._conn.execute("SELECT m.id, m.updated, m.name, m.formula, m.smiles, m.tags, m.category FROM molecules m"
                                          " LEFT JOIN molecule_words w ON w.id = m.id AND w.updated = m.updated WHERE w.id IS NULL").fetchall():
                try:
                    tags = [str(tag) for tag in json.loads(row["tags"])]
                except (TypeError, ValueError):
                    tags = []  # not written by this app
                self._index(row["id"], row["updated"], row["name"], row["formula"], row["smiles"], tags, row["category"])

    def _index(self, mol_id: str, updated: float, name: str, formula: str, smiles: str | None, tags: list[str], category: str) -> None:
        found_by = "\n".join(words(str(text)) for text in (name, formula, smiles or "", *tags, category))
        self._conn.execute("INSERT OR REPLACE INTO molecule_words VALUES (?,?,?)", (mol_id, updated, found_by))

    def _insert(self, mol: dict[str, Any], *, layout: Any, tags: list[str], descriptors: Any, favorite: bool,
                wedges: Any = None, updated: float | None = None) -> None:
        meta = mol.get("meta", {})
        layout = layout if _valid_layout(layout, len(mol.get("atoms", []))) else None
        wedges = wedges if layout is not None and isinstance(wedges, list) else None
        updated = updated or time.time()
        self._conn.execute(
            "INSERT OR REPLACE INTO molecules (id, name, formula, inchikey, smiles, category, source, created, updated, favorite,"
            " tags, molecule, layout2d, descriptors, wedges) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (mol["id"], mol.get("name", ""), mol.get("formula", ""), meta.get("inchikey"), meta.get("smiles"),
             meta.get("category") or "other", meta.get("source", "user"), meta.get("created", ""), updated,
             int(favorite), json.dumps(tags), json.dumps(mol), json.dumps(layout) if layout else None,
             json.dumps(descriptors) if descriptors else None, json.dumps(wedges) if wedges else None),
        )
        self._index(mol["id"], updated, mol.get("name", ""), mol.get("formula", ""), meta.get("smiles"), tags, meta.get("category") or "other")

    # -- queries -------------------------------------------------------------------------------
    @staticmethod
    def _summary(row: sqlite3.Row) -> dict[str, Any]:
        return {"id": row["id"], "name": row["name"], "formula": row["formula"], "inchikey": row["inchikey"],
                "smiles": row["smiles"], "category": row["category"], "source": row["source"], "favorite": bool(row["favorite"]),
                "tags": json.loads(row["tags"]), "created": row["created"],
                "descriptors": json.loads(row["descriptors"]) if row["descriptors"] else None}

    @_guarded
    def list(self, params: LibraryListParams) -> dict[str, Any]:
        clauses, args = [], []
        if params.query.strip():
            # Each word typed begins a word of the name, the formula, the SMILES, a tag or the family. Signs alone are in none.
            asked = [found for found in map(words, params.query.split()) if found]
            clauses.append("m.id IN (SELECT id FROM molecule_words WHERE NOT EXISTS"
                           " (SELECT 1 FROM json_each(?) WHERE instr(words, value) = 0))" if asked else "0")
            args += [json.dumps(asked)] if asked else []
        if params.category:
            clauses.append("m.category = ?")
            args.append(params.category)
        if params.source != "all":
            clauses.append("m.source = ?")
            args.append(params.source)
        if params.favoritesOnly:
            clauses.append("m.favorite = 1")
        where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
        with self._lock:
            total = self._conn.execute(f"SELECT COUNT(*) FROM molecules m {where}", args).fetchone()[0]
            rows = self._conn.execute(
                f"SELECT * FROM molecules m {where} ORDER BY {ORDER[params.sort]} LIMIT ? OFFSET ?",
                [*args, params.limit, params.offset]).fetchall()
        out: dict[str, Any] = {"total": total, "items": [self._summary(r) for r in rows]}
        notice = self.recovery_notice()
        if notice is not None:
            out["recovered"] = notice
        return out

    def recovery_notice(self) -> dict[str, Any] | None:
        """Where an unreadable library was set aside and how many saved molecules were read from it, for
        RECOVERY_NOTICE_DAYS after it happened (open_store)."""
        with self._lock:
            row = self._conn.execute("SELECT value FROM meta WHERE key='recovered'").fetchone()
        try:
            notice = json.loads(row["value"]) if row else None
            if isinstance(notice, dict) and time.time() - float(notice["at"]) < RECOVERY_NOTICE_DAYS * 86400:
                return {"file": str(notice["file"]), "kept": int(notice["kept"])}
        except (KeyError, TypeError, ValueError):
            pass
        return None

    def restore(self, salvaged: Salvage, *, aside: Path) -> int:
        """Put the molecules read from a damaged library (salvage) into this new one, and note where the
        damaged file was set aside; returns how many saved molecules were kept."""
        kept = 0
        with self._lock, self._conn:
            for row in salvaged.molecules:
                try:
                    molecule = Molecule.model_validate(json.loads(row["molecule"])).model_dump(mode="json")
                    self._insert(molecule, layout=_loads(row.get("layout2d")), tags=_loads(row.get("tags")) or [],
                                 descriptors=_loads(row.get("descriptors")), favorite=bool(row.get("favorite")),
                                 wedges=_loads(row.get("wedges")), updated=float(row.get("updated") or 0) or None)
                    kept += 1
                except (ValueError, TypeError, KeyError, ValidationError, sqlite3.IntegrityError):
                    continue  # this one cannot be read whole: it stays only in the damaged file
            if salvaged.favourites:
                marks = ",".join("?" * len(salvaged.favourites))
                self._conn.execute(f"UPDATE molecules SET favorite=1 WHERE source='prebuilt' AND id IN ({marks})", salvaged.favourites)
            self._conn.execute("INSERT OR REPLACE INTO meta VALUES ('recovered', ?)",
                               (json.dumps({"file": str(aside), "kept": kept, "at": time.time()}),))
        return kept

    @_guarded
    def load(self, mol_id: str) -> dict[str, Any]:
        with self._lock:
            row = self._conn.execute("SELECT * FROM molecules WHERE id = ?", (mol_id,)).fetchone()
        if row is None:
            raise RpcError(NOT_FOUND, "Molecule not found", {"code": "LIBRARY_NOT_FOUND", "id": mol_id})
        return {**self._summary(row), "molecule": json.loads(row["molecule"]),
                "layout2d": json.loads(row["layout2d"]) if row["layout2d"] else None,
                "wedges": json.loads(row["wedges"]) if row["wedges"] else []}

    @_guarded
    def named(self, name: str) -> Entries:
        """The entries with this name, or else those whose names have every word of it: "Diethyl ether" for "ether"."""
        words = name_words(name)
        found = self.list(LibraryListParams(query=" ".join(words), limit=50))["items"] if words else []
        return ([item for item in found if name_words(item["name"]) == words]
                or [item for item in found if set(words) <= set(name_words(item["name"]))])

    @_guarded
    def bundled_name(self, inchikey: str) -> str:
        """The name of the bundled molecule with this structure: the same stereoisomer, or else one with the same connections. "" if there
        is none."""
        with self._lock:
            rows = self._conn.execute("SELECT name, inchikey FROM molecules WHERE source='prebuilt' AND inchikey LIKE ? ORDER BY inchikey = ? DESC",
                                      (f"{inchikey[:14]}-%", inchikey)).fetchall() if len(inchikey) >= 14 else []
        return str(rows[0]["name"]) if rows else ""

    @_guarded
    def categories(self) -> dict[str, Any]:
        with self._lock:
            counts = dict(self._conn.execute("SELECT category, COUNT(*) FROM molecules GROUP BY category").fetchall())
        return {"categories": [{"id": c.id, "row": c.row, "col": c.col, "family": c.family, "count": counts.get(c.id, 0)}
                               for c in CATEGORIES]}

    # -- mutations -----------------------------------------------------------------------------
    @_guarded
    def save(self, params: LibrarySaveParams) -> dict[str, Any]:
        return self._save(params, None)

    def _save(self, params: LibrarySaveParams, places: Places | None) -> dict[str, Any]:
        """``places``: compare where the atoms are, and keep here what was read for that; None: a shape of a molecule counts for all."""
        molecule = params.molecule
        rd = convert.to_rdkit(molecule)
        annotated = convert.annotate(molecule, rd)
        category = annotated.meta.category if annotated.meta.category in CATEGORY_IDS and annotated.meta.category != "other" else categorize(rd)
        from ..chem import descriptors as desc

        summary = {k: v["value"] for k, v in desc.compute_rdkit(rd).items()
                   if k in ("molecularWeight", "logP", "tpsa", "hBondDonors", "hBondAcceptors", "qed")}
        with self._lock, self._conn:
            existing = self._conn.execute("SELECT id, name, source FROM molecules WHERE id = ?", (annotated.id,)).fetchone()
            duplicate = self._duplicate(annotated, places) if annotated.meta.inchikey and not params.overwrite else None
            if duplicate is not None:
                return {"saved": False, "duplicateOf": duplicate, "inchikey": annotated.meta.inchikey}
            if existing is not None and existing["source"] == "prebuilt":
                existing = None  # editing a prebuilt molecule saves a user copy
            mol_id = existing["id"] if existing is not None else annotated.id if annotated.id.startswith("user-") else self._new_id(annotated)
            meta = annotated.meta.model_copy(update={"category": category, "source": "user"})
            final = annotated.model_copy(update={"id": mol_id, "meta": meta})
            self._insert(final.model_dump(mode="json"), layout=params.layout2d, tags=params.tags, descriptors=summary,
                         favorite=params.favorite, wedges=params.wedges)
        if places is not None and annotated.meta.inchikey in places:
            places[annotated.meta.inchikey].append(({"id": mol_id, "name": final.name, "source": "user"}, *_placed(final.model_dump(mode="json"))))
        return {"saved": True, "id": mol_id, "category": category, "molecule": final}

    def _new_id(self, molecule: Molecule) -> str:
        """An id that no entry has. (It ended in the second of the clock, and one saved in the same second as another shape of the same
        molecule, or its mirror image, took that one's place.)"""
        stem, at = f"user-{molecule.meta.inchikey[:14] or molecule.id}", time.time_ns() // 1_000_000
        while self._conn.execute("SELECT 1 FROM molecules WHERE id = ?", (f"{stem}-{at}",)).fetchone():
            at += 1
        return f"{stem}-{at}"

    def _duplicate(self, molecule: Molecule, places: Places | None) -> dict[str, Any] | None:
        """The entry that holds this structure already. Its InChIKey does not say: conformers have one in common, tautomers, an amino
        acid and its zwitterion, cisplatin and transplatin. The SMILES tells tautomers and charges apart, ``_opposite`` most isomers of
        metal complexes, and only the atoms' places tell the rest."""
        key = molecule.meta.inchikey
        if places is None:
            rows, there = self._conn.execute("SELECT id, name, source, molecule FROM molecules WHERE inchikey = ? AND smiles = ? AND id != ?",
                                             (key, molecule.meta.smiles, molecule.id)).fetchall(), _opposite(molecule.model_dump(mode="json"))
            return next(({"id": r["id"], "name": r["name"], "source": r["source"]} for r in rows if _opposite(json.loads(r["molecule"])) == there), None)
        if key not in places:
            rows = self._conn.execute("SELECT id, name, source, molecule FROM molecules WHERE inchikey = ?", (key,)).fetchall()
            places[key] = [({"id": r["id"], "name": r["name"], "source": r["source"]}, *_placed(json.loads(r["molecule"]))) for r in rows]
        elements, at = _placed(molecule.model_dump(mode="json"))
        return next((entry for entry, theirs, there in places[key]
                     if entry["id"] != molecule.id and theirs == elements and (not elements or float(np.abs(at - there).max()) < SAME_PLACE)), None)

    @_guarded
    def delete(self, mol_id: str) -> dict[str, Any]:
        with self._lock, self._conn:
            row = self._conn.execute("SELECT source FROM molecules WHERE id = ?", (mol_id,)).fetchone()
            if row is None:
                raise RpcError(NOT_FOUND, "Molecule not found", {"code": "LIBRARY_NOT_FOUND", "id": mol_id})
            if row["source"] == "prebuilt":
                raise RpcError(CONFLICT, "Prebuilt molecules are read-only", {"code": "LIBRARY_READ_ONLY", "id": mol_id})
            self._conn.execute("DELETE FROM molecules WHERE id = ?", (mol_id,))
            self._conn.execute("DELETE FROM molecule_words WHERE id = ?", (mol_id,))
        return {"deleted": True, "id": mol_id}

    @_guarded
    def favorite(self, mol_id: str, favorite: bool) -> dict[str, Any]:
        with self._lock, self._conn:
            cur = self._conn.execute("UPDATE molecules SET favorite = ? WHERE id = ?", (int(favorite), mol_id))
            if cur.rowcount == 0:
                raise RpcError(NOT_FOUND, "Molecule not found", {"code": "LIBRARY_NOT_FOUND", "id": mol_id})
        return {"id": mol_id, "favorite": favorite}

    @_guarded
    def import_data(self, params: LibraryImportParams, ctx: JobContext) -> dict[str, Any]:
        if params.format == "json":
            entries = imported_entries(params.data)
        else:
            entries = [ImportedEntry(m) for m in convert.parse("sdf", params.data, embed3d=True)]
        saved: list[Any] = []
        duplicates: list[Any] = []
        places: Places = {}
        for idx, entry in enumerate(entries):
            molecule = entry.molecule
            ctx.check()
            ctx.progress(100 * idx / max(1, len(entries)), "import", say("importing", name=molecule.name or molecule.id))
            fresh = molecule.model_copy(update={"id": f"user-import-{idx}-{int(time.time() * 1000)}"})
            layout, stereo = entry.layout2d, []
            try:  # imported files carry real stereo (3D, or 2D wedges kept through embedding)
                from ..chem import depict

                rd = convert.to_rdkit(fresh)
                if layout is None:  # a drawing the export kept is kept; else one is drawn
                    layout = depict.layout_2d(rd)
                stereo = depict.wedges(rd, layout)
            except RpcError:
                pass
            # A shape that the file gave is kept, though the library has the molecule in another. One made here is not.
            given = params.format == "json" or molecule.meta.stereo == "coordinates"
            result = self._save(LibrarySaveParams(molecule=fresh, layout2d=layout, wedges=stereo, tags=entry.tags,
                                                  favorite=entry.favorite), places if given else None)
            (saved if result["saved"] else duplicates).append(result.get("id") or result.get("duplicateOf"))
        return {"imported": len(saved), "duplicates": duplicates, "ids": saved}

    @_guarded
    def export_data(self, params: LibraryExportParams) -> dict[str, Any]:
        with self._lock:
            if params.ids:
                marks = ",".join("?" * len(params.ids))
                rows = self._conn.execute(f"SELECT * FROM molecules WHERE id IN ({marks})", params.ids).fetchall()
            else:
                rows = self._conn.execute("SELECT * FROM molecules WHERE source='user'").fetchall()
        molecules = [Molecule.model_validate(json.loads(r["molecule"])) for r in rows]
        if params.format == "json":
            data = json.dumps({"format": "moleculeforge.library/1",
                               "molecules": [{"molecule": m.model_dump(mode="json"), "layout2d": json.loads(r["layout2d"]) if r["layout2d"] else None,
                                              "tags": json.loads(r["tags"]), "favorite": bool(r["favorite"])}
                                             for m, r in zip(molecules, rows, strict=True)]},
                              ensure_ascii=False, indent=1)
        else:
            data = convert.write("sdf", molecules) if molecules else ""
        return {"format": params.format, "count": len(molecules), "data": data}


def _loads(value: Any) -> Any:
    return json.loads(value) if isinstance(value, (str, bytes)) and value else None


class Salvage:
    """What could still be read from a damaged library: its saved molecules (rows of the molecules table) and
    the ids of its built-in molecules marked as favourites."""

    def __init__(self) -> None:
        self.molecules: list[dict[str, Any]] = []
        self.favourites: list[str] = []


# Rows probed one by one when a damaged table cannot be read straight through (rowids grow with each save).
_MAX_PROBED_ROWS = 200_000


def salvage(db_path: Path) -> Salvage:
    """Read what can be read from a damaged library, row by row where the table cannot be read straight through.
    Nothing is written to it (opened read-only)."""
    found = Salvage()
    try:
        conn = sqlite3.connect(f"{db_path.resolve().as_uri()}?mode=ro", uri=True)
    except (sqlite3.Error, OSError, ValueError):
        return found
    conn.row_factory = sqlite3.Row
    rows: dict[str, dict[str, Any]] = {}
    try:
        try:
            for row in conn.execute("SELECT * FROM molecules WHERE source = 'user'"):
                rows[str(row["id"])] = dict(row)
            whole = True
        except sqlite3.Error:
            whole = False  # a damaged page: what was read is kept, and the rest is tried row by row
        if not whole:
            try:
                top = int(conn.execute("SELECT max(rowid) FROM molecules").fetchone()[0] or 0)
            except (sqlite3.Error, TypeError, ValueError):
                top = 0
            for rowid in range(1, min(top, _MAX_PROBED_ROWS) + 1):
                try:
                    row = conn.execute("SELECT * FROM molecules WHERE rowid = ?", (rowid,)).fetchone()
                except sqlite3.Error:
                    continue
                if row is not None and row["source"] == "user":
                    rows.setdefault(str(row["id"]), dict(row))
        with contextlib.suppress(sqlite3.Error):
            found.favourites = [str(r[0]) for r in conn.execute("SELECT id FROM molecules WHERE source='prebuilt' AND favorite=1")]
    finally:
        conn.close()
    found.molecules = list(rows.values())
    return found


def set_aside(db_path: Path) -> Path:
    """Rename a damaged library (with its journal, if a write was interrupted) so that it is kept as it is and a
    new one can be started in its place; returns its new path."""
    stamp = time.strftime("%Y%m%d-%H%M%S")
    aside = db_path.with_name(f"{db_path.stem}-damaged-{stamp}{db_path.suffix}")
    n = 1
    while aside.exists():
        n += 1
        aside = db_path.with_name(f"{db_path.stem}-damaged-{stamp}-{n}{db_path.suffix}")
    os.replace(db_path, aside)
    for suffix in ("-journal", "-wal", "-shm"):
        extra = Path(f"{db_path}{suffix}")
        if extra.exists():
            with contextlib.suppress(OSError):
                os.replace(extra, Path(f"{aside}{suffix}"))
    return aside


def open_store(db_path: Path, bundle_path: Path) -> LibraryStore:
    """The library at ``db_path``. A file that SQLite cannot read as a database (damaged by a crash or a failing
    disk) is set aside, never deleted, and a new library is started with the built-in molecules and the saved
    molecules and favourites that could still be read from it; library.list then says so. If the damaged file
    cannot be set aside (another copy of the app has it open), requests fail with LIBRARY_DAMAGED until it can."""
    try:
        return LibraryStore(db_path, bundle_path, check=True)
    except Exception as exc:
        if not is_damage(exc):
            raise
        log.warning("library %s is damaged (%s): setting it aside", db_path, exc)
    found = salvage(db_path)
    try:
        aside = set_aside(db_path)
    except OSError as exc:
        log.warning("the damaged library could not be set aside: %s", exc)
        raise RpcError(INTERNAL_ERROR, "The library file is damaged and could not be set aside",
                       {"code": "LIBRARY_DAMAGED_IN_USE", "detail": str(exc)}) from None
    store = LibraryStore(db_path, bundle_path)
    kept = store.restore(found, aside=aside)
    log.warning("new library started; %d saved molecule(s) recovered from %s", kept, aside)
    return store


_STORE: LibraryStore | None = None
_STORE_LOCK = threading.Lock()


def STORE() -> LibraryStore:
    """The process-wide store. Created under a lock: requests arrive on several worker threads and
    the first construction migrates and seeds the database, which must happen exactly once. A store
    that found its file damaged is replaced (open_store)."""
    global _STORE
    store = _STORE
    if store is None or store.damaged:
        with _STORE_LOCK:
            if _STORE is None or _STORE.damaged:
                if _STORE is not None:
                    with contextlib.suppress(sqlite3.Error):
                        _STORE.close()
                _STORE = open_store(paths.user_dir() / "library.sqlite", paths.data_dir() / "molecules" / "library.json")
            store = _STORE
    return store
