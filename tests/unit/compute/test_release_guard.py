"""Security review F-27: the release pipeline never replaces a published release, never publishes
code that is not on main, and never lets an older version become the latest release. It also
releases a tag only when the code states the tag's version."""

from __future__ import annotations

import importlib.util
import json
from collections import Counter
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


def test_every_file_states_the_same_version() -> None:
    """A version raised in some files and not others fails here, on the pull request, rather than
    when the release is tagged."""
    stated = guard.stated_versions(ROOT)
    assert all(stated.values()), f"these files state no version: {[n for n, v in stated.items() if not v]}"
    common = Counter(v for versions in stated.values() for v in versions).most_common(1)[0][0]
    differ = {name: versions for name, versions in stated.items() if set(versions) != {common}}
    assert not differ, f"most files say {common}, these do not: {differ}"
    assert guard.version_of("v" + common), common  # X.Y.Z, as release tags are


@pytest.mark.parametrize(
    ("tag", "stated", "reasons"),
    [
        ("v1.3.0", {"a.json": ["1.2.0"], "b.toml": ["1.2.0"]}, ["the code says 1.2.0, not 1.3.0"]),  # not raised at all
        ("v1.3.0", {"a.json": ["1.3.0"], "b.toml": ["1.2.0"]}, ["b.toml says 1.2.0, not 1.3.0"]),   # raised in one file only
        ("v1.3.0", {"a.json": ["1.3.0"], "guide.md": ["1.2.0", "1.3.0"]}, ["guide.md says 1.2.0, 1.3.0, not 1.3.0"]),
        ("v1.3.0", {"a.json": ["1.3.0"], "c.py": []}, ["c.py states no version"]),                 # the version moved
        ("v1.3.0", {"a.json": [], "c.py": []}, ["a.json states no version", "c.py states no version"]),
        ("v1.3.0", {"a.json": ["1.3.0-rc1"]}, ["the code says 1.3.0-rc1, not 1.3.0"]),
    ],
)
def test_a_tag_must_name_the_version_the_code_states(tag: str, stated: dict[str, list[str]], reasons: list[str]) -> None:
    found = guard.problems(tag, True, PUBLISHED, stated)
    assert len(found) == len(reasons) and all(any(r in p for p in found) for r in reasons), found


def test_the_version_the_code_states_may_be_released() -> None:
    assert guard.problems("v1.3.0", True, PUBLISHED, {"a.json": ["1.3.0"], "guide.md": ["1.3.0", "1.3.0"]}) == []


def test_command_line(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    current = "v" + guard.stated_versions(ROOT)["app-shell/src-tauri/tauri.conf.json"][0]
    listing = tmp_path / "releases.json"
    listing.write_text(json.dumps([{"tagName": "v0.9.0", "isDraft": False}]), encoding="utf-8")
    assert guard.main(["--tag", current, "--on-main", "yes", "--releases", str(listing)]) == 0
    assert guard.main(["--tag", "v999.0.0", "--on-main", "yes", "--releases", str(listing)]) == 1  # the code is not 999.0.0
    listing.write_text(json.dumps([{"tagName": current, "isDraft": False}]), encoding="utf-8")
    assert guard.main(["--tag", current, "--on-main", "yes", "--releases", str(listing)]) == 1      # already published
    out = capsys.readouterr().out
    assert "the code says" in out and "already published" in out
