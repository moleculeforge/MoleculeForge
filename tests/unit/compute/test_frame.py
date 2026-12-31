"""The same molecule gives the same numbers however it lies in space (audit loop 59).

The integration grid, a solvent's cavity and the points where charges are fitted have directions of their own. They used to be those of
the coordinates, so turning the molecule changed the energy (by up to 6e-5 Eh for an ion in a solvent), soft vibrations and charges.
"""

from __future__ import annotations

from typing import Any

import numpy as np
import pytest

pytest.importorskip("pyscf")

from mfcompute.qc import analysis, catalog, frame, vib, worker

PEROXIDE = (["O", "O", "H", "H"], [[0.0, 0.7180, -0.0520], [0.0, -0.7180, -0.0520], [0.8000, 0.9010, 0.4160], [-0.8000, -0.9010, 0.4160]])
FORMATE = (["C", "O", "O", "H"], [[0.0, 0.0, 0.32], [0.0, 1.14, -0.21], [0.0, -1.14, -0.21], [0.0, 0.0, 1.46]])
AMMONIA = (["N", "H", "H", "H"], [[0.0, 0.0, 0.1], [0.94, 0.0, -0.28], [-0.47, 0.814064, -0.28], [-0.47, -0.814064, -0.28]])
METHANE = (["C", "H", "H", "H", "H"], [[0.0, 0.0, 0.0], [0.63, 0.63, 0.63], [-0.63, -0.63, 0.63], [-0.63, 0.63, -0.63], [0.63, -0.63, -0.63]])
CYANIDE = (["H", "C", "N"], [[0.0, 0.0, -1.07], [0.0, 0.0, 0.0], [0.0, 0.0, 1.15]])
PLACES = {"no symmetry": PEROXIDE, "planar": FORMATE, "a threefold axis": AMMONIA, "cubic": METHANE, "linear": CYANIDE}
CHARGES = {"H": 1, "C": 6, "N": 7, "O": 8}


class _Channel:
    def put(self, item: Any) -> None:
        """Progress is of no interest here."""


def _turned(places: Any, seed: int) -> np.ndarray:
    """The places turned and moved at random."""
    rng = np.random.default_rng(seed)
    q, _ = np.linalg.qr(rng.normal(size=(3, 3)))
    if np.linalg.det(q) < 0:
        q[:, 0] *= -1
    return np.asarray(places) @ q.T + rng.normal(size=3)


def _job(symbols: list[str], places: np.ndarray, method: str, **settings: Any) -> worker.Job:
    payload = {"method": method, "basis": "6-31G(d)", "grid": "fine", "scf": "verytight", "multiplicity": 1, "charge": 0, **settings}
    return worker.Job({"symbols": symbols, "coordinates": places.tolist(), "settings": payload, "task": {"type": "energy"}},
                      worker.Reporter(_Channel()))


@pytest.mark.parametrize("name", PLACES)
def test_the_axes_are_the_molecules_own(name: str) -> None:
    symbols, places = PLACES[name]
    z = np.array([CHARGES[s] for s in symbols])

    def own(at: np.ndarray) -> np.ndarray:
        axes = frame.axes(z, at)
        assert axes.T @ axes == pytest.approx(np.eye(3), abs=1e-12)
        return (at - z @ at / z.sum()) @ axes

    first = own(np.asarray(places))
    for seed in range(12):
        in_a_file = np.round(_turned(places, seed), 6)
        assert own(in_a_file) == pytest.approx(first, abs=1e-5)


def test_the_axes_follow_the_molecules_symmetry() -> None:
    """Hydrogen peroxide's twofold axis is one of them, ammonia's threefold axis another; an atom alone has none."""
    for (symbols, places), axis in ((PEROXIDE, (0, 0, 1)), (AMMONIA, (0, 0, 1)), (CYANIDE, (0, 0, 1))):
        axes = frame.axes(np.array([CHARGES[s] for s in symbols]), np.asarray(places))
        assert np.abs(np.array(axis) @ axes).max() == pytest.approx(1, abs=1e-9)
    # Here rounding leaves it 3e-17 away from its own middle.
    assert frame.axes(np.array([3]), np.array([[0.1, 0.2, 0.3]])) == pytest.approx(np.eye(3))


@pytest.mark.parametrize(("molecule", "method", "settings"), [
    pytest.param(PEROXIDE, "M062X", {}, id="the integration grid"),
    pytest.param(METHANE, "wB97XD", {}, id="the integration grid, cubic"),
    pytest.param(FORMATE, "HF", {"charge": -1, "solventModel": "pcm", "solvent": "water"}, id="PCM"),
    pytest.param(PEROXIDE, "HF", {"solventModel": "smd", "solvent": "water"}, id="SMD"),
])
def test_turning_a_molecule_changes_nothing(molecule: Any, method: str, settings: dict[str, Any]) -> None:
    symbols, places = molecule
    energies, charges = [], []
    for seed in (None, 1, 2):
        job = _job(symbols, np.asarray(places) if seed is None else _turned(places, seed), method, **settings)
        mf, energy, _ = job.evaluate(job.coords.copy(), gradient=False)
        energies.append(energy.total)
        charges.append([analysis.esp_charges(mf, scheme)["charges"] for scheme in ("mk", "chelpg")])
    assert energies == pytest.approx([energies[0]] * 3, abs=1e-9)
    assert np.array(charges) == pytest.approx(np.array([charges[0]] * 3), abs=1e-6)


def test_a_soft_vibration_has_one_frequency(monkeypatch: pytest.MonkeyPatch) -> None:
    """The torsion of hydrogen peroxide with ωB97X-D ran from 372 to 383 cm⁻¹ with the way the molecule lay."""
    monkeypatch.setitem(catalog.GRIDS, "fine", (40, 194))
    symbols, places = PEROXIDE
    found = []
    for seed in (None, 3):
        job = _job(symbols, np.asarray(places) if seed is None else _turned(places, seed), "wB97XD")
        mf, energies, _ = job.evaluate(job.coords.copy(), gradient=False)
        found.append(vib.harmonic(job._hessian(mf, energies, job.coords), job.coords, job.masses)["frequencies"])
    assert found[1] == pytest.approx(found[0], abs=0.02)


def test_one_job_keeps_its_axes() -> None:
    """The grid must not turn while a structure is optimised, or the energy would jump from step to step."""
    symbols, places = PEROXIDE
    job = _job(symbols, np.asarray(places), "PBEPBE")
    before = job.axes.copy()
    moved = job.coords.copy()
    moved[2] += [0.3, -0.2, 0.4]
    assert not np.allclose(frame.axes(np.array(job.z), moved), before, atol=1e-3)
    grids = job.scf(moved).grids
    away = grids.coords[grids.atm_idx == 0] - moved[0]
    radius = np.linalg.norm(away, axis=1)
    outermost = away[radius > 0.999 * radius.max()] / radius.max()
    # Every Lebedev grid has its poles: the job's axes, not those of the molecule as it is now.
    assert np.abs(outermost @ before).max(0) == pytest.approx([1, 1, 1], abs=1e-9)
