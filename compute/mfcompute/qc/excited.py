"""Excited states: TD-DFT and TD-HF (Gaussian's TD keyword) or their Tamm–Dancoff forms (TDA, and CIS
for Hartree–Fock), with oscillator strengths in the length gauge and the main orbital contributions
printed as Gaussian prints them (coefficients normalised so that sum(X² − Y²) = ½ for closed shells)."""

from __future__ import annotations

from typing import Any

import numpy as np

from .scf import HARTREE_EV, QcError

HARTREE_NM = 45.56335253  # hc / Eh in nm (CODATA 2010)


def run(mf: Any, nstates: int = 10, triplets: bool = False, tda: bool = False, threshold: float = 0.1) -> list[dict[str, Any]]:
    """Lowest ``nstates`` excited states of a converged RHF/UHF/RKS/UKS reference."""
    from pyscf.scf import rohf

    mo_occ = np.asarray(mf.mo_occ)
    if isinstance(mf, rohf.ROHF):  # ROKS derives from ROHF
        raise QcError("excited states need a restricted closed-shell or an unrestricted reference, not a restricted-open one")
    unrestricted = mo_occ.ndim == 2
    if triplets and unrestricted:
        raise QcError("an unrestricted reference gives states of every spin; ask for singlets")
    td = mf.TDA() if tda else (mf.TDHF() if getattr(mf, "xc", None) is None else mf.TDDFT())
    td.nstates = max(1, int(nstates))
    if not unrestricted:
        td.singlet = not triplets
    td.conv_tol = 1e-6
    td.max_cycle = 200
    td.kernel()
    energies = np.asarray(td.e, dtype=float)
    converged = np.atleast_1d(np.asarray(getattr(td, "converged", True), dtype=bool))
    if triplets:
        strengths = np.zeros(len(energies))  # spin-forbidden: zero in the nonrelativistic picture
    else:
        strengths = np.asarray(td.oscillator_strength(gauge="length"), dtype=float)
    states = []
    nocc = [int((mo_occ[s] > 0).sum()) for s in range(2)] if unrestricted else [int((mo_occ > 0).sum())]
    multiplicity = None if unrestricted else (3 if triplets else 1)
    for i, e in enumerate(energies):
        x, y = td.xy[i]
        states.append({
            "energyEv": float(e * HARTREE_EV), "wavelengthNm": float(HARTREE_NM / e) if e > 0 else None,
            "energyHartree": float(e), "oscillator": float(strengths[i]), "multiplicity": multiplicity,
            "converged": bool(converged[i] if i < len(converged) else converged[-1]),
            "transitions": _contributions(x, y, nocc, unrestricted, threshold),
        })
    return states


def _contributions(x: Any, y: Any, nocc: list[int], unrestricted: bool, threshold: float) -> list[dict[str, Any]]:
    """Orbital pairs with |coefficient| ≥ threshold; orbitals numbered from 1, as Gaussian does."""
    out: list[dict[str, Any]] = []
    spins = ((x[0], y[0] if _has(y) else None, "A"), (x[1], y[1] if _has(y) else None, "B")) if unrestricted else ((x, y if _has(y) else None, ""),)
    for s, (xs, ys, label) in enumerate(spins):
        xs = np.asarray(xs)
        n_occ = nocc[s]
        for i, a in zip(*np.nonzero(np.abs(xs) >= threshold), strict=True):
            out.append({"from": int(i) + 1, "to": int(n_occ + a) + 1, "spin": label, "coefficient": float(xs[i, a]),
                        "deexcitation": False})
        if ys is not None:
            ys = np.asarray(ys)
            for i, a in zip(*np.nonzero(np.abs(ys) >= threshold), strict=True):
                out.append({"from": int(i) + 1, "to": int(n_occ + a) + 1, "spin": label, "coefficient": float(ys[i, a]),
                            "deexcitation": True})
    out.sort(key=lambda t: -abs(t["coefficient"]))
    return out


def _has(y: Any) -> bool:
    if y is None:
        return False
    if isinstance(y, tuple | list):
        return any(_has(part) for part in y)
    arr = np.asarray(y)
    return arr.size > 0 and bool(np.any(arr != 0))
