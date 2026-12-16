"""Runs quantum-chemistry jobs in a spawned worker process (hard cancellation, isolation from numerical
failures) and relays its progress, optimisation frames and log lines to the job's caller."""

from __future__ import annotations

import contextlib
import multiprocessing as mp
import queue
import re
import time
import uuid
from pathlib import Path
from typing import Any

from .. import capabilities, paths
from ..jobs import JobContext, terminate_process
from ..progress import relayed
from ..rpc import CHEMISTRY_ERROR, ENGINE_UNAVAILABLE, INVALID_PARAMS, NOT_FOUND, TIMEOUT, RpcError
from .errors import Param, QcError, QcErrorCode

KEEP_CHECKPOINTS = 30
_CHECKPOINT_ID = re.compile(r"^[0-9a-f]{32}$")


def failure(rpc_code: int, code: QcErrorCode, data: dict[str, Any] | None = None, **params: Param) -> RpcError:
    """A JSON-RPC error for a quantum error code: the English sentence as its message, the code and its
    parameters (errors.py) in its data, with ``data`` beside them."""
    err = QcError(code, **params)
    return RpcError(rpc_code, str(err), {**(data or {}), **err.data()})


def available() -> bool:
    import importlib.util

    return importlib.util.find_spec("pyscf") is not None and importlib.util.find_spec("geometric") is not None


def _quantum_dir() -> Path:
    return paths.private_dir("quantum")


def checkpoint_path(checkpoint: str) -> Path:
    """The wavefunction file of a finished job; ``checkpoint`` is the id its result returned."""
    if not _CHECKPOINT_ID.match(checkpoint):  # never one this engine stored (a document from elsewhere): none is kept
        raise failure(INVALID_PARAMS, "QC_WAVEFUNCTION_GONE")
    path = _quantum_dir() / f"{checkpoint}.chk"
    if not path.is_file():
        raise failure(NOT_FOUND, "QC_WAVEFUNCTION_GONE")
    return path


def _prune_checkpoints() -> None:
    files = sorted(_quantum_dir().glob("*.chk"), key=lambda p: p.stat().st_mtime, reverse=True)
    for old in files[KEEP_CHECKPOINTS:]:
        with contextlib.suppress(OSError):
            old.unlink()


def _spawn(target: Any, payload: dict[str, Any], ctx: JobContext, timeout: float, stage: str) -> dict[str, Any]:
    context = mp.get_context("spawn")
    channel = context.Queue()
    proc = context.Process(target=target, args=(payload, channel), daemon=True)
    proc.start()
    deadline = time.monotonic() + timeout
    percent = 0.0
    try:
        while True:
            if ctx.cancelled:
                proc.terminate()
                ctx.check()
            if time.monotonic() > deadline:
                proc.terminate()
                raise failure(TIMEOUT, "QC_TIMEOUT", {"engine": "pyscf"})
            try:
                kind, *rest = channel.get(timeout=0.25)
            except queue.Empty:
                ctx.check()  # a cancelled job's worker may have been ended for it (stop_workers): cancelled
                if not proc.is_alive():
                    raise failure(ENGINE_UNAVAILABLE, "QC_PROCESS_STOPPED", {"engine": "pyscf", "exitCode": proc.exitcode}) from None
                continue
            if kind == "progress":
                # Forced: the worker reports rarely, and the log line just before must not crowd it out.
                percent = float(rest[0])
                ctx.progress(percent, stage, relayed(str(rest[1]), dict(rest[2])), force=True)
            elif kind == "log":
                ctx.progress(percent, stage, None, {"log": rest[0]}, force=True)
            elif kind == "frame":
                ctx.progress(percent, stage, None, {"frame": rest[0]}, force=True)
            elif kind == "error":
                message, category = rest[0], rest[1]
                code = INVALID_PARAMS if category in ("input", "unsupported") else CHEMISTRY_ERROR
                detail = rest[2] if len(rest) > 2 and isinstance(rest[2], dict) else {}  # code, parameters, traceback
                raise RpcError(code, message, {"engine": "pyscf", "category": category, **detail})
            elif kind == "result":
                return dict(rest[0])
    finally:
        terminate_process(proc)


def run(request: dict[str, Any], ctx: JobContext, timeout: float = 7 * 24 * 3600.0) -> dict[str, Any]:
    """Run one calculation. ``request`` holds symbols, coordinates (Å), settings and task (see models)."""
    if not available():
        raise failure(ENGINE_UNAVAILABLE, "QC_ENGINE_MISSING", {"engine": "pyscf"})
    from . import worker

    checkpoint = uuid.uuid4().hex if request.get("keepWavefunction", True) else None
    payload = dict(request)
    payload["threads"] = int(request.get("threads") or capabilities.recommended_threads())
    payload["cacheDir"] = str(_quantum_dir())
    if checkpoint:
        payload["checkpoint"] = str(_quantum_dir() / f"{checkpoint}.chk")
    result = _spawn(worker.main, payload, ctx, timeout, "quantum")
    if checkpoint and result.get("checkpoint"):
        result["checkpoint"] = checkpoint
        _prune_checkpoints()
    else:
        result.pop("checkpoint", None)
    result["program"] = _program()
    return result


def volume(request: dict[str, Any], ctx: JobContext) -> dict[str, Any]:
    """Orbital, density or electrostatic potential of a finished calculation on a grid."""
    from . import worker

    payload = dict(request)
    payload["path"] = str(checkpoint_path(str(request["checkpoint"])))
    payload["threads"] = capabilities.recommended_threads()
    return _spawn(worker.volume_main, payload, ctx, 600.0, "volume")


def _program() -> str:
    try:
        import pyscf

        return f"PySCF {pyscf.__version__}"
    except ImportError:  # pragma: no cover
        return "PySCF"


def cleanup_scratch() -> None:
    """Remove geomeTRIC's temporary folders a killed worker may have left behind."""
    import shutil
    import tempfile

    for leftover in Path(tempfile.gettempdir()).glob("mf-opt-*"):
        try:
            if time.time() - leftover.stat().st_mtime > 24 * 3600:
                shutil.rmtree(leftover, ignore_errors=True)
        except OSError:
            pass

