"""One quantum-chemistry job, run in a spawned process (engine.py starts it and relays its messages).

Messages put on the channel: ("progress", percent, text), ("log", text), ("frame", {...}),
("result", {...}) or ("error", message, kind, data): data holds the error's code and parameters
(errors.py) and, for an unexpected failure, the traceback.
"""

from __future__ import annotations

import itertools
import json
import math
import os
import time
import traceback
from collections.abc import Callable
from typing import Any

import numpy as np

from ..jobs import exit_with_parent
from ..progress import Param, ProgressCode, say
from . import analysis, dispersion, excited, frame, gaussian_basis, moving_grid, nmr, optimize, vib
from .errors import QcError
from .notes import SCHEME_NAMES, Notes
from .scf import (
    BOHR,
    HARTREE_EV,
    Energies,
    Settings,
    build_mol,
    correlated,
    frozen_orbitals,
    make_scf,
    nuclear_charges,
    run_scf,
    spin_contamination,
    total_gradient,
)

# Gaussian's default Max Force for optimisations (hartree/bohr): below it a geometry counts as stationary.
MAX_FORCE = 0.00045


class Reporter:
    def __init__(self, channel: Any) -> None:
        self.channel = channel
        self.lines: list[str] = []
        self.span = (0.0, 100.0)

    def stage(self, start: float, end: float) -> None:
        self.span = (start, end)

    def progress(self, fraction: float, code: ProgressCode, **params: Param) -> None:
        """Progress within the current span, said as a ``progress.py`` code (checked here, in the worker)."""
        a, b = self.span
        detail = say(code, **params)
        self.channel.put(("progress", a + (b - a) * max(0.0, min(1.0, fraction)), detail.code, detail.params))

    def log(self, text: str) -> None:
        self.lines.append(text)
        self.channel.put(("log", text))

    def frame(self, data: dict[str, Any]) -> None:
        self.channel.put(("frame", data))


class Job:
    def __init__(self, payload: dict[str, Any], rep: Reporter) -> None:
        self.rep = rep
        self.symbols = [str(s) for s in payload["symbols"]]
        if not self.symbols:
            raise QcError("QC_NO_ATOMS")
        coords = np.asarray(payload["coordinates"], dtype=float).reshape(len(self.symbols), 3)
        # A mass number per atom, or None: frequencies, intensities, the reaction path and thermochemistry use
        # the labelled isotope's mass (the request was checked: each label is a known nuclide).
        labels = payload.get("isotopes") or [None] * len(self.symbols)
        if len(labels) != len(self.symbols):
            raise QcError("QC_BUILD_FAILED", reason="one isotope label per atom is needed")
        self.isotopes: list[int | None] = [int(a) if a else None for a in labels]
        self.masses = vib.masses(self.symbols, self.isotopes)
        self.s = Settings.from_payload(payload["settings"])
        task = payload.get("task") or {}
        self.kind = str(task.get("type", "energy"))  # energy | opt | ts | irc | scan
        self.freq = bool(task.get("frequencies", False))
        self.raman = bool(task.get("raman", False))
        self.nmr = bool(task.get("nmr", False))
        self.td = task.get("excitedStates") or None
        self.population = [str(p) for p in task.get("population", ["mulliken", "npa"])]
        self.polar = bool(task.get("polarizability", False))
        self.opt = task.get("optimization") or {}
        self.irc = task.get("irc") or {}
        self.scan = task.get("scan") or None
        self.thermo = task.get("thermo") or {}
        self.cache_dir = payload.get("cacheDir")
        self.checkpoint = payload.get("checkpoint")
        self.coords = coords / BOHR
        self.mol0 = build_mol(self.symbols, coords, self.s)
        self.z = nuclear_charges(self.mol0)
        # One set of axes for all of the job, or the energy would jump from step to step.
        self.axes = frame.axes(np.array(self.z), self.coords)
        self.disp = self.s.dispersion_parameters()
        self.dm: Any = None
        self._grids: tuple[np.ndarray[Any, Any], Any] | None = None
        self.last: tuple[np.ndarray[Any, Any], Any, Energies, np.ndarray[Any, Any] | None] | None = None
        self.notes = Notes()
        self.timings: dict[str, float] = {}
        self._validate()

    # -- checks ---------------------------------------------------------------------------------
    def _validate(self) -> None:
        m, s = self.s.method, self.s
        if self.kind not in ("energy", "opt", "ts", "irc", "scan"):
            raise QcError("QC_UNKNOWN_JOB", job=str(self.kind))
        if self.disp is not None and not dispersion.supported(self.z, self.disp.kind):
            raise QcError("QC_DISPERSION_ELEMENTS", dispersion=dispersion.describe(self.disp))
        if len(self.symbols) < 3 and self.kind in ("ts", "irc"):
            # geomeTRIC follows a mode uphill past the others: with one bond it finds the minimum, or stops.
            raise QcError("QC_TOO_FEW_ATOMS")
        if len(self.symbols) == 1 and self.kind == "scan":
            raise QcError("QC_SCAN_COORDINATE")
        needs_gradient = len(self.symbols) > 1 and (self.kind != "energy" or self.freq)
        if needs_gradient and m.mp2_fraction:
            raise QcError("QC_NO_GRADIENT", method=m.keyword)
        if needs_gradient and s.reference == "restricted-open" and m.family == "wavefunction" and m.keyword != "HF":
            # PySCF has none for MP2, stops for CCSD, and its CISD one is off by 4e-3 Eh/bohr for triplet CH2: it
            # takes the orbitals for unrestricted ones, which answer a displacement differently.
            raise QcError("QC_GRADIENT_RESTRICTED_OPEN", method=m.keyword)
        if self.nmr:
            if not m.nmr:
                raise QcError("QC_NMR_METHOD", method=m.keyword)
            if s.unrestricted or s.open_shell or s.reference == "restricted-open":
                raise QcError("QC_NMR_OPEN_SHELL")
            if s.solvent_model != "none":
                raise QcError("QC_NMR_SOLVENT")
        if self.td:
            if m.family == "wavefunction" and m.keyword != "HF":
                raise QcError("QC_EXCITED_METHOD")
            if m.mp2_fraction:
                raise QcError("QC_EXCITED_DOUBLE_HYBRID")
            if s.reference == "restricted-open":
                raise QcError("QC_EXCITED_RESTRICTED_OPEN")
            if s.unrestricted and self.td.get("triplets"):
                raise QcError("QC_EXCITED_SPIN")
            if self.mol0.nelectron and not any(0 < n < self.mol0.nao for n in self.mol0.nelec):  # no empty orbital to excite to
                raise QcError("QC_BASIS_TOO_SMALL", basis=s.basis.keyword)
        if self.kind == "scan" and not self.scan:
            raise QcError("QC_SCAN_INCOMPLETE")
        if needs_gradient and m.family == "wavefunction" and m.keyword != "HF" and s.solvent_model != "none":
            raise QcError("QC_SOLVENT_GRADIENT", method=m.keyword)

    # -- energies and gradients -----------------------------------------------------------------
    def _mol(self, coords_bohr: np.ndarray[Any, Any]) -> Any:
        mol = self.mol0.copy()
        mol.set_geom_(np.asarray(coords_bohr), unit="Bohr")
        return mol

    def scf(self, coords_bohr: np.ndarray[Any, Any], *, stable: bool = False,
            field: np.ndarray[Any, Any] | None = None) -> Any:
        mf = make_scf(self._mol(coords_bohr), self.s, self.axes)
        grids = getattr(mf, "grids", None)
        if grids is not None and self._grids is not None and np.array_equal(self._grids[0], coords_bohr):
            mf.grids = self._grids[1]  # same geometry: reuse the integration grid
        if field is not None:
            _apply_field(mf, field)
            if self.raman:  # second differences of gradients divide by F² = 1e-6: converge tighter
                mf.conv_tol, mf.conv_tol_grad = 1e-12, 1e-8
        mf = run_scf(mf, self.dm, stable=stable, log=self.rep.log,
                     on_unstable=lambda fell: self.notes.add("scfUnstable", lowered=round(fell, 6)))
        if grids is not None:
            self._grids = (np.array(coords_bohr, dtype=float), mf.grids)
        if not mf.converged:
            raise QcError("QC_SCF_NOT_CONVERGED")
        if field is None:
            self.dm = mf.make_rdm1()
        return mf

    def evaluate(self, coords_bohr: np.ndarray[Any, Any], *, gradient: bool = True, stable: bool = False,
                 field: np.ndarray[Any, Any] | None = None) -> tuple[Any, Energies, np.ndarray[Any, Any] | None]:
        mf = self.scf(coords_bohr, stable=stable, field=field)
        energies = correlated(mf, self.s, self.rep.log)
        grad = total_gradient(mf, self.s, energies) if gradient else None
        if field is not None and grad is not None:
            grad = grad - np.outer(np.asarray(mf.mol.atom_charges(), dtype=float), field)  # nuclei in the field
        if field is None:
            self.last = (np.array(coords_bohr, dtype=float), mf, energies, grad)
        return mf, energies, grad

    def energy_gradient(self, coords_bohr: np.ndarray[Any, Any]) -> tuple[float, np.ndarray[Any, Any]]:
        _, energies, grad = self.evaluate(coords_bohr)
        assert grad is not None
        return energies.total, grad

    def gradient(self, coords_bohr: np.ndarray[Any, Any]) -> np.ndarray[Any, Any]:
        return self.energy_gradient(coords_bohr)[1]

    def _gradient_of(self, mf: Any, energies: Energies, coords: np.ndarray[Any, Any]) -> np.ndarray[Any, Any]:
        """The gradient at a point that is computed already, and kept with it."""
        if self.last is None or self.last[1] is not mf or self.last[3] is None:
            self.last = (np.array(coords, dtype=float), mf, energies, total_gradient(mf, self.s, energies))
        return np.asarray(self.last[3])

    # -- the job ------------------------------------------------------------------------------------
    def run(self) -> dict[str, Any]:
        t0 = time.perf_counter()
        mol = self.mol0
        out: dict[str, Any] = {
            "level": self.s.label(), "symbols": self.symbols, "charge": self.s.charge,
            **({"isotopes": self.isotopes} if any(self.isotopes) else {}),
            "multiplicity": self.s.multiplicity, "basisFunctions": int(mol.nao), "electrons": int(mol.nelectron),
            "frozenCoreOrbitals": frozen_orbitals(mol, self.s) if self._correlated() else 0,
            "dispersion": dispersion.describe(self.disp) if self.disp is not None else None,
            "jobType": self.kind,
        }
        for code, params in gaussian_basis.warnings(self.s.basis.keyword, self.symbols):
            self.notes.add(code, **params)
        self.rep.log(f"{self.s.label()}: {mol.natm} atoms, {mol.nao} basis functions, {mol.nelectron} electrons")
        coords = self.coords
        weights = self._weights()
        if self.s.stable:
            # As Gaussian's Stable=(Opt,Int) run before the job: the SCF at the starting structure is tested for
            # a lower solution of the same kind and follows it, and every later SCF starts from that density, so
            # an optimisation, scan or reaction path runs on the stable solution too. Before audit loop 54 only a
            # single point was tested, after the fact, and an optimisation never.
            self.rep.progress(0, "scf")
            self.evaluate(coords, gradient=False, stable=True)
        if self.kind in ("opt", "ts"):
            self.rep.stage(0, weights[0])
            coords = self._optimise(out)
        elif self.kind == "irc":
            self.rep.stage(0, 100)
            self._irc(out)
            return self._finish(out, t0)
        elif self.kind == "scan":
            self.rep.stage(0, 100)
            self._scan(out)
            return self._finish(out, t0)
        self.rep.stage(weights[0], weights[1])
        self.rep.progress(0, "scf")
        tick = time.perf_counter()
        if self.last is not None and np.allclose(self.last[0], coords, atol=1e-10, rtol=0):
            _, mf, energies, _ = self.last
        else:
            mf, energies, _ = self.evaluate(coords, gradient=False)
        self.timings["energy"] = time.perf_counter() - tick
        out.update(self._summary(mf, energies, coords))
        self.rep.progress(1, "scfDone")
        stationary = self.kind == "energy" or out.get("optimization", {}).get("converged", False)
        if self.freq:
            if not stationary:
                self.notes.add("freqNotConverged")
            else:
                if self.kind == "energy" and len(self.symbols) > 1:
                    self._check_stationary(self._gradient_of(mf, energies, coords))
                self.rep.stage(weights[1], weights[2])
                tick = time.perf_counter()
                out["vibrations"], out["thermochemistry"] = self._frequencies(mf, energies, coords)
                self.timings["frequencies"] = time.perf_counter() - tick
        self.rep.stage(weights[2], 100)
        if self.nmr:
            self.rep.progress(0.0, "nmr")
            tick = time.perf_counter()
            out["nmr"] = self._nmr(mf)
            self.timings["nmr"] = time.perf_counter() - tick
        if self.td:
            self.rep.progress(0.4, "excitedStates")
            tick = time.perf_counter()
            states, tda = excited.run(mf, int(self.td.get("states", 10)), bool(self.td.get("triplets", False)), bool(self.td.get("tda", False)))
            if tda and not self.td.get("tda"):
                self.notes.add("tdUnstable")
            below = sum(state["energyHartree"] < 0 for state in states)
            if below:
                self.notes.add("excitedBelow", count=below)
            rough = sum(not state["converged"] for state in states)
            if rough:
                self.notes.add("excitedNotConverged", count=rough)
            out["excitedStates"] = states
            out["excitedStatesMethod"] = ("TDA" if tda else "TD") + ("-HF" if self.s.method.keyword == "HF" else "-DFT")
            self.timings["excitedStates"] = time.perf_counter() - tick
        if self.polar:
            self.rep.progress(0.7, "polarisability")
            out["polarizability"] = self._polarizability(mf, coords)
        self.rep.progress(0.85, "charges")
        out["charges"] = self._charges(mf)
        out["bondOrders"] = [[a, b, round(o, 4)] for a, b, o in analysis.mayer_bond_orders(mf)]
        if self.checkpoint:
            self._save_checkpoint(mf)
            out["checkpoint"] = True
        return self._finish(out, t0)

    def _finish(self, out: dict[str, Any], t0: float) -> dict[str, Any]:
        self.timings["total"] = time.perf_counter() - t0
        out["timings"] = {k: round(v, 3) for k, v in self.timings.items()}
        out["log"] = self.rep.lines
        out.update(self.notes.as_result())
        self.rep.progress(1.0, "done")
        return out

    def _check_stationary(self, gradient: np.ndarray[Any, Any]) -> None:
        """Frequencies describe a stationary point: say so when the largest force at the geometry they were
        computed at exceeds Gaussian's default optimisation limit (Max Force 0.00045 hartree/bohr)."""
        force = float(np.abs(gradient).max())
        if force > MAX_FORCE:
            self.notes.add("notStationary", force=round(force, 5), limit=MAX_FORCE)

    def _weights(self) -> tuple[float, float, float]:
        geometry = 55.0 if self.kind in ("opt", "ts") else 0.0
        energy = geometry + (5.0 if geometry else 15.0)
        freq = energy + (35.0 if self.freq else 0.0)
        return geometry, energy, min(freq, 95.0)

    def _correlated(self) -> bool:
        m = self.s.method
        return bool(m.mp2_fraction) or (m.family == "wavefunction" and m.keyword != "HF")

    # -- summary of a converged point ---------------------------------------------------------------
    def _summary(self, mf: Any, energies: Energies, coords: np.ndarray[Any, Any]) -> dict[str, Any]:
        out: dict[str, Any] = {
            "coordinates": (coords * BOHR).round(8).tolist(),
            "energy": {"total": energies.total, "scf": energies.scf, "dispersion": energies.dispersion,
                       "correlation": energies.correlation, "triples": energies.triples,
                       "correlationLabel": energies.correlation_label,
                       **({"correlationMethod": energies.correlation_method} if energies.correlation_method else {}),
                       **({"correlationScale": energies.correlation_scale}
                          if energies.correlation_scale is not None else {})},
            "scf": {"converged": bool(mf.converged), "cycles": int(getattr(mf, "cycles", 0) or 0)},
            "pointGroup": vib.point_group(self.symbols, coords),
        }
        s2 = spin_contamination(mf)
        if s2 is not None:
            out["scf"]["s2"], out["scf"]["s2Exact"] = s2
            if s2[0] - s2[1] > 0.1 * max(1.0, s2[1]):
                self.notes.add("spinContamination", s2=round(float(s2[0]), 4), exact=round(float(s2[1]), 4))
        out["orbitals"] = _orbitals(mf)
        out["multipoles"] = analysis.multipoles(mf)
        if self._correlated():
            out["multipoles"]["density"] = "SCF"
        return out

    # -- geometry ---------------------------------------------------------------------------------
    def _on_step(self, kind: str, max_steps: int, code: ProgressCode, **params: Param) -> Callable[[np.ndarray[Any, Any], float, np.ndarray[Any, Any]], None]:
        """Report each geometry step: a frame, a log line, and progress said as ``code`` (with ``step``)."""
        count = {"n": 0}

        def step(xyz: np.ndarray[Any, Any], energy: float, grad: np.ndarray[Any, Any]) -> None:
            count["n"] += 1
            g = np.asarray(grad).ravel()
            data = {"kind": kind, "step": count["n"], "coordinates": (xyz * BOHR).round(6).tolist(), "energy": energy,
                    "maxForce": float(np.abs(g).max()), "rmsForce": float(np.sqrt((g**2).mean()))}
            self.rep.frame(data)
            self.rep.log(f"{kind} step {count['n']}: E = {energy:.10f}  max force {data['maxForce']:.2e}  RMS force "
                         f"{data['rmsForce']:.2e}")
            self.rep.progress(1 - math.exp(-count["n"] / max(4.0, max_steps / 6)), code, step=count["n"], **params)

        return step

    def _start_hessian(self, coords: np.ndarray[Any, Any], *, numerical: bool = False) -> np.ndarray[Any, Any] | None:
        """Cartesian Hessian (3N × 3N) at the start of a TS search or IRC: analytic when the method has one (CalcFC),
        else by finite differences of gradients when ``numerical`` (an IRC's step is set from it), else None."""
        if not self._analytic_hessian() and not numerical:
            return None
        self.rep.log("computing the Hessian at the starting geometry (CalcFC)")
        mf, energies, _ = self.evaluate(coords, gradient=False)
        h = self._hessian(mf, energies, coords)
        n = len(self.symbols)
        return np.asarray(h.transpose(0, 2, 1, 3).reshape(3 * n, 3 * n))

    def _optimise(self, out: dict[str, Any]) -> np.ndarray[Any, Any]:
        opt = self.opt
        convergence = str(opt.get("convergence", "normal"))
        max_steps = int(opt.get("maxSteps", 100))
        constraints = optimize.constraint_text(opt.get("frozen"))
        hessian = None
        if self.kind == "ts" or opt.get("calcfc"):
            hessian = self._start_hessian(self.coords)
        tick = time.perf_counter()
        on_step = self._on_step("Optimization", max_steps, "optimisationStep")
        if len(self.symbols) == 1:  # nothing to move: the point itself, so that an atom takes part in any series of jobs
            energy = self.evaluate(self.coords, gradient=False)[1].total
            on_step(self.coords, energy, np.zeros((1, 3)))
            path = optimize.Path([self.coords * BOHR], [energy], True)
        else:
            path = optimize.run(self.symbols, self.coords, self.energy_gradient, masses=self.masses, kind="ts" if self.kind == "ts" else "minimum",
                                convergence=convergence, max_steps=max_steps, hessian=hessian, constraints=constraints, on_step=on_step)
        self.timings["optimization"] = time.perf_counter() - tick
        info: dict[str, Any] = {"kind": "ts" if self.kind == "ts" else "minimum", "converged": path.converged,
                                "convergence": convergence, "steps": len(path.energies)}
        if path.converged and path.coordinates:
            coords = path.coordinates[-1] / BOHR
            info["energies"] = path.energies
            info["coordinates"] = [c.round(6).tolist() for c in path.coordinates]
        else:
            coords = self.last[0] if self.last is not None else self.coords
            self.notes.add("optNotConverged", steps=max_steps)
        if self.kind == "opt" and (bond := optimize.parted(self.symbols, self.coords, coords)):
            self.notes.add("bondBroken", bond=bond)
        out["optimization"] = info
        return coords

    def _irc(self, out: dict[str, Any]) -> None:
        irc = self.irc
        hessian = self._start_hessian(self.coords, numerical=True)
        max_points = int(irc.get("maxPoints", 30))
        path = optimize.run(self.symbols, self.coords, self.energy_gradient, masses=self.masses, kind="irc", max_steps=max_points,
                            hessian=hessian, irc_direction=str(irc.get("direction", "both")),
                            irc_step=float(irc.get("stepSize", 0.1)), on_step=self._on_step("IRC", 2 * max_points, "ircStep"))
        if not path.coordinates:
            raise QcError("QC_IRC_FAILED")
        m = self.masses
        ts_index = int(np.argmax(path.energies))
        # The path's own length (amu^½·bohr), without the drift and turn of geomeTRIC's frames, which are shown
        # aligned too, so the molecule does not wander as the path plays.
        xs = optimize.align_path([c / BOHR for c in path.coordinates], m, ts_index)
        arc = [0.0]
        for a, b in itertools.pairwise(xs):
            arc.append(arc[-1] + float(np.sqrt((m[:, None] * (b - a) ** 2).sum())))
        s = [v - arc[ts_index] for v in arc]
        out["irc"] = {"energies": path.energies, "coordinates": [(x * BOHR).round(6).tolist() for x in xs],
                      "reactionCoordinate": s, "converged": path.converged, "transitionStateIndex": ts_index}
        out["coordinates"] = (self.coords * BOHR).round(8).tolist()
        out["energy"] = {"total": float(path.energies[ts_index])}

    def _scan(self, out: dict[str, Any]) -> None:
        scan = self.scan or {}
        coordinate = scan.get("coordinate") or {}
        start, stop, steps = float(scan["start"]), float(scan["stop"]), int(scan["steps"])
        if steps < 1 or steps > 200:
            raise QcError("QC_SCAN_STEPS")
        values = [start + (stop - start) * i / steps for i in range(steps + 1)]
        coords = self.coords
        points = []
        for i, value in enumerate(values):
            self.rep.stage(100 * i / len(values), 100 * (i + 1) / len(values))
            constraints = optimize.constraint_text(self.opt.get("frozen"), coordinate, value)
            path = optimize.run(self.symbols, coords, self.energy_gradient, masses=self.masses, convergence=str(self.opt.get("convergence", "normal")),
                                max_steps=int(self.opt.get("maxSteps", 100)), constraints=constraints,
                                on_step=self._on_step(f"Scan point {i + 1}", 30, "scanStep", point=i + 1))
            if path.coordinates:
                coords = path.coordinates[-1] / BOHR
                energy = float(path.energies[-1])
            elif self.last is not None:
                coords, energy = self.last[0], float(self.last[2].total)
            else:
                energy = float("nan")
            if not math.isfinite(energy):  # nothing computed at this point: leave it out of the profile
                self.notes.add("scanPointFailed", point=i + 1, value=round(value, 4))
                continue
            points.append({"value": value, "energy": energy, "converged": path.converged,
                           "coordinates": (coords * BOHR).round(6).tolist()})
            self.rep.log(f"scan point {i + 1}/{len(values)}: {value:.4f} -> E = {energy:.10f}")
        if not points:
            raise QcError("QC_SCAN_FAILED")
        out["scan"] = {"coordinate": coordinate, "points": points}
        # Like Gaussian's checkpoint after a scan, the result's structure is the last point's.
        out["coordinates"] = points[-1]["coordinates"]
        out["energy"] = {"total": points[-1]["energy"]}

    # -- frequencies --------------------------------------------------------------------------------
    def _analytic_hessian(self) -> bool:
        m, s = self.s.method, self.s
        return (bool(m.hessian) and not self._correlated() and s.reference != "restricted-open"
                and min(self.mol0.nelec) > 0)  # PySCF's second derivatives stop where a spin has no electrons (H2+)

    @staticmethod
    def _occupied_and_empty(mf: Any) -> list[bool]:
        """For each spin, whether it has both occupied and empty orbitals."""
        return [0 < n < np.shape(mf.mo_coeff)[-1] for n in mf.mol.nelec]

    def _hessian(self, mf: Any, energies: Energies, coords: np.ndarray[Any, Any]) -> np.ndarray[Any, Any]:
        if len(self.symbols) == 1:
            return np.zeros((1, 1, 3, 3))  # an atom's energy is the same everywhere
        gradient = self._gradient_of(mf, energies, coords)
        return vib.invariant(self._second_derivatives(mf, coords), gradient, coords)

    def _second_derivatives(self, mf: Any, coords: np.ndarray[Any, Any]) -> np.ndarray[Any, Any]:
        if self._analytic_hessian():
            try:
                hess = moving_grid.hessian(mf)
                if self.disp is not None:
                    hess = hess + dispersion.hessian(self.z, coords, self.disp)
                return hess
            except NotImplementedError as exc:
                self.rep.log(f"no analytic Hessian ({exc}); using finite differences of gradients")
        self.rep.log("Hessian by central differences of analytic gradients (Freq=Numer)")
        n3 = 3 * len(self.symbols)
        return vib.numerical_hessian(self.gradient, coords, step=0.005,
                                     progress=lambda i, n: self.rep.progress(0.6 * i / n3, "hessianDisplacement", done=i, total=n))

    def gradient_in_field(self, coords: np.ndarray[Any, Any], field: np.ndarray[Any, Any]) -> np.ndarray[Any, Any]:
        _, _, grad = self.evaluate(coords, field=field)
        assert grad is not None
        return grad

    def _frequencies(self, mf: Any, energies: Energies, coords: np.ndarray[Any, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
        self.rep.progress(0.0, "hessian")
        hess = self._hessian(mf, energies, coords)
        self.dm = mf.make_rdm1()
        modes = vib.harmonic(hess, coords, self.masses)
        self.rep.progress(0.6, "derivatives")
        n = len(self.symbols)
        apt, dalpha = np.zeros((n, 3, 3)), np.zeros((n, 3, 3, 3)) if self.raman else None
        if len(modes["frequencies"]):  # an atom has none
            apt, dalpha = vib.field_gradients(lambda f: self.gradient_in_field(coords, f), self.raman,
                                              progress=lambda i, n: self.rep.progress(0.6 + 0.4 * i / n, "fieldGradient", done=i, total=n))
        inten = vib.intensities(modes["cartesian"], apt, dalpha)
        freqs = modes["frequencies"]
        mu = modes["reducedMasses"]
        # force constants in mdyn/Å, as Gaussian prints them: k = 4π²c²ν²μ
        k = 4 * math.pi**2 * (vib.C_CM * freqs) ** 2 * mu * vib.AMU * 1e-2 * np.sign(freqs)
        out = {"frequencies": freqs.tolist(), "reducedMasses": mu.tolist(), "forceConstants": k.tolist(),
               "ir": inten["ir"].tolist(), "displacements": modes["displacements"].round(5).tolist(),
               "lowFrequencies": modes["lowFrequencies"].tolist(),
               "imaginary": int((freqs < 0).sum())}
        if "raman" in inten:
            out["raman"] = inten["raman"].tolist()
            out["depolarPlane"] = inten["depolarPlane"].tolist()
            out["depolarUnpolarized"] = inten["depolarUnpolarized"].tolist()
        if self.kind == "ts" and out["imaginary"] != 1:
            self.notes.add("tsImaginary", count=out["imaginary"])
        elif self.kind != "ts" and out["imaginary"]:
            self.notes.add("imaginaryFrequencies", count=out["imaginary"])
        thermo = vib.thermochemistry(self.symbols, coords, freqs, energies.total, self.s.multiplicity,
                                     temperature=float(self.thermo.get("temperature", 298.15)),
                                     pressure_atm=float(self.thermo.get("pressure", 1.0)),
                                     scale=float(self.thermo.get("scale", 1.0)), isotopes=self.isotopes)
        return out, thermo

    # -- NMR ----------------------------------------------------------------------------------------
    def _nmr(self, mf: Any) -> dict[str, Any]:
        tensors = nmr.shielding(mf)
        atoms: list[dict[str, Any]] = [{"atom": i, "symbol": self.symbols[i], **nmr.summarize(t)} for i, t in enumerate(tensors)]
        reference = self._nmr_reference()
        for a in atoms:
            ref = reference["shielding"].get(a["symbol"])
            a["shift"] = (float(ref) - float(a["isotropic"])) if ref is not None else None
        return {"atoms": atoms, "reference": reference, "method": "GIAO"}

    def _nmr_reference(self) -> dict[str, Any]:
        """Shielding of the reference compounds for the elements of this molecule, at its level of theory.

        Computed once per level and kept in the cache folder (keyed by method, basis, grid and the version of
        the reference geometries), so later NMR runs at the same level reuse them."""
        key = f"{nmr.REFERENCE_VERSION}/{self.s.method.keyword}/{self.s.basis.keyword}/{self.s.grid}"
        cache: dict[str, Any] = {}
        path = os.path.join(self.cache_dir, "nmr-references.json") if self.cache_dir else None
        if path and os.path.exists(path):
            try:
                with open(path, encoding="utf-8") as fh:
                    loaded = json.load(fh)
                cache = loaded if isinstance(loaded, dict) else {}
            except (OSError, ValueError):
                cache = {}
        shield: dict[str, float] = dict(cache.get(key) or {})
        needed = [c for c, elements in nmr.REFERENCE_FOR.items()
                  if any(el in self.symbols and el not in shield for el in elements)]
        for compound in needed:
            atoms = nmr.REFERENCES[compound]
            self.rep.log(f"NMR reference: {compound} at {self.s.method.keyword}/{self.s.basis.keyword}")
            symbols = [a for a, _ in atoms]
            coords = np.array([xyz for _, xyz in atoms], dtype=float)
            settings = Settings(method=self.s.method, basis=self.s.basis, grid=self.s.grid, scf=self.s.scf,
                                max_memory=self.s.max_memory)
            ref_mf = run_scf(make_scf(build_mol(symbols, coords, settings), settings))
            if not ref_mf.converged:
                self.notes.add("nmrReferenceFailed", compound=compound)
                continue
            tensors = nmr.shielding(ref_mf)
            for element in nmr.REFERENCE_FOR[compound]:
                values = [float(np.trace(t) / 3) for t, sym in zip(tensors, symbols, strict=True) if sym == element]
                shield[element] = float(np.mean(values))
        if needed:
            cache[key] = shield
            if path:
                try:
                    os.makedirs(os.path.dirname(path), exist_ok=True)
                    tmp = path + ".tmp"
                    with open(tmp, "w", encoding="utf-8") as fh:
                        json.dump(cache, fh, indent=1)
                    os.replace(tmp, path)
                except OSError:
                    pass
        present = {el: shield[el] for el in dict.fromkeys(self.symbols) if el in shield}
        return {"level": f"{self.s.method.keyword}/{self.s.basis.keyword}", "shielding": present,
                "compounds": {el: nmr.REFERENCE_LABELS[el] for el in present}}

    # -- other properties ---------------------------------------------------------------------------
    def _polarizability(self, mf: Any, coords: np.ndarray[Any, Any]) -> dict[str, Any]:
        # The coupled-perturbed equations here are for doubly occupied or for spin orbitals, some of each spin occupied
        # and some empty. A restricted open-shell solution taken for one of doubly occupied orbitals gave the fluorine
        # atom 5.6 bohr³ for 1.6.
        if self._correlated() or self.s.reference == "restricted-open" or not all(self._occupied_and_empty(mf)):
            alpha = self._polarizability_finite_field(coords)
            how = "finite field (second derivative of the energy)"
        else:
            alpha = analysis.polarizability(mf)
            how = "coupled-perturbed SCF (analytic)"
        return analysis.polarizability_summary(alpha, how)

    def _polarizability_finite_field(self, coords: np.ndarray[Any, Any], f: float = 0.002) -> np.ndarray[Any, Any]:
        e = np.eye(3)

        def energy(field: np.ndarray[Any, Any]) -> float:
            return self.evaluate(coords, gradient=False, field=field)[1].total if np.any(field) else e0

        e0 = self.evaluate(coords, gradient=False)[1].total
        alpha = np.zeros((3, 3))
        for j in range(3):
            alpha[j, j] = -(energy(f * e[j]) - 2 * e0 + energy(-f * e[j])) / f**2
        for j in range(3):
            for k in range(j + 1, 3):
                alpha[j, k] = alpha[k, j] = -(energy(f * (e[j] + e[k])) - energy(f * (e[j] - e[k]))
                                              - energy(f * (e[k] - e[j])) + energy(-f * (e[j] + e[k]))) / (4 * f**2)
        return alpha

    def _charges(self, mf: Any) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for scheme in self.population:
            try:
                if scheme == "mulliken":
                    out["mulliken"] = analysis.mulliken(mf)
                elif scheme == "lowdin":
                    out["lowdin"] = analysis.lowdin(mf)
                elif scheme == "npa":
                    out["npa"] = analysis.natural(mf)
                elif scheme in ("chelpg", "mk"):
                    out[scheme] = analysis.esp_charges(mf, scheme)
            except Exception as exc:  # one failed scheme should not lose the calculation
                self.notes.add("chargesFailed", scheme=SCHEME_NAMES[scheme], reason=str(exc))
        return out

    def _save_checkpoint(self, mf: Any) -> None:
        from pyscf.scf import chkfile

        assert self.checkpoint
        os.makedirs(os.path.dirname(self.checkpoint), exist_ok=True)
        chkfile.dump_scf(mf.mol, self.checkpoint, mf.e_tot, mf.mo_energy, mf.mo_coeff, mf.mo_occ)


def _apply_field(mf: Any, field: np.ndarray[Any, Any]) -> None:
    """A uniform electric field: H' = F·r for the electrons (charge −1), and the matching term in the
    derivative of the core Hamiltonian so that every gradient (SCF or correlated) includes it."""
    mol = mf.mol
    nao = mol.nao
    h = mf.get_hcore() + np.einsum("x,xij->ij", field, mol.intor_symmetric("int1e_r", comp=3))
    mf.get_hcore = lambda *args, **kwargs: h
    irp = mol.intor("int1e_irp", comp=9).reshape(3, 3, nao, nao)  # <mu| r_j d/dk |nu>
    aoslices = mol.aoslice_by_atom()
    base = mf.nuc_grad_method

    def nuc_grad_method() -> Any:
        g = base()
        inner_generator = g.hcore_generator

        def hcore_generator(mol_: Any = None) -> Any:
            inner = inner_generator(mol_)

            def deriv(atom: int) -> Any:
                p0, p1 = aoslices[atom][2:]
                extra = np.zeros((3, nao, nao))
                extra[:, :, p0:p1] = -np.einsum("j,jkmn->kmn", field, irp[:, :, :, p0:p1])
                return inner(atom) + extra + extra.transpose(0, 2, 1)

            return deriv

        g.hcore_generator = hcore_generator
        return g

    mf.nuc_grad_method = nuc_grad_method


def _orbitals(mf: Any) -> dict[str, Any]:
    energies = np.asarray(mf.mo_energy, dtype=float)
    occ = np.asarray(mf.mo_occ, dtype=float)

    def frontier(e: np.ndarray[Any, Any], o: np.ndarray[Any, Any]) -> dict[str, Any]:
        occupied = np.nonzero(o > 0)[0]
        virtual = np.nonzero(o == 0)[0]
        homo = int(occupied.max()) if occupied.size else None
        lumo = int(virtual.min()) if virtual.size else None
        out: dict[str, Any] = {"energies": e.tolist(), "occupations": o.tolist(), "homo": homo, "lumo": lumo}
        if homo is not None and lumo is not None:
            out["gapEv"] = float((e[lumo] - e[homo]) * HARTREE_EV)
        return out

    if energies.ndim == 2:
        return {"unrestricted": True, "alpha": frontier(energies[0], occ[0]), "beta": frontier(energies[1], occ[1])}
    return {"unrestricted": False, **frontier(energies, occ)}


def volume_main(payload: dict[str, Any], channel: Any) -> None:  # pragma: no cover - runs in a child process
    """Child-process entry point: a grid of one orbital, the density or the potential from a checkpoint."""
    import base64

    exit_with_parent()
    devnull = os.open(os.devnull, os.O_WRONLY)
    os.dup2(devnull, 1)
    os.dup2(devnull, 2)
    try:
        from pyscf import lib
        from pyscf.scf import chkfile

        lib.num_threads(max(1, int(payload.get("threads", 1))))
        mol, scf = chkfile.load_scf(payload["path"])
        index = payload.get("orbital")
        spin = 1 if payload.get("spin") == "beta" else 0
        grid = analysis.volume(mol, scf["mo_coeff"], scf["mo_occ"], str(payload["kind"]),
                               None if index is None else int(index), spin, float(payload.get("spacing", 0.2)))
        values = np.ascontiguousarray(grid.pop("values"), dtype="<f4")
        grid["spin"] = "beta" if spin else "alpha"  # as asked (the interface's QcVolumeSchema)
        grid["values"] = base64.b64encode(values.tobytes()).decode("ascii")
        grid["encoding"] = "float32-le-base64"
        grid["range"] = [float(values.min()), float(values.max())]
        channel.put(("result", grid))
    except (ValueError, IndexError, KeyError) as exc:
        _fail(channel, "input", QcError("QC_GRID_FAILED", reason=str(exc)))
    except Exception as exc:
        _fail(channel, "internal", QcError("QC_INTERNAL", reason=f"{type(exc).__name__}: {exc}"), traceback.format_exc())


def _fail(channel: Any, kind: str, err: QcError, trace: str | None = None) -> None:
    data = err.data()
    if trace:
        data["traceback"] = trace
    channel.put(("error", str(err), kind, data))


def main(payload: dict[str, Any], channel: Any) -> None:  # pragma: no cover - runs in a child process
    """Child-process entry point."""
    exit_with_parent()
    devnull = os.open(os.devnull, os.O_WRONLY)  # stray library output must not reach the protocol channel
    os.dup2(devnull, 1)
    os.dup2(devnull, 2)
    rep = Reporter(channel)
    try:
        from pyscf import lib

        lib.num_threads(max(1, int(payload.get("threads", 1))))
        channel.put(("result", Job(payload, rep).run()))
    except QcError as exc:
        _fail(channel, "input", exc)
    except NotImplementedError as exc:
        _fail(channel, "unsupported", QcError("QC_UNSUPPORTED", reason=str(exc) or type(exc).__name__))
    except MemoryError:
        _fail(channel, "memory", QcError("QC_OUT_OF_MEMORY"))
    except Exception as exc:
        _fail(channel, "internal", QcError("QC_INTERNAL", reason=f"{type(exc).__name__}: {exc}"), traceback.format_exc())
