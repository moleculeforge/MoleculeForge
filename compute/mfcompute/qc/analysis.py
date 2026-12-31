"""Wavefunction analysis: populations, multipoles, electrostatic-potential charges, polarisability and
volumetric data (orbitals, density, potential) for the 3D viewer."""

from __future__ import annotations

import math
from collections.abc import Callable
from typing import Any

import numpy as np

from . import frame
from .scf import BOHR, DEBYE_AU

# Exclusion radii (Å) of the two fitting schemes; other elements take van der Waals radii.
# Merz–Kollman: U. C. Singh and P. A. Kollman, J. Comput. Chem. 5, 129 (1984).
MK_RADII = {1: 1.20, 6: 1.50, 7: 1.50, 8: 1.40, 9: 1.35, 15: 1.80, 16: 1.75, 17: 1.70}
# CHELPG: C. M. Breneman and K. B. Wiberg, J. Comput. Chem. 11, 361 (1990).
CHELPG_RADII = {1: 1.45, 6: 1.50, 7: 1.70, 8: 1.70}


def total_density(mf: Any) -> Any:
    dm = mf.make_rdm1()
    return dm[0] + dm[1] if np.asarray(dm).ndim == 3 else dm


def _effective_charges(mol: Any) -> np.ndarray[Any, Any]:
    """Nuclear charges minus ECP core electrons: the charge the valence electrons see."""
    return np.asarray(mol.atom_charges(), dtype=float)


def mulliken(mf: Any) -> list[float]:
    mol = mf.mol
    s = mol.intor_symmetric("int1e_ovlp")
    pop = np.einsum("ij,ji->i", total_density(mf), s)
    return _atomic(mol, pop)


def _atomic(mol: Any, ao_pop: np.ndarray[Any, Any]) -> list[float]:
    charges = _effective_charges(mol)
    out = []
    for a, (_, _, p0, p1) in enumerate(mol.aoslice_by_atom()):
        out.append(float(charges[a] - ao_pop[p0:p1].sum()))
    return out


def lowdin(mf: Any) -> list[float]:
    from pyscf import lo

    mol = mf.mol
    s = mol.intor_symmetric("int1e_ovlp")
    c = lo.orth_ao(mol, "lowdin", s=s)  # S^(-1/2)
    half = c.T @ s  # S^(1/2)
    return _atomic(mol, np.diag(half @ total_density(mf) @ half.T))


def natural(mf: Any) -> list[float]:
    """Natural population analysis charges (Reed, Weinstock and Weinhold), from PySCF's NAO construction."""
    from pyscf import lo

    mol = mf.mol
    s = mol.intor_symmetric("int1e_ovlp")
    c = lo.orth_ao(mf, "nao")
    cinv = c.T @ s
    pop = np.diag(cinv @ total_density(mf) @ cinv.T)
    return _atomic(mol, pop)


def multipoles(mf: Any) -> dict[str, Any]:
    """Dipole (D) and traceless quadrupole (D·Å) about the centre of nuclear charge, as Gaussian reports."""
    mol = mf.mol
    dm = total_density(mf)
    charges = _effective_charges(mol)
    coords = mol.atom_coords()
    origin = charges @ coords / charges.sum()
    with mol.with_common_orig(origin):
        r = mol.intor_symmetric("int1e_r", comp=3)
        rr = mol.intor_symmetric("int1e_rr", comp=9).reshape(3, 3, *dm.shape)
    rel = coords - origin
    dip = -np.einsum("xij,ji->x", r, dm) + charges @ rel
    quad = -np.einsum("xyij,ji->xy", rr, dm) + np.einsum("a,ax,ay->xy", charges, rel, rel)
    debye_angstrom = BOHR / DEBYE_AU  # e·bohr² -> D·Å
    # Gaussian's "Traceless Quadrupole moment": Q - tr(Q)/3, not Buckingham's 3/2 convention.
    traceless = quad - np.trace(quad) / 3 * np.eye(3)
    return {"dipole": (dip / DEBYE_AU).tolist(), "dipoleTotal": float(np.linalg.norm(dip) / DEBYE_AU),
            "quadrupole": (quad * debye_angstrom).tolist(), "quadrupoleTraceless": (traceless * debye_angstrom).tolist()}


def mayer_bond_orders(mf: Any, threshold: float = 0.1) -> list[tuple[int, int, float]]:
    """Mayer bond orders (I. Mayer, Chem. Phys. Lett. 97, 270 (1983)) above ``threshold``."""
    mol = mf.mol
    s = mol.intor_symmetric("int1e_ovlp")
    dm = np.asarray(mf.make_rdm1())
    if dm.ndim == 3:
        ps = [dm[0] @ s, dm[1] @ s]
        factor = 2.0
    else:
        ps = [dm @ s]
        factor = 1.0
    slices = [(p0, p1) for _, _, p0, p1 in mol.aoslice_by_atom()]
    out = []
    for a in range(mol.natm):
        a0, a1 = slices[a]
        for b in range(a + 1, mol.natm):
            b0, b1 = slices[b]
            order = factor * sum(float(np.sum(m[a0:a1, b0:b1] * m[b0:b1, a0:a1].T)) for m in ps)
            if order >= threshold:
                out.append((a, b, order))
    return out


def _esp_at(mol: Any, dm: Any, points_bohr: np.ndarray[Any, Any], block: int = 2000) -> np.ndarray[Any, Any]:
    """Molecular electrostatic potential (au) at points (bohr): nuclei minus electrons."""
    charges = _effective_charges(mol)
    coords = mol.atom_coords()
    out = np.empty(len(points_bohr))
    for i in range(0, len(points_bohr), block):
        pts = points_bohr[i:i + block]
        ints = mol.intor("int1e_grids", grids=pts)
        elec = np.einsum("gij,ji->g", ints, dm)
        dist = np.linalg.norm(pts[:, None, :] - coords[None, :, :], axis=-1)
        out[i:i + block] = (charges / dist).sum(1) - elec
    return out


def _radii(mol: Any, table: dict[int, float]) -> np.ndarray[Any, Any]:
    from pyscf.data import elements as pel
    from pyscf.data import radii

    out = []
    for i in range(mol.natm):
        z = pel.charge(mol.atom_pure_symbol(i))
        out.append(table.get(z, float(radii.VDW[z] * BOHR) if z < len(radii.VDW) else 2.0))
    return np.array(out)


def _mk_points(mol: Any, coords: np.ndarray[Any, Any]) -> np.ndarray[Any, Any]:
    """Merz–Kollman points around the atoms at ``coords`` (Å): shells at 1.4, 1.6, 1.8 and 2.0 times the radii, 1 point per Å²."""
    rad = _radii(mol, MK_RADII)
    pts = []
    for scale in (1.4, 1.6, 1.8, 2.0):
        for a in range(mol.natm):
            r = rad[a] * scale
            n = max(12, int(4 * math.pi * r * r))
            sphere = _fibonacci(n) * r + coords[a]
            dist = np.linalg.norm(sphere[:, None, :] - coords[None, :, :], axis=-1)
            keep = (dist >= scale * rad[None, :] - 1e-6).all(1)
            pts.append(sphere[keep])
    return np.concatenate(pts)


def _chelpg_points(mol: Any, coords: np.ndarray[Any, Any]) -> np.ndarray[Any, Any]:
    """CHELPG points: a cubic grid, 0.3 Å spacing, outside the radii and within 2.8 Å of them."""
    rad = _radii(mol, CHELPG_RADII)
    lo = coords.min(0) - 2.8 - rad.max()
    hi = coords.max(0) + 2.8 + rad.max()
    axes = [np.arange(lo[k], hi[k] + 1e-9, 0.3) for k in range(3)]
    grid = np.stack(np.meshgrid(*axes, indexing="ij"), -1).reshape(-1, 3)
    keep = np.zeros(len(grid), dtype=bool)
    for i in range(0, len(grid), 20000):
        g = grid[i:i + 20000]
        dist = np.linalg.norm(g[:, None, :] - coords[None, :, :], axis=-1)
        keep[i:i + 20000] = (dist >= rad[None, :]).all(1) & (dist <= rad[None, :] + 2.8).any(1)
    return grid[keep]


def _fibonacci(n: int) -> np.ndarray[Any, Any]:
    i = np.arange(n) + 0.5
    phi = np.arccos(1 - 2 * i / n)
    theta = math.pi * (1 + 5**0.5) * i
    return np.stack([np.cos(theta) * np.sin(phi), np.sin(theta) * np.sin(phi), np.cos(phi)], -1)


def esp_charges(mf: Any, scheme: str) -> dict[str, Any]:
    """Charges fitted to the electrostatic potential (least squares, total charge constrained)."""
    mol = mf.mol
    axes = frame.axes(mol.atom_charges(), mol.atom_coords())
    points = _mk_points if scheme == "mk" else _chelpg_points
    pts = points(mol, mol.atom_coords() @ axes * BOHR) @ axes.T / BOHR
    v = _esp_at(mol, total_density(mf), pts)
    coords = mol.atom_coords()
    a = 1.0 / np.linalg.norm(pts[:, None, :] - coords[None, :, :], axis=-1)
    n = mol.natm
    lhs = np.zeros((n + 1, n + 1))
    lhs[:n, :n] = a.T @ a
    lhs[:n, n] = lhs[n, :n] = 1.0
    rhs = np.concatenate([a.T @ v, [float(mol.charge)]])
    q = np.linalg.solve(lhs, rhs)[:n]
    resid = v - a @ q
    return {"charges": q.tolist(), "points": len(pts), "rms": float(np.sqrt((resid**2).mean())),
            "rrms": float(np.sqrt((resid**2).sum() / (v**2).sum()))}


def polarizability_summary(alpha: np.ndarray[Any, Any], how: str) -> dict[str, Any]:
    """A polarisability tensor (bohr³) as results carry it: the tensor, its isotropic part and Gaussian's anisotropy
    ((Δα² terms + 6 × off-diagonal²) / 2)^½, in bohr³ and Å³, and how it was obtained."""
    iso = float(np.trace(alpha) / 3)
    aniso = float(np.sqrt(0.5 * ((alpha[0, 0] - alpha[1, 1]) ** 2 + (alpha[1, 1] - alpha[2, 2]) ** 2
                                 + (alpha[2, 2] - alpha[0, 0]) ** 2
                                 + 6 * (alpha[0, 1] ** 2 + alpha[1, 2] ** 2 + alpha[0, 2] ** 2))))
    a3 = BOHR**3
    return {"tensor": np.asarray(alpha, dtype=float).tolist(), "isotropic": iso, "anisotropy": aniso,
            "isotropicA3": iso * a3, "anisotropyA3": aniso * a3, "method": how}


def polarizability(mf: Any) -> np.ndarray[Any, Any]:
    """Static dipole polarisability (bohr³) from the coupled-perturbed SCF equations."""
    from pyscf import lib
    from pyscf.scf import cphf, ucphf

    mol = mf.mol
    charges = _effective_charges(mol)
    origin = charges @ mol.atom_coords() / charges.sum()
    with mol.with_common_orig(origin):
        ints = mol.intor_symmetric("int1e_r", comp=3)
    mo_energy, mo_coeff, mo_occ = mf.mo_energy, mf.mo_coeff, mf.mo_occ
    if np.asarray(mo_occ).ndim == 1:
        occ, vir = mo_occ > 0, mo_occ == 0
        orbo, orbv = mo_coeff[:, occ], mo_coeff[:, vir]
        nvir, nocc = orbv.shape[1], orbo.shape[1]
        h1 = lib.einsum("xpq,pi,qj->xij", ints, orbv.conj(), orbo)
        vresp = mf.gen_response(hermi=1)

        def vind(x: Any) -> Any:
            x = x.reshape(-1, nvir, nocc)
            dm1 = lib.einsum("xai,pa,qi->xpq", x, orbv, orbo.conj())
            dm1 = (dm1 + dm1.transpose(0, 2, 1).conj()) * 2
            return lib.einsum("xpq,pa,qi->xai", vresp(dm1), orbv.conj(), orbo).ravel()

        mo1 = cphf.solve(vind, mo_energy, mo_occ, h1, None, max_cycle=50, tol=1e-9)[0]
        alpha = -4 * lib.einsum("xai,yai->xy", h1, mo1)
    else:
        h1s = []
        vresp = mf.gen_response(hermi=1)
        occs = [mo_occ[s] > 0 for s in range(2)]
        virs = [mo_occ[s] == 0 for s in range(2)]
        orbo = [mo_coeff[s][:, occs[s]] for s in range(2)]
        orbv = [mo_coeff[s][:, virs[s]] for s in range(2)]
        for s in range(2):
            h1s.append(lib.einsum("xpq,pi,qj->xij", ints, orbv[s].conj(), orbo[s]))
        shapes = [(orbv[s].shape[1], orbo[s].shape[1]) for s in range(2)]
        sizes = [a * b for a, b in shapes]

        def uvind(x: Any) -> Any:
            x = x.reshape(-1, sizes[0] + sizes[1])
            xa = x[:, :sizes[0]].reshape(-1, *shapes[0])
            xb = x[:, sizes[0]:].reshape(-1, *shapes[1])
            dma = lib.einsum("xai,pa,qi->xpq", xa, orbv[0], orbo[0].conj())
            dmb = lib.einsum("xai,pa,qi->xpq", xb, orbv[1], orbo[1].conj())
            dm1 = np.asarray([dma + dma.transpose(0, 2, 1).conj(), dmb + dmb.transpose(0, 2, 1).conj()])
            v1 = vresp(dm1)
            va = lib.einsum("xpq,pa,qi->xai", v1[0], orbv[0].conj(), orbo[0])
            vb = lib.einsum("xpq,pa,qi->xai", v1[1], orbv[1].conj(), orbo[1])
            return np.hstack([va.reshape(len(x), -1), vb.reshape(len(x), -1)]).ravel()

        mo1 = ucphf.solve(uvind, mo_energy, mo_occ, (h1s[0], h1s[1]), None, max_cycle=50, tol=1e-9)[0]
        alpha = -2 * (lib.einsum("xai,yai->xy", h1s[0], mo1[0]) + lib.einsum("xai,yai->xy", h1s[1], mo1[1]))
    return np.asarray(0.5 * (alpha + alpha.T), dtype=float)


#: The lowest isovalues the workspace offers (ISO_RANGE in ui/src/features/quantum/surfaces.ts): the grid holds these whole.
LOWEST_ISO = {"orbital": 0.002, "density": 0.00005}
MARGINS = (4.0, 5.0, 6.5, 8.0, 10.0, 12.5, 16.0)  # Å around the atoms


def grid_box(mol: Any, spacing: float = 0.2, margin: float = 4.0,
             max_points: int = 80) -> tuple[np.ndarray[Any, Any], list[int], float]:
    """A cubic grid around the molecule: origin (bohr), points per axis and spacing (bohr), the spacing
    widened when needed to keep at most ``max_points`` per axis."""
    coords = mol.atom_coords()
    lo = coords.min(0) - margin / BOHR
    hi = coords.max(0) + margin / BOHR
    step = max(spacing / BOHR, float((hi - lo).max()) / (max_points - 1))
    counts = [math.ceil((hi[k] - lo[k]) / step) + 1 for k in range(3)]
    return lo, counts, step


def _faces(mol: Any, margin: float) -> np.ndarray[Any, Any]:
    """Points about 0.5 Å apart on the six sides of the box with this margin."""
    coords = mol.atom_coords()
    lo, hi = coords.min(0) - margin / BOHR, coords.max(0) + margin / BOHR
    axes = [np.linspace(lo[k], hi[k], min(60, math.ceil((hi[k] - lo[k]) * BOHR / 0.5) + 1)) for k in range(3)]
    sides = [np.stack(np.meshgrid(*axes[:k], np.array([end]), *axes[k + 1:], indexing="ij"), -1).reshape(-1, 3)
             for k in range(3) for end in (lo[k], hi[k])]
    return np.concatenate(sides)


def _margin(mol: Any, field: Callable[[np.ndarray[Any, Any]], np.ndarray[Any, Any]], lowest: float) -> float:
    """The margin beyond which the field is smaller than any isovalue on offer: 4 Å for most, more for a diffuse orbital or
    an anion, whose surface would otherwise end flat at the side of the grid."""
    for margin in MARGINS[:-1]:
        if float(np.abs(field(_faces(mol, margin))).max()) < lowest:
            return margin
    return MARGINS[-1]


def _points(origin: np.ndarray[Any, Any], counts: list[int], step: float) -> np.ndarray[Any, Any]:
    axes = [origin[k] + step * np.arange(counts[k]) for k in range(3)]
    return np.stack(np.meshgrid(*axes, indexing="ij"), -1).reshape(-1, 3)


def volume(mol: Any, mo_coeff: Any, mo_occ: Any, kind: str, index: int | None = None, spin: int = 0,
           spacing: float = 0.2, max_points: int = 80) -> dict[str, Any]:
    """One scalar field on a grid: a molecular orbital ("orbital", ``index`` from 0, ``spin`` 0 = alpha),
    the electron density ("density", e/bohr³) or the electrostatic potential ("potential", Eh/e).

    Values are float32 with z varying fastest: value[(i * ny + j) * nz + k] is at
    origin + (i, j, k) × spacing. Lengths in the result are in Å."""
    from pyscf.dft import numint

    mo_coeff = np.asarray(mo_coeff)
    mo_occ = np.asarray(mo_occ)
    unrestricted = mo_coeff.ndim == 3
    if kind == "potential":  # smooth away from the nuclei: a coarser grid is enough
        spacing, max_points = max(spacing, 0.3), min(max_points, 60)
    if unrestricted:
        dm = sum((mo_coeff[s] * mo_occ[s]) @ mo_coeff[s].T for s in range(2))
    else:
        dm = (mo_coeff * mo_occ) @ mo_coeff.T

    def density(at: np.ndarray[Any, Any]) -> np.ndarray[Any, Any]:
        return np.asarray(numint.eval_rho(mol, mol.eval_gto("GTOval", at), dm))

    if kind == "orbital":
        if index is None:
            raise ValueError("an orbital index is needed")
        coeff = mo_coeff[spin][:, index] if unrestricted else mo_coeff[:, index]

        def field(at: np.ndarray[Any, Any]) -> np.ndarray[Any, Any]:
            return np.asarray(mol.eval_gto("GTOval", at) @ coeff)
    elif kind in ("density", "potential"):  # the potential is shown on the density's surface: it needs the same box
        field = density
    else:
        raise ValueError(f"unknown volume {kind!r}")
    margin = _margin(mol, field, LOWEST_ISO["orbital" if kind == "orbital" else "density"])
    origin, counts, step = grid_box(mol, spacing, margin, max_points)
    pts = _points(origin, counts, step)
    values = np.empty(len(pts), dtype=np.float32)
    if kind == "potential":
        values[:] = _esp_at(mol, dm, pts)
    else:
        for i in range(0, len(pts), 20000):
            values[i:i + 20000] = field(pts[i:i + 20000])
    return {"kind": kind, "index": index, "spin": spin, "origin": (origin * BOHR).tolist(), "counts": counts,
            "spacing": step * BOHR, "values": values}
