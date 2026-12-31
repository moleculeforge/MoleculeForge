"""Excited states: TD-DFT and TD-HF (Gaussian's TD keyword) or their Tamm–Dancoff forms (TDA, and CIS
for Hartree–Fock), with oscillator strengths in the length gauge and the main orbital contributions
printed as Gaussian prints them (coefficients normalised so that sum(X² − Y²) = ½ for closed shells)."""

from __future__ import annotations

from typing import Any

import numpy as np

from .errors import QcError
from .scf import HARTREE_EV

HARTREE_NM = 45.56335253  # hc / Eh in nm (CODATA 2010)

# A + B or A − B has given way when one of its eigenvalues (hartree) is below this. A hole free to lie in either of two
# equal orbitals (OH, NO) leaves one at zero, give or take what the integration grid makes of it.
UNSTABLE = -1e-4


def run(mf: Any, nstates: int = 10, triplets: bool = False, tda: bool = False, threshold: float = 0.1) -> tuple[list[dict[str, Any]], bool]:
    """Lowest ``nstates`` excited states of a converged RHF/UHF/RKS/UKS reference, and whether they come from the
    Tamm–Dancoff form: when asked for, and in place of TD where that has no real solution (_gives_way), as is common for
    triplets (Peach, Williamson and Tozer, J. Chem. Theory Comput. 7, 3578 (2011)). A state below the reference has a
    negative energy."""
    from pyscf.scf import rohf

    mo_occ = np.asarray(mf.mo_occ)
    if isinstance(mf, rohf.ROHF):  # ROKS derives from ROHF
        raise QcError("QC_EXCITED_RESTRICTED_OPEN")
    unrestricted = mo_occ.ndim == 2
    if triplets and unrestricted:
        raise QcError("QC_EXCITED_SPIN")
    if not mf.mol.nelectron:
        return [], tda  # a bare proton
    n = max(1, int(nstates))
    td = None if tda else _solved(mf, n, triplets, tda=False)
    if td is None:
        tda = True
        td = _solved(mf, n, triplets, tda=True)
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
    return states, tda


def _solved(mf: Any, nstates: int, triplets: bool, *, tda: bool) -> Any:
    """PySCF's TD or TDA object with its states computed, or None where TD has no real solution. PySCF leaves out states
    below a threshold: 0.03 eV for TDA, 0.9 eV for TD with a functional without exact exchange (it takes the square of the
    energy), and any with an imaginary energy, without a word."""
    td = mf.TDA() if tda else (mf.TDHF() if getattr(mf, "xc", None) is None else mf.TDDFT())
    if np.ndim(mf.mo_occ) == 1:
        td.singlet = not triplets
    td.conv_tol = 1e-5  # the residual's norm: energies are then good to about 1e-9 hartree
    td.max_cycle = 200
    td.positive_eig_threshold = -np.inf if tda else 1e-10
    try:
        if not tda and _gives_way(td):
            return None
        # A state whose symmetry none of the starting vectors has is never found: start from more than are asked for.
        td.kernel(x0=td.get_init_guess(mf, 2 * nstates + 6), nstates=nstates)
    except (RuntimeError, ValueError, np.linalg.LinAlgError):
        if tda:
            raise
        return None
    return td


def _gives_way(td: Any) -> bool:
    """Whether A + B or A − B has a negative eigenvalue: the reference is then no minimum among solutions of the kind the
    excitations lead to, and TD's equation has imaginary energies (Bauernschmitt and Ahlrichs, J. Chem. Phys. 104, 9047
    (1996)). Davidson's method for the lowest eigenvalue of both at once: one product with [A B; B A] gives (A + B) p and
    (A − B) m."""
    from pyscf.tdscf import rks, uks

    if isinstance(td, rks.CasidaTDDFT | uks.CasidaTDDFT):
        whole = (uks if np.ndim(td._scf.mo_occ) == 2 else rks).TDDFT(td._scf)  # the products with A and B themselves
        whole.singlet, whole.gen_response = td.singlet, td.gen_response  # a solvent's part included
        td = whole
    product, diagonal = td.gen_vind()
    size = np.size(diagonal) // 2
    gaps = np.asarray(diagonal)[:size]
    first = np.argsort(gaps)[:6]
    start = np.zeros((len(first), size))
    start[range(len(first)), first] = 1
    fresh, spans, images = [start, start], [start[:0]] * 2, [start[:0]] * 2
    for _ in range(50):
        p, m = fresh
        one, other = np.split(np.asarray(product(np.hstack([p + m, p - m]) / 2)), 2, axis=1)
        fresh, largest = [], 0.0
        for k, (vectors, image) in enumerate(((p, one - other), (m, one + other))):
            spans[k], images[k] = np.vstack([spans[k], vectors]), np.vstack([images[k], image])
            small = spans[k] @ images[k].T
            values, states = np.linalg.eigh((small + small.T) / 2)
            if values[0] < UNSTABLE:
                return True
            residual = states[:, 0] @ images[k] - values[0] * (states[:, 0] @ spans[k])
            largest = max(largest, float(np.linalg.norm(residual)))
            step = residual / np.maximum(gaps - values[0], 0.05)
            for _ in range(2):
                step = step - (step @ spans[k].T) @ spans[k]
            fresh.append((step / max(float(np.linalg.norm(step)), 1e-300))[None])
        if largest < 1e-3 or len(spans[0]) >= size:
            return False
    return False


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
