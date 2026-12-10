"""Every library built into the sidecar's Python interpreter ships with its licence text.

The frozen sidecar carries uv's managed CPython, a python-build-standalone build that release.yml pins. Its
libpython (Linux, macOS) or its DLLs and extension modules (Windows) contain libraries from other projects,
which scripts/collect_licenses.py finds by strings that only those libraries hold (BUILTINS).
tests/fixtures/interpreter-libraries.json records those strings as they are in the pinned build's binaries for
each platform, read from the archives that uv downloads, so these tests check every platform's release from here.
"""

from __future__ import annotations

import hashlib
import importlib.util
import io
import json
import re
import sys
import tarfile
from pathlib import Path
from types import ModuleType

import pytest

ROOT = Path(__file__).resolve().parents[3]
FIXTURE = json.loads((ROOT / "tests" / "fixtures" / "interpreter-libraries.json").read_text(encoding="utf-8"))


def _load(name: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / f"{name}.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module  # dataclasses look their module up there
    spec.loader.exec_module(module)
    return module


collect_licenses = _load("collect_licenses")

LINUX = {"OpenSSL": "3.5.10", "SQLite": "3.54.1", "zlib": "1.4", "bzip2": "1.0.8", "XZ Utils (liblzma)": "5.8.4",
         "Expat": "2.11.0", "libffi": "3.8.2", "mpdecimal (libmpdec)": "4.0.0", "ncurses": "6.5",
         "libedit": "20260512-3.1", "libuuid": "1.0.3", "GCC runtime libraries (libgcc, libatomic)": "15.2.0"}
# macOS builds use the system's zlib, ncurses and libedit, and Apple's compiler.
MACOS = {name: version for name, version in LINUX.items()
         if name not in ("zlib", "ncurses", "libedit", "GCC runtime libraries (libgcc, libatomic)")}
# Windows builds compile CPython's own copies of Expat and libmpdec, and need Microsoft's C++ runtime.
WINDOWS = {"OpenSSL": "3.5.10", "SQLite": "3.54.1", "zlib": "1.4", "bzip2": "1.0.8", "XZ Utils (liblzma)": "5.8.4",
           "Expat": "2.9.0, CPython's copy", "libffi": "3.8.2", "mpdecimal (libmpdec)": "CPython's copy",
           "Microsoft Visual C++ runtime": "14.x"}


def install(platform: str, root: Path) -> Path:
    """An installation of the pinned interpreter whose binaries hold only the strings the fixture recorded."""
    spec = FIXTURE["platforms"][platform]
    home = root / platform
    for name, found in spec["binaries"].items():
        path = home / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"\x00".join(text.encode("latin-1") for text in found["evidence"] + found["versions"]))
    header = home / spec["patchlevel"]
    header.parent.mkdir(parents=True, exist_ok=True)
    header.write_text(f'#define PY_VERSION "{FIXTURE["cpython"]}"\n', encoding="utf-8")
    (home / "BUILD").write_text(FIXTURE["build"] + "\n", encoding="utf-8")
    return home


def listed(home: Path, frozen: Path | None = None) -> dict[str, str]:
    binaries = {p.name: p.read_bytes() for p in collect_licenses.shipped_binaries(collect_licenses.interpreter_binaries(home), frozen)}
    found = collect_licenses.interpreter_libraries(binaries, FIXTURE["downloads"])
    assert collect_licenses.unexplained(binaries, found) == []
    return {f.rule.name: ", ".join(filter(None, [f.version, "CPython's copy" if f.cpython_copy else ""])) for f in found}


@pytest.mark.parametrize(("platform", "expected"), [("linux-x64", LINUX), ("macos-arm64", MACOS), ("macos-x64", MACOS),
                                                    ("windows-x64", WINDOWS)])
def test_each_platform_lists_what_its_interpreter_holds(platform: str, expected: dict[str, str], tmp_path: Path) -> None:
    assert listed(install(platform, tmp_path)) == expected


def test_the_freeze_leaves_out_tcl_tk_berkeley_db_and_crypt(tmp_path: Path) -> None:
    def shipped(platform: str) -> set[str]:
        home = install(platform, tmp_path)
        return {p.name for p in collect_licenses.shipped_binaries(collect_licenses.interpreter_binaries(home), None)}

    # Tcl 9 carries its own zlib: were Tcl shipped, zlib would be listed for macOS too.
    assert shipped("linux-x64") == {"libpython3.12.so.1.0", "libpython3.so"}
    assert shipped("macos-arm64") == {"libpython3.12.dylib"}
    windows = shipped("windows-x64")
    assert {"python312.dll", "_ctypes.pyd", "libffi-8.dll", "vcruntime140.dll"} <= windows
    assert not windows & {"_tkinter.pyd", "tcl86t.dll", "tk86t.dll", "zlib1.dll", "_testcapi.pyd", "_ctypes_test.pyd"}


def test_the_frozen_sidecar_decides_what_is_listed(tmp_path: Path) -> None:
    home = install("windows-x64", tmp_path)
    frozen = tmp_path / "frozen"
    for name in ("python312.dll", "_ctypes.pyd", "libffi-8.dll", "VCRUNTIME140.dll", "numpy/_core/libopenblas.dll"):
        (frozen / "_internal" / name).parent.mkdir(parents=True, exist_ok=True)
        (frozen / "_internal" / name).write_bytes(b"")
    assert listed(home, frozen) == {"zlib": "1.4", "libffi": "3.8.2", "Microsoft Visual C++ runtime": "14.x"}


def test_a_left_out_binary_in_the_frozen_sidecar_stops_the_collection(tmp_path: Path) -> None:
    home = install("linux-x64", tmp_path)
    frozen = tmp_path / "frozen" / "_internal"
    (frozen / "lib-dynload").mkdir(parents=True)
    (frozen / "libpython3.12.so.1.0").write_bytes(b"")
    (frozen / "lib-dynload" / "_dbm.cpython-312-x86_64-linux-gnu.so").write_bytes(b"")
    with pytest.raises(SystemExit, match="_dbm"):
        collect_licenses.shipped_binaries(collect_licenses.interpreter_binaries(home), frozen.parent)


def test_a_sidecar_frozen_with_another_interpreter_stops_the_collection(tmp_path: Path) -> None:
    # python.org's macOS framework calls its library Python, where python-build-standalone's is libpython3.12.dylib:
    # matched by name, nothing of this interpreter would be listed, and nothing said.
    for platform, library in (("macos-arm64", "Python"), ("linux-x64", "libpython3.so"), ("windows-x64", "python3.dll")):
        home = install(platform, tmp_path)
        frozen = tmp_path / f"frozen-{platform}" / "_internal"
        frozen.mkdir(parents=True)
        (frozen / library).write_bytes(b"")
        with pytest.raises(SystemExit, match="carries no"):
            collect_licenses.shipped_binaries(collect_licenses.interpreter_binaries(home), frozen.parent)


def test_a_binary_no_rule_explains_stops_the_collection(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(collect_licenses, "pbs_downloads", lambda tag: FIXTURE["downloads"])
    home = install("windows-x64", tmp_path)
    assert {f.rule.name: f.version for f in collect_licenses.interpreter(home, None).found}["OpenSSL"] == "3.5.10"
    (home / "DLLs" / "libbrotli-1.dll").write_bytes(b"BrotliDecoderDecompress\x00")
    with pytest.raises(SystemExit, match=r"libbrotli-1\.dll"):
        collect_licenses.interpreter(home, None)


def test_only_uv_managed_cpython_of_the_checked_version_is_read(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(collect_licenses, "pbs_downloads", lambda tag: FIXTURE["downloads"])
    home = install("linux-x64", tmp_path)
    interp = collect_licenses.interpreter(home, None)
    assert (interp.version, interp.build) == (FIXTURE["cpython"], FIXTURE["build"])
    (home / "BUILD").write_text("../../evil\n", encoding="utf-8")  # the tag goes into a URL
    with pytest.raises(SystemExit, match="not uv's managed CPython"):
        collect_licenses.interpreter(home, None)
    (home / "BUILD").unlink()
    with pytest.raises(SystemExit, match="not uv's managed CPython"):
        collect_licenses.interpreter(home, None)
    (home / FIXTURE["platforms"]["linux-x64"]["patchlevel"]).write_text('#define PY_VERSION "3.13.9"\n', encoding="utf-8")
    with pytest.raises(SystemExit, match="checked against"):
        collect_licenses.interpreter(home, None)


def test_the_release_freezes_with_the_interpreter_the_fixture_records() -> None:
    workflow = (ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    assert re.search(r"^\s+UV_PYTHON_PREFERENCE: only-managed$", workflow, re.M)
    assert re.search(rf'^\s+python-version: "{re.escape(FIXTURE["cpython"])}"$', workflow, re.M)
    assert re.search(r'^\s+version: "\d+\.\d+\.\d+"$', workflow, re.M)  # uv, which maps the version to one build
    assert FIXTURE["cpython"].startswith(collect_licenses.CHECKED_CPYTHON + ".")


def test_download_lists_are_read_in_both_formats() -> None:
    entries = {"zlib": {"version": "1.4", "url": "https://example.org/zlib-1.4.tar.gz"}}
    assert collect_licenses.parse_downloads("downloads.json", json.dumps(entries)) == entries
    assert collect_licenses.parse_downloads("downloads.py", f"import os\nDOWNLOADS = {entries!r}\n") == entries
    with pytest.raises(ValueError):
        collect_licenses.parse_downloads("downloads.py", 'DOWNLOADS = json.load(open("downloads.json"))\n')


@pytest.mark.parametrize(("entry", "version"), [({"version": "3540100", "actual_version": "3.54.1.0"}, "3.54.1"),
                                                ({"version": "20260512-3.1"}, "20260512-3.1"),
                                                ({"version": "3.5.10"}, "3.5.10"), ({}, "")])
def test_download_versions_are_spelled_as_release_tags(entry: dict[str, str], version: str) -> None:
    assert collect_licenses.download_version(entry) == version


def tar_gz(files: dict[str, str]) -> bytes:
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
        for name, text in files.items():
            data = text.encode()
            info = tarfile.TarInfo(name)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
    return buffer.getvalue()


HEADER = "/*\n * Copyright (C) {years} Theodore Ts'o.\n *\n * Redistribution and use permitted.\n */\n"


def test_source_headers_keep_each_distinct_notice_once() -> None:
    with tarfile.open(fileobj=io.BytesIO(tar_gz({
        "libuuid-1.0.3/a.c": HEADER.format(years="1996") + "int a;\n",
        "libuuid-1.0.3/b.c": HEADER.format(years="1996") + "int b;\n",
        "libuuid-1.0.3/uuidd.h": HEADER.format(years="2007"),
        "libuuid-1.0.3/c.h": "/* no notice here */\n",
        "libuuid-1.0.3/tests/t.c": HEADER.format(years="2099"),
        "libuuid-1.0.3/COPYING": "Modified BSD License\n"}))) as archive:
        text = collect_licenses.source_headers(archive, "libuuid-1.0.3/")
    assert text.count("Theodore Ts'o") == 2 and "2099" not in text and "no notice" not in text
    assert "a.c, b.c:\n\nCopyright (C) 1996 Theodore Ts'o." in text
    assert "uuidd.h:\n\nCopyright (C) 2007 Theodore Ts'o." in text


def test_texts_come_from_the_version_or_from_the_checked_source_archive(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(collect_licenses, "OUT", tmp_path)
    archive = tar_gz({"libuuid-1.0.3/COPYING": "Modified BSD License\n", "libuuid-1.0.3/gen_uuid.c": HEADER.format(years="1999")})
    fetched: list[str] = []

    def read_url(url: str) -> bytes:
        fetched.append(url)
        return archive if url.endswith(".tar.gz") else b"licence text\n"

    monkeypatch.setattr(collect_licenses, "read_url", read_url)
    rules = {rule.name: rule for rule in collect_licenses.BUILTINS}
    download = {"url": "https://example.org/libuuid-1.0.3.tar.gz", "sha256": hashlib.sha256(archive).hexdigest()}
    uuid = collect_licenses.Found(rules["libuuid"], "1.0.3", False, ["libpython3.12.so.1.0"], download)
    assert collect_licenses.builtin_texts(uuid, tmp_path / "interpreter" / "libuuid-1.0.3") == [
        "interpreter/libuuid-1.0.3/COPYING", "interpreter/libuuid-1.0.3/source-headers.txt"]
    assert "Copyright (C) 1999 Theodore Ts'o." in (tmp_path / "interpreter" / "libuuid-1.0.3" / "source-headers.txt").read_text()
    expat = collect_licenses.Found(rules["Expat"], "2.9.0", True, ["pyexpat.pyd"], {})
    assert collect_licenses.builtin_texts(expat, tmp_path / "interpreter" / "Expat-2.9.0") == ["interpreter/Expat-2.9.0/COPYING"]
    assert fetched[-1] == "https://raw.githubusercontent.com/libexpat/libexpat/R_2_9_0/expat/COPYING"
    tampered = collect_licenses.Found(rules["libuuid"], "1.0.3", False, [], {**download, "sha256": "0" * 64})
    with pytest.raises(SystemExit, match="SHA-256"):
        collect_licenses.builtin_texts(tampered, tmp_path / "elsewhere")
    unlisted = collect_licenses.Found(rules["ncurses"], "6.6", False, [], {})
    with pytest.raises(SystemExit, match="no source archive"):
        collect_licenses.builtin_texts(unlisted, tmp_path / "elsewhere")


def test_the_repository_snapshot_lists_the_interpreter_libraries() -> None:
    notices = (ROOT / "LICENSES" / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")
    section = notices.split("## Libraries inside the sidecar's Python interpreter", 1)[1].split("\n## ", 1)[0]
    rows = {cells[0]: cells for cells in ([c.strip() for c in line.strip("|").split("|")] for line in section.splitlines()
                                          if line.startswith("| ") and not line.startswith("| Component"))}
    assert {name: cells[1] for name, cells in rows.items()} == LINUX  # the snapshot is the Linux release's
    for cells in rows.values():
        assert cells[-1] and all((ROOT / "LICENSES" / f).is_file() for f in cells[-1].split("<br>"))
    cpython = next(line for line in notices.splitlines() if line.startswith("| CPython |"))
    assert f"| {FIXTURE['cpython']} |" in cpython and "license.rst" in cpython
