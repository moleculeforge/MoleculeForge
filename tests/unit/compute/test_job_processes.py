"""Child processes end with their job, and none outlives the sidecar (BUILD_LOG.md, loop 42).

Quantum calculations and repair's DFT steps run in spawned Python workers. A cancelled job ends its worker,
the sidecar ends the workers left as it exits, and a worker whose sidecar was killed (a crash, a force-quit,
the desktop shell's fallback 4 s after asking it to quit) ends by itself.
"""

from __future__ import annotations

import io
import json
import multiprocessing
import os
import signal
import subprocess
import sys
import time
from collections.abc import Iterator
from multiprocessing.connection import Connection
from multiprocessing.process import BaseProcess
from pathlib import Path
from typing import Any

import psutil
import pytest

from mfcompute import paths
from mfcompute import server as server_module
from mfcompute.ai import llm
from mfcompute.jobs import JobContext, exit_with_parent, terminate_process
from mfcompute.qc import engine
from mfcompute.registry import METHODS, MethodSpec
from mfcompute.rpc import JOB_CANCELLED

SPAWN = multiprocessing.get_context("spawn")  # how the sidecar starts its workers on every platform


def _running(proc: psutil.Process) -> bool:
    """Still running: an ended process whose new parent has not reaped it yet does not count."""
    try:
        return proc.is_running() and proc.status() != psutil.STATUS_ZOMBIE
    except psutil.NoSuchProcess:
        return False


def _stop(proc: BaseProcess) -> None:
    if proc.is_alive():
        proc.kill()
    proc.join(10)


def _silent_worker(payload: dict[str, Any], channel: Any) -> None:  # runs in a spawned process
    time.sleep(120)


def _ignores_termination() -> None:  # runs in a spawned process
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    time.sleep(120)


def _watching_worker() -> None:  # runs in a spawned process
    exit_with_parent()
    time.sleep(120)


def _starts_a_watching_worker(report: Connection) -> None:  # runs in a spawned process: the "sidecar"
    worker = SPAWN.Process(target=_watching_worker, daemon=True)
    worker.start()
    report.send(worker.pid)
    time.sleep(120)


def test_the_sidecar_ends_every_worker_left_as_it_exits() -> None:
    workers = [SPAWN.Process(target=time.sleep, args=(120,), daemon=True) for _ in range(2)]
    for proc in workers:
        proc.start()
    try:
        server_module.stop_workers()
        assert not any(proc.is_alive() for proc in workers)
        assert not multiprocessing.active_children()
    finally:
        for proc in workers:
            _stop(proc)


@pytest.mark.skipif(sys.platform == "win32", reason="Windows ends a process without asking it first")
def test_a_worker_that_ignores_the_request_to_end_is_killed() -> None:
    proc = SPAWN.Process(target=_ignores_termination, daemon=True)
    proc.start()
    try:
        time.sleep(1.0)  # the worker has started and ignores SIGTERM
        started = time.monotonic()
        terminate_process(proc)
        assert not proc.is_alive()
        assert 2.5 < time.monotonic() - started < 8, "asked first, then killed after the 3 s grace"
    finally:
        _stop(proc)


def test_a_cancelled_quantum_job_whose_worker_was_ended_for_it_reports_the_cancel() -> None:
    """As the sidecar exits it ends the workers of the jobs it has just cancelled (stop_workers): such a job
    was cancelled, and does not report its worker as having stopped unexpectedly."""
    import threading

    ctx = JobContext("quantum")
    before = set(multiprocessing.active_children())
    outcome: list[BaseException] = []

    def run() -> None:
        try:
            engine._spawn(_silent_worker, {}, ctx, 600.0, "quantum")
        except BaseException as exc:
            outcome.append(exc)

    thread = threading.Thread(target=run)
    thread.start()
    deadline = time.monotonic() + 60
    workers: list[BaseProcess] = []
    while not workers and time.monotonic() < deadline:
        workers = [p for p in multiprocessing.active_children() if p not in before]
        time.sleep(0.01)
    try:
        assert workers, "the worker started"
        ctx.cancel()
        terminate_process(workers[0])
        thread.join(30)
        assert outcome and getattr(outcome[0], "code", None) == JOB_CANCELLED, outcome
    finally:
        for proc in workers:
            _stop(proc)


def test_a_worker_ends_when_the_process_that_started_it_is_killed() -> None:
    receive, send = SPAWN.Pipe(duplex=False)
    sidecar = SPAWN.Process(target=_starts_a_watching_worker, args=(send,))
    sidecar.start()
    worker: psutil.Process | None = None
    try:
        assert receive.poll(60), "the worker started"
        worker = psutil.Process(receive.recv())
        time.sleep(1.0)  # the worker is past its start-up and watching
        assert _running(worker)
        sidecar.kill()
        sidecar.join(10)
        deadline = time.monotonic() + 15
        while _running(worker) and time.monotonic() < deadline:
            time.sleep(0.05)
        assert not _running(worker), "the worker outlived the process that started it"
    finally:
        _stop(sidecar)
        if worker is not None and _running(worker):
            worker.kill()


def test_a_worker_called_directly_watches_no_parent() -> None:
    exit_with_parent()  # not a spawned process: nothing to watch, and this test process carries on


# -- the server ----------------------------------------------------------------------------------------

STARTED: list[str] = []


def _until_cancelled(params: Any, ctx: JobContext) -> dict[str, Any]:
    STARTED.append(ctx.job_id)
    deadline = time.monotonic() + 10
    while not ctx.cancelled and time.monotonic() < deadline:
        time.sleep(0.01)
    ctx.check()
    return {"finished": True}


@pytest.fixture
def server() -> Any:
    METHODS["test.untilCancelled"] = MethodSpec("test.untilCancelled", None, _until_cancelled, "interactive", "")
    STARTED.clear()
    out = io.StringIO()
    instance = server_module.Server(out)
    try:
        yield instance, out
    finally:
        instance.shutdown()
        METHODS.pop("test.untilCancelled", None)


def _start(instance: Any, req_id: int, job_id: str) -> None:
    instance.handle_line(json.dumps({"jsonrpc": "2.0", "id": req_id, "method": "test.untilCancelled", "params": {"jobId": job_id}}))


def _responses(out: io.StringIO) -> dict[Any, dict[str, Any]]:
    return {msg["id"]: msg for msg in map(json.loads, out.getvalue().splitlines()) if "id" in msg}


def _wait_started(count: int) -> None:
    deadline = time.monotonic() + 10
    while len(STARTED) < count and time.monotonic() < deadline:
        time.sleep(0.01)
    assert len(STARTED) == count


@pytest.mark.parametrize("how", ["job.cancel", "shutdown"])
def test_requests_that_share_a_job_id_are_all_cancelled(server: Any, how: str) -> None:
    """A client may reuse a job id: each running request stays reachable by job.cancel and by the shutdown,
    which must stop every process the sidecar started."""
    instance, out = server
    _start(instance, 1, "same")
    _start(instance, 2, "same")
    _wait_started(2)
    if how == "job.cancel":
        assert instance.cancel("same") is True
    else:
        instance.cancel_all()
    instance.drain(5)
    responses = _responses(out)
    assert {1, 2} <= set(responses)
    assert all(responses[i]["error"]["code"] == JOB_CANCELLED for i in (1, 2))
    assert instance.cancel("same") is False, "finished requests are forgotten"


def test_a_request_that_starts_during_the_shutdown_is_cancelled_as_it_starts(server: Any) -> None:
    instance, out = server
    instance.shutting_down.set()
    started = time.monotonic()
    _start(instance, 3, "late")
    instance.drain(15)
    assert _responses(out)[3]["error"]["code"] == JOB_CANCELLED
    assert time.monotonic() - started < 5


# -- the model server ----------------------------------------------------------------------------------


@pytest.fixture
def run_dir(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[Path]:
    monkeypatch.setenv("MF_DATA_DIR", str(tmp_path))
    paths.user_dir.cache_clear()
    yield paths.private_dir("run")
    paths.user_dir.cache_clear()


def _process() -> subprocess.Popen[bytes]:
    return subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])


def _ended_sidecar() -> dict[str, Any]:
    """A sidecar that has ended. Its pid may since have been reused, by a process of another name."""
    done = subprocess.Popen([sys.executable, "-c", "pass"])
    done.wait()
    return {"pid": done.pid, "name": "moleculeforge-compute-that-ended", "created": 0.0}


def _note(run_dir: Path, owner: dict[str, Any], server: Any) -> Path:
    note = run_dir / f"llama-server-{owner['pid']}.json"
    note.write_text(json.dumps({"owner": owner, "server": server}), encoding="utf-8")
    return note


def _end(proc: subprocess.Popen[bytes]) -> None:
    if proc.poll() is None:
        proc.kill()
    proc.wait()


def test_a_model_server_left_by_a_sidecar_that_ended_is_stopped(run_dir: Path) -> None:
    server = _process()
    try:
        owner = _ended_sidecar()
        note = _note(run_dir, owner, llm._identity(psutil.Process(server.pid)))
        key = run_dir / f"llama-server-{owner['pid']}.key"
        key.write_text("token\n", encoding="utf-8")
        assert llm.stop_orphaned_servers() == 1
        server.wait(timeout=10)
        assert not note.exists() and not key.exists()
    finally:
        _end(server)


def test_the_model_server_of_another_copy_of_the_app_keeps_running(run_dir: Path) -> None:
    server = _process()
    try:
        note = _note(run_dir, llm._identity(psutil.Process()), llm._identity(psutil.Process(server.pid)))
        assert llm.stop_orphaned_servers() == 0
        assert server.poll() is None and note.exists()
    finally:
        _end(server)


@pytest.mark.parametrize("change", ["start time", "name"])
def test_a_process_that_reused_a_noted_servers_pid_is_left_alone(run_dir: Path, change: str) -> None:
    other = _process()
    try:
        identity = llm._identity(psutil.Process(other.pid))
        noted = {**identity, "created": identity["created"] - 3600} if change == "start time" else {**identity, "name": "llama-server"}
        note = _note(run_dir, _ended_sidecar(), noted)
        assert llm.stop_orphaned_servers() == 0
        assert other.poll() is None, "an unrelated process was stopped"
        assert not note.exists()
    finally:
        _end(other)


def test_notes_that_cannot_be_read_are_removed(run_dir: Path) -> None:
    notes = [run_dir / "llama-server-1.json", run_dir / "llama-server-2.json", run_dir / "llama-server-3.json"]
    notes[0].write_text("{not json", encoding="utf-8")
    notes[1].write_text(json.dumps({"owner": 3}), encoding="utf-8")
    notes[2].write_text(json.dumps({"owner": 3, "server": [4]}), encoding="utf-8")
    assert llm.stop_orphaned_servers() == 0
    assert not any(note.exists() for note in notes)


def test_the_sidecar_notes_its_model_server_and_forgets_it_once_stopped(run_dir: Path) -> None:
    server = _process()
    try:
        llm._record_server(server)
        note = json.loads(llm._record_path().read_text(encoding="utf-8"))
        assert note["server"]["pid"] == server.pid and note["owner"]["pid"] == os.getpid()
        llm.RUNTIME.proc = server
        llm.shutdown_server()
        assert server.poll() is not None
        assert not llm._record_path().exists()
    finally:
        llm.RUNTIME.proc = None
        _end(server)
