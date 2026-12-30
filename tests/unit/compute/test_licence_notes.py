"""The third-party notices name the engine libraries that MoleculeForge changed (LGPL).

scripts/fetch_engines.py relinks some of xtb's libraries on Apple silicon and leaves a note in the
engine saying what changed; scripts/collect_licenses.py copies the note into LICENSES/ and points
the notices at it. The note is written where fetch_engines.MODIFIED_NOTE says, so these tests fail
if the two scripts stop agreeing on where it is.
"""

from __future__ import annotations

import importlib.util
import re
import sys
from pathlib import Path
from types import ModuleType

ROOT = Path(__file__).resolve().parents[3]


def _load(name: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / f"{name}.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module  # dataclasses look their module up there
    spec.loader.exec_module(module)
    return module


fetch_engines = _load("fetch_engines")
collect_licenses = _load("collect_licenses")


def test_a_relinked_engine_is_named_in_the_notices(tmp_path: Path) -> None:
    note = tmp_path / "engines" / "macos-arm64" / "xtb" / fetch_engines.MODIFIED_NOTE
    note.parent.mkdir(parents=True)
    note.write_text("MoleculeForge changed these files:\n\n- lib/libxtb.6.dylib, from conda-forge xtb 6.8.0\n",
                    encoding="utf-8")
    out = tmp_path / "LICENSES"
    lines = collect_licenses.modification_notes(tmp_path / "engines", out)
    copy = out / "engines" / "xtb" / note.name
    assert copy.read_text(encoding="utf-8") == note.read_text(encoding="utf-8")
    assert lines[0].startswith("MoleculeForge relinked some of the xtb engine's libraries")
    assert "`engines/xtb/MODIFIED-BY-MOLECULEFORGE.txt`" in lines[0]


def test_engines_left_as_published_add_nothing(tmp_path: Path) -> None:
    (tmp_path / "engines" / "linux-x64" / "xtb" / "share" / "licenses").mkdir(parents=True)
    assert collect_licenses.modification_notes(tmp_path / "engines", tmp_path / "LICENSES") == []
    assert not (tmp_path / "LICENSES").exists()


def test_adapted_code_and_data_point_at_their_licence_texts() -> None:
    """Code and data that MoleculeForge's own sources took from other projects (D3 tables, the NMR code,
    basis sets) name the folder of their licence texts, which must be the one collect_licenses.py writes
    and must be in the repository's snapshot."""
    folders = {f"LICENSES/adapted/{collect_licenses.safe(name)}-{collect_licenses.safe(version)}"
               for name, version, *_ in collect_licenses.ADAPTED}
    sources = [*(ROOT / "compute" / "mfcompute").rglob("*.py"), ROOT / "scripts" / "build_d3_data.py"]
    cited = {match.rstrip(".") for path in sources
             for match in re.findall(r"LICENSES/adapted/[A-Za-z0-9._+-]+", path.read_text(encoding="utf-8"))}
    assert cited == folders, (cited, folders)
    for folder in folders:
        assert any((ROOT / folder).iterdir()), folder
