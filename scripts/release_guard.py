"""Decide whether a tag may be released (security review F-27).

A tag is released only when:

* it has the form vX.Y.Z;
* it points to a commit on main, so only merged code is released;
* it is newer than every published release, so an older build never becomes the latest release
  that the web trial and the Android app link to;
* it has not been published already, because published files are never replaced. To fix a
  release, publish a new version;
* it names the version that every file in VERSION_FILES states, so the installers' names, the
  app's About box, its reports and the web trial all say the version the release is named for.
  Raise the version in all of them before tagging; test_release_guard.py checks on every pull
  request that they agree.

    gh release list --limit 1000 --json tagName,isDraft > releases.json
    python3 scripts/release_guard.py --tag v1.2.0 --on-main yes --releases releases.json

Standard library only: it runs before anything is installed.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import tomllib
from collections.abc import Callable
from pathlib import Path

VERSION = re.compile(r"v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")  # whole tag (fullmatch): ASCII digits, no leading zeros


def version_of(tag: str) -> tuple[int, int, int] | None:
    match = VERSION.fullmatch(tag)
    return (int(match.group(1)), int(match.group(2)), int(match.group(3))) if match else None


def _json_version(text: str) -> list[str]:
    version = json.loads(text).get("version")
    return [version] if isinstance(version, str) else []


def _toml_version(table: str) -> Callable[[str], list[str]]:
    def read(text: str) -> list[str]:
        version = tomllib.loads(text).get(table, {}).get("version")
        return [version] if isinstance(version, str) else []
    return read


def _locked_version(package: str) -> Callable[[str], list[str]]:
    def read(text: str) -> list[str]:
        return [str(p.get("version")) for p in tomllib.loads(text).get("package", []) if p.get("name") == package]
    return read


def _matches(pattern: str) -> Callable[[str], list[str]]:
    compiled = re.compile(pattern, re.MULTILINE)
    return lambda text: [str(m) for m in compiled.findall(text)]


# Every file that states the app's version, and how to read it there.
VERSION_FILES: dict[str, Callable[[str], list[str]]] = {
    "app-shell/src-tauri/tauri.conf.json": _json_version,  # the installers' file names
    "app-shell/src-tauri/Cargo.toml": _toml_version("package"),
    "app-shell/src-tauri/Cargo.lock": _locked_version("moleculeforge"),
    "compute/pyproject.toml": _toml_version("project"),
    "compute/uv.lock": _locked_version("moleculeforge-compute"),
    "compute/mfcompute/__init__.py": _matches(r'^__version__ = "([^"]*)"'),  # reports and the About box
    "package.json": _json_version,
    "ui/package.json": _json_version,
    "server/package.json": _json_version,  # the game's server and the rules it shares with the app
    "shared/package.json": _json_version,
    "ui/src/lite/engine/properties.ts": _matches(r'^export const LITE_VERSION = "([^"]*)-lite";'),  # web trial, Android
    "docs/USER_GUIDE.md": _matches(r"MoleculeForge_([0-9][^_\s]*)_"),  # the installers it names
}


def stated_versions(root: Path) -> dict[str, list[str]]:
    """The versions each file in VERSION_FILES states under ``root`` (none when it is missing)."""
    return {name: read((root / name).read_text(encoding="utf-8")) if (root / name).is_file() else []
            for name, read in VERSION_FILES.items()}


def problems(tag: str, on_main: bool, releases: list[dict[str, object]],
             stated: dict[str, list[str]] | None = None) -> list[str]:
    """Reasons not to release ``tag`` (empty when it may be released). ``stated`` is what
    stated_versions() read at the tagged commit; without it the files are not checked."""
    version = version_of(tag)
    if version is None:
        return [f"{tag!r} is not a release tag of the form vX.Y.Z"]
    found = []
    if not on_main:
        found.append(f"{tag} does not point to a commit on main: only merged code is released")
    published = [str(r.get("tagName", "")) for r in releases if not r.get("isDraft")]
    if tag in published:
        found.append(f"{tag} is already published and its files are never replaced: release a new version instead")
    not_older = [t for t in published if t != tag and (v := version_of(t)) is not None and v >= version]
    if not_older:
        latest = max(not_older, key=lambda t: version_of(t) or (0, 0, 0))
        found.append(f"{tag} is not newer than the published {latest}: an older version must not become the latest release")
    want, stated = tag[1:], stated or {}
    differ = {name: ", ".join(sorted(set(versions))) for name, versions in stated.items() if set(versions) != {want}}
    raise_it = "raise the version in every file of VERSION_FILES (scripts/release_guard.py) before tagging"
    if differ and len(differ) == len(stated) and len(set(differ.values())) == 1 and "" not in differ.values():
        found.append(f"the code says {next(iter(differ.values()))}, not {want}: {raise_it}")  # tagged without raising it
    else:
        found.extend(f"{name} says {said}, not {want}: {raise_it}" if said else
                     f"{name} states no version: if the version moved, update VERSION_FILES in scripts/release_guard.py"
                     for name, said in differ.items())
    return found


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--tag", required=True)
    parser.add_argument("--on-main", choices=["yes", "no"], required=True)
    parser.add_argument("--releases", type=Path, required=True, help="output of gh release list --json tagName,isDraft")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1],
                        help="the checkout of the tagged commit (default: this script's repository)")
    opts = parser.parse_args(argv)
    releases = json.loads(opts.releases.read_text(encoding="utf-8"))
    found = problems(opts.tag, opts.on_main == "yes", releases, stated_versions(opts.root))
    for problem in found:
        print(f"::error::{problem}")
    if not found:
        print(f"{opts.tag} may be released")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
