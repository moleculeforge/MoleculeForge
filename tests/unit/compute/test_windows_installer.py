"""The Windows installer's compression (BUILD_LOG.md, *Decisions* and *Installer timing*)."""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def test_the_windows_setup_exe_uses_zlib() -> None:
    """On GitHub's Windows runners NSIS unpacked the 1.5 GiB payload at about 15 MB/s with LZMA,
    Tauri's default: 108-122 s, most of the time spent installing. With zlib the same payload
    installed in 31-41 s, from an installer about 5% larger. Without compression it was faster
    still, but the installer would grow by about 0.4 GB towards the 2 GB limit of Windows
    installers."""
    config = json.loads((ROOT / "app-shell" / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
    assert config["bundle"]["windows"]["nsis"]["compression"] == "zlib"
