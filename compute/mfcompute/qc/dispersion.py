"""Empirical dispersion corrections, as Gaussian applies them.

* GD2: Grimme's D2 (J. Comput. Chem. 27, 1787 (2006)), used by B97D (s6 = 1.25).
* CHG: the damped D2 term of ωB97X-D (Chai and Head-Gordon, Phys. Chem. Chem. Phys. 10, 6615 (2008)).
* GD3: Grimme's D3 with zero damping (J. Chem. Phys. 132, 154104 (2010)).
* GD3BJ: D3 with Becke–Johnson damping (J. Comput. Chem. 32, 1456 (2011)).

Only two-body terms are included, as in Gaussian's EmpiricalDispersion. Energies are in hartree and
gradients in hartree/bohr; coordinates in bohr. The D3 reference data (qc/data/d3.npz) come from
s-dftd3 1.7.0 (LGPL-3.0-or-later; see LICENSES/adapted/s-dftd3-1.7.0 and scripts/build_d3_data.py).
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

import numpy as np
from numpy.typing import NDArray

Array = NDArray[np.float64]
Kind = Literal["d2", "chg", "d3zero", "d3bj"]

# Grimme 2006, Table 1: C6 in J nm^6 mol^-1 and R0 in Å (already scaled by 1.10), H–Xe.
_D2: dict[int, tuple[float, float]] = {
    1: (0.14, 1.001), 2: (0.08, 1.012), 3: (1.61, 0.825), 4: (1.61, 1.408), 5: (3.13, 1.485), 6: (1.75, 1.452),
    7: (1.23, 1.397), 8: (0.70, 1.342), 9: (0.75, 1.287), 10: (0.63, 1.243), 11: (5.71, 1.144), 12: (5.71, 1.364),
    13: (10.79, 1.639), 14: (9.23, 1.716), 15: (7.84, 1.705), 16: (5.57, 1.683), 17: (5.07, 1.639), 18: (4.61, 1.595),
    19: (10.80, 1.485), 20: (10.80, 1.474), **{z: (10.80, 1.562) for z in range(21, 31)},
    31: (16.99, 1.649), 32: (17.10, 1.727), 33: (16.37, 1.760), 34: (12.64, 1.771), 35: (12.47, 1.749), 36: (12.01, 1.727),
    37: (24.67, 1.628), 38: (24.67, 1.606), **{z: (24.67, 1.639) for z in range(39, 49)},
    49: (37.32, 1.672), 50: (38.71, 1.804), 51: (38.44, 1.881), 52: (31.74, 1.892), 53: (31.50, 1.892), 54: (29.99, 1.881),
}
BOHR_ANGSTROM = 0.529177210903
# J nm^6 mol^-1 -> hartree bohr^6
J_NM6_PER_MOL = 1.0 / 4.3597447222071e-18 / 6.02214076e23 * (1e-9 / (BOHR_ANGSTROM * 1e-10)) ** 6
D3_K1 = 16.0  # coordination-number counting steepness
D3_WF = 4.0  # Gaussian weighting of the reference coordination numbers


@dataclass(frozen=True)
class Parameters:
    kind: Kind
    s6: float = 1.0
    s8: float = 0.0
    a1: float = 0.0  # BJ
    a2: float = 0.0  # BJ, bohr
    rs6: float = 1.0  # zero damping
    rs8: float = 1.0
    alp: float = 14.0


@lru_cache(maxsize=1)
def _d3() -> dict[str, Any]:
    data = np.load(Path(__file__).with_name("data") / "d3.npz")
    out: dict[str, Any] = {k: data[k] for k in data.files if k != "params"}
    out["params"] = json.loads(str(data["params"]))
    z = np.arange(1, out["r4r2"].size + 1, dtype=float)
    out["qq"] = np.sqrt(0.5 * out["r4r2"] * np.sqrt(z))  # sqrt(Z * <r4>/<r2> / 2): C8 = 3 C6 q_A q_B
    return out


def d3_offered(name: str | None) -> list[str]:
    """The D3 corrections a functional has parameters for ("gd3": zero damping, "gd3bj": Becke–Johnson).
    The Minnesota functionals (M06, M06-L, M06-2X) have been fitted for zero damping alone."""
    table = _d3()["params"].get(name.lower(), {}) if name else {}
    return [keyword for keyword, damping in (("gd3", "zero"), ("gd3bj", "bj")) if damping in table]


def d3_parameters(name: str, damping: Literal["bj", "zero"]) -> Parameters:
    """Grimme's published D3 parameters for a functional (s-dftd3's names: "b3lyp", "pbe0", ...)."""
    table = _d3()["params"].get(name.lower(), {}).get(damping)
    if table is None:
        raise ValueError(f"no D3({damping}) parameters for {name}")
    if damping == "bj":
        return Parameters("d3bj", s6=table.get("s6", 1.0), s8=table["s8"], a1=table["a1"], a2=table["a2"])
    return Parameters("d3zero", s6=table.get("s6", 1.0), s8=table["s8"], rs6=table["rs6"], rs8=table.get("rs8", 1.0),
                      alp=table.get("alp", 14.0))


def supported(charges: list[int], kind: Kind) -> bool:
    if kind in ("d2", "chg"):
        return all(z in _D2 for z in charges)
    return all(1 <= z <= _d3()["nref"].size for z in charges)


def _pairs(coords: Array) -> tuple[Array, Array]:
    diff = coords[:, None, :] - coords[None, :, :]
    r = np.sqrt((diff**2).sum(-1))
    np.fill_diagonal(r, np.inf)
    return diff, r


def energy_gradient(charges: list[int], coords: Array, params: Parameters) -> tuple[float, Array]:
    """Dispersion energy (Eh) and its gradient (Eh/bohr) for atoms with these nuclear charges at these
    coordinates (bohr)."""
    coords = np.asarray(coords, dtype=float)
    if len(charges) < 2:
        return 0.0, np.zeros_like(coords)
    with np.errstate(invalid="ignore", over="ignore", divide="ignore"):  # i == j pairs (r = inf) are zeroed
        if params.kind in ("d2", "chg"):
            return _d2(charges, coords, params)
        return _d3_energy_gradient(np.asarray(charges), coords, params)


def _d2(charges: list[int], coords: Array, params: Parameters) -> tuple[float, Array]:
    c6 = np.array([_D2[z][0] for z in charges]) * J_NM6_PER_MOL
    r0 = np.array([_D2[z][1] for z in charges]) / BOHR_ANGSTROM
    diff, r = _pairs(coords)
    c6ij = np.sqrt(np.outer(c6, c6))
    rr = r0[:, None] + r0[None, :]
    if params.kind == "d2":  # Fermi damping, d = 20
        e = np.exp(-20.0 * (r / rr - 1.0))
        f = 1.0 / (1.0 + e)
        df = 20.0 / rr * e * f**2
    else:  # Chai–Head-Gordon: 1 / (1 + a (r/Rr)^-12), a = 6
        t = 6.0 * (r / rr) ** -12
        f = 1.0 / (1.0 + t)
        df = 12.0 * t / r * f**2
    pair = -params.s6 * c6ij * f / r**6
    dpair = -params.s6 * c6ij * (df / r**6 - 6.0 * f / r**7)
    np.fill_diagonal(pair, 0.0)
    np.fill_diagonal(dpair, 0.0)
    energy = 0.5 * float(pair.sum())
    grad = np.einsum("ij,ijx->ix", dpair / r, diff)
    return energy, grad


def _d3_c6(z: NDArray[np.int64], coords: Array) -> tuple[Array, Array, Array, Array, Array]:
    """C6 coefficients and their derivatives with respect to the coordination numbers."""
    d = _d3()
    diff, r = _pairs(coords)
    rcov = d["rcov"][z - 1]
    rc = rcov[:, None] + rcov[None, :]
    expo = np.exp(np.clip(-D3_K1 * (rc / r - 1.0), -700, 700))
    cf = 1.0 / (1.0 + expo)
    np.fill_diagonal(cf, 0.0)
    cn = cf.sum(1)
    dcf = -cf * (1.0 - cf) * D3_K1 * rc / r**2  # d cf / d r
    n = z.size
    gw = np.zeros((n, 7))
    dgw = np.zeros((n, 7))
    for a in range(n):
        nref = int(d["nref"][z[a] - 1])
        dcn = d["ref_cn"][z[a] - 1, :nref] - cn[a]
        w = np.exp(-D3_WF * (dcn**2 - (dcn**2).min()))
        w /= w.sum()
        slope = 2.0 * D3_WF * dcn
        gw[a, :nref] = w
        dgw[a, :nref] = w * (slope - (w * slope).sum())
    c6 = np.zeros((n, n))
    dc6_a = np.zeros((n, n))  # d C6_ab / d CN_a
    for za in np.unique(z):
        ia = np.flatnonzero(z == za)
        for zb in np.unique(z):
            ib = np.flatnonzero(z == zb)
            hi, lo = max(za, zb), min(za, zb)
            ref = d["c6"][lo + hi * (hi - 1) // 2 - 1]  # [iref of the heavier, jref of the lighter]
            block = ref if za >= zb else ref.T  # rows: references of atom a's element
            c6[np.ix_(ia, ib)] = gw[ia] @ block @ gw[ib].T
            dc6_a[np.ix_(ia, ib)] = dgw[ia] @ block @ gw[ib].T
    return c6, dc6_a, dcf, diff, r


def _d3_energy_gradient(z: NDArray[np.int64], coords: Array, p: Parameters) -> tuple[float, Array]:
    d = _d3()
    c6, dc6_a, dcf, diff, r = _d3_c6(z, coords)
    q = d["qq"][z - 1]
    qq = 3.0 * np.outer(q, q)  # C8 = C6 * qq
    if p.kind == "d3bj":
        r0 = p.a1 * np.sqrt(qq) + p.a2
        t6 = 1.0 / (r**6 + r0**6)
        t8 = 1.0 / (r**8 + r0**8)
        de_dc6 = -(p.s6 * t6 + p.s8 * qq * t8)
        de_dr = c6 * (p.s6 * 6.0 * r**5 * t6**2 + p.s8 * qq * 8.0 * r**7 * t8**2)
    else:
        hi, lo = np.maximum.outer(z, z), np.minimum.outer(z, z)
        rvdw = d["vdw"][lo + hi * (hi - 1) // 2 - 1]
        alp6, alp8 = p.alp, p.alp + 2.0
        t6 = (p.rs6 * rvdw / r) ** alp6
        t8 = (p.rs8 * rvdw / r) ** alp8
        f6 = 1.0 / (1.0 + 6.0 * t6)
        f8 = 1.0 / (1.0 + 6.0 * t8)
        de_dc6 = -(p.s6 * f6 / r**6 + p.s8 * qq * f8 / r**8)
        df6 = 6.0 * alp6 * t6 * f6**2 / r
        df8 = 6.0 * alp8 * t8 * f8**2 / r
        de_dr = -c6 * (p.s6 * (df6 / r**6 - 6.0 * f6 / r**7) + p.s8 * qq * (df8 / r**8 - 8.0 * f8 / r**9))
    np.fill_diagonal(de_dc6, 0.0)
    np.fill_diagonal(de_dr, 0.0)
    energy = 0.5 * float((c6 * de_dc6).sum())
    grad = np.einsum("ij,ijx->ix", de_dr / r, diff)
    de_dcn = (de_dc6 * dc6_a).sum(1)  # each C6_ab depends on CN_a (rows) and CN_b (by symmetry)
    w = (de_dcn[:, None] + de_dcn[None, :]) * dcf / r
    np.fill_diagonal(w, 0.0)
    grad += np.einsum("ij,ijx->ix", w, diff)
    return energy, grad


def hessian(charges: list[int], coords: Array, params: Parameters, step: float = 1e-4) -> Array:
    """Second derivatives (Eh/bohr²) by central differences of the analytic gradient, (natm, natm, 3, 3)."""
    coords = np.asarray(coords, dtype=float)
    n = len(charges)
    h = np.zeros((n, n, 3, 3))
    for a in range(n):
        for x in range(3):
            plus, minus = coords.copy(), coords.copy()
            plus[a, x] += step
            minus[a, x] -= step
            g = (energy_gradient(charges, plus, params)[1] - energy_gradient(charges, minus, params)[1]) / (2 * step)
            h[a, :, x, :] = g
    return 0.5 * (h + h.transpose(1, 0, 3, 2))


def for_method(dispersion: str, d3_name: str | None, builtin: str | None) -> Parameters | None:
    """The dispersion term of a method: its built-in one, or the requested GD2/GD3/GD3BJ."""
    if builtin == "chg":
        return Parameters("chg")
    if builtin == "d2":
        return Parameters("d2", s6=1.25)
    if builtin == "d3bj":
        assert d3_name
        return d3_parameters(d3_name, "bj")
    if dispersion in ("", "none"):
        return None
    if dispersion == "gd2":
        raise ValueError("GD2 is available only as part of B97D")
    if not d3_name:
        raise ValueError("this functional has no D3 parameters")
    return d3_parameters(d3_name, "bj" if dispersion == "gd3bj" else "zero")


def describe(params: Parameters) -> str:
    if params.kind == "chg":
        return "Chai–Head-Gordon damped D2 (ωB97X-D)"
    if params.kind == "d2":
        return f"Grimme D2 (s6 = {params.s6:g})"
    if params.kind == "d3bj":
        return f"Grimme D3(BJ): s6 = {params.s6:g}, s8 = {params.s8:g}, a1 = {params.a1:g}, a2 = {params.a2:g} bohr"
    return f"Grimme D3 (zero damping): s6 = {params.s6:g}, s8 = {params.s8:g}, sr6 = {params.rs6:g}"


__all__ = ["Parameters", "d3_offered", "d3_parameters", "describe", "energy_gradient", "for_method", "hessian", "supported"]
