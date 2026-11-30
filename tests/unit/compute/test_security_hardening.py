"""Security review regressions for the compute sidecar: each attack is refused and the
legitimate use still works.

* F-06: the model server's API key never appears on its command line.
* F-07: the model server's port comes from the server's own log, not from a port chosen earlier.
* F-09: the per-user data folders are private to the user.
* F-13: files with more molecules than the limit are refused before they are processed.
"""

from __future__ import annotations

import os
import stat
import time
from collections.abc import Iterator
from pathlib import Path

import pytest

from mfcompute import paths
from mfcompute.ai import llm
from mfcompute.chem import convert
from mfcompute.rpc import RpcError

POSIX = os.name == "posix"


def _mode(path: Path) -> int:
    return stat.S_IMODE(path.stat().st_mode)


@pytest.fixture
def data_dir(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[Path]:
    base = tmp_path / "moleculeforge"
    base.mkdir()
    if POSIX:
        os.chmod(base, 0o755)  # as an earlier version created it
    monkeypatch.setenv("MF_DATA_DIR", str(base))
    paths.user_dir.cache_clear()
    yield base
    paths.user_dir.cache_clear()


def test_model_server_command_line_carries_no_secret(tmp_path: Path) -> None:
    key_file = tmp_path / "server.key"
    args = llm.server_args(Path("llama-server"), Path("model.gguf"), key_file, context_size=8192, threads=4, gpu_layers=0)
    assert "--api-key" not in args
    assert args[args.index("--api-key-file") + 1] == str(key_file)
    assert args[args.index("--host") + 1] == "127.0.0.1"
    assert args[args.index("--port") + 1] == "0"
    for flag in ("--no-slots", "--offline", "--no-webui"):
        assert flag in args


def test_model_server_key_file_is_private(data_dir: Path) -> None:
    key_file = llm.write_key_file("first-token")
    assert key_file.read_text(encoding="utf-8") == "first-token\n"
    assert key_file.is_relative_to(data_dir)
    if POSIX:
        assert _mode(key_file) == 0o600
        assert _mode(key_file.parent) == 0o700
    again = llm.write_key_file("second-token")  # a stale file from a crash is replaced, not reused
    assert again == key_file
    assert key_file.read_text(encoding="utf-8") == "second-token\n"
    if POSIX:
        assert _mode(key_file) == 0o600


@pytest.mark.parametrize(
    ("log", "port"),
    [
        ("0.20.741.238 I srv  server_on_li: listening on http://127.0.0.1:36025\n", 36025),
        ("main: loading model\nsrv  init: initializing slots\n", 0),
        ("", 0),
        ("listening on http://0.0.0.0:8080\n", 0),
        ("listening on http://127.0.0.1.evil.example:8080\n", 0),
        ("listening on http://127.0.0.1:99999\n", 0),
        ("listening on http://127.0.0.1:0\n", 0),
    ],
)
def test_model_server_port_comes_from_its_own_log(log: str, port: int) -> None:
    assert llm.listening_port(log) == port


@pytest.mark.skipif(not POSIX, reason="Windows profile folders are private to their user")
def test_data_folders_are_private(data_dir: Path) -> None:
    assert paths.user_dir() == data_dir
    assert _mode(data_dir) == 0o700
    for folder in (paths.scratch_dir(), paths.private_dir("logs"), paths.private_dir("run")):
        assert folder.parent == data_dir
        assert _mode(folder) == 0o700


def test_files_with_too_many_molecules_are_refused_quickly() -> None:
    limit = convert.MAX_RECORDS
    started = time.monotonic()
    with pytest.raises(RpcError) as smiles:
        convert.parse("smiles", "\n".join(["C"] * (limit + 1)), embed3d=False)
    assert smiles.value.data == {"code": "TOO_MANY_RECORDS", "format": "smiles", "limit": limit}
    record = "methane\n  test\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\nM  END\n$$$$\n"
    with pytest.raises(RpcError) as sdf:
        convert.parse("sdf", record * (limit + 1), embed3d=False)
    assert sdf.value.data["code"] == "TOO_MANY_RECORDS"
    with pytest.raises(RpcError) as inchi:
        convert.parse("inchi", "\n".join(["InChI=1S/CH4/h1H4"] * (limit + 1)), embed3d=False)
    assert inchi.value.data["code"] == "TOO_MANY_RECORDS"
    assert time.monotonic() - started < 30, "refused before the records are processed"


def test_files_within_the_limit_are_read() -> None:
    molecules = convert.parse("smiles", "C methane\nCC ethane\nCCC propane", embed3d=False)
    assert [m.name for m in molecules] == ["methane", "ethane", "propane"]
    record = "methane\n  test\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\nM  END\n$$$$\n"
    assert len(convert.parse("sdf", record * 3, embed3d=False)) == 3
