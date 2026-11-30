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
    assert HEX64.match(lock["model"]["sha256"]) and HEX64.match(lock["fonts"]["sha256"])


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
