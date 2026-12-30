"""geomeTRIC configures logging for each run; the optimiser must undo it before the run's folder is removed."""

from __future__ import annotations

import io
import logging
import tempfile
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from mfcompute.qc import optimize


def _harmonic_h2(xyz: np.ndarray[Any, Any]) -> tuple[float, np.ndarray[Any, Any]]:
    """A harmonic H–H bond (Eh, bohr): k = 0.37 Eh/bohr², r0 = 1.4 bohr."""
    d = xyz[1] - xyz[0]
    r = float(np.linalg.norm(d))
    force = 0.37 * (r - 1.4)
    return 0.5 * 0.37 * (r - 1.4) ** 2, np.array([-force * d / r, force * d / r])


@pytest.mark.filterwarnings("ignore:invalid value encountered:RuntimeWarning")  # geomeTRIC, one internal coordinate
def test_a_run_leaves_no_log_file_open_and_gives_logging_back(monkeypatch: pytest.MonkeyPatch) -> None:
    """geomeTRIC's fileConfig puts a handler on job.log, in the run's temporary folder, in place of the root
    logger's own. Left open, Windows could not delete the folder (WinError 32) and every optimisation failed;
    elsewhere, later log records went to the deleted file."""
    folders: list[Path] = []
    real = tempfile.TemporaryDirectory

    def recording(*args: Any, **kwargs: Any) -> Any:
        made = real(*args, **kwargs)
        folders.append(Path(made.name))
        return made

    monkeypatch.setattr(optimize.tempfile, "TemporaryDirectory", recording)
    root = logging.getLogger()
    own = logging.StreamHandler(io.StringIO())
    root.addHandler(own)
    before = (root.handlers[:], root.level)
    try:
        path = optimize.run(["H", "H"], np.array([[0.0, 0.0, 0.0], [0.0, 0.0, 1.7]]), _harmonic_h2)
        after = (root.handlers[:], root.level)
    finally:
        root.removeHandler(own)
    assert path.converged and abs(float(np.linalg.norm(path.coordinates[-1][1] - path.coordinates[-1][0])) - 1.4 * optimize.BOHR) < 1e-3
    assert path.log, "the run's log was read before its folder went"
    assert after == before, "the root logger has its own handlers and level back"
    assert len(folders) == 1 and not folders[0].exists()
    left_open = [ref() for ref in logging._handlerList]  # type: ignore[attr-defined]
    assert not [h for h in left_open if isinstance(h, logging.FileHandler) and str(folders[0]) in h.baseFilename
                and h.stream is not None and not h.stream.closed], "no handler keeps a file in the run's folder open"
