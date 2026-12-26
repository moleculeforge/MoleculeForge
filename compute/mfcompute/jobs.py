"""Job contexts: progress streaming, cooperative cancellation and child-process control."""

from __future__ import annotations

import contextlib
import multiprocessing
import os
import subprocess
import threading
import time
from collections.abc import Callable
from multiprocessing.process import BaseProcess
from typing import Any

from .progress import Say
from .rpc import Cancelled

Emitter = Callable[[str, dict[str, Any]], None]


class JobContext:
    """Handed to every handler. Interactive calls get a context too (never cancelled)."""

    def __init__(self, job_id: str, emit: Emitter | None = None) -> None:
        self.job_id = job_id
        self._emit = emit
        self._cancel = threading.Event()
        self._children: list[subprocess.Popen[Any]] = []
        self._lock = threading.Lock()
        self._last_emit = 0.0
        self.started = time.perf_counter()

    def derive(self, emit: Emitter | None) -> JobContext:
        """A context with a different emitter that shares this job's id and cancellation flag."""
        child = JobContext(self.job_id, emit)
        child._cancel = self._cancel
        return child

    # -- cancellation -------------------------------------------------
    def cancel(self) -> None:
        self._cancel.set()
        with self._lock:
            children = list(self._children)
        for child in children:
            terminate_process(child)

    @property
    def cancelled(self) -> bool:
        return self._cancel.is_set()

    def check(self) -> None:
        """Raise :class:`Cancelled` if a cancel was requested."""
        if self._cancel.is_set():
            raise Cancelled(self.job_id)

    # -- child processes ----------------------------------------------
    def adopt(self, proc: subprocess.Popen[Any]) -> None:
        with self._lock:
            self._children.append(proc)
        if self._cancel.is_set():
            terminate_process(proc)

    def release(self, proc: subprocess.Popen[Any]) -> None:
        with self._lock:
            if proc in self._children:
                self._children.remove(proc)

    # -- progress -----------------------------------------------------
    def progress(
        self,
        percent: float,
        stage: str,
        detail: Say | None = None,
        data: dict[str, Any] | None = None,
        *,
        force: bool = False,
    ) -> None:
        """Emit a progress notification (rate limited to ~30 Hz unless forced).

        ``detail`` says what the job is doing (see ``progress.py``): the UI shows it in the user's
        language, and ``message`` carries its English text. Without one, the UI keeps showing the
        last detail of the same stage (log lines and frames come without one).
        """
        if self._emit is None:
            return
        now = time.perf_counter()
        if not force and now - self._last_emit < 1 / 30 and percent < 100:
            return
        self._last_emit = now
        params: dict[str, Any] = {
            "jobId": self.job_id,
            "percent": round(max(0.0, min(100.0, percent)), 2),
            "stage": stage,
            "message": detail.text if detail is not None else "",
        }
        if detail is not None:
            params["detail"] = detail.as_detail()
        if data is not None:
            params["data"] = data
        self._emit("progress", params)

    def notify(self, method: str, params: dict[str, Any]) -> None:
        if self._emit is not None:
            self._emit(method, {"jobId": self.job_id, **params})

    @property
    def elapsed_ms(self) -> int:
        return int((time.perf_counter() - self.started) * 1000)


def terminate_process(proc: subprocess.Popen[Any] | BaseProcess) -> None:
    """Ask a child to end (SIGTERM; TerminateProcess on Windows), give it 3 s, then kill it.

    A spawned Python worker (``multiprocessing``) is never stopped this way while its job reads from it: a
    worker ended in the middle of writing a message would leave that read waiting for ever. Its job stops it
    itself, and the sidecar stops those left only as it exits (``server.stop_workers``)."""
    if isinstance(proc, BaseProcess):
        # Its job's thread may be joining it at the same time: a join can then return early, so whether
        # it still runs is asked again rather than taken from the join.
        if not proc.is_alive():
            return
        with contextlib.suppress(Exception):
            proc.terminate()
            proc.join(timeout=3)
        if proc.is_alive():
            with contextlib.suppress(Exception):
                proc.kill()
                proc.join(timeout=1)
        return
    if proc.poll() is not None:
        return
    try:
        proc.terminate()
        proc.wait(timeout=3)
    except Exception:  # escalate to kill on any failure
        with contextlib.suppress(Exception):
            proc.kill()


def exit_with_parent() -> None:
    """Called first in a spawned worker: the worker then ends as soon as the process that started it has.

    A sidecar that shuts down stops its workers itself (``server.stop_workers``), but one that is killed
    cannot: the desktop shell kills a sidecar still running 4 s after asking it to quit, and a crash or a
    force-quit ends it the same way. Its quantum calculation would otherwise run on, on every core and for
    hours, with no one to report to. ``multiprocessing.parent_process()`` sees the parent end: the pipe
    only the parent holds open reaches its end, or on Windows the parent's process handle is signalled."""
    parent = multiprocessing.parent_process()
    if parent is None:  # not a spawned worker (a test calling the entry point itself)
        return

    def watch() -> None:
        parent.join()
        os._exit(1)

    threading.Thread(target=watch, name="exit-with-parent", daemon=True).start()


def run_process(
    ctx: JobContext,
    args: list[str],
    *,
    cwd: str,
    env: dict[str, str] | None = None,
    timeout: float | None = None,
    on_line: Callable[[str], None] | None = None,
) -> tuple[int, str]:
    """Run an engine subprocess under job control, streaming stdout lines to ``on_line``."""
    ctx.check()
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    proc = subprocess.Popen(
        args,
        cwd=cwd,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        stdin=subprocess.DEVNULL,
        text=True,
        encoding="utf-8",
        errors="replace",
        creationflags=creationflags,
    )
    ctx.adopt(proc)
    deadline = None if timeout is None else time.monotonic() + timeout
    lines: list[str] = []
    try:
        assert proc.stdout is not None
        for line in proc.stdout:
            lines.append(line)
            if on_line is not None:
                on_line(line)
            if deadline is not None and time.monotonic() > deadline:
                terminate_process(proc)
                break
        proc.wait()
    finally:
        ctx.release(proc)
    ctx.check()
    return proc.returncode, "".join(lines)
