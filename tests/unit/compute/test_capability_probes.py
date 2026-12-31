"""What the sidecar's child processes are given: no standard input, and threads that do not wait for one another.

The capability probes never give their child processes the sidecar's standard input.

Between requests the sidecar's standard input is an idle pipe. On Windows a child that inherited it
could block on it until the next request arrived (server._protocol_streams), so the probes give
their children the null device. Here fd 0 is such an idle pipe while each probe runs: a probe that
let its child inherit it would wait for its timeout and report nothing.
"""

from __future__ import annotations

import contextlib
import json
import os
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path

import pytest

from mfcompute import capabilities, paths, server

# Prints a version and what it read from its standard input: '' from the null device.
READS_STDIN = "import sys; print('probe 1.2.3', repr(sys.stdin.read()))"


@contextlib.contextmanager
def stdin_is_an_idle_pipe() -> Iterator[None]:
    """fd 0 is a pipe whose writer stays open and silent, as the sidecar's request pipe does."""
    saved = os.dup(0)
    read, write = os.pipe()
    os.dup2(read, 0)
    os.close(read)
    try:
        yield
    finally:
        os.dup2(saved, 0)
        os.close(saved)
        os.close(write)


def test_run_gives_its_child_the_null_device() -> None:
    with stdin_is_an_idle_pipe():
        out = capabilities._run([sys.executable, "-c", READS_STDIN], timeout=60)
    assert out.split() == ["probe", "1.2.3", "''"], out


def test_engine_version_gives_its_child_the_null_device(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(paths, "executable", lambda engine, name: Path(sys.executable))
    monkeypatch.setattr(paths, "scratch_dir", lambda: tmp_path)
    with stdin_is_an_idle_pipe():
        found = capabilities._engine_version("probe", "probe", ["-c", READS_STDIN], r"probe (\S+) ''")
    assert found == {"available": True, "version": "1.2.3", "path": sys.executable}


@pytest.mark.parametrize(("engine", "library"), [("xtb", "1"), ("mopac", "7")])
def test_threads_of_the_engines(monkeypatch: pytest.MonkeyPatch, engine: str, library: str) -> None:
    """xtb calls the linear algebra library from each of its own threads: with as many threads there, tin(II) bromide (three
    atoms) took 3 to 20 s on four processors and not 0.05. MOPAC has no threads but the library's."""
    monkeypatch.setattr(capabilities, "recommended_threads", lambda: 7)
    monkeypatch.setenv("OPENBLAS_NUM_THREADS", "4")  # the sidecar's own, or the user's
    env = capabilities.engine_env(engine)
    assert (env["OMP_NUM_THREADS"], env["OPENBLAS_NUM_THREADS"], env["MKL_NUM_THREADS"]) == ("7", library, library)
    alone = capabilities.engine_env(engine, 1)
    assert (alone["OMP_NUM_THREADS"], alone["OPENBLAS_NUM_THREADS"], alone["MKL_NUM_THREADS"]) == ("1", "1", "1")


def test_threads_of_xtb_sleep_while_they_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    """Awake, they take the processors from one another beside a quantum job: glycine took up to 4 s and not 0.1."""
    monkeypatch.delenv("OMP_WAIT_POLICY", raising=False)
    assert capabilities.engine_env("xtb")["OMP_WAIT_POLICY"] == "passive" and "OMP_WAIT_POLICY" not in capabilities.engine_env("vina")
    monkeypatch.setenv("OMP_WAIT_POLICY", "active")  # the user's
    assert capabilities.engine_env("xtb")["OMP_WAIT_POLICY"] == "active"


@pytest.mark.parametrize(("atoms", "threads"), [(3, "1"), (250, "1"), (251, "7")])
def test_mopac_has_one_thread_for_all_but_large_molecules(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, atoms: int, threads: str) -> None:
    from rdkit import Chem

    from mfcompute.jobs import JobContext
    from mfcompute.rpc import RpcError
    from mfcompute.sim import mopac

    seen: list[tuple[str, str]] = []

    def program(ctx: object, args: list[str], *, cwd: str, env: dict[str, str], **_: object) -> tuple[int, str]:
        seen.append((env["OPENBLAS_NUM_THREADS"], (Path(cwd) / "job.mop").read_text(encoding="utf-8").split("THREADS=", 1)[1].split()[0]))
        return 1, ""

    monkeypatch.setattr(capabilities, "recommended_threads", lambda: 7)
    monkeypatch.setattr(mopac, "run_process", program)
    monkeypatch.setattr(paths, "executable", lambda *_: tmp_path / "mopac")
    chain = Chem.MolFromSmiles(".".join(["[He]"] * atoms))
    chain.AddConformer(Chem.Conformer(atoms))
    with pytest.raises(RpcError):
        mopac.heat_of_formation(chain, JobContext("test", emit=lambda *_: None))
    assert seen == [(threads, threads)]


def test_threads_of_the_workers(monkeypatch: pytest.MonkeyPatch) -> None:
    """A worker process takes its environment from the sidecar, and NumPy reads the number as it loads. What the user has set
    stays."""
    for name in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS"):
        monkeypatch.setenv(name, "")
        monkeypatch.delenv(name)
    monkeypatch.setattr(os, "cpu_count", lambda: 8)
    server.share_processors()
    assert (os.environ["OMP_NUM_THREADS"], os.environ["OPENBLAS_NUM_THREADS"]) == ("7", "1")
    monkeypatch.setenv("OPENBLAS_NUM_THREADS", "2")
    server.share_processors()
    assert os.environ["OPENBLAS_NUM_THREADS"] == "2"


def test_the_threads_are_set_before_anything_else_is_loaded() -> None:
    """By the server as it starts. Its methods bring the libraries in."""
    watch = """
import os, sys
from mfcompute import server

class Watch:
    def find_spec(self, name, path=None, target=None):
        if name == "mfcompute.handlers":
            print(os.environ.get("OMP_NUM_THREADS"), os.environ.get("OPENBLAS_NUM_THREADS"), "numpy" in sys.modules, file=sys.stderr, flush=True)
            os._exit(0)

sys.meta_path.insert(0, Watch())
server.main()
"""
    env = {name: value for name, value in os.environ.items() if name not in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS")}
    seen = subprocess.run([sys.executable, "-c", watch], stdin=subprocess.DEVNULL, capture_output=True, text=True, check=True, timeout=60, env=env).stderr
    assert seen.split()[-3:] == [str(max(1, (os.cpu_count() or 2) - 1)), "1", "False"]


def test_numpy_is_not_loaded_before_the_threads_are_set() -> None:
    """The library starts its threads as it is loaded, so the server's module must not bring it in."""
    code = "import json, sys, mfcompute.server; print(json.dumps([m for m in ('numpy', 'scipy', 'pyscf') if m in sys.modules]))"
    assert json.loads(subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True, timeout=60).stdout) == []
