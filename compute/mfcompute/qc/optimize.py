"""Minima, transition states, reaction paths (IRC) and relaxed scans with geomeTRIC.

geomeTRIC (L.-P. Wang and C. Song, J. Chem. Phys. 144, 214108 (2016)) optimises in translation-rotation
internal coordinates. Our convergence test is Gaussian's (maximum and RMS force, maximum and RMS
displacement, with Gaussian's thresholds converted from bohr to Å) plus geomeTRIC's energy-change test,
so a geometry converged here is at least as tight as Gaussian's. Transition-state searches start from
the analytic Hessian when the method has one (Gaussian's Opt=(TS,CalcFC)).
"""

from __future__ import annotations

import contextlib
import logging
import math
import os
import tempfile
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from typing import Any

import numpy as np

from . import catalog
from .errors import QcError
from .scf import BOHR

Evaluate = Callable[[np.ndarray[Any, Any]], tuple[float, np.ndarray[Any, Any]]]
OnStep = Callable[[np.ndarray[Any, Any], float, np.ndarray[Any, Any]], None]
#: Atoms are bonded where they are nearer than the first of these times the sum of their covalent radii, and no more where they are
#: further apart than the second (``chem.shapes.PARTED``).
BONDED, PARTED = 1.25, 1.4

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


# geomeTRIC writes a path in both directions as job_irc.xyz, from the backward end through the transition state to the
# forward end, and a path in one direction as job_forward_irc.xyz or job_backward_irc.xyz, from the transition state on.
# Before audit loop 52 only the first was read, so every IRC in one direction failed ("could not be followed").
_IRC_TRAJECTORY = {"both": "job_irc.xyz", "forward": "job_forward_irc.xyz", "backward": "job_backward_irc.xyz"}


def _irc_mode_scale(hessian: np.ndarray[Any, Any] | None, coords_bohr: np.ndarray[Any, Any],
                    masses: np.ndarray[Any, Any] | None, symbols: list[str]) -> float:
    """√μ (amu^½) of the lowest mode of ``hessian`` (3N × 3N), the imaginary mode an IRC starts along: the factor
    geomeTRIC scales its trust radius by to make its step. 1.0 without a Hessian."""
    if hessian is None:
        return 1.0
    from . import vib

    n = len(symbols)
    m = np.asarray(masses, dtype=float) if masses is not None else vib.masses(symbols)
    modes = vib.harmonic(np.asarray(hessian, dtype=float).reshape(n, 3, n, 3).transpose(0, 2, 1, 3), coords_bohr, m)
    mu = float(modes["reducedMasses"][0]) if len(modes["reducedMasses"]) else 1.0
    return math.sqrt(mu) if math.isfinite(mu) and mu > 0 else 1.0


def align_path(frames: list[np.ndarray[Any, Any]], masses: np.ndarray[Any, Any], anchor: int) -> list[np.ndarray[Any, Any]]:
    """The frames of a path with its overall translation and rotation taken out, from ``anchor`` outwards.

    geomeTRIC steps in internal coordinates, and the Cartesian frames it writes drift and turn as a whole (the
    centre of mass of ammonia's inversion path moves 0.04 bohr a step). The reaction coordinate is the
    mass-weighted length of the path itself, as Gaussian's (which keeps the molecule's centre of mass and
    orientation), so each frame is put on its neighbour nearer the anchor: centre of mass on centre of mass, and
    turned to the least mass-weighted distance (Kabsch). The anchor frame stays as it is."""
    m = np.asarray(masses, dtype=float)
    w = np.sqrt(m)[:, None]

    def centre(x: np.ndarray[Any, Any]) -> np.ndarray[Any, Any]:
        return np.asarray((m @ x) / m.sum())

    out: list[np.ndarray[Any, Any]] = [np.asarray(f, dtype=float).copy() for f in frames]
    if not out:
        return out
    origin = centre(out[anchor])

    def onto(mobile: np.ndarray[Any, Any], reference: np.ndarray[Any, Any]) -> np.ndarray[Any, Any]:
        q, p = mobile - centre(mobile), reference - origin
        u, _s, vt = np.linalg.svd((w * q).T @ (w * p))
        d = 1.0 if np.linalg.det(u @ vt) >= 0 else -1.0
        return np.asarray(q @ (u @ np.diag([1.0, 1.0, d]) @ vt) + origin)

    for i in range(anchor + 1, len(out)):
        out[i] = onto(out[i], out[i - 1])
    for i in range(anchor - 1, -1, -1):
        out[i] = onto(out[i], out[i + 1])
    return out


@contextlib.contextmanager
def _masses(masses: np.ndarray[Any, Any] | None) -> Iterator[None]:
    """For one run, geomeTRIC weights with ``masses`` (amu per atom) instead of its own table.

    geomeTRIC mass-weights the reaction path, and finds a transition state's normal modes (the direction the
    path leaves it), with standard atomic weights by element (H 1.007975, Cl 35.4515). Gaussian uses the most
    abundant isotope's mass (H 1.007825, Cl 34.968853), or the isotope an atom is labelled with, so without this
    every IRC differed from Gaussian's in its weighting (1.4% for chlorine) and a labelled atom (deuterium)
    moved as if it were the common isotope. Its coordinate systems take the masses as they are built, and its
    frequency analysis is given them; both are put back afterwards."""
    if masses is None:
        yield
        return
    import geometric.internal as internal
    import geometric.optimize as gopt

    per_atom = np.asarray(masses, dtype=float)
    per_coordinate = np.repeat(per_atom, 3)
    classes: list[Any] = [internal.PrimitiveInternalCoordinates, internal.DelocalizedInternalCoordinates]
    inits: list[tuple[Any, Any]] = []
    for cls in classes:
        inits.append((cls, cls.__init__))

        def __init__(self: Any, *args: Any, _init: Any = cls.__init__, **kwargs: Any) -> None:
            _init(self, *args, **kwargs)
            if getattr(self, "mass", None) is not None and len(self.mass) == len(per_coordinate):
                self.mass = per_coordinate.copy()

        cls.__init__ = __init__
    analysis = gopt.frequency_analysis

    def frequency_analysis(coords: Any, hessian: Any, elem: Any = None, mass: Any = None, **kwargs: Any) -> Any:
        return analysis(coords, hessian, elem, per_atom, **kwargs)

    gopt.frequency_analysis = frequency_analysis
    try:
        yield
    finally:
        for cls, init in inits:
            cls.__init__ = init
        gopt.frequency_analysis = analysis


def run(symbols: list[str], coords_bohr: np.ndarray[Any, Any], evaluate: Evaluate, *, kind: str = "minimum",
        convergence: str = "normal", max_steps: int = 100, hessian: np.ndarray[Any, Any] | None = None,
        constraints: str | None = None, irc_direction: str = "both", irc_step: float = 0.1,
        on_step: OnStep | None = None, masses: np.ndarray[Any, Any] | None = None) -> Path:
    """Optimise (kind "minimum" or "ts") or follow the reaction path ("irc") from ``coords_bohr``.

    ``hessian`` is the Cartesian Hessian (Eh/bohr², 3N × 3N) at the start; without it a transition
    state search or IRC computes one by finite differences of gradients. ``constraints`` is geomeTRIC's
    constraint text ($freeze / $set blocks). ``masses`` (amu per atom) weight the reaction path and a transition
    state's normal modes as Gaussian does (see _masses).
    """
    import geometric.optimize
    from geometric.errors import GeomOptNotConvergedError, IRCError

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
            # Like Gaussian's MaxPoints: a path that has not reached a minimum is still a result. geomeTRIC takes
            # one step more than its maxiter (and none for 0); MaxPoints is the number of points on each side.
            params["converge"] = ["maxiter"]
            params["maxiter"] = max(int(max_steps) - 1, 1)
            # Gaussian's step (StepSize, 0.1 amu^½·bohr by default) is a length in mass-weighted coordinates.
            # geomeTRIC's is its trust radius (Å, taken in bohr) times √μ, μ the reduced mass of the transition
            # state's imaginary mode, so the trust radius is the step over √μ.
            params["trust"] = params["tmax"] = irc_step / _irc_mode_scale(hessian, coords_bohr, masses, symbols) * BOHR
        if constraints:
            cpath = os.path.join(tmp, "constraints.txt")
            with open(cpath, "w", encoding="utf-8") as fh:
                fh.write(constraints)
            params["constraints"] = cpath
        try:
            with _masses(masses):
                progress = geometric.optimize.run_optimizer(**params)
            out.converged = True
        except GeomOptNotConvergedError:
            progress = None
        except IRCError:
            # The start has no imaginary mode, or more than one: it is not a transition state. Before audit loop 52
            # this reached the interface as an internal error, with geomeTRIC's English and a traceback.
            raise QcError("QC_IRC_FAILED") from None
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
            out.coordinates, out.energies = _read_trajectory(os.path.join(tmp, _IRC_TRAJECTORY.get(irc_direction, "job_irc.xyz")))
            if irc_direction == "backward":
                # Turned round, so that, as a path in both directions and Gaussian's, it runs towards the transition
                # state and its reaction coordinate is negative.
                out.coordinates.reverse()
                out.energies.reverse()
            out.coordinates, out.energies, trimmed = _limit_irc(out.coordinates, out.energies, irc_direction, int(max_steps))
            if trimmed:
                out.converged = False
            return out
        if progress is None:
            return out
        out.coordinates = [np.asarray(x, dtype=float) for x in progress.xyzs]
        out.energies = [float(e) for e in progress.qm_energies]
    return out


def _limit_irc(coords: list[np.ndarray[Any, Any]], energies: list[float], direction: str,
               points: int) -> tuple[list[np.ndarray[Any, Any]], list[float], bool]:
    """At most ``points`` points on each side of the transition state (Gaussian's MaxPoints), and whether any were
    left out. The transition state is the first point of a forward path, the last of a backward one (turned
    round), and the highest of a path in both directions."""
    if not energies:
        return coords, energies, False
    last = len(energies) - 1
    ts = 0 if direction == "forward" else last if direction == "backward" else int(np.argmax(energies))
    lo, hi = max(ts - points, 0), min(ts + points, last)
    return coords[lo:hi + 1], energies[lo:hi + 1], lo > 0 or hi < last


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


def parted(symbols: list[str], before: np.ndarray[Any, Any], after: np.ndarray[Any, Any]) -> str | None:
    """The bond that has come apart from one geometry (bohr) to the other, the furthest if there are several, as the app names
    it (N1–H8); None where all of them hold."""
    from pyscf import gto
    from pyscf.data import radii

    radius = np.array([radii.COVALENT[gto.charge(s)] for s in symbols])
    usual = radius[:, None] + radius[None, :]
    near, now = (np.linalg.norm(at[:, None] - at[None, :], axis=2) / usual for at in (before, after))
    apart = np.triu(np.where((near < BONDED) & (now > PARTED), now, 0.0), 1)
    if not apart.any():
        return None
    a, b = sorted((int(k) for k in np.unravel_index(int(np.argmax(apart)), apart.shape)), key=lambda k: (symbols[k] == "H", k))
    return f"{symbols[a]}{a + 1}–{symbols[b]}{b + 1}"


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
