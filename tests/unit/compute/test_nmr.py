"""Audit round 60: NMR shieldings by what physics demands of them, for one method of each kind (Hartree–Fock, LDA, GGA, hybrid,
range-separated hybrid).

Gauge-including orbitals make a shielding independent of where the molecule lies, though each of its parts depends on it: a wrong
sign or factor in any of them would show. And in a large basis set the result must be that of a common gauge origin at the nucleus
itself, which has none of the terms these orbitals bring."""

from __future__ import annotations

from functools import reduce
from typing import Any

import numpy as np
import pytest

pytest.importorskip("pyscf")

from pyscf import gto, lib
from pyscf.data import nist
from pyscf.scf import cphf

from mfcompute.qc import catalog, nmr
from mfcompute.qc.scf import Settings, build_mol, make_scf, run_scf

METHODS = ["HF", "LSDA", "PBEPBE", "B3LYP", "CAM-B3LYP"]
# Protonated hypofluorous acid, a little out of shape: no symmetry, three elements.
ATOMS = ["O", "F", "H", "H"]
PLACES = np.array([[0.0, 0.0, 0.0], [1.44, 0.05, 0.0], [-0.26, 0.93, 0.1], [-0.45, -0.6, 0.75]])


def _settings(method: str, basis: str) -> Settings:
    return Settings(method=catalog.method(method), basis=catalog.basis(basis), grid="fine", charge=1, stable=False)


def _isotropic(method: str, places: np.ndarray[Any, Any]) -> np.ndarray[Any, Any]:
    settings = _settings(method, "6-31G(d)")
    return np.array([np.trace(t) / 3 for t in nmr.shielding(run_scf(make_scf(build_mol(ATOMS, places, settings), settings)))])


@pytest.mark.parametrize("method", METHODS)
def test_a_shielding_does_not_depend_on_where_the_molecule_lies(method: str) -> None:
    here = _isotropic(method, PLACES)
    assert abs(here).min() > 5
    assert _isotropic(method, PLACES + np.array([3.0, -2.0, 5.0])) == pytest.approx(here, abs=5e-3)  # fluorine's is about -460
    a, b = np.radians(35), np.radians(50)
    turn = np.array([[np.cos(a), -np.sin(a), 0], [np.sin(a), np.cos(a), 0], [0, 0, 1]]) @ np.array(
        [[1, 0, 0], [0, np.cos(b), -np.sin(b)], [0, np.sin(b), np.cos(b)]])
    assert _isotropic(method, PLACES @ turn.T) == pytest.approx(here, abs=0.05)


def _common_origin(mf: Any, atom: int) -> float:
    """The isotropic shielding of ``atom`` with the gauge origin on it, for all orbitals alike (ppm)."""
    mol, orbitals, energies, occupations = mf.mol, mf.mo_coeff, mf.mo_energy, mf.mo_occ
    occupied, origin, density = orbitals[:, occupations > 0], mol.atom_coord(atom), mf.make_rdm1()
    shape = (3, orbitals.shape[1], occupied.shape[1])
    with mol.with_common_origin(origin), mol.with_rinv_origin(origin):
        field = lib.einsum("xpq,pi,qj->xij", -0.5 * mol.intor("int1e_cg_irxp", 3), orbitals, occupied)
        diamagnetic = np.einsum("xij,ij->x", mol.intor("int1e_cg_a11part", comp=9), density).reshape(3, 3)
        orbit = mol.intor_asymmetric("int1e_prinvxp", 3)

    def densities(first_order: np.ndarray[Any, Any]) -> np.ndarray[Any, Any]:
        return np.asarray([reduce(np.dot, (orbitals, x * 2, occupied.T)) for x in first_order.reshape(-1, *shape[1:])])

    if nmr._coupled(mf):
        response = mf.gen_response(singlet=True, hermi=2)

        def induced(first_order: np.ndarray[Any, Any]) -> np.ndarray[Any, Any]:
            half = densities(first_order)
            return lib.einsum("xpq,pi,qj->xij", response(half - half.transpose(0, 2, 1)), orbitals, occupied).ravel()

        first = cphf.solve(induced, energies, occupations, field, np.zeros(shape), max_cycle=60, tol=1e-9)[0]
    else:
        first, empty = np.zeros(shape), occupations == 0
        first[:, empty] = -field[:, empty] / (energies[empty][:, None] - energies[occupations > 0])
    paramagnetic = 2 * np.einsum("xji,yij->xy", densities(first), orbit)
    return float((np.trace(paramagnetic) - 2 * np.trace(diamagnetic)) / 3 * nist.ALPHA**2 * 1e6)


@pytest.mark.parametrize("method", METHODS)
def test_it_is_that_of_a_common_gauge_origin_in_a_large_basis(method: str) -> None:
    difference = {}
    for basis in ("aug-cc-pvdz", "aug-cc-pvtz", "aug-cc-pvqz"):
        settings = _settings(method, "cc-pVDZ")
        mf = run_scf(make_scf(gto.M(atom="H 0 0 0; H 0 0 0.7414", basis=basis, verbose=0), settings))
        difference[basis] = float(np.trace(nmr.shielding(mf, [0])[0]) / 3) - _common_origin(mf, 0)
    assert -0.15 < difference["aug-cc-pvdz"] < -0.05 and abs(difference["aug-cc-pvqz"]) < 0.01, difference
