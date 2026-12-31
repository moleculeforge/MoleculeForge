"""The release page says what changed: the notes carry CHANGELOG.md's entry for their version, and
the version the code states has an entry before it can be released."""

from __future__ import annotations

import argparse
import importlib.util
import json
from pathlib import Path
from types import ModuleType

import pytest

ROOT = Path(__file__).resolve().parents[3]


def _load(name: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / f"{name}.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


assets = _load("release_assets")
guard = _load("release_guard")

CHANGELOG = """# Changes

## 2.1.0

### New

* Something new.

## 2.0.0

* Something older.
"""


def _notes(tmp_path: Path, capsys: pytest.CaptureFixture[str], tag: str, changelog: Path) -> str:
    meta = tmp_path / "meta"
    meta.mkdir(exist_ok=True)
    installer = {"name": f"MoleculeForge_{tag[1:]}_amd64.deb", "size": 1_000_000, "sha256": "0" * 64, "parts": []}
    (meta / "linux-x64.json").write_text(json.dumps({"platform": "linux-x64", "installers": [installer]}),
                                         encoding="utf-8")
    opts = argparse.Namespace(tag=tag, repo="owner/name", meta_dir=meta, sums=None, run_url=None, pages_url=None,
                              changelog=changelog)
    assert assets.notes(opts) == 0
    return capsys.readouterr().out


def test_the_notes_say_what_changed_in_their_version(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    changelog = tmp_path / "CHANGELOG.md"
    changelog.write_text(CHANGELOG, encoding="utf-8")
    out = _notes(tmp_path, capsys, "v2.1.0", changelog)
    assert "## What's new in 2.1.0\n\n### New\n\n* Something new.\n\n## Download\n" in out
    assert "Something older" not in out


def test_without_an_entry_the_notes_go_straight_to_the_downloads(tmp_path: Path,
                                                                  capsys: pytest.CaptureFixture[str]) -> None:
    changelog = tmp_path / "CHANGELOG.md"
    changelog.write_text(CHANGELOG, encoding="utf-8")
    for out in (_notes(tmp_path, capsys, "v2.2.0", changelog), _notes(tmp_path, capsys, "v2.1.0", tmp_path / "none.md")):
        assert "What's new" not in out and "## Download" in out


def test_the_changelog_has_an_entry_for_the_version_the_code_states() -> None:
    stated = {version for versions in guard.stated_versions(ROOT).values() for version in versions}
    assert len(stated) == 1, stated
    version = stated.pop()
    assert assets.changes(ROOT / "CHANGELOG.md", version), (
        f"CHANGELOG.md has no '## {version}' entry: say what changed before releasing {version}")
