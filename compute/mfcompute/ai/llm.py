"""Local LLM runtime: a bundled llama.cpp ``llama-server`` bound to 127.0.0.1.

* Started lazily on the first assistant request; stopped with the sidecar.
* Listens on a loopback port that the server picks itself (``--port 0``) and reports in its own
  log, so no other process can take the port between choosing and binding it (security review F-07).
* Requires a per-session random API key, passed in a file only the user can read and deleted once
  the server is up, never on the command line where other local users could see it (F-06).
* ``--offline``, ``--no-webui`` and ``--no-slots``: no network access, no exposed UI and no
  endpoint that shows the prompt being processed.
* GPU offload is enabled automatically when llama.cpp reports a GPU device.
* A server left running by a sidecar that ended without stopping it (killed, or crashed) is stopped
  by the next sidecar to start (``stop_orphaned_servers``).
"""

from __future__ import annotations

import contextlib
import http.client
import json
import os
import re
import secrets
import subprocess
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import psutil

from .. import capabilities, paths
from ..jobs import JobContext, terminate_process
from ..models import AiConfigParams
from ..progress import say
from ..rpc import ENGINE_UNAVAILABLE, RpcError

_LOCK = threading.Lock()


class _Runtime:
    def __init__(self) -> None:
        self.proc: subprocess.Popen[bytes] | None = None
        self.port = 0
        self.token = ""
        self.model_path: Path | None = None
        self.context_size = 8192
        self.gpu_layers: int | None = None
        self.started_at = 0.0
        self.log_path: Path | None = None
        self.key_file: Path | None = None


RUNTIME = _Runtime()

# llama-server logs "... listening on http://127.0.0.1:<port>" once its HTTP socket is bound.
_LISTENING = re.compile(r"listening on https?://127\.0\.0\.1:(\d{1,5})\b")


def default_model() -> Path | None:
    """The model bundled with the installer."""
    info = capabilities.model_info()
    path = info.get("path")
    return Path(path) if path and info.get("available") else None


def _choice_file() -> Path:
    return paths.user_dir() / "ai-model.json"


def _is_gguf(path: Path) -> bool:
    try:
        with path.open("rb") as handle:
            return path.suffix.lower() == ".gguf" and handle.read(4) == b"GGUF"
    except OSError:
        return False


def chosen_model() -> Path | None:
    """A model the user picked earlier (Assistant > Model), if it is still a readable GGUF file."""
    try:
        data = json.loads(_choice_file().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    path = Path(str(data.get("path", ""))) if isinstance(data, dict) else None
    return path if path is not None and path.is_file() and _is_gguf(path) else None


def selected_model() -> Path | None:
    return RUNTIME.model_path or chosen_model() or default_model()


def status() -> dict[str, Any]:
    model = selected_model()
    bundled = default_model()
    running = RUNTIME.proc is not None and RUNTIME.proc.poll() is None
    devices = capabilities.llama_devices()
    return {
        "available": model is not None and model.exists() and paths.executable("llama", "llama-server") is not None,
        "running": running,
        "model": {"path": str(model) if model else None, "name": model.stem if model else None,
                  "sizeBytes": model.stat().st_size if model and model.exists() else None,
                  "bundled": model is not None and bundled is not None and model == bundled},
        "bundledModel": bundled.stem if bundled else None,
        "contextSize": RUNTIME.context_size,
        "accelerator": devices[0] if devices else "CPU",
        "offloadLayers": _gpu_layers(),
    }


def configure(params: AiConfigParams) -> dict[str, Any]:
    with _LOCK:
        if params.useDefault:
            RUNTIME.model_path = None
            _choice_file().unlink(missing_ok=True)
        elif params.modelPath:
            candidate = Path(params.modelPath).expanduser().resolve()
            if not candidate.is_file() or not _is_gguf(candidate):
                raise RpcError(ENGINE_UNAVAILABLE, "Model must be an existing GGUF file", {"code": "AI_MODEL_FILE", "path": str(candidate)})
            RUNTIME.model_path = candidate
            _choice_file().parent.mkdir(parents=True, exist_ok=True)
            _choice_file().write_text(json.dumps({"path": str(candidate)}), encoding="utf-8")
        RUNTIME.context_size = params.contextSize
        RUNTIME.gpu_layers = params.gpuLayers
        _stop_locked()
    return status()


def _gpu_layers() -> int:
    if RUNTIME.gpu_layers is not None:
        return RUNTIME.gpu_layers
    return 999 if capabilities.llama_devices() else 0


def server_args(exe: Path, model: Path, key_file: Path, *, context_size: int, threads: int, gpu_layers: int) -> list[str]:
    """The ``llama-server`` command line. It carries no secret: the API key is read from ``key_file``."""
    return [
        str(exe), "-m", str(model), "--host", "127.0.0.1", "--port", "0",
        "--api-key-file", str(key_file), "--no-slots", "-c", str(context_size), "-t", str(threads),
        "-ngl", str(gpu_layers), "--jinja", "--no-webui", "--offline", "-np", "1",
        "--reasoning-format", "deepseek",
    ]


def write_key_file(token: str) -> Path:
    """Write the API key to a new file that only the current user can read (0600 in a 0700 folder)."""
    key_file = paths.private_dir("run") / f"llama-server-{os.getpid()}.key"
    key_file.unlink(missing_ok=True)
    fd = os.open(key_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(token + "\n")
    return key_file


def listening_port(log_text: str) -> int:
    """The port ``llama-server`` reports it is listening on (0 until it has bound its socket)."""
    match = _LISTENING.search(log_text)
    port = int(match.group(1)) if match else 0
    return port if 0 < port < 65536 else 0


def server_log_path(log_dir: Path, pid: int | None = None) -> Path:
    """This process's model-server log. Two copies of the app each run their own sidecar and
    model server; a shared log would let one read the other's port (Q-09)."""
    return log_dir / f"llama-server-{pid if pid is not None else os.getpid()}.log"


def prune_server_logs(log_dir: Path, *, keep: Path, max_age_days: float = 7.0) -> None:
    """Delete model-server logs of earlier sessions once they are a week old."""
    cutoff = time.time() - max_age_days * 86400
    for old in [*log_dir.glob("llama-server-*.log"), log_dir / "llama-server.log"]:
        try:
            if old != keep and old.exists() and old.stat().st_mtime < cutoff:
                old.unlink()
        except OSError:
            pass


def _record_path(owner: int | None = None) -> Path:
    return paths.private_dir("run") / f"llama-server-{owner if owner is not None else os.getpid()}.json"


def _identity(proc: psutil.Process) -> dict[str, Any]:
    return {"pid": proc.pid, "name": proc.name(), "created": proc.create_time()}


def _record_server(proc: subprocess.Popen[bytes]) -> None:
    """Note this sidecar's model server, for a later sidecar to stop should this one end without stopping it."""
    try:
        record = {"server": _identity(psutil.Process(proc.pid)), "owner": _identity(psutil.Process())}
        _record_path().write_text(json.dumps(record), encoding="utf-8")
    except (OSError, psutil.Error):
        pass  # the server has already ended, or the note cannot be written: nothing to stop later


def _forget_server() -> None:
    with contextlib.suppress(OSError):
        _record_path().unlink(missing_ok=True)


def _running(identity: Any, *, same_start: bool) -> psutil.Process | None:
    """The running process a note names, if any. A pid can be reused once its process has ended: the name
    (and, for a server, the start time) must match too. Every doubt means "not that process"."""
    try:
        proc = psutil.Process(int(identity["pid"]))
        if proc.name() != identity["name"] or proc.status() == psutil.STATUS_ZOMBIE:
            return None
        if same_start and abs(proc.create_time() - float(identity["created"])) > 2.0:
            return None
        return proc
    except (psutil.Error, KeyError, TypeError, ValueError):
        return None


def stop_orphaned_servers() -> int:
    """Stop the model servers whose sidecars ended without stopping them; returns how many it stopped.

    A sidecar stops its model server as it shuts down, but one that is killed or crashes cannot, and the
    server would keep its model in memory (gigabytes) until the computer restarts. Each sidecar notes its
    server (``_record_server``), and the next one to start stops a server whose own sidecar has gone. A
    server of another copy of the app that is still open is left alone: its sidecar still runs. A sidecar
    is recognised by its pid and name, a server also by its start time; a mismatch leaves a process be."""
    stopped = 0
    run = paths.private_dir("run")
    for note in run.glob("llama-server-*.json"):
        try:
            record = json.loads(note.read_text(encoding="utf-8"))
            owner, server = record["owner"], record["server"]
        except (OSError, ValueError, KeyError, TypeError):
            with contextlib.suppress(OSError):
                note.unlink()
            continue
        if _running(owner, same_start=False) is not None:
            continue
        proc = _running(server, same_start=True)
        if proc is not None:
            with contextlib.suppress(psutil.Error):
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except psutil.TimeoutExpired:
                    proc.kill()
            stopped += 1
        with contextlib.suppress(OSError):
            note.unlink()
        if isinstance(owner, dict) and isinstance(owner.get("pid"), int):  # a key its start never got to delete
            with contextlib.suppress(OSError):
                (run / f"llama-server-{owner['pid']}.key").unlink(missing_ok=True)
    return stopped


def _discard_key_file() -> None:
    if RUNTIME.key_file is not None:
        RUNTIME.key_file.unlink(missing_ok=True)
        RUNTIME.key_file = None


def ensure_running(ctx: JobContext | None = None, timeout: float = 300.0) -> None:
    with _LOCK:
        if RUNTIME.proc is None or RUNTIME.proc.poll() is not None:
            _start_locked()
    _wait_until_ready(ctx, timeout)


def _start_locked() -> None:
    exe = paths.executable("llama", "llama-server")
    model = selected_model()
    if exe is None or model is None or not model.exists():
        raise RpcError(ENGINE_UNAVAILABLE, "The local language model is not installed",
                       {"code": "AI_MODEL_MISSING", "engine": "llama", "model": str(model)})
    _discard_key_file()
    RUNTIME.port = 0
    RUNTIME.token = secrets.token_urlsafe(24)
    RUNTIME.key_file = write_key_file(RUNTIME.token)
    RUNTIME.model_path = model
    args = server_args(exe, model, RUNTIME.key_file, context_size=RUNTIME.context_size,
                       threads=capabilities.recommended_threads(), gpu_layers=_gpu_layers())
    log_dir = paths.private_dir("logs")
    RUNTIME.log_path = server_log_path(log_dir)
    prune_server_logs(log_dir, keep=RUNTIME.log_path)
    env = capabilities.engine_env("llama")
    with RUNTIME.log_path.open("wb") as log_file:  # the child keeps its own handle
        RUNTIME.proc = subprocess.Popen(
            args, stdout=log_file, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, env=env,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    RUNTIME.started_at = time.time()
    _record_server(RUNTIME.proc)


def _log_text() -> str:
    try:
        return RUNTIME.log_path.read_text(encoding="utf-8", errors="replace") if RUNTIME.log_path else ""
    except OSError:
        return ""


def _wait_until_ready(ctx: JobContext | None, timeout: float) -> None:
    """Wait until our own ``llama-server`` reports its port and answers ``/health``.

    The port comes from the log of the process we started, so a server that some other local
    process put on a port is never trusted with the API key (F-07)."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if ctx is not None:
            ctx.check()
            ctx.progress(5, "ai.loading", say("modelLoading"))
        proc = RUNTIME.proc
        if proc is None or proc.poll() is not None:
            with _LOCK:
                _discard_key_file()
            raise RpcError(ENGINE_UNAVAILABLE, "The local model runtime exited during start-up",
                           {"code": "AI_START_FAILED", "log": _log_text()[-1500:]})
        if not RUNTIME.port:
            RUNTIME.port = listening_port(_log_text())
        if RUNTIME.port:
            with _LOCK:  # the server read its key file when it started; the socket is bound now
                _discard_key_file()
            try:
                code, _ = _request("GET", "/health", None, timeout=2.0)
                if code == 200 and proc.poll() is None:
                    return
            except OSError:
                pass
        time.sleep(0.4)
    raise RpcError(ENGINE_UNAVAILABLE, "The local model did not become ready in time", {"code": "AI_START_TIMEOUT", "timeoutSeconds": timeout})


def _request(method: str, path: str, body: dict[str, Any] | None, timeout: float = 600.0) -> tuple[int, bytes]:
    conn = http.client.HTTPConnection("127.0.0.1", RUNTIME.port, timeout=timeout)
    try:
        payload = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"Authorization": f"Bearer {RUNTIME.token}", "Content-Type": "application/json"}
        conn.request(method, path, body=payload, headers=headers)
        resp = conn.getresponse()
        return resp.status, resp.read()
    finally:
        conn.close()


def stream_chat(
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]] | None,
    ctx: JobContext,
    on_text: Callable[[str], None],
    *,
    temperature: float = 0.2,
    max_tokens: int = 1200,
    tool_choice: str = "auto",
) -> dict[str, Any]:
    """Stream one assistant turn. Returns {"content", "tool_calls", "finish_reason", "usage"}.

    ``tool_choice="required"`` makes the model call at least one tool (grammar-constrained)."""
    ensure_running(ctx)
    body: dict[str, Any] = {
        "messages": messages, "stream": True, "temperature": temperature, "top_p": 0.9,
        "max_tokens": max_tokens, "cache_prompt": True,
        # Hybrid reasoning models (e.g. Qwen3-1.7B) answer directly: the numbers come from tool
        # calls, and hidden reasoning would spend the token budget. Other templates ignore this.
        "chat_template_kwargs": {"enable_thinking": False},
    }
    if tools:
        body["tools"] = tools
        body["tool_choice"] = tool_choice
        body["parallel_tool_calls"] = True
    conn = http.client.HTTPConnection("127.0.0.1", RUNTIME.port, timeout=900)
    content: list[str] = []
    calls: dict[int, dict[str, Any]] = {}
    finish = None
    usage: dict[str, Any] = {}
    try:
        conn.request("POST", "/v1/chat/completions", body=json.dumps(body).encode("utf-8"),
                     headers={"Authorization": f"Bearer {RUNTIME.token}", "Content-Type": "application/json"})
        resp = conn.getresponse()
        if resp.status != 200:
            raise RpcError(ENGINE_UNAVAILABLE, f"Local model request failed ({resp.status})",
                           {"code": "AI_REQUEST_FAILED", "status": resp.status, "body": resp.read()[:800].decode(errors="replace")})
        for event in _sse(resp):
            ctx.check()
            if event == "[DONE]":
                break
            chunk = json.loads(event)
            if chunk.get("usage"):
                usage = chunk["usage"]
            for choice in chunk.get("choices", []):
                delta = choice.get("delta") or {}
                text = delta.get("content")
                if text:
                    content.append(text)
                    on_text(text)
                for call in delta.get("tool_calls") or []:
                    slot = calls.setdefault(int(call.get("index", 0)), {"id": "", "name": "", "arguments": ""})
                    if call.get("id"):
                        slot["id"] = call["id"]
                    fn = call.get("function") or {}
                    if fn.get("name"):
                        slot["name"] += fn["name"]
                    if fn.get("arguments"):
                        slot["arguments"] += fn["arguments"]
                if choice.get("finish_reason"):
                    finish = choice["finish_reason"]
    finally:
        conn.close()
    return {"content": "".join(content), "tool_calls": [calls[k] for k in sorted(calls)], "finish_reason": finish, "usage": usage}


def _sse(resp: http.client.HTTPResponse) -> Iterator[str]:
    buffer = b""
    while True:
        chunk = resp.read1(8192) if hasattr(resp, "read1") else resp.read(8192)
        if not chunk:
            break
        buffer += chunk
        while b"\n" in buffer:
            line, buffer = buffer.split(b"\n", 1)
            text = line.decode("utf-8", errors="replace").strip()
            if text.startswith("data:"):
                yield text[5:].strip()


def _stop_locked() -> None:
    if RUNTIME.proc is not None:
        terminate_process(RUNTIME.proc)
        _forget_server()
    RUNTIME.proc = None
    RUNTIME.port = 0
    _discard_key_file()


def shutdown_server() -> None:
    with _LOCK:
        _stop_locked()
