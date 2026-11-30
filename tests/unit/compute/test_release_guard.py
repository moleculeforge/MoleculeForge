"""Security review F-27: the release pipeline never replaces a published release, never publishes
code that is not on main, and never lets an older version become the latest release."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from types import ModuleType

import pytest

ROOT = Path(__file__).resolve().parents[3]


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("release_guard", ROOT / "scripts" / "release_guard.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


guard = _load()
PUBLISHED = [{"tagName": "v1.0.0", "isDraft": False}, {"tagName": "v1.1.0", "isDraft": False},
             {"tagName": "v1.2.0", "isDraft": True}, {"tagName": "nightly", "isDraft": False}]


@pytest.mark.parametrize(
    ("tag", "on_main", "reason"),
    [
        ("v1.1.0", True, "already published"),           # re-pushed or moved tag: would replace published files
        ("v1.0.5", True, "not newer than the published v1.1.0"),  # older build would become "latest"
        ("v01.1.0", True, "not a release tag"),           # same version spelled differently
        ("v1.3.0", False, "not point to a commit on main"),  # unmerged commit
        ("v1.3", True, "not a release tag"),
        ("v1.3.0-rc1", True, "not a release tag"),
        ("1.3.0", True, "not a release tag"),
        ("v\u0662.0.0", True, "not a release tag"),        # Arabic-Indic digit: would read as v2.0.0
        ("v2.0.0\n", True, "not a release tag"),
    ],
)
def test_unsafe_tags_are_refused(tag: str, on_main: bool, reason: str) -> None:
    found = guard.problems(tag, on_main, PUBLISHED)
    assert found and any(reason in p for p in found), found


@pytest.mark.parametrize(
    ("tag", "releases"),
    [
        ("v1.0.0", []),                 # the first release
        ("v1.1.1", PUBLISHED),          # a newer patch
        ("v1.2.0", PUBLISHED),          # a draft of the same tag can be finished (retry)
        ("v2.0.0", PUBLISHED),
    ],
)
def test_new_versions_on_main_may_be_released(tag: str, releases: list[dict[str, object]]) -> None:
    assert guard.problems(tag, True, releases) == []


def test_command_line(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    listing = tmp_path / "releases.json"
    listing.write_text(json.dumps(PUBLISHED), encoding="utf-8")
    assert guard.main(["--tag", "v1.1.1", "--on-main", "yes", "--releases", str(listing)]) == 0
    assert guard.main(["--tag", "v1.1.0", "--on-main", "yes", "--releases", str(listing)]) == 1
    assert "::error::" in capsys.readouterr().out
