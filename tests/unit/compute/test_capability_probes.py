"""The capability probes never give their child processes the sidecar's standard input.

Between requests the sidecar's standard input is an idle pipe. On Windows a child that inherited it
could block on it until the next request arrived (server._protocol_streams), so the probes give
their children the null device. Here fd 0 is such an idle pipe while each probe runs: a probe that
let its child inherit it would wait for its timeout and report nothing.
"""

from __future__ import annotations

import contextlib
import os
import sys
from collections.abc import Iterator
from pathlib import Path

import pytest

from mfcompute import capabilities, paths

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
