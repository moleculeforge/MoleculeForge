"""The derivatives of Kohn-Sham energies are those of the energy on its grid (audit loop 59).

The points of the integration grid go along with the atoms, and their weights change. Until audit loop 59 the gradients and second
derivatives left that out, as PySCF does. For B3LYP it makes no difference that shows; for the M06 and ωB97 families it made up to
3e-5 Eh/bohr in the forces and moved soft vibrations by up to 12 cm⁻¹, on larger grids too. On the coarse grid used here the terms are
large, so that a derivative without one of them cannot pass.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from typing import Any

import numpy as np
import pytest

pytest.importorskip("pyscf")

from mfcompute.qc import catalog, moving_grid, scf, vib, worker

WATER = (["O", "H", "H"], [[0.0, 0.0, 0.1173], [0.1, 0.7572, -0.4692], [0.0, -0.7572, -0.4692]])
IODIDE = (["H", "I"], [[0.0, 0.0, 0.0], [0.3, 0.2, 1.62]])
CATION = {"charge": 1, "multiplicity": 2}
FIELD = np.array([0.004, -0.003, 0.006])


class _Channel:
    def put(self, item: Any) -> None:
        """Progress is of no interest here."""


@pytest.fixture(autouse=True)
def _coarse_grid(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(catalog.GRIDS, "fine", (30, 110))


def _job(molecule: tuple[list[str], list[list[float]]], method: str, **settings: Any) -> worker.Job:
    symbols, coordinates = molecule
    payload = {"method": method, "basis": "6-31G(d)", "grid": "fine", "scf": "verytight", "multiplicity": 1, "charge": 0, **settings}
    job = worker.Job({"symbols": symbols, "coordinates": coordinates, "settings": payload, "task": {"type": "energy"}},
                     worker.Reporter(_Channel()))
    if molecule is WATER:
        job.axes = np.eye(3)  # askew, so that no error cancels by symmetry; hydrogen iodide has points right on its bond's line
    return job


def _direction(like: np.ndarray) -> np.ndarray:
    d = np.random.default_rng(3).normal(size=like.shape)
    return d / np.linalg.norm(d)


def _slope(value: Any, x: np.ndarray, d: np.ndarray, h: float) -> Any:
    """The derivative of ``value`` along ``d``, right to the fourth power of ``h``."""
    near, far = ((value(x + step * d) - value(x - step * d)) / (2 * step) for step in (h, 2 * h))
    return (4 * near - far) / 3


GRADIENTS = [
    pytest.param(WATER, "SVWN5", CATION, None, id="LDA, open shell"),
    pytest.param(WATER, "PBEPBE", {}, None, id="GGA"),
    pytest.param(WATER, "M062X", {}, None, id="meta-GGA"),
    pytest.param(WATER, "wB97XD", CATION, None, id="range-separated, open shell"),
    pytest.param(WATER, "M06L", {**CATION, "reference": "restricted-open"}, None, id="restricted open shell"),
    pytest.param(WATER, "M062X", {}, FIELD, id="in a field"),
    pytest.param(WATER, "M062X", {"solventModel": "pcm", "solvent": "water"}, None, id="in a solvent"),
    pytest.param(IODIDE, "M062X", {"basis": "LANL2DZ"}, None, id="iodine with a core potential"),
]


@pytest.mark.parametrize(("molecule", "method", "settings", "field"), GRADIENTS)
def test_the_gradient_is_the_slope_of_the_energy(molecule: Any, method: str, settings: dict[str, Any], field: np.ndarray | None) -> None:
    job = _job(molecule, method, **settings)
    x, d = job.coords.copy(), _direction(job.coords)

    def energy(at: np.ndarray) -> float:
        mf, energies, _ = job.evaluate(at, gradient=False, field=field)
        nuclei = 0.0 if field is None else float(mf.mol.atom_charges() @ (at @ field))
        return float(energies.total - nuclei)

    mf, _, gradient = job.evaluate(x, field=field)
    assert gradient is not None
    slope = _slope(energy, x, d, 0.02)
    assert np.vdot(gradient, d) == pytest.approx(slope, abs=5e-7)
    force_on_ion = np.zeros(3) if field is None else -field * mf.mol.charge
    assert gradient.sum(0) == pytest.approx(force_on_ion, abs=1e-9)
    # What the test can tell: without the grid's motion the gradient is off by far more.
    fixed = np.asarray(mf.nuc_grad_method().kernel()) - (0 if field is None else np.outer(mf.mol.atom_charges(), field))
    assert abs(np.vdot(fixed, d) - slope) > 2e-5


HESSIANS = [
    pytest.param(WATER, "SVWN5", CATION, id="LDA, open shell"),
    pytest.param(WATER, "PBEPBE", {}, id="GGA"),
    pytest.param(WATER, "M062X", {}, id="meta-GGA"),
    pytest.param(WATER, "M06L", CATION, id="meta-GGA, open shell"),
    pytest.param(WATER, "wB97XD", {"solventModel": "cpcm", "solvent": "water"}, id="range-separated, in a solvent"),
    pytest.param(IODIDE, "M062X", {"basis": "LANL2DZ"}, id="iodine with a core potential"),
]


@pytest.mark.parametrize(("molecule", "method", "settings"), HESSIANS)
def test_the_hessian_is_the_slope_of_the_gradient(molecule: Any, method: str, settings: dict[str, Any]) -> None:
    job = _job(molecule, method, **settings)
    x, d = job.coords.copy(), _direction(job.coords)
    mf, energies, _ = job.evaluate(x, gradient=False)
    hessian = job._hessian(mf, energies, x)
    along = np.einsum("abxy,ax->by", hessian, d)
    slope = _slope(job.gradient, x, d, 0.01)
    assert along == pytest.approx(slope, abs=3e-6)
    assert hessian == pytest.approx(hessian.transpose(1, 0, 3, 2), abs=1e-7)
    assert hessian.sum(1) == pytest.approx(0, abs=1e-7)
    fixed = np.einsum("abxy,ax->by", np.asarray(mf.Hessian().kernel()), d)
    assert np.abs(fixed - slope).max() > 1e-3


def test_hartree_fock_has_no_grid() -> None:
    job = _job(WATER, "HF")
    mf, energies, gradient = job.evaluate(job.coords.copy())
    assert gradient == pytest.approx(np.asarray(mf.nuc_grad_method().kernel()), abs=1e-12)
    assert job._hessian(mf, energies, job.coords) == pytest.approx(np.asarray(mf.Hessian().kernel()), abs=1e-10)


def test_soft_vibrations_do_not_depend_on_how_they_are_worked_out(monkeypatch: pytest.MonkeyPatch) -> None:
    """The frequencies from the analytic second derivatives and from differences of gradients (Gaussian's Freq=Numer)."""
    job = _job(WATER, "M062X")
    mf, energies, _ = job.evaluate(job.coords.copy(), gradient=False)
    analytic = vib.harmonic(job._hessian(mf, energies, job.coords), job.coords, job.masses)["frequencies"]
    monkeypatch.setattr(job, "_analytic_hessian", lambda: False)
    numerical = vib.harmonic(job._hessian(mf, energies, job.coords), job.coords, job.masses)["frequencies"]
    assert analytic == pytest.approx(numerical, abs=0.1)


def _grid(symbols: list[str], places: np.ndarray) -> Any:
    settings = scf.Settings(method=catalog.method("B3LYP"), basis=catalog.basis("LANL2DZ"), grid="fine", multiplicity=1, charge=0)
    mol = scf.build_mol(symbols, places * scf.BOHR, settings)
    grids = scf.make_scf(mol, settings, np.eye(3)).grids
    grids.build(sort_grids=False)
    return grids


CHOI = (["C", "O", "H", "I"], np.array([[0.0, 0.0, 0.0], [0.0, 0.0, 2.27], [1.7, 0.2, -1.1], [-3.0, 0.8, -2.1]]))


def test_the_weights_are_followed_as_pyscf_makes_them() -> None:
    """The logarithm's derivative, for each atom's points, against the weights PySCF gives them when an atom has moved."""
    symbols, places = CHOI
    grids, h = _grid(symbols, places), 1e-3
    shift = np.random.default_rng(5).normal(size=(4, 3))
    ahead, behind = (_grid(symbols, places + step * h * shift) for step in (1, -1))
    frame = moving_grid.Frame(grids)
    with ThreadPoolExecutor(2) as pool:
        for atom in range(4):
            mine = grids.atm_idx == atom
            weights = moving_grid.Weights(frame, atom, grids.coords[mine], pool)
            w = grids.weights[mine]
            change = (ahead.weights[mine] - behind.weights[mine]) / (2 * h)
            assert np.einsum("ax,axg->g", shift, weights.log) * w == pytest.approx(change, abs=1e-4 * np.abs(change).max())
            # Σ c ∂²w/∂A∂B, along the same move of the atoms
            bent = (ahead.weights[mine] - 2 * w + behind.weights[mine]) / h**2
            c = np.random.default_rng(6).normal(size=len(w))
            curvature = np.einsum("abxy,ax,by->", weights.curvature(c * w), shift, shift)
            assert curvature == pytest.approx(c @ bent, rel=1e-3)


def test_atoms_without_a_share_make_no_difference(monkeypatch: pytest.MonkeyPatch) -> None:
    """A chain of twelve atoms: the cells left out, the chunks and the threads change nothing."""
    rng = np.random.default_rng(7)
    places = np.array([[2.6 * k, 1.1 * (k % 2), 0.3 * (k % 3)] for k in range(12)]) + rng.normal(size=(12, 3)) * 0.1
    symbols = ["C", "H", "O", "H"] * 3
    grids = _grid(symbols, places)
    frame, mine = moving_grid.Frame(grids), np.nonzero(grids.atm_idx == 5)[0]
    mine = mine[np.argsort(grids.coords[mine, 0])]  # neighbours together, as in a calculation
    points, w = grids.coords[mine], grids.weights[mine]
    c = rng.normal(size=len(w)) * w
    monkeypatch.setattr(moving_grid, "CACHE", 2e4)
    with ThreadPoolExecutor(3) as pool:
        some = moving_grid.Weights(frame, 5, points, pool)
        few = min(len(cells.cells) for cells in some.cells)
        log, curvature = some.log, some.curvature(c)
        monkeypatch.setattr(moving_grid, "OUTSIDE", -1.0)
        monkeypatch.setattr(moving_grid, "CACHE", 1e9)
        every = moving_grid.Weights(frame, 5, points, pool)
        assert len(some.cells) > 5 and few < 6
        assert [len(cells.cells) for cells in every.cells] == [12]
        assert log * w == pytest.approx(every.log * w, abs=1e-11)
        assert curvature == pytest.approx(every.curvature(c), abs=1e-10)


def test_far_points_of_an_atom_can_lie_in_another_ones_cell() -> None:
    """Deep in it, where the atom has no share: they count for nothing, and nothing goes to the wrong atom."""
    places = np.array([[2.6 * k, 0.0, 0.1 * (k % 2)] for k in range(8)])
    frame = moving_grid.Frame(_grid(["C", "H", "O", "H"] * 2, places))
    points = places[7] + np.random.default_rng(8).normal(size=(60, 3)) * 0.05
    with ThreadPoolExecutor(1) as pool:
        weights = moving_grid.Weights(frame, 1, points, pool)
        c = np.ones(60) * weights.share
        assert weights.share.max() < 1e-14
        assert np.abs(weights.log * c).max() < 1e-12
        assert np.abs(weights.curvature(c)).max() < 1e-12
        assert moving_grid.Weights(frame, 7, points, pool).share.min() > 0.999


def test_only_beckes_weights_are_followed() -> None:
    from pyscf.dft import gen_grid

    grids = _grid(*CHOI)
    grids.becke_scheme = gen_grid.stratmann
    with pytest.raises(NotImplementedError):
        moving_grid.Frame(grids)
