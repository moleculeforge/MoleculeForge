"""Harmonic frequencies, IR intensities, Raman activities and thermochemistry with Gaussian's conventions.

* Masses of the most abundant isotope; translations and rotations projected out of the mass-weighted
  Hessian before it is diagonalised.
* Dipole derivatives (atomic polar tensors) and polarisability derivatives from analytic gradients in
  finite electric fields (±0.001 au), so they include every term of the energy (solvent, dispersion).
  For water at B3LYP/6-31G(d) they reproduce Gaussian's IR intensities to 0.002 km/mol and Raman
  activities to 0.01 Å⁴/amu.
* Thermochemistry as in J. W. Ochterski, "Thermochemistry in Gaussian" (2000): ideal gas, rigid rotor,
  harmonic oscillator, at 298.15 K and 1 atm unless asked otherwise; optionally Grimme's quasi-RRHO
  entropy for low modes (Chem. Eur. J. 18, 9955 (2012)).
"""

from __future__ import annotations

import math
from collections.abc import Callable
from typing import Any

import numpy as np

# CODATA 2010, as Gaussian 16 (see scf.py)
AMU = 1.660538921e-27  # kg
HARTREE_J = 4.35974434e-18
BOHR_M = 0.52917721092e-10
C_CM = 2.99792458e10  # cm/s
H_PLANCK = 6.62606957e-34
K_B = 1.3806488e-23
N_A = 6.02214129e23
R_GAS = K_B * N_A  # J/(mol K)
ATM = 101325.0
AU_POL_A3 = (BOHR_M * 1e10) ** 3  # bohr^3 -> Å^3
IR_KM_MOL = 974.8801  # (e / sqrt(amu))^2 -> km/mol, i.e. 42.2561 (D/Å)^2/amu
FIELD = 0.001  # au


def masses(symbols: list[str], isotopes: list[int | None] | None = None) -> np.ndarray[Any, Any]:
    """Mass (amu) of each atom: the isotope it is labelled with, or else the most abundant one, as Gaussian uses
    by default. ``isotopes`` holds a mass number or None per atom (the request was checked: every label is a
    known nuclide)."""
    from pyscf.data import elements

    from ..chem.isotopes import isotope_mass

    out = []
    for i, s in enumerate(symbols):
        label = isotopes[i] if isotopes else None
        mass = isotope_mass(s, label) if label else 0.0
        out.append(mass if mass > 0.0 else elements.COMMON_ISOTOPE_MASSES[elements.charge(s)])
    return np.array(out, dtype=float)


def symmetry_labels(symbols: list[str], isotopes: list[int | None] | None = None) -> list[str]:
    """Atom labels for finding the point group: atoms of different isotopes are not equivalent (HDO is Cs, not
    C2v, and its rotational symmetry number 1, not 2)."""
    return [f"{s}@{isotopes[i]}" if isotopes and isotopes[i] else s for i, s in enumerate(symbols)]


def _trans_rot_basis(coords: np.ndarray[Any, Any], m: np.ndarray[Any, Any]) -> np.ndarray[Any, Any]:
    n = len(m)
    x = coords - (m @ coords) / m.sum()
    vecs = []
    sq = np.sqrt(m)[:, None]
    for k in range(3):
        v = np.zeros((n, 3))
        v[:, k] = 1.0
        vecs.append((v * sq).ravel())
    for k in range(3):
        vecs.append((np.cross(np.eye(3)[k], x) * sq).ravel())
    d = np.array(vecs).T
    q, r = np.linalg.qr(d)
    return q[:, np.abs(np.diag(r)) > 1e-6 * max(1.0, float(np.abs(np.diag(r)).max()))]


def harmonic(hessian: np.ndarray[Any, Any], coords_bohr: np.ndarray[Any, Any], m: np.ndarray[Any, Any]) -> dict[str, Any]:
    """Frequencies (cm⁻¹, imaginary ones negative), normal modes and reduced masses.

    ``hessian`` is (natm, natm, 3, 3) in Eh/bohr²."""
    n = len(m)
    h = hessian.transpose(0, 2, 1, 3).reshape(3 * n, 3 * n)
    h = 0.5 * (h + h.T)
    sq = np.repeat(np.sqrt(m), 3)
    hm = h / np.outer(sq, sq)
    conv = HARTREE_J / (BOHR_M**2 * AMU)
    # Gaussian's "Low frequencies" line: the mass-weighted Hessian before projection.
    low = np.linalg.eigvalsh(hm)
    low_freq = np.sign(low) * np.sqrt(np.abs(low) * conv) / (2 * math.pi * C_CM)
    q = _trans_rot_basis(coords_bohr, m)
    p = np.eye(3 * n) - q @ q.T
    w, vec = np.linalg.eigh(p @ hm @ p)
    order = np.argsort(np.abs(w))[q.shape[1]:]  # drop the projected-out (zero) modes
    order = order[np.argsort(w[order])]
    w, vec = w[order], vec[:, order]
    freq = np.sign(w) * np.sqrt(np.abs(w) * conv) / (2 * math.pi * C_CM)
    cart = vec / sq[:, None]  # Cartesian displacement (bohr) per unit mass-weighted coordinate (bohr sqrt(amu))
    norm = np.sqrt((cart**2).sum(0))
    reduced_mass = 1.0 / norm**2
    displacements = (cart / norm).T.reshape(-1, n, 3)  # normalised, as Gaussian prints them
    return {"frequencies": freq, "cartesian": cart, "reducedMasses": reduced_mass, "displacements": displacements,
            "lowFrequencies": np.sort(low_freq)[: min(9, 3 * n)]}


def invariant(hessian: np.ndarray[Any, Any], gradient: np.ndarray[Any, Any], coords_bohr: np.ndarray[Any, Any]) -> np.ndarray[Any, Any]:
    """The second derivatives made to obey what holds for every molecule: moving all its atoms by the same step, or
    turning all of them, changes neither its energy nor its forces, which turn with it. For each atom a

        sum over b of H_ab = 0    and    sum over b of H_ab (e × (x_b − x_a)) = e × g_a    for each axis e.

    An integration grid whose points stand still breaks both, and one that goes along with the atoms but keeps its axes (see
    moving_grid.py) the second one. At the default grid and ωB97X-D the torsion of H2O2 came out between 353 and 395 cm⁻¹ with
    the first, by how the molecule lay in the grid, and between 375 and 382 with the other; made invariant it is 375.7 in every
    position, and 375.6 on a grid four times as large. The atoms' own blocks, with the derivatives of their cores at the
    nucleus, are the least accurate and follow from the first condition. The other blocks get the smallest correction, each measured by its own size, that
    fulfils the second one and leaves the atoms' own blocks symmetric. As the true second derivatives obey the same
    conditions, a projection onto them cannot lead away from the truth."""
    n = len(coords_bohr)
    # On the grid the forces turn the molecule a little: they must not, or the conditions contradict each other.
    x = coords_bohr - coords_bohr.mean(0)
    turn = np.linalg.lstsq((x**2).sum() * np.eye(3) - x.T @ x, np.cross(x, gradient).sum(0), rcond=1e-9)[0]
    gradient = gradient - np.cross(turn, x)
    a, b = np.triu_indices(n, 1)
    blocks = hessian[a, b]
    size = np.einsum("pij,pij->p", blocks, blocks)
    cross = np.zeros((3, 3, 3))  # (u × v)_j = Σ cross[j, k, m] u_k v_m
    cross[[0, 1, 2], [1, 2, 0], [2, 0, 1]], cross[[0, 1, 2], [2, 0, 1], [1, 2, 0]] = 1, -1
    arms = np.einsum("jkm,pm->pkj", cross, coords_bohr[b] - coords_bohr[a])
    # What each pair's block adds to the twelve conditions of its first atom, and transposed to those of its second one
    first = np.zeros((len(a), 12, 3, 3))
    first[:, :9] = np.einsum("il,pkj->pkilj", np.eye(3), arms).reshape(-1, 9, 3, 3)
    second = -first.transpose(0, 1, 3, 2)
    first[:, 9:], second[:, 9:] = cross, -cross
    missing = np.zeros((n, 12))
    missing[:, :9] = np.einsum("ikm,am->aki", cross, gradient).reshape(n, 9)
    np.subtract.at(missing, a, np.einsum("prij,pij->pr", first, blocks))
    np.subtract.at(missing, b, np.einsum("prij,pij->pr", second, blocks))
    normal = np.zeros((n, n, 12, 12))
    for i, x in ((a, first), (b, second)):
        for j, y in ((a, first), (b, second)):
            np.add.at(normal, (i, j), np.einsum("p,prij,psij->prs", size, x, y))
    factors = np.linalg.lstsq(normal.transpose(0, 2, 1, 3).reshape(12 * n, 12 * n), missing.ravel(), rcond=1e-9)[0].reshape(n, 12)
    blocks = blocks + size[:, None, None] * (np.einsum("prij,pr->pij", first, factors[a]) + np.einsum("prij,pr->pij", second, factors[b]))
    out = np.zeros_like(hessian)
    out[a, b], out[b, a] = blocks, blocks.transpose(0, 2, 1)
    own = -out.sum(1)
    out[range(n), range(n)] = (own + own.transpose(0, 2, 1)) / 2
    return out


def numerical_hessian(gradient: Callable[[np.ndarray[Any, Any]], np.ndarray[Any, Any]], coords_bohr: np.ndarray[Any, Any],
                      step: float = 0.005, progress: Callable[[int, int], None] | None = None) -> np.ndarray[Any, Any]:
    """Central differences of an analytic gradient (Eh/bohr) at displaced geometries (6N gradients)."""
    n = len(coords_bohr)
    hess = np.zeros((n, n, 3, 3))
    done = 0
    for a in range(n):
        for x in range(3):
            plus, minus = coords_bohr.copy(), coords_bohr.copy()
            plus[a, x] += step
            minus[a, x] -= step
            g = (gradient(plus) - gradient(minus)) / (2 * step)
            hess[a, :, x, :] = g
            done += 1
            if progress:
                progress(done, 3 * n)
    return 0.5 * (hess + hess.transpose(1, 0, 3, 2))


def field_gradients(gradient_in_field: Callable[[np.ndarray[Any, Any]], np.ndarray[Any, Any]], raman: bool,
                    progress: Callable[[int, int], None] | None = None) -> tuple[np.ndarray[Any, Any], np.ndarray[Any, Any] | None]:
    """Atomic polar tensors d mu_j / d R (e), and polarisability derivatives d alpha_jk / d R (bohr²) when
    ``raman``, from gradients in fields ±F along each axis (and pairs of axes for Raman)."""
    f = FIELD
    e = np.eye(3)
    total = 6 + (13 if raman else 0)
    done = 0

    def g(field: np.ndarray[Any, Any]) -> np.ndarray[Any, Any]:
        nonlocal done
        out = gradient_in_field(field)
        done += 1
        if progress:
            progress(done, total)
        return out

    plus = [g(f * e[j]) for j in range(3)]
    minus = [g(-f * e[j]) for j in range(3)]
    n = plus[0].shape[0]
    apt = np.zeros((n, 3, 3))  # [atom, cartesian, field component]
    for j in range(3):
        apt[:, :, j] = -(plus[j] - minus[j]) / (2 * f)
    if not raman:
        return apt, None
    g0 = g(np.zeros(3))
    dalpha = np.zeros((n, 3, 3, 3))  # [atom, cartesian, j, k]
    for j in range(3):
        dalpha[:, :, j, j] = -(plus[j] - 2 * g0 + minus[j]) / f**2
    for j in range(3):
        for k in range(j + 1, 3):
            pp = g(f * (e[j] + e[k]))
            pm = g(f * (e[j] - e[k]))
            mp_ = g(f * (-e[j] + e[k]))
            mm = g(-f * (e[j] + e[k]))
            dalpha[:, :, j, k] = dalpha[:, :, k, j] = -(pp - pm - mp_ + mm) / (4 * f**2)
    return apt, dalpha


def intensities(cart: np.ndarray[Any, Any], apt: np.ndarray[Any, Any] | None,
                dalpha: np.ndarray[Any, Any] | None) -> dict[str, np.ndarray[Any, Any]]:
    """IR intensities (km/mol) and Raman activities (Å⁴/amu) with depolarisation ratios."""
    out: dict[str, np.ndarray[Any, Any]] = {}
    n3 = cart.shape[0]
    if apt is not None:
        dmu = cart.T @ apt.reshape(n3, 3)  # (modes, 3) in e / sqrt(amu)
        out["ir"] = IR_KM_MOL * (dmu**2).sum(1)
    if dalpha is not None:
        da = np.einsum("xp,xjk->pjk", cart, dalpha.reshape(n3, 3, 3)) * AU_POL_A3 / (BOHR_M * 1e10)
        a = np.trace(da, axis1=1, axis2=2) / 3
        g2 = 0.5 * ((da[:, 0, 0] - da[:, 1, 1]) ** 2 + (da[:, 1, 1] - da[:, 2, 2]) ** 2 + (da[:, 2, 2] - da[:, 0, 0]) ** 2
                    + 6 * (da[:, 0, 1] ** 2 + da[:, 1, 2] ** 2 + da[:, 0, 2] ** 2))
        out["raman"] = 45 * a**2 + 7 * g2
        with np.errstate(invalid="ignore", divide="ignore"):
            out["depolarPlane"] = np.nan_to_num(3 * g2 / (45 * a**2 + 4 * g2))
            out["depolarUnpolarized"] = np.nan_to_num(6 * g2 / (45 * a**2 + 7 * g2))
    return out


def point_group(symbols: list[str], coords_bohr: np.ndarray[Any, Any], tol: float = 1e-2) -> str:
    """Schoenflies symbol of the full point group (e.g. "C2v", "D3h", "Td", "Dooh").

    The tolerance (bohr) is loose on purpose: an optimisation stops within its convergence criteria, and
    along soft coordinates such as methyl torsions that leaves a symmetric molecule a few thousandths of an
    ångström from exact symmetry (TMS: 0.002 Å). Classed as C1 or C3v, TMS would get the wrong rotational
    symmetry number (1 or 3 instead of 12) and an entropy off by R ln 4 or more."""
    from pyscf import symm

    old = symm.geom.TOLERANCE
    symm.geom.TOLERANCE = tol
    try:
        name, _, _ = symm.detect_symm([(s, c) for s, c in zip(symbols, coords_bohr, strict=True)])
        return "Kh" if name == "SO3" else str(name)  # a single atom, as chem/symmetry.py names it
    except Exception:
        return "C1"
    finally:
        symm.geom.TOLERANCE = old


def symmetry_number(group: str) -> int:
    g = group.strip()
    if g in ("C1", "Ci", "Cs", "Coov", "C∞v"):
        return 1
    if g in ("Dooh", "D∞h"):
        return 2
    if g in ("T", "Td", "Th"):
        return 12
    if g in ("O", "Oh"):
        return 24
    if g in ("I", "Ih"):
        return 60
    digits = "".join(ch for ch in g if ch.isdigit())
    n = int(digits) if digits else 1
    if g.startswith("D"):
        return 2 * n
    if g.startswith("S"):
        return n // 2
    return n  # Cn, Cnv, Cnh


def thermochemistry(symbols: list[str], coords_bohr: np.ndarray[Any, Any], frequencies_cm: np.ndarray[Any, Any],
                    energy: float, multiplicity: int, temperature: float = 298.15, pressure_atm: float = 1.0,
                    scale: float = 1.0, qrrho_cutoff: float = 100.0, isotopes: list[int | None] | None = None) -> dict[str, Any]:
    """Gaussian's thermochemistry (all in hartree per particle unless the key says otherwise), with the masses
    of the isotopes the atoms are labelled with."""
    m = masses(symbols, isotopes)
    t = temperature
    p = pressure_atm * ATM
    group = point_group(symmetry_labels(symbols, isotopes), coords_bohr)
    sigma = symmetry_number(group)
    total_mass = m.sum() * AMU
    kt = K_B * t
    # translation
    qt = (2 * math.pi * total_mass * kt / H_PLANCK**2) ** 1.5 * kt / p
    s_t = R_GAS * (math.log(qt) + 2.5)
    e_t = 1.5 * R_GAS * t
    cv_t = 1.5 * R_GAS
    # electronic
    s_e = R_GAS * math.log(multiplicity)
    # rotation
    x = coords_bohr - (m @ coords_bohr) / m.sum()
    inertia = np.zeros((3, 3))
    for mi, ri in zip(m, x, strict=True):
        inertia += mi * (np.dot(ri, ri) * np.eye(3) - np.outer(ri, ri))
    moments = np.sort(np.linalg.eigvalsh(inertia)) * AMU * BOHR_M**2  # kg m^2
    n_atoms = len(symbols)
    linear = n_atoms > 1 and moments[0] < 1e-3 * moments[2]
    theta = [H_PLANCK**2 / (8 * math.pi**2 * mom * K_B) for mom in moments if mom > 1e-55]
    if n_atoms == 1:
        s_r = e_r = cv_r = 0.0
        rot_temps: list[float] = []
    elif linear:
        rot_temps = [theta[-1]]
        qr = t / (sigma * theta[-1])
        s_r = R_GAS * (math.log(qr) + 1.0)
        e_r = R_GAS * t
        cv_r = R_GAS
    else:
        rot_temps = theta
        qr = math.sqrt(math.pi) / sigma * t**1.5 / math.sqrt(theta[0] * theta[1] * theta[2])
        s_r = R_GAS * (math.log(qr) + 1.5)
        e_r = 1.5 * R_GAS * t
        cv_r = 1.5 * R_GAS
    # vibration (real modes only; Gaussian skips imaginary ones)
    real = np.array([f * scale for f in frequencies_cm if f > 0.0])
    theta_v = H_PLANCK * C_CM * real / K_B
    zpe = 0.5 * R_GAS * float(theta_v.sum())
    with np.errstate(over="ignore"):
        xv = theta_v / t
        e_v = R_GAS * float((theta_v * (0.5 + 1.0 / np.expm1(xv))).sum())
        s_v_modes = R_GAS * (xv / np.expm1(xv) - np.log(-np.expm1(-xv)))
        cv_v = R_GAS * float((np.exp(xv) * (xv / np.expm1(xv)) ** 2).sum())
    s_v = float(s_v_modes.sum())
    # quasi-RRHO (Grimme): damp low-mode entropies towards free-rotor values
    if real.size:
        mu = H_PLANCK / (8 * math.pi**2 * C_CM * real)  # kg m^2 (moment of inertia of a free rotor with this frequency)
        b_av = 1e-44  # kg m^2, the average moment of inertia Grimme uses
        mu_eff = mu * b_av / (mu + b_av)
        s_rot = R_GAS * (0.5 + np.log(np.sqrt(8 * math.pi**3 * mu_eff * K_B * t / H_PLANCK**2)))
        w = 1.0 / (1.0 + (qrrho_cutoff / real) ** 4)
        s_v_q = float((w * s_v_modes + (1 - w) * s_rot).sum())
    else:
        s_v_q = 0.0
    s_total = s_t + s_e + s_r + s_v
    e_total = e_t + e_r + e_v
    h_corr = e_total + R_GAS * t
    g_corr = h_corr - t * s_total
    per = 1.0 / (N_A * HARTREE_J)  # J/mol -> Eh/particle
    out = {
        "temperature": t, "pressure": pressure_atm, "frequencyScale": scale, "pointGroup": group, "symmetryNumber": sigma,
        "rotationalTemperatures": rot_temps, "linear": bool(linear),
        "zeroPointCorrection": zpe * per, "thermalEnergyCorrection": e_total * per, "thermalEnthalpyCorrection": h_corr * per,
        "thermalGibbsCorrection": g_corr * per,
        "sumZeroPoint": energy + zpe * per, "sumThermalEnergy": energy + e_total * per,
        "sumEnthalpy": energy + h_corr * per, "sumGibbs": energy + g_corr * per,
        # J/(mol K) and kJ/mol breakdowns, as Gaussian's table (which uses cal; the interface converts)
        "entropy": {"total": s_total, "translational": s_t, "rotational": s_r, "vibrational": s_v, "electronic": s_e},
        "heatCapacityCv": {"total": cv_t + cv_r + cv_v, "translational": cv_t, "rotational": cv_r, "vibrational": cv_v},
        "thermalEnergy": {"total": e_total / 1000, "translational": e_t / 1000, "rotational": e_r / 1000, "vibrational": e_v / 1000},
        "gibbsQuasiRRHO": energy + (h_corr - t * (s_t + s_e + s_r + s_v_q)) * per, "entropyQuasiRRHO": s_t + s_e + s_r + s_v_q,
        "imaginaryModes": int(sum(1 for f in frequencies_cm if f < 0.0)),
    }
    return out
