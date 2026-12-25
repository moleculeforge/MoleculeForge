"""JSON-RPC 2.0 endpoint over stdio (newline-delimited JSON).

Protocol
--------
* The shell writes one JSON-RPC request per line to stdin.
* The sidecar writes responses and notifications, one per line, to stdout.
* Long-running methods emit ``progress`` notifications
  ``{"method": "progress", "params": {jobId, percent, stage, message, detail?, data?}}``
  (``detail`` names what the job is doing, see ``progress.py``) and can be cancelled with ``job.cancel`` (or ``ai.cancel``) using the jobId
  supplied in the request params.
* Library code that prints to stdout cannot corrupt the stream: file descriptor 1
  is re-pointed at stderr at start-up and the protocol writes to a private
  duplicate of the original stdout. Likewise the protocol reads a private
  duplicate of stdin, and file descriptor 0 becomes the null device (see
  ``_protocol_streams``).
"""

from __future__ import annotations

import json
import logging
import logging.handlers
import multiprocessing
import os
import sys
import threading
import traceback
import uuid
from concurrent.futures import Future, ThreadPoolExecutor
from concurrent.futures import wait as wait_futures
from typing import Any, TextIO

from pydantic import ValidationError

from . import __version__, runtime
from .jobs import JobContext, terminate_process
from .registry import METHODS, MethodSpec
from .rpc import (
    INTERNAL_ERROR,
    INVALID_PARAMS,
    INVALID_REQUEST,
    METHOD_NOT_FOUND,
    PARSE_ERROR,
    RpcError,
    jsonable,
)

log = logging.getLogger("mfcompute")

MAX_LINE_BYTES = 64 * 1024 * 1024


class Server:
    def __init__(self, out: TextIO) -> None:
        self._out = out
        self._write_lock = threading.Lock()
        cores = os.cpu_count() or 2
        self._interactive = ThreadPoolExecutor(max_workers=max(2, min(4, cores)), thread_name_prefix="rpc")
        self._jobs = ThreadPoolExecutor(max_workers=max(1, min(3, cores // 2)), thread_name_prefix="job")
        self._ai = ThreadPoolExecutor(max_workers=1, thread_name_prefix="ai")
        # Each job id's running requests: a client may reuse an id, and every request must still be
        # reachable by job.cancel and by the shutdown.
        self._active: dict[str, list[JobContext]] = {}
        self._futures: set[Future[None]] = set()
        self._active_lock = threading.Lock()
        self.shutting_down = threading.Event()

    # -- output -------------------------------------------------------
    def send(self, message: dict[str, Any]) -> None:
        line = json.dumps(jsonable(message), ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        with self._write_lock:
            self._out.write(line + "\n")
            self._out.flush()

    def notify(self, method: str, params: dict[str, Any]) -> None:
        self.send({"jsonrpc": "2.0", "method": method, "params": params})

    def _respond(self, req_id: Any, result: Any) -> None:
        if req_id is not None:
            self.send({"jsonrpc": "2.0", "id": req_id, "result": result})

    def _error(self, req_id: Any, err: RpcError) -> None:
        if req_id is not None:
            self.send({"jsonrpc": "2.0", "id": req_id, "error": err.to_json()})

    # -- jobs -----------------------------------------------------------
    def cancel(self, job_id: str) -> bool:
        with self._active_lock:
            contexts = list(self._active.get(job_id, ()))
        for ctx in contexts:
            ctx.cancel()
        return bool(contexts)

    def cancel_all(self) -> None:
        """Cancel every running request; the engines their jobs run (``JobContext.adopt``) stop at once."""
        with self._active_lock:
            contexts = [ctx for group in self._active.values() for ctx in group]
        for ctx in contexts:
            ctx.cancel()

    # -- dispatch ---------------------------------------------------------
    def handle_line(self, raw: str) -> None:
        raw = raw.strip()
        if not raw:
            return
        if len(raw) > MAX_LINE_BYTES:
            self.send({"jsonrpc": "2.0", "id": None, "error": {"code": INVALID_REQUEST, "message": "Request too large"}})
            return
        try:
            message = json.loads(raw)
        except (ValueError, RecursionError) as exc:  # a number of over 4,300 digits or 50,000 nested lists is no JSONDecodeError
            self.send({"jsonrpc": "2.0", "id": None, "error": {"code": PARSE_ERROR, "message": f"Parse error: {exc}"}})
            return
        if isinstance(message, list):
            for item in message:
                self._dispatch(item)
        else:
            self._dispatch(message)

    def _dispatch(self, message: Any) -> None:
        if not isinstance(message, dict) or message.get("jsonrpc") != "2.0" or not isinstance(message.get("method"), str):
            req_id = message.get("id") if isinstance(message, dict) else None
            self._error(req_id, RpcError(INVALID_REQUEST, "Invalid JSON-RPC 2.0 request"))
            return
        req_id = message.get("id")
        name: str = message["method"]
        spec = METHODS.get(name)
        if spec is None:
            self._error(req_id, RpcError(METHOD_NOT_FOUND, f"Method not found: {name}"))
            return
        raw_params = message.get("params", {})
        if raw_params is None:
            raw_params = {}
        if not isinstance(raw_params, dict):
            self._error(req_id, RpcError(INVALID_PARAMS, "params must be an object"))
            return
        # ``jobId`` is a transport-level field (progress routing + cancellation) that every client
        # request may carry; it is only passed on to parameter models that declare it.
        raw_params = dict(raw_params)
        job_field = raw_params.pop("jobId", None)
        job_id = job_field if isinstance(job_field, str) and 0 < len(job_field) <= 128 else None
        if spec.params is not None and job_id is not None and "jobId" in spec.params.model_fields:
            raw_params["jobId"] = job_id
        try:
            params = spec.params.model_validate(raw_params) if spec.params is not None else raw_params
        except ValidationError as exc:
            details = [{"loc": ".".join(str(p) for p in e["loc"]), "msg": e["msg"]} for e in exc.errors()[:20]]
            self._error(req_id, RpcError(INVALID_PARAMS, "Invalid params", details))
            return
        # Control requests (job.cancel, ai.cancel, ping …) name *another* job in ``jobId``; they get
        # their own id and are never registered as cancellable work.
        own_id = f"ctl-{uuid.uuid4().hex[:12]}" if spec.kind == "control" else (job_id or f"job-{uuid.uuid4().hex[:12]}")
        ctx = JobContext(own_id, self.notify)
        pool = {"interactive": self._interactive, "control": None, "job": self._jobs, "ai": self._ai}[spec.kind]
        if pool is None:
            self._run(spec, params, ctx, req_id)
        else:
            future = pool.submit(self._run, spec, params, ctx, req_id)
            self._futures.add(future)
            future.add_done_callback(self._futures.discard)

    def drain(self, timeout: float) -> None:
        """Wait for in-flight requests (used when stdin closes without an explicit shutdown)."""
        pending = list(self._futures)
        if pending:
            wait_futures(pending, timeout=timeout)

    def _run(self, spec: MethodSpec, params: Any, ctx: JobContext, req_id: Any) -> None:
        cancellable = spec.kind != "control"
        if cancellable:
            with self._active_lock:
                self._active.setdefault(ctx.job_id, []).append(ctx)
            if self.shutting_down.is_set():  # began as the sidecar shut down: cancel_all may have looked already
                ctx.cancel()
        try:
            result = spec.handler(params, ctx)
            self._respond(req_id, jsonable(result))
        except RpcError as err:
            self._error(req_id, err)
        except Exception as exc:
            log.error("method %s failed: %s\n%s", spec.name, exc, traceback.format_exc())
            self._error(req_id, RpcError(INTERNAL_ERROR, f"{type(exc).__name__}: {exc}", {"method": spec.name}))
        finally:
            if cancellable:
                with self._active_lock:
                    group = self._active.get(ctx.job_id, [])
                    if ctx in group:
                        group.remove(ctx)
                    if not group:
                        self._active.pop(ctx.job_id, None)

    def shutdown(self) -> None:
        """Cancel every job and stop the model server; ``main`` then ends the workers left (``stop_workers``)."""
        self.shutting_down.set()
        self.cancel_all()
        from .ai import llm  # local import: only shut down if loaded

        llm.shutdown_server()
        for pool in (self._interactive, self._jobs, self._ai):
            pool.shutdown(wait=False, cancel_futures=True)




def stop_workers() -> None:
    """End the spawned Python workers still running (PySCF's), as this process exits.

    A cancelled job ends its worker itself, but only at its next look at its cancel flag, and the process
    exits without waiting for that: ``os._exit`` also skips multiprocessing's own clean-up of its children.
    A quantum calculation would otherwise run on after the app had quit. Each worker also ends itself when
    this process has gone (``jobs.exit_with_parent``), which covers a sidecar that is killed instead."""
    for child in multiprocessing.active_children():
        terminate_process(child)


def _stop_orphaned_model_servers() -> None:
    """Stop a model server that an earlier sidecar, killed or crashed, left running (``llm.stop_orphaned_servers``)."""
    try:
        from .ai import llm

        stopped = llm.stop_orphaned_servers()
        if stopped:
            log.info("stopped %d model server(s) left running by an earlier sidecar", stopped)
    except Exception:
        log.exception("could not look for model servers left running by an earlier sidecar")


def _configure_logging() -> None:
    from .paths import private_dir

    log_dir = private_dir("logs")
    handler = logging.handlers.RotatingFileHandler(log_dir / "compute.log", maxBytes=2_000_000, backupCount=3, encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s"))
    stderr = logging.StreamHandler(sys.stderr)
    stderr.setFormatter(logging.Formatter("[compute] %(levelname)s %(message)s"))
    root = logging.getLogger()
    root.setLevel(logging.INFO)
    root.addHandler(handler)
    root.addHandler(stderr)


def _protocol_streams() -> tuple[TextIO, TextIO]:
    """Private duplicates of the real stdin and stdout for the protocol (requests, responses).

    Then fd 1 points at stderr, so library code that prints cannot corrupt the responses, and fd 0
    (with the process's standard input handle on Windows) at the null device, so nothing else can
    read or query the request pipe. On Windows a read that is waiting on a synchronous pipe blocks
    every other use of that pipe until data arrives: a library's C runtime checking its standard
    input as its DLL loads on a worker thread, or a child process given it as stdin, would wait
    for the next request. Requests are UTF-8 whatever the system code page (cp1252, or cp874 on
    Thai systems, would mangle non-ASCII text such as Thai names)."""
    sys.stdout.flush()
    responses = os.dup(1)
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    requests = os.dup(0)
    null = os.open(os.devnull, os.O_RDONLY)
    os.dup2(null, 0)
    os.close(null)
    return (os.fdopen(requests, "r", encoding="utf-8", errors="replace"),
            os.fdopen(responses, "w", encoding="utf-8", buffering=1, newline="\n"))


def share_processors() -> None:
    """Set how many threads the libraries start, here and in the worker processes, before any of them is loaded."""
    os.environ.setdefault("OMP_NUM_THREADS", str(max(1, (os.cpu_count() or 2) - 1)))
    # NumPy's and SciPy's linear algebra: PySCF's own threads do the work, and more of these only keep them waiting (quantum
    # jobs took 1.3 to 4 times as long).
    os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")


def main() -> None:
    multiprocessing.freeze_support()  # PySCF runs in a spawned child process (frozen builds)
    requests, out = _protocol_streams()
    _configure_logging()
    share_processors()

    from . import handlers  # noqa: F401 - registers all RPC methods

    server = Server(out)
    runtime.SERVER = server
    server.notify("ready", {"version": __version__, "pid": os.getpid(), "methods": sorted(METHODS)})
    log.info("MoleculeForge compute %s ready (%d methods)", __version__, len(METHODS))
    threading.Thread(target=_stop_orphaned_model_servers, name="orphans", daemon=True).start()
    try:
        for line in requests:
            server.handle_line(line)
            if server.shutting_down.is_set():
                break
        if not server.shutting_down.is_set():
            server.drain(timeout=float(os.environ.get("MF_DRAIN_SECONDS", "30")))
    except KeyboardInterrupt:
        pass
    finally:
        server.shutdown()
        stop_workers()
        out.flush()
        os._exit(0)


if __name__ == "__main__":
    main()
