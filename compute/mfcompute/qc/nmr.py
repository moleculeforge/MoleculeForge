"""NMR shielding tensors with gauge-including atomic orbitals (GIAO), as Gaussian's NMR keyword.

Closed-shell Hartree–Fock and Kohn–Sham references with LDA, GGA and hybrid (including
range-separated) functionals; coupled-perturbed equations for HF and hybrids, the uncoupled sum over
states for pure functionals (their response kernel vanishes for a purely imaginary perturbation).

Adapted from the PySCF properties extension (pyscf/prop/nmr/rhf.py and rks.py, Copyright 2014-2019 The
PySCF Developers, Apache License 2.0, author Qiming Sun); see LICENSES/adapted/pyscf-properties-4eee5a4. The
theory: K. Wolinski, J. F. Hinton and P. Pulay, J. Am. Chem. Soc. 112, 8251 (1990); J. R. Cheeseman,
G. W. Trucks, T. A. Keith and M. J. Frisch, J. Chem. Phys. 104, 5497 (1996).
"""

from __future__ import annotations

from functools import reduce
from typing import Any

import numpy as np


def _h10_giao_hf(mol: Any, dm0: Any) -> Any:
    from pyscf.scf import _vhf

    vj, vk = _vhf.direct_mapdm(mol._add_suffix("int2e_ig1"), "a4ij", ("lk->s1ij", "jk->s1il"), dm0, 3,
                               mol._atm, mol._bas, mol._env)
    vk = vk - np.swapaxes(vk, -1, -2)
    return -vj, -vk


def _one_electron(mol: Any) -> Any:
    h1 = -0.5 * mol.intor("int1e_giao_irjxp", 3)
    h1 -= mol.intor_asymmetric("int1e_ignuc", 3)
    if mol.has_ecp():
        h1 -= mol.intor_asymmetric("ECPscalar_ignuc", 3)
    h1 -= mol.intor("int1e_igkin", 3)
    return h1


def _vxc_giao(mf: Any, dm0: Any) -> Any:
    """Exchange-correlation part of the first-order GIAO Fock matrix (LDA and GGA)."""
    from pyscf.dft import numint

    mol, ni, grids, xc = mf.mol, mf._numint, mf.grids, mf.xc
    xctype = ni._xc_type(xc)
    if xctype not in ("LDA", "GGA"):
        raise NotImplementedError("GIAO shielding is available for LDA, GGA and hybrid functionals, not meta-GGAs")
    make_rho, _nset, nao = ni._gen_rho_evaluator(mol, dm0, hermi=1)
    shls_slice = (0, mol.nbas)
    ao_loc = mol.ao_loc_nr()
    vmat = np.zeros((3, nao, nao))
    deriv = 0 if xctype == "LDA" else 1
    for ao, mask, weight, coords in ni.block_loop(mol, grids, nao, deriv, max_memory=2000):
        if xctype == "LDA":
            rho = make_rho(0, ao, mask, "LDA")
            vrho = ni.eval_xc(xc, rho, 0, deriv=1)[1][0]
            aow = np.einsum("pi,p->pi", ao, weight * vrho)
            giao = mol.eval_gto("GTOval_ig", coords, comp=3, non0tab=mask)
            for k in range(3):
                vmat[k] += numint._dot_ao_ao(mol, aow, giao[k], mask, shls_slice, ao_loc)
        else:
            rho = make_rho(0, ao, mask, "GGA")
            vrho, vsigma = ni.eval_xc(xc, rho, 0, deriv=1)[1][:2]
            wv = np.empty_like(rho[:4])
            wv[0] = weight * vrho
            wv[1:4] = rho[1:4] * (weight * vsigma * 2)
            aow = np.einsum("npi,np->pi", ao[:4], wv)
            giao = mol.eval_gto("GTOval_ig", coords, comp=3, non0tab=mask)
            for k in range(3):
                vmat[k] += numint._dot_ao_ao(mol, aow, giao[k], mask, shls_slice, ao_loc)
            gip = mol.eval_gto("GTOval_ipig", coords, comp=9, non0tab=mask)  # [d/dr_i of ig_k] -> index 3*i + k
            for k in range(3):
                aow = gip[k] * wv[1][:, None] + gip[3 + k] * wv[2][:, None] + gip[6 + k] * wv[3][:, None]
                vmat[k] += numint._dot_ao_ao(mol, ao[0], aow, mask, shls_slice, ao_loc)
    return vmat - vmat.transpose(0, 2, 1)


def _fock10(mf: Any, dm0: Any) -> Any:
    """Imaginary part of the first-order (magnetic field) Fock matrix in the AO basis, GIAO."""
    mol = mf.mol
    h1 = _one_electron(mol)
    xc = getattr(mf, "xc", None)
    if xc is None:  # Hartree–Fock
        vj, vk = _h10_giao_hf(mol, dm0)
        return h1 + vj - 0.5 * vk
    from pyscf import lib
    from pyscf.scf import _vhf

    ni = mf._numint
    omega, alpha, hyb = ni.rsh_and_hybrid_coeff(xc, mol.spin)
    dm0 = lib.tag_array(dm0, mo_coeff=mf.mo_coeff, mo_occ=mf.mo_occ)
    h1 = h1 - _vxc_giao(mf, dm0)
    if abs(hyb) > 1e-10 or abs(omega) > 1e-10:
        vj, vk = _h10_giao_hf(mol, dm0)
        h1 = h1 + vj - 0.5 * hyb * vk
        if abs(omega) > 1e-10:
            with mol.with_range_coulomb(omega):
                h1 = h1 - 0.5 * (alpha - hyb) * _h10_giao_hf(mol, dm0)[1]
    else:
        vj = _vhf.direct_mapdm(mol._add_suffix("int2e_ig1"), "a4ij", "lk->s1ij", dm0, 3, mol._atm, mol._bas, mol._env)
        h1 = h1 - vj
    return h1


def _coupled(mf: Any) -> bool:
    """Whether the response is coupled (HF and hybrids); pure functionals use the uncoupled equations."""
    xc = getattr(mf, "xc", None)
    if xc is None:
        return True
    omega, _alpha, hyb = mf._numint.rsh_and_hybrid_coeff(xc, mf.mol.spin)
    return bool(abs(hyb) > 1e-10 or abs(omega) > 1e-10)


def shielding(mf: Any, atoms: list[int] | None = None) -> np.ndarray[Any, Any]:
    """Shielding tensors (ppm), shape (len(atoms), 3, 3), for a converged closed-shell RHF/RKS."""
    from pyscf import lib
    from pyscf.data import nist
    from pyscf.scf import cphf

    mol = mf.mol
    if np.asarray(mf.mo_occ).ndim != 1:
        raise NotImplementedError("GIAO shielding is available for closed-shell (restricted) references")
    if getattr(mf, "with_solvent", None) is not None:
        raise NotImplementedError("GIAO shielding with a solvent model is not available; run NMR in the gas phase")
    atoms = list(range(mol.natm)) if atoms is None else atoms
    mo_energy, mo_coeff, mo_occ = mf.mo_energy, mf.mo_coeff, mf.mo_occ
    occ = mo_occ > 0
    vir = mo_occ == 0
    orbo = mo_coeff[:, occ]
    nmo, nocc = mo_coeff.shape[1], int(occ.sum())
    if not nocc:
        return np.zeros((len(atoms), 3, 3))  # a bare proton: nothing shields it
    dm0 = mf.make_rdm1()

    # diamagnetic part
    dia = []
    for atm in atoms:
        with mol.with_rinv_origin(mol.atom_coord(atm)):
            h11 = mol.intor("int1e_giao_a11part", comp=9)
            e11 = np.einsum("xij,ij->x", h11, dm0).reshape(3, 3)
            e11 = e11 - np.eye(3) * e11.trace()
            h11 = mol.intor("int1e_a01gp", comp=9)
            e11 += np.einsum("xij,ij->x", h11, dm0).reshape(3, 3)
        dia.append(e11)

    # first-order orbitals
    h1 = lib.einsum("xpq,pi,qj->xij", _fock10(mf, dm0), mo_coeff.conj(), orbo)
    s1 = lib.einsum("xpq,pi,qj->xij", -mol.intor_asymmetric("int1e_igovlp", 3), mo_coeff.conj(), orbo)
    if _coupled(mf):
        vresp = mf.gen_response(singlet=True, hermi=2)

        def vind(mo1: Any) -> Any:
            half = [reduce(np.dot, (mo_coeff, x * 2, orbo.T.conj())) for x in mo1.reshape(-1, nmo, nocc)]  # any batch size
            dm1 = np.asarray([d1 - d1.conj().T for d1 in half])
            return lib.einsum("xpq,pi,qj->xij", vresp(dm1), mo_coeff.conj(), orbo).ravel()

        mo10, _ = cphf.solve(vind, mo_energy, mo_occ, h1, s1, max_cycle=50, tol=1e-9)
    else:
        e_a, e_i = mo_energy[vir], mo_energy[occ]
        hs = h1 - s1 * e_i
        mo10 = np.empty_like(hs)
        mo10[:, vir, :] = -hs[:, vir, :] / (e_a.reshape(-1, 1) - e_i)
        mo10[:, occ, :] = -s1[:, occ, :] * 0.5

    # paramagnetic part
    dm10 = np.asarray([reduce(np.dot, (mo_coeff, x * 2, orbo.T.conj())) for x in mo10])
    para = []
    for atm in atoms:
        mol.set_rinv_origin(mol.atom_coord(atm))
        h01i = mol.intor_asymmetric("int1e_prinvxp", 3)
        para.append(np.einsum("xji,yij->xy", dm10, h01i) * 2)
    unit = nist.ALPHA**2 * 1e6
    return np.asarray((np.asarray(dia) + np.asarray(para)) * unit, dtype=float)


def summarize(tensor: np.ndarray[Any, Any]) -> dict[str, Any]:
    """Isotropic value, anisotropy and principal values of one shielding tensor, as Gaussian prints them."""
    sym = 0.5 * (tensor + tensor.T)
    eig = np.sort(np.linalg.eigvalsh(sym))
    iso = float(np.trace(tensor) / 3)
    aniso = float(eig[2] - 0.5 * (eig[0] + eig[1]))
    return {"isotropic": iso, "anisotropy": aniso, "eigenvalues": [float(v) for v in eig],
            "tensor": [[float(v) for v in row] for row in tensor]}


# Reference compounds for chemical shifts, δ = σ(reference) − σ(nucleus), both computed at the user's level
# of theory (GaussView offers stored reference values for a few levels only). Geometries: B3LYP/6-31G(d)
# equilibrium structures optimised with this program (Opt=Tight for TMS and CFCl3, VeryTight for the
# hydrides; all frequencies real), symmetrised to Td, C3v and C2v. Å.
REFERENCE_VERSION = "ref1"  # change when a reference geometry changes: cached shieldings are keyed by it
REFERENCES: dict[str, list[tuple[str, tuple[float, float, float]]]] = {
    "TMS": [
        ("Si", (0.000000, 0.000000, 0.000000)),
        ("C", (1.094620, 1.094620, 1.094620)), ("C", (1.094620, -1.094620, -1.094620)),
        ("C", (-1.094620, 1.094620, -1.094620)), ("C", (-1.094620, -1.094620, 1.094620)),
        ("H", (0.491897, 1.742684, 1.742684)), ("H", (1.742684, 0.491897, 1.742684)), ("H", (1.742684, 1.742684, 0.491897)),
        ("H", (0.491897, -1.742684, -1.742684)), ("H", (1.742684, -1.742684, -0.491897)), ("H", (1.742684, -0.491897, -1.742684)),
        ("H", (-1.742684, 0.491897, -1.742684)), ("H", (-1.742684, 1.742684, -0.491897)), ("H", (-0.491897, 1.742684, -1.742684)),
        ("H", (-1.742684, -1.742684, 0.491897)), ("H", (-1.742684, -0.491897, 1.742684)), ("H", (-0.491897, -1.742684, 1.742684)),
    ],
    "CFCl3": [
        ("C", (0.000000, 0.000000, 0.000000)), ("F", (0.000000, 0.000000, 1.337863)),
        ("Cl", (1.698687, 0.000000, -0.561409)), ("Cl", (-0.849344, 1.471106, -0.561409)), ("Cl", (-0.849344, -1.471106, -0.561409)),
    ],
    "NH3": [
        ("N", (0.000000, 0.000000, 0.000000)), ("H", (0.938602, 0.000000, -0.397851)),
        ("H", (-0.469301, 0.812853, -0.397851)), ("H", (-0.469301, -0.812853, -0.397851)),
    ],
    "PH3": [
        ("P", (0.000000, 0.000000, 0.000000)), ("H", (1.196602, 0.000000, -0.772571)),
        ("H", (-0.598301, 1.036288, -0.772571)), ("H", (-0.598301, -1.036288, -0.772571)),
    ],
    "H2O": [
        ("O", (0.000000, 0.000000, 0.000000)), ("H", (0.761555, 0.000000, -0.598734)), ("H", (-0.761555, 0.000000, -0.598734)),
    ],
}

# The nuclei each compound is the reference for. TMS and CFCl3 are the experimental zero points of their
# scales; NH3, PH3 and H2O are not (the experimental scales use nitromethane or liquid ammonia, 85 % H3PO4
# and liquid water), so those shifts are relative to the gas-phase molecule, not on the experimental scale.
REFERENCE_FOR: dict[str, tuple[str, ...]] = {"TMS": ("H", "C", "Si"), "CFCl3": ("F",), "NH3": ("N",), "PH3": ("P",), "H2O": ("O",)}
REFERENCE_LABELS: dict[str, str] = {el: compound for compound, elements in REFERENCE_FOR.items() for el in elements}
