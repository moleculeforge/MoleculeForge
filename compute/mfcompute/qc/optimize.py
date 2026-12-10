"""Minima, transition states, reaction paths (IRC) and relaxed scans with geomeTRIC.

geomeTRIC (L.-P. Wang and C. Song, J. Chem. Phys. 144, 214108 (2016)) optimises in translation-rotation
internal coordinates. Our convergence test is Gaussian's (maximum and RMS force, maximum and RMS
displacement, with Gaussian's thresholds converted from bohr to Å) plus geomeTRIC's energy-change test,
so a geometry converged here is at least as tight as Gaussian's. Transition-state searches start from
the analytic Hessian when the method has one (Gaussian's Opt=(TS,CalcFC)).
"""

from __future__ import annotations

import logging
import os
import tempfile
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import numpy as np

from . import catalog
from .errors import QcError
from .scf import BOHR

Evaluate = Callable[[np.ndarray[Any, Any]], tuple[float, np.ndarray[Any, Any]]]
OnStep = Callable[[np.ndarray[Any, Any], float, np.ndarray[Any, Any]], None]

_LOG_INI = """[loggers]
keys=root
[handlers]
keys=file_handler
[formatters]
keys=formatter
[logger_root]
level=INFO
handlers=file_handler
[handler_file_handler]
class=geometric.nifty.RawFileHandler
level=INFO
formatter=formatter
args=(r'%(logfilename)s',)
[formatter_formatter]
format=%(message)s
"""


@dataclass
class Path:
    """An optimisation trajectory or reaction path: coordinates (Å) and energies (Eh) per step."""

    coordinates: list[np.ndarray[Any, Any]] = field(default_factory=list)
    energies: list[float] = field(default_factory=list)
    converged: bool = False
    log: str = ""


def _patch_units() -> None:
    """Use one bohr everywhere: PySCF's (CODATA 2010, as Gaussian 16), as PySCF's own wrapper does."""
    from geometric import engine, internal, molecule, nifty
    from geometric import optimize as gopt

    internal.ang2bohr = gopt.ang2bohr = nifty.ang2bohr = 1.0 / BOHR
    engine.bohr2ang = internal.bohr2ang = molecule.bohr2ang = nifty.bohr2ang = gopt.bohr2ang = BOHR


def _engine(symbols: list[str], coords_bohr: np.ndarray[Any, Any], evaluate: Evaluate, on_step: OnStep | None) -> Any:
    import geometric.engine
    import geometric.molecule

    class Engine(geometric.engine.Engine):  # type: ignore[misc]
        def __init__(self) -> None:
            m = geometric.molecule.Molecule()
            m.elem = list(symbols)
            m.xyzs = [np.asarray(coords_bohr) * BOHR]
            m.build_topology()  # bonds and fragments, which the IRC driver reads before building coordinates
            super().__init__(m)

        def calc_new(self, coords: np.ndarray[Any, Any], dirname: str) -> dict[str, Any]:
            xyz = np.asarray(coords, dtype=float).reshape(-1, 3)
            energy, gradient = evaluate(xyz)
            if on_step is not None:
                on_step(xyz, energy, gradient)
            return {"energy": float(energy), "gradient": np.asarray(gradient, dtype=float).ravel()}

    return Engine()


def _restore_logging(root: logging.Logger, handlers: list[logging.Handler], level: int) -> None:
    """Undo geomeTRIC's log configuration. Its logging.config.fileConfig replaces the root logger's handlers
    with one on job.log in the run's temporary folder: that handler is closed here (Windows cannot delete an
    open file, so the folder could not be removed and the calculation failed), and the handlers it replaced
    are put back, so that later log records do not go to a deleted file."""
    for handler in root.handlers[:]:
        if handler not in handlers:
            root.removeHandler(handler)
            handler.close()
    for handler in handlers:
        if handler not in root.handlers:
            root.addHandler(handler)
    root.setLevel(level)


def _criteria(convergence: str) -> dict[str, float]:
    max_f, rms_f, max_d, rms_d = catalog.OPT_CONVERGENCE[convergence]
    return {"convergence_gmax": max_f, "convergence_grms": rms_f, "convergence_dmax": max_d * BOHR,
            "convergence_drms": rms_d * BOHR, "convergence_energy": 1e-6 if convergence in ("loose", "normal") else 1e-8}


def run(symbols: list[str], coords_bohr: np.ndarray[Any, Any], evaluate: Evaluate, *, kind: str = "minimum",
        convergence: str = "normal", max_steps: int = 100, hessian: np.ndarray[Any, Any] | None = None,
        constraints: str | None = None, irc_direction: str = "both", irc_step: float = 0.1,
        on_step: OnStep | None = None) -> Path:
    """Optimise (kind "minimum" or "ts") or follow the reaction path ("irc") from ``coords_bohr``.

    ``hessian`` is the Cartesian Hessian (Eh/bohr², 3N × 3N) at the start; without it a transition
    state search or IRC computes one by finite differences of gradients. ``constraints`` is geomeTRIC's
    constraint text ($freeze / $set blocks).
    """
    import geometric.optimize
    from geometric.errors import GeomOptNotConvergedError

    _patch_units()
    out = Path()
    root = logging.getLogger()
    handlers, level = root.handlers[:], root.level
    with tempfile.TemporaryDirectory(prefix="mf-opt-") as tmp:
        log_ini = os.path.join(tmp, "log.ini")
        with open(log_ini, "w", encoding="utf-8") as fh:
            fh.write(_LOG_INI)
        params: dict[str, Any] = {"customengine": _engine(symbols, coords_bohr, evaluate, on_step),
                                  "input": os.path.join(tmp, "job"), "logIni": log_ini, "maxiter": int(max_steps),
                                  **_criteria(convergence)}
        if hessian is not None:
            path = os.path.join(tmp, "hessian.txt")
            np.savetxt(path, np.asarray(hessian, dtype=float).reshape(3 * len(symbols), 3 * len(symbols)))
            params["hessian"] = f"file:{path}"
        elif kind in ("ts", "irc"):
            params["hessian"] = "first"
        if kind == "ts":
            params["transition"] = True
        elif kind == "irc":
            params["irc"] = True
            params["irc_direction"] = irc_direction
            # Like Gaussian's MaxPoints: a path that has not reached a minimum is still a result.
            params["converge"] = ["maxiter"]
            # geomeTRIC's IRC step is its trust radius in Å; Gaussian's default step is 0.1 amu^½·bohr.
            params["trust"] = params["tmax"] = irc_step * BOHR
        if constraints:
            cpath = os.path.join(tmp, "constraints.txt")
            with open(cpath, "w", encoding="utf-8") as fh:
                fh.write(constraints)
            params["constraints"] = cpath
        try:
            progress = geometric.optimize.run_optimizer(**params)
            out.converged = True
        except GeomOptNotConvergedError:
            progress = None
        except RuntimeError as exc:
            raise QcError("QC_OPTIMISER_STOPPED", reason=str(exc)) from None
        finally:
            _restore_logging(root, handlers, level)
        try:
            with open(os.path.join(tmp, "job.log"), encoding="utf-8", errors="replace") as fh:
                out.log = fh.read()
        except OSError:
            out.log = ""
        if kind == "irc":
            # geomeTRIC reports an IRC that reached MaxPoints as a failure, but the path it wrote is the
            # result (as Gaussian's IRC with MaxPoints); read it from the trajectory file.
            out.converged = progress is not None and "reached maximum iteration" not in out.log
            out.coordinates, out.energies = _read_trajectory(os.path.join(tmp, "job_irc.xyz"))
            return out
        if progress is None:
            return out
        out.coordinates = [np.asarray(x, dtype=float) for x in progress.xyzs]
        out.energies = [float(e) for e in progress.qm_energies]
    return out


def _read_trajectory(path: str) -> tuple[list[np.ndarray[Any, Any]], list[float]]:
    """Frames (Å) and energies (Eh, from the "Iteration n Energy e" comment lines) of a geomeTRIC .xyz file."""
    if not os.path.exists(path):
        return [], []
    frames: list[np.ndarray[Any, Any]] = []
    energies: list[float] = []
    with open(path, encoding="utf-8") as fh:
        lines = fh.read().splitlines()
    i = 0
    while i < len(lines):
        try:
            n = int(lines[i].strip())
        except ValueError:
            break
        comment = lines[i + 1].split()
        energy = float(comment[comment.index("Energy") + 1]) if "Energy" in comment else float("nan")
        xyz = np.array([[float(v) for v in line.split()[1:4]] for line in lines[i + 2:i + 2 + n]])
        frames.append(xyz)
        energies.append(energy)
        i += n + 2
    return frames, energies


def constraint_text(frozen: list[dict[str, Any]] | None, scan: dict[str, Any] | None = None,
                    value: float | None = None) -> str | None:
    """geomeTRIC constraint text from the interface's description (1-based atom numbers there and here).

    ``frozen`` items: {"type": "distance" | "angle" | "dihedral" | "xyz", "atoms": [...]} keep their
    current value; ``scan`` with ``value``: the coordinate being scanned, set to that value (Å or degrees).
    """
    lines: list[str] = []
    for item in frozen or []:
        kind, atoms = _check(item)
        lines.append(f"{kind} {' '.join(str(a) for a in atoms)}")
    out = ""
    if lines:
        out += "$freeze\n" + "\n".join(lines) + "\n"
    if scan is not None and value is not None:
        kind, atoms = _check(scan)
        if kind == "xyz":
            raise QcError("QC_SCAN_COORDINATE")
        out += f"$set\n{kind} {' '.join(str(a) for a in atoms)} {value:.6f}\n"
    return out or None


_ATOMS = {"distance": 2, "angle": 3, "dihedral": 4, "xyz": 1}


def _check(item: dict[str, Any]) -> tuple[str, list[int]]:
    kind = str(item.get("type", ""))
    atoms = [int(a) for a in item.get("atoms", [])]
    if kind not in _ATOMS or len(atoms) != _ATOMS[kind] or len(set(atoms)) != len(atoms) or min(atoms, default=0) < 1:
        raise QcError("QC_INVALID_CONSTRAINT", constraint=repr(item))
    return kind, atoms
