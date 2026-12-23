"""Kohn–Sham DFT with PySCF in an isolated worker process.

* Single points (B3LYP/def2-SVPD): dipole, orbitals, Mulliken charges, finite-field polarisability.
* Geometry optimisation (B3LYP/def2-TZVPD with density fitting, PyBerny optimiser) for hydrides of a
  single heavy atom (H2O, NH3, CH4, H2S, HF, ...), where GFN2-xTB angles are not accurate enough
  (it opens water to 107.2° and ammonia to 107.7°; B3LYP gives 105.1° and 107.2°, the experimental
  values being 104.5° and 106.7°) and B3LYP is affordable (about 2–10 s), and for H2O2, which
  GFN2-xTB makes flat (as it does CH3OOH, where B3LYP takes a minute; B3LYP turns the two O–H of H2O2
  by 112.4° about the O–O bond, experiment says 111.5 to 113°). The triple-zeta set halves the error of
  the bond lengths (0.007 Å on average for twelve hydrides, 0.013 with def2-SVPD), and its diffuse
  functions matter for anions: NH2- is 102.1° with them and 100.4° without (experiment 102°). Larger
  molecules keep GFN2-xTB, which meets the reference tolerances there at a fraction of the cost.

Running PySCF in a spawned process gives hard cancellation (the process is terminated) and
keeps a numerical failure from taking down the sidecar. Where PySCF cannot be imported,
``available()`` is false and every DFT step reports itself as unavailable.
"""

from __future__ import annotations

import importlib.util
import multiprocessing as mp
import queue
import time
from functools import lru_cache
from typing import Any

from rdkit import Chem

from ..chem import spin
from ..jobs import JobContext, exit_with_parent, terminate_process
from ..progress import Param, ProgressCode, relayed, say
from ..qc.engine import failure
from ..rpc import ENGINE_UNAVAILABLE, RpcError

FUNCTIONAL = "b3lyp"
BASIS, OPT_BASIS = "def2-svpd", "def2-tzvpd"
LEVEL, OPT_LEVEL = "B3LYP/def2-SVPD", "B3LYP/def2-TZVPD"
METHOD = f"{LEVEL} (PySCF)"
HARTREE_TO_EV = 27.211386245988
AU_POL_TO_A3 = 0.148184711
FIELD = 0.002  # au, finite-field step
OPT_METHOD = f"{OPT_LEVEL} (PySCF, density fitting; PyBerny optimiser)"
MAX_OPT_ATOMS = 8
HARTREE_TO_KCAL = 627.509474


@lru_cache(maxsize=1)
def available() -> bool:
    """PySCF (single points) is installed on this platform."""
    return importlib.util.find_spec("pyscf") is not None


@lru_cache(maxsize=1)
def can_optimize_here() -> bool:
    """PySCF and its PyBerny optimiser are both installed on this platform."""
    return available() and importlib.util.find_spec("berny") is not None


def supported(mol: Chem.Mol) -> bool:
    return available() and all(a.GetAtomicNum() <= 86 for a in mol.GetAtoms())


def tiny_hydride(mol: Chem.Mol) -> bool:
    """One heavy atom with its hydrogens, or hydrogen peroxide: at most eight atoms, H–Kr, where a B3LYP geometry is wanted."""
    heavy = sorted(a.GetAtomicNum() for a in mol.GetAtoms() if a.GetAtomicNum() > 1)
    return (1 < mol.GetNumAtoms() <= MAX_OPT_ATOMS and (len(heavy) <= 1 or (heavy == [8, 8] and mol.GetNumAtoms() == 4))
            and all(z <= 36 for z in heavy))


def can_optimize(mol: Chem.Mol) -> bool:
    """DFT geometry optimisation is affordable, well defined and installed."""
    return tiny_hydride(mol) and can_optimize_here()


def _worker(payload: dict[str, Any], out: Any) -> None:  # pragma: no cover - runs in a child process
    exit_with_parent()
    try:
        import numpy as np
        from pyscf import dft, gto, lib

        lib.num_threads(payload["threads"])
        heavy = {el for el, *_ in payload["atoms"] if gto.charge(el) > 36}
        mol = gto.M(
            atom=[(el, (x, y, z)) for el, x, y, z in payload["atoms"]],
            unit="Angstrom", charge=payload["charge"], spin=payload["spin"], basis=BASIS,
            ecp={el: "def2-svp" for el in heavy} if heavy else {}, verbose=0,
        )
        mf = dft.RKS(mol) if payload["spin"] == 0 else dft.UKS(mol)
        mf.xc = FUNCTIONAL
        mf.conv_tol = 1e-9
        mf.max_cycle = 150
        _report(out, 10, "methodScf")
        energy = mf.kernel()
        if not mf.converged:
            mf = mf.newton()
            energy = mf.kernel()
        dip = mf.dip_moment(unit="Debye", verbose=0)
        # One set of orbitals, or one for each spin (alpha, beta) of an open shell.
        mo_e = np.atleast_2d(np.asarray(mf.mo_energy))
        mo_occ = np.atleast_2d(np.asarray(mf.mo_occ))
        orbitals = [_level_set(e, o) for e, o in zip(mo_e, mo_occ, strict=True)]
        homo = max(s["energiesEv"][s["homo"]] for s in orbitals if s["homo"] is not None)
        empty = [e for s in orbitals for e, o in zip(s["energiesEv"], s["occupations"], strict=True) if o == 0]
        lumo = min(empty) if empty else None
        charges = mf.mulliken_pop(verbose=0)[1].tolist()
        result: dict[str, Any] = {
            "energy": float(energy), "converged": bool(mf.converged), "dipole": [float(x) for x in dip],
            "homo": homo, "lumo": lumo, "mulliken": charges,
            "orbitals": orbitals,
            "nao": mol.nao,
        }
        if payload["polarizability"]:
            h1 = mf.get_hcore()
            ints = mol.intor("int1e_r")
            alpha = np.zeros((3, 3))
            dm0 = mf.make_rdm1()
            for axis in range(3):
                dips = []
                for sign in (+1, -1):
                    _report(out, 40 + 25 * axis + (0 if sign > 0 else 12), "methodFiniteField",
                            axis="xyz"[axis], sign="+" if sign > 0 else "\u2212")
                    mf_f = dft.RKS(mol) if payload["spin"] == 0 else dft.UKS(mol)
                    mf_f.xc = FUNCTIONAL
                    mf_f.conv_tol = 1e-10
                    field_h = h1 + sign * FIELD * ints[axis]
                    mf_f.get_hcore = lambda *a, _h=field_h: _h
                    mf_f.kernel(dm0=dm0)
                    dips.append(np.asarray(mf_f.dip_moment(unit="AU", verbose=0)))
                alpha[:, axis] = (dips[0] - dips[1]) / (2 * FIELD)
            alpha = 0.5 * (alpha + alpha.T)
            result["polarizability"] = {"tensorAu": alpha.tolist(), "isotropicAu": float(np.trace(alpha) / 3.0)}
        out.put(("result", result))
    except Exception as exc:
        out.put(("error", f"{type(exc).__name__}: {exc}"))


def _level_set(energies: Any, occupations: Any) -> dict[str, Any]:
    """One spin's orbitals (both spins' of a closed shell): energies in eV, occupations and the HOMO's index."""
    occupied = [i for i, o in enumerate(occupations) if o > 0]
    return {"energiesEv": [float(e) * HARTREE_TO_EV for e in energies], "occupations": [float(o) for o in occupations],
            "homo": max(occupied) if occupied else None}


def _report(out: Any, percent: float, code: ProgressCode, **params: Param) -> None:
    """Progress from a DFT worker (percent of its own span); the relay adds the method's name."""
    out.put(("progress", percent, code, params))


def _opt_worker(payload: dict[str, Any], out: Any) -> None:  # pragma: no cover - runs in a child process
    exit_with_parent()
    try:
        import os

        # Results travel over the queue; stray library output must not reach the protocol channel.
        devnull = os.open(os.devnull, os.O_WRONLY)
        os.dup2(devnull, 1)
        os.dup2(devnull, 2)
        from pyscf import dft, gto, lib
        from pyscf.geomopt.berny_solver import kernel as berny_kernel

        lib.num_threads(payload["threads"])
        mol = gto.M(atom=[(el, (x, y, z)) for el, x, y, z in payload["atoms"]], unit="Angstrom",
                    charge=payload["charge"], spin=payload["spin"], basis=OPT_BASIS, verbose=0)

        def method(m: Any) -> Any:
            mf = (dft.UKS(m) if m.spin else dft.RKS(m)).density_fit()
            mf.xc = FUNCTIONAL
            mf.conv_tol = 1e-10
            mf.max_cycle = 150
            return mf

        energies: list[float] = []

        def callback(envs: dict[str, Any]) -> None:
            energies.append(float(envs["energy"]))
            coords = envs["mol"].atom_coords(unit="Angstrom").tolist()
            out.put(("frame", coords, energies[-1], len(energies)))

        converged, mol_eq = berny_kernel(method(mol), maxsteps=payload["maxSteps"], callback=callback)
        final = method(mol_eq)
        energy = float(final.kernel())
        out.put(("result", {"coordinates": mol_eq.atom_coords(unit="Angstrom").tolist(), "energy": energy,
                            "initialEnergy": energies[0] if energies else energy, "converged": bool(converged),
                            "steps": len(energies), "scfConverged": bool(final.converged)}))
    except Exception as exc:
        out.put(("error", f"{type(exc).__name__}: {exc}"))


def _run(target: Any, payload: dict[str, Any], ctx: JobContext, percent_from: float, percent_to: float, stage: str,
         timeout: float, label: str) -> dict[str, Any]:
    """Run a worker in a spawned process, relaying progress/frames, with cancellation and a timeout."""
    context = mp.get_context("spawn")
    channel = context.Queue()
    proc = context.Process(target=target, args=(payload, channel), daemon=True)
    proc.start()
    deadline = time.monotonic() + timeout
    try:
        while True:
            if ctx.cancelled:
                proc.terminate()
                ctx.check()
            if time.monotonic() > deadline:
                proc.terminate()
                raise failure(ENGINE_UNAVAILABLE, "QC_TIMEOUT", {"engine": "pyscf"})
            try:
                kind, *rest = channel.get(timeout=0.25)
            except queue.Empty:
                ctx.check()  # a cancelled job's worker may have been ended for it (stop_workers): cancelled
                if not proc.is_alive():
                    raise failure(ENGINE_UNAVAILABLE, "QC_PROCESS_STOPPED", {"engine": "pyscf", "exitCode": proc.exitcode}) from None
                continue
            if kind == "progress":
                pct, code, params = rest
                ctx.progress(percent_from + (percent_to - percent_from) * pct / 100.0, stage,
                             relayed(code, {"method": label, **params}), force=True)
            elif kind == "frame":
                coords, energy, step = rest
                pct = min(95.0, 100.0 * step / max(1, payload.get("maxSteps", 60)) * 3)
                ctx.progress(percent_from + (percent_to - percent_from) * pct / 100.0, stage, say("methodStep", method=label, step=step),
                             {"frame": [[round(v, 5) for v in xyz] for xyz in coords], "energy": round(energy, 8), "unit": "Eh",
                              "method": label, "step": step})
            elif kind == "error":
                raise failure(ENGINE_UNAVAILABLE, "QC_INTERNAL", {"engine": "pyscf"}, reason=str(rest[0]))
            else:
                return dict(rest[0])
    finally:
        terminate_process(proc)


def optimize(mol: Chem.Mol, ctx: JobContext, *, threads: int, percent_from: float, percent_to: float,
             stage: str = "refine", max_steps: int = 60, timeout: float = 1800.0) -> dict[str, Any]:
    """Geometry optimisation from the current conformer; coordinates in Å."""
    if not can_optimize(mol):
        raise RpcError(ENGINE_UNAVAILABLE, "DFT optimisation is limited to small H–Kr molecules", {"engine": "pyscf"})
    conf = mol.GetConformer()
    payload = {"atoms": [(a.GetSymbol(), *map(float, conf.GetAtomPosition(a.GetIdx()))) for a in mol.GetAtoms()],
               "charge": Chem.GetFormalCharge(mol), "spin": spin.unpaired(mol), "threads": threads, "maxSteps": max_steps}
    return _run(_opt_worker, payload, ctx, percent_from, percent_to, stage, timeout, OPT_LEVEL)


def single_point(mol: Chem.Mol, ctx: JobContext, *, polarizability: bool, threads: int,
                 percent_from: float, percent_to: float, timeout: float = 3600.0) -> dict[str, Any]:
    if not supported(mol):
        raise RpcError(ENGINE_UNAVAILABLE, "def2 basis sets cover H–Rn", {"engine": "pyscf"})
    conf = mol.GetConformer()
    atoms = [(a.GetSymbol(), *map(float, conf.GetAtomPosition(a.GetIdx()))) for a in mol.GetAtoms()]
    payload = {"atoms": atoms, "charge": Chem.GetFormalCharge(mol), "spin": spin.unpaired(mol), "threads": threads,
               "polarizability": polarizability}
    return _run(_worker, payload, ctx, percent_from, percent_to, "dft", timeout, METHOD)
