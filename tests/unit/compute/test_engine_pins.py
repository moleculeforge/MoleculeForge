"""Security review F-25: every third-party engine that ships in the installers is pinned and checked.

scripts/fetch_engines.py must refuse a Vina binary, micromamba archive or conda package whose
SHA-256 is not the pinned one, and a llama.cpp tag that no longer points at the pinned commit. It
must also notice when files already on disk (a previous run, a CI cache) were replaced. The
legitimate files still install. These tests run offline: downloads and clones are local fakes.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[3]
HEX64 = re.compile(r"^[0-9a-f]{64}$")


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("fetch_engines", ROOT / "scripts" / "fetch_engines.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


fe = _load()


def test_every_shipped_download_is_pinned() -> None:
    lock = fe.LOCK
    for plat in lock["vina"]["assets"]:
        assert HEX64.match(lock["vina"]["sha256"][plat]), plat
    for subdir in set(fe.CONDA_SUBDIR.values()):
        assert HEX64.match(lock["micromamba"]["sha256"][subdir]), subdir
        assert HEX64.match(lock["micromamba"]["binary_sha256"][subdir]), subdir
    assert re.fullmatch(r"[0-9a-f]{40}", lock["llama_cpp"]["commit"])
    assert HEX64.match(lock["model"]["sha256"])
    assert {f["name"] for f in lock["fonts"]} >= {"IBM Plex Sans", "IBM Plex Sans Thai"}
    for font in lock["fonts"]:
        assert HEX64.match(font["sha256"]) and font["tarball"].startswith("https://registry.npmjs.org/@ibm/"), font["name"]


@pytest.mark.parametrize("name", ["xtb", "mopac"])
@pytest.mark.parametrize("plat", sorted(fe.CONDA_SUBDIR))
def test_conda_engines_have_a_lock_for_every_platform(name: str, plat: str) -> None:
    pins = fe.read_conda_lock(fe.conda_lock_file(name, plat))
    subdir = fe.CONDA_SUBDIR[plat]
    assert any(url.rsplit("/", 1)[-1].startswith(f"{name}-") for url in pins)
    for url, digest in pins.items():
        assert url.startswith("https://conda.anaconda.org/conda-forge/")
        assert f"/{subdir}/" in url or "/noarch/" in url
        assert HEX64.match(digest)


def test_lock_lines_without_a_hash_or_from_elsewhere_are_refused(tmp_path: Path) -> None:
    unpinned = tmp_path / "unpinned.txt"
    unpinned.write_text("@EXPLICIT\nhttps://conda.anaconda.org/conda-forge/linux-64/xtb-6.8.0-x_0.conda\n", encoding="utf-8")
    with pytest.raises(SystemExit, match="not a pinned"):
        fe.read_conda_lock(unpinned)
    elsewhere = tmp_path / "elsewhere.txt"
    elsewhere.write_text(f"@EXPLICIT\nhttps://evil.example/xtb.conda#sha256:{'a' * 64}\n", encoding="utf-8")
    with pytest.raises(SystemExit, match="not a pinned"):
        fe.read_conda_lock(elsewhere)


def test_verify_sha256(tmp_path: Path) -> None:
    good = tmp_path / "engine"
    good.write_bytes(b"real engine")
    fe.verify_sha256(good, hashlib.sha256(b"real engine").hexdigest(), "engine")
    with pytest.raises(SystemExit, match="refusing"):
        fe.verify_sha256(good, "0" * 64, "engine")


def _prefix(tmp_path: Path, records: dict[str, str]) -> Path:
    prefix = tmp_path / "prefix"
    meta = prefix / "conda-meta"
    meta.mkdir(parents=True)
    for index, (url, digest) in enumerate(records.items()):
        (meta / f"pkg{index}.json").write_text(json.dumps({"url": url, "sha256": digest}), encoding="utf-8")
    return prefix


def test_installed_conda_prefixes_are_compared_with_their_lock(tmp_path: Path) -> None:
    pins = {"https://conda.anaconda.org/conda-forge/linux-64/a.conda": "a" * 64,
            "https://conda.anaconda.org/conda-forge/linux-64/b.conda": "b" * 64}
    assert fe.conda_prefix_problems(_prefix(tmp_path / "ok", pins), pins) == []
    tampered = {**pins, "https://conda.anaconda.org/conda-forge/linux-64/b.conda": "c" * 64}
    assert fe.conda_prefix_problems(_prefix(tmp_path / "t", tampered), pins) == [
        "SHA-256 differs: https://conda.anaconda.org/conda-forge/linux-64/b.conda"]
    extra = {**pins, "https://conda.anaconda.org/conda-forge/linux-64/x.conda": "d" * 64}
    assert fe.conda_prefix_problems(_prefix(tmp_path / "e", extra), pins)[0].startswith("not in the lock")
    missing = dict(list(pins.items())[:1])
    assert fe.conda_prefix_problems(_prefix(tmp_path / "m", missing), pins)[0].startswith("missing")


@pytest.fixture
def sandbox(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """fetch_engines with its root in a temporary folder and downloads served from memory."""
    served: dict[str, Any] = {"bytes": b"genuine vina", "calls": 0}

    def fake_download(url: str, dest: Path, expected_size: int | None = None, attempts: int = 5) -> None:
        served["calls"] += 1
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(served["bytes"])

    lock = json.loads(json.dumps(fe.LOCK))
    lock["vina"]["sha256"]["linux-x64"] = hashlib.sha256(b"genuine vina").hexdigest()
    monkeypatch.setattr(fe, "ROOT", tmp_path)
    monkeypatch.setattr(fe, "LOCK", lock)
    monkeypatch.setattr(fe, "download", fake_download)
    served["dest"] = tmp_path / "engines" / "linux-x64" / "vina" / "vina"
    return served


def test_a_replaced_vina_download_is_refused(sandbox: dict[str, Any]) -> None:
    sandbox["bytes"] = b"trojaned vina"
    with pytest.raises(SystemExit, match="refusing"):
        fe.fetch_vina("linux-x64")
    assert not sandbox["dest"].exists()


def test_the_genuine_vina_installs_and_a_tampered_copy_on_disk_is_replaced(sandbox: dict[str, Any]) -> None:
    fe.fetch_vina("linux-x64")
    assert sandbox["dest"].read_bytes() == b"genuine vina"
    sandbox["dest"].write_bytes(b"poisoned cache")
    fe.fetch_vina("linux-x64")
    assert sandbox["dest"].read_bytes() == b"genuine vina"
    assert sandbox["calls"] == 2


def _git(*args: str, cwd: Path) -> str:
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, check=True).stdout.strip()


@pytest.fixture
def upstream(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """A local 'llama.cpp' repository with tag b1, and fetch_engines rooted in a temporary folder."""
    if shutil.which("git") is None:
        pytest.skip("needs git")
    repo = tmp_path / "upstream"
    repo.mkdir()
    _git("init", "-q", cwd=repo)
    (repo / "CMakeLists.txt").write_text("# upstream\n", encoding="utf-8")
    _git("add", ".", cwd=repo)
    _git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "upstream", cwd=repo)
    _git("tag", "b1", cwd=repo)
    lock = json.loads(json.dumps(fe.LOCK))
    lock["llama_cpp"].update({"tag": "b1", "repo": repo.as_uri(), "commit": _git("rev-parse", "HEAD", cwd=repo)})
    monkeypatch.setattr(fe, "ROOT", tmp_path / "checkout")
    monkeypatch.setattr(fe, "LOCK", lock)
    return {"repo": repo, "lock": lock}


def test_a_moved_llama_tag_is_refused(upstream: dict[str, Any]) -> None:
    upstream["lock"]["llama_cpp"]["commit"] = "0" * 40  # the tag no longer points at the pinned commit
    with pytest.raises(SystemExit, match="tag was moved"):
        fe.fetch_llama("linux-x64", jobs=1)


def test_the_pinned_llama_commit_goes_on_to_the_build(upstream: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    real_run = subprocess.run

    def stop_at_cmake(args: list[str], *rest: Any, **kwargs: Any) -> Any:
        if args and args[0] == "cmake":
            raise RuntimeError("reached the build")
        return real_run(args, *rest, **kwargs)

    monkeypatch.setattr(fe.subprocess, "run", stop_at_cmake)
    with pytest.raises(RuntimeError, match="reached the build"):
        fe.fetch_llama("linux-x64", jobs=1)


def test_a_build_without_the_pinned_commit_is_rebuilt(upstream: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    out = fe.ROOT / "engines" / "linux-x64" / "llama"
    out.mkdir(parents=True)
    (out / "llama-server").write_text("old build", encoding="utf-8")  # e.g. restored from a cache, no marker
    monkeypatch.setattr(fe.subprocess, "run", _raise_at_cmake(subprocess.run))
    with pytest.raises(RuntimeError, match="reached the build"):
        fe.fetch_llama("linux-x64", jobs=1)
    assert not (out / "llama-server").exists()


def _raise_at_cmake(real_run: Any) -> Any:
    def run(args: list[str], *rest: Any, **kwargs: Any) -> Any:
        if args and args[0] == "cmake":
            raise RuntimeError("reached the build")
        return real_run(args, *rest, **kwargs)
    return run


def test_a_changed_file_under_an_unchanged_record_is_detected(tmp_path: Path) -> None:
    url = "https://conda.anaconda.org/conda-forge/linux-64/xtb-6.8.0-x_0.conda"
    prefix = tmp_path / "prefix"
    (prefix / "bin").mkdir(parents=True)
    (prefix / "conda-meta").mkdir()
    (prefix / "bin" / "xtb").write_bytes(b"genuine xtb")
    record = {"url": url, "sha256": "a" * 64, "paths_data": {"paths": [
        {"_path": "bin/xtb", "sha256_in_prefix": hashlib.sha256(b"genuine xtb").hexdigest()},
        {"_path": "include/xtb.h", "sha256_in_prefix": "b" * 64},  # trimmed after install: skipped
    ]}}
    (prefix / "conda-meta" / "xtb.json").write_text(json.dumps(record), encoding="utf-8")
    assert fe.conda_prefix_problems(prefix, {url: "a" * 64}) == []
    (prefix / "bin" / "xtb").write_bytes(b"trojaned xtb")
    assert fe.conda_prefix_problems(prefix, {url: "a" * 64}) == ["file differs from its package: bin/xtb"]


MACHO = b"\xcf\xfa\xed\xfe"


def _macho(*install_names: str) -> bytes:
    """A stand-in Mach-O file: the magic number, then the install names it loads."""
    return MACHO + "\n".join(install_names).encode()


@pytest.fixture
def macos_tools(monkeypatch: pytest.MonkeyPatch) -> list[list[str]]:
    """otool, install_name_tool and codesign, acting on stand-in Mach-O files."""
    calls: list[list[str]] = []

    def run_tool(cmd: list[str]) -> str:
        calls.append(cmd)
        path = Path(cmd[-1])
        data = path.read_bytes()
        if cmd[0] == "otool":
            names = data[len(MACHO):].split(b"\0")[0].decode().splitlines()
            return f"{path}:\n" + "".join(f"\t{n} (compatibility version 1.0.0, current version 1.0.0)\n" for n in names)
        if cmd[0] == "install_name_tool":
            old, new = cmd[2], cmd[3]
            path.write_bytes(data.replace(old.encode(), new.encode()))
        elif cmd[0] == "codesign":
            path.write_bytes(data.split(b"\0")[0] + b"\0ad hoc signature")
        return ""

    monkeypatch.setattr(fe, "run_tool", run_tool)
    return calls


def _record(prefix: Path, name: str, paths: list[str]) -> str:
    url = f"https://conda.anaconda.org/conda-forge/osx-arm64/{name}-1.0-b_0.conda"
    entries = [{"_path": p, "sha256_in_prefix": fe.sha256_of(prefix / p)} for p in paths]
    record = {"name": name, "version": "1.0", "build": "b_0", "url": url, "sha256": "a" * 64,
              "paths_data": {"paths": entries}}
    (prefix / "conda-meta" / f"{name}.json").write_text(json.dumps(record), encoding="utf-8")
    return url


def test_libraries_linking_accelerate_are_relinked_to_the_prefix_openblas(
    tmp_path: Path, macos_tools: list[list[str]]
) -> None:
    prefix = tmp_path / "xtb"
    lib = prefix / "lib"
    for sub in ("lib", "bin", "conda-meta"):
        (prefix / sub).mkdir(parents=True)
    # micromamba can hard-link an installed file to its package cache, which must stay untouched.
    cached = tmp_path / "pkgs" / "libxtb.6.dylib"
    cached.parent.mkdir()
    cached.write_bytes(_macho("@rpath/libxtb.6.dylib", fe.ACCELERATE, "/usr/lib/libSystem.B.dylib"))
    os.link(cached, lib / "libxtb.6.dylib")
    (lib / "libxtb.dylib").symlink_to("libxtb.6.dylib")  # recorded with the hash of the file it points to
    (lib / "libdftd4.4.dylib").write_bytes(_macho("@rpath/libdftd4.4.dylib", "@rpath/liblapack.3.dylib"))
    (lib / "libopenblas.0.dylib").write_bytes(_macho("@rpath/libopenblas.0.dylib"))
    (lib / "liblapack.3.dylib").symlink_to("libopenblas.0.dylib")
    (prefix / "bin" / "xtb").write_bytes(_macho("@rpath/libxtb.6.dylib"))
    (prefix / "bin" / "xtb-env").write_text("#!/bin/sh\n", encoding="utf-8")  # not Mach-O: not inspected
    pins = {_record(prefix, "xtb", ["lib/libxtb.6.dylib", "lib/libxtb.dylib", "bin/xtb", "bin/xtb-env"]): "a" * 64,
            _record(prefix, "dftd4", ["lib/libdftd4.4.dylib"]): "a" * 64,
            _record(prefix, "libopenblas", ["lib/libopenblas.0.dylib"]): "a" * 64}
    original = cached.read_bytes()

    assert fe.relink_accelerate(prefix) == ["lib/libxtb.6.dylib"]
    assert fe.linked_libraries(lib / "libxtb.6.dylib") == [
        "@rpath/libxtb.6.dylib", "@rpath/liblapack.3.dylib", "/usr/lib/libSystem.B.dylib"]
    assert ["codesign", "--force", "--sign", "-", str(lib / "libxtb.6.dylib")] in macos_tools
    assert not any(str(prefix / "bin" / "xtb-env") in cmd for cmd in macos_tools)
    assert cached.read_bytes() == original
    assert sorted(p.name for p in lib.iterdir()) == [
        "libdftd4.4.dylib", "liblapack.3.dylib", "libopenblas.0.dylib", "libxtb.6.dylib", "libxtb.dylib"]
    # The package record follows the relinked file, so the prefix still checks out, and a later
    # change to that file is still caught.
    assert fe.conda_prefix_problems(prefix, pins) == []
    note = (prefix / fe.MODIFIED_NOTE).read_text(encoding="utf-8")
    assert "- lib/libxtb.6.dylib, from conda-forge xtb 1.0 (b_0)\n" in note and fe.ACCELERATE in note
    assert "libxtb.dylib," not in note  # the link itself was not changed
    assert fe.relink_accelerate(prefix) == []
    (lib / "libxtb.6.dylib").write_bytes(_macho("@rpath/libxtb.6.dylib", "@rpath/liblapack.3.dylib", "trojan"))
    assert fe.conda_prefix_problems(prefix, pins) == ["file differs from its package: lib/libxtb.6.dylib",
                                                      "file differs from its package: lib/libxtb.dylib"]


def test_a_library_linking_accelerate_without_openblas_beside_it_is_refused(
    tmp_path: Path, macos_tools: list[list[str]]
) -> None:
    lib = tmp_path / "xtb" / "lib"
    lib.mkdir(parents=True)
    (lib / "libxtb.6.dylib").write_bytes(_macho("@rpath/libxtb.6.dylib", fe.ACCELERATE))
    with pytest.raises(SystemExit, match="no OpenBLAS"):
        fe.relink_accelerate(tmp_path / "xtb")
    assert not any(cmd[0] == "install_name_tool" for cmd in macos_tools)


def test_release_builds_cache_only_the_compiled_llama_cpp() -> None:
    workflow = (ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    cached = re.findall(r"actions/cache/(?:restore|save)@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+path: ([^\n]+)", workflow)
    assert cached == ["engines/${{ matrix.platform }}/llama"] * 2


def test_llama_cpp_downloads_nothing_while_building() -> None:
    # F-31: llama.cpp would fetch a prebuilt chat UI from a Hugging Face bucket during the build.
    flags = fe.LOCK["llama_cpp"]["cmake_common"]
    assert "-DLLAMA_USE_PREBUILT_UI=OFF" in flags and "-DLLAMA_BUILD_UI=OFF" in flags
    assert "-DLLAMA_CURL=OFF" in flags


def test_a_build_with_another_configuration_is_rebuilt(upstream: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    out = fe.ROOT / "engines" / "linux-x64" / "llama"
    out.mkdir(parents=True)
    (out / "llama-server").write_text("old build", encoding="utf-8")
    (out / "SOURCE_COMMIT").write_text(upstream["lock"]["llama_cpp"]["commit"] + "\nother-configuration\n", encoding="utf-8")
    monkeypatch.setattr(fe.subprocess, "run", _raise_at_cmake(subprocess.run))
    with pytest.raises(RuntimeError, match="reached the build"):
        fe.fetch_llama("linux-x64", jobs=1)
