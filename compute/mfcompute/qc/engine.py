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
from ..jobs import JobContext
from ..progress import relayed
from ..rpc import CHEMISTRY_ERROR, ENGINE_UNAVAILABLE, INVALID_PARAMS, NOT_FOUND, TIMEOUT, RpcError

KEEP_CHECKPOINTS = 30
_CHECKPOINT_ID = re.compile(r"^[0-9a-f]{32}$")


def available() -> bool:
    import importlib.util

    return importlib.util.find_spec("pyscf") is not None and importlib.util.find_spec("geometric") is not None


def _quantum_dir() -> Path:
    return paths.private_dir("quantum")


def checkpoint_path(checkpoint: str) -> Path:
    """The wavefunction file of a finished job; ``checkpoint`` is the id its result returned."""
    if not _CHECKPOINT_ID.match(checkpoint):
        raise RpcError(INVALID_PARAMS, "invalid checkpoint id")
    path = _quantum_dir() / f"{checkpoint}.chk"
    if not path.is_file():
        raise RpcError(NOT_FOUND, "the wavefunction of this calculation is no longer stored; run it again")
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
                raise RpcError(TIMEOUT, "the calculation took longer than its time limit", {"engine": "pyscf"})
            try:
                kind, *rest = channel.get(timeout=0.25)
            except queue.Empty:
                if not proc.is_alive():
                    raise RpcError(ENGINE_UNAVAILABLE, "the calculation process stopped unexpectedly (out of memory?)",
                                   {"engine": "pyscf", "exitCode": proc.exitcode}) from None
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
                data: dict[str, Any] = {"engine": "pyscf", "category": category}
                if len(rest) > 2:
                    data["traceback"] = rest[2]
                raise RpcError(code, message, data)
            elif kind == "result":
                return dict(rest[0])
    finally:
        if proc.is_alive():
            proc.terminate()
        proc.join(timeout=5)


def run(request: dict[str, Any], ctx: JobContext, timeout: float = 7 * 24 * 3600.0) -> dict[str, Any]:
    """Run one calculation. ``request`` holds symbols, coordinates (Å), settings and task (see models)."""
    if not available():
        raise RpcError(ENGINE_UNAVAILABLE, "the quantum-chemistry engine is not installed in this build", {"engine": "pyscf"})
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

