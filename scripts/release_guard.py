"""Decide whether a tag may be released (security review F-27).

A tag is released only when:

* it has the form vX.Y.Z;
* it points to a commit on main, so only merged code is released;
* it is newer than every published release, so an older build never becomes the latest release
  that the web trial and the Android app link to;
* it has not been published already, because published files are never replaced. To fix a
  release, publish a new version.

    gh release list --limit 1000 --json tagName,isDraft > releases.json
    python3 scripts/release_guard.py --tag v1.2.0 --on-main yes --releases releases.json

Standard library only: it runs before anything is installed.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

VERSION = re.compile(r"v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")  # whole tag (fullmatch): ASCII digits, no leading zeros


def version_of(tag: str) -> tuple[int, int, int] | None:
    match = VERSION.fullmatch(tag)
    return (int(match.group(1)), int(match.group(2)), int(match.group(3))) if match else None


def problems(tag: str, on_main: bool, releases: list[dict[str, object]]) -> list[str]:
    """Reasons not to release ``tag`` (empty when it may be released)."""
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
    return found


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--tag", required=True)
    parser.add_argument("--on-main", choices=["yes", "no"], required=True)
    parser.add_argument("--releases", type=Path, required=True, help="output of gh release list --json tagName,isDraft")
    opts = parser.parse_args(argv)
    releases = json.loads(opts.releases.read_text(encoding="utf-8"))
    found = problems(opts.tag, opts.on_main == "yes", releases)
    for problem in found:
        print(f"::error::{problem}")
    if not found:
        print(f"{opts.tag} may be released")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
