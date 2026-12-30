"""No process the sidecar started outlives it, however it ends (BUILD_LOG.md, loop 42).

The desktop shell quits by sending system.shutdown and closing the sidecar's stdin, and kills a sidecar still
running 4 s later (sidecar.rs). If the shell itself ends, the sidecar's stdin closes with no shutdown request.
A crash or a force-quit ends the sidecar outright. A quantum calculation's worker once ran on after all three.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

import psutil
import pytest

ROOT = Path(__file__).resolve().parents[3]


def _running(proc: psutil.Process) -> bool:
    """Still running: an ended process whose new parent has not reaped it yet does not count."""
    try:
        return proc.is_running() and proc.status() != psutil.STATUS_ZOMBIE
    except psutil.NoSuchProcess:
        return False


def _is_worker(proc: psutil.Process) -> bool:
    # A spawned child carries --multiprocessing-fork from source and in the frozen build (see
    # test_cancelling_a_repair_stops_its_engine_process).
    try:
        return "--multiprocessing-fork" in proc.cmdline() and _running(proc)
    except psutil.Error:
        return False


@pytest.mark.parametrize("ending", ["quit", "shell gone", "killed"])
def test_a_running_calculation_ends_with_the_sidecar(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, ending: str) -> None:
    from conftest import Sidecar

    monkeypatch.setenv("MF_DRAIN_SECONDS", "1")  # how long a sidecar whose input closed waits for its requests
    client = Sidecar(tmp_path)
    started: list[psutil.Process] = []
    try:
        if client.call("system.capabilities", {})["engines"]["libraries"].get("pyscf") == "unavailable":
            pytest.skip("this build has no PySCF")
        naphthalene = client.molecule("c1ccc2ccccc2c1", "naphthalene")
        request = client.send("qc.run", {"molecule": naphthalene, "settings": {"method": "B3LYP", "basis": "def2-TZVP"},
                                         "task": {"type": "energy", "frequencies": True}}, job_id="long")
        sidecar = psutil.Process(client.proc.pid)
        deadline = time.time() + 120
        while not any(_is_worker(p) for p in started) and time.time() < deadline:
            time.sleep(0.1)
            started = sidecar.children(recursive=True)
        assert any(_is_worker(p) for p in started), "the calculation's worker started"
        time.sleep(1.0)  # the worker is past its start-up and computing
        assert request not in client.responses or client.responses[request].empty(), "the calculation is still running"

        assert client.proc.stdin is not None
        stopping = time.time()
        if ending == "quit":  # the shell's quit (sidecar.rs)
            client.proc.stdin.write('{"jsonrpc":"2.0","id":"shell-shutdown","method":"system.shutdown","params":{}}\n')
            client.proc.stdin.flush()
            client.proc.stdin.close()
        elif ending == "shell gone":
            client.proc.stdin.close()
        else:
            client.proc.kill()
        client.proc.wait(timeout=60)
        if ending == "quit":
            assert time.time() - stopping < 4, "the shell kills a sidecar still running 4 s after asking it to quit"

        deadline = time.time() + 15
        while any(_running(p) for p in started) and time.time() < deadline:
            time.sleep(0.1)
        left = [p for p in started if _running(p)]
        assert not left, f"still running after the sidecar ended ({ending}): {[p.pid for p in left]}"
    finally:
        for proc in started:
            if _running(proc):
                proc.kill()
        client.close()


# A sidecar, from source, that has started a worker of its own: time.sleep does not watch for its parent's end
# (jobs.exit_with_parent), so only the sidecar's own clean-up as it exits (server.stop_workers) can end it.
SIDECAR_WITH_A_WORKER = """
import multiprocessing
import sys
import time
from pathlib import Path

from mfcompute import server

if __name__ == "__main__":
    worker = multiprocessing.get_context("spawn").Process(target=time.sleep, args=(120,), daemon=True)
    worker.start()
    Path(sys.argv[1]).write_text(str(worker.pid))
    server.main()
"""


def test_the_sidecar_ends_its_workers_before_it_exits(tmp_path: Path) -> None:
    script = tmp_path / "sidecar_with_a_worker.py"
    script.write_text(SIDECAR_WITH_A_WORKER, encoding="utf-8")
    pid_file = tmp_path / "worker.pid"
    env = dict(os.environ, MF_RESOURCE_DIR=str(ROOT), MF_DATA_DIR=str(tmp_path), PYTHONUNBUFFERED="1")
    proc = subprocess.Popen([sys.executable, str(script), str(pid_file)], cwd=ROOT / "compute", stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding="utf-8", env=env)
    worker: psutil.Process | None = None
    try:
        assert proc.stdout is not None and proc.stdin is not None
        assert json.loads(proc.stdout.readline())["method"] == "ready"
        worker = psutil.Process(int(pid_file.read_text()))
        assert _running(worker)
        proc.stdin.write('{"jsonrpc":"2.0","id":"shell-shutdown","method":"system.shutdown","params":{}}\n')
        proc.stdin.flush()
        proc.stdin.close()
        assert proc.wait(timeout=30) == 0
        deadline = time.time() + 5
        while _running(worker) and time.time() < deadline:
            time.sleep(0.1)
        assert not _running(worker), "the worker outlived the sidecar"
    finally:
        if proc.poll() is None:
            proc.kill()
        if worker is not None and _running(worker):
            worker.kill()


def test_a_model_server_an_earlier_sidecar_left_running_is_stopped_by_the_next(tmp_path: Path) -> None:
    """A sidecar that was killed or crashed could not stop its model server; the next to start stops it
    (llm.stop_orphaned_servers). A stand-in process plays the server."""
    from conftest import Sidecar

    server = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])
    try:
        ended = subprocess.Popen([sys.executable, "-c", "pass"])
        ended.wait()
        run = tmp_path / "run"
        run.mkdir()
        identity = psutil.Process(server.pid)
        note = {"owner": {"pid": ended.pid, "name": "moleculeforge-compute-that-ended", "created": 0.0},
                "server": {"pid": server.pid, "name": identity.name(), "created": identity.create_time()}}
        (run / f"llama-server-{ended.pid}.json").write_text(json.dumps(note), encoding="utf-8")
        client = Sidecar(tmp_path)
        try:
            server.wait(timeout=20)
            deadline = time.time() + 10
            while list(run.glob("llama-server-*.json")) and time.time() < deadline:
                time.sleep(0.1)
            assert not list(run.glob("llama-server-*.json")), "the note went with the server"
        finally:
            client.close()
    finally:
        if server.poll() is None:
            server.kill()
            server.wait()
