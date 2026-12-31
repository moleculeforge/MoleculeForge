"""What the integration grid's part of a functional's gradient does for the results (mfcompute.qc.moving_grid; the terms themselves
are tested in test_moving_grid.py).

Audit loops 59 and 60: PySCF's gradient takes the grid for fixed in space. With ωB97X-D at the default grid the forces on CO were
off by 1.4e-4 hartree/bohr and did not add up to zero, and an optimisation to very tight criteria did not end in a hundred
steps.
"""

from __future__ import annotations

from typing import Any

import numpy as np
import pytest

pytest.importorskip("pyscf")

from scipy.spatial.transform import Rotation

from mfcompute.models import QcSettings, QcTask
from mfcompute.qc import moving_grid, scf, vib, worker

CO = (["C", "O"], [[0.0, 0.1, 0.0], [0.0, 0.0, 1.13]])
OH = (["O", "H"], [[0.0, 0.0, 0.0], [0.1, 0.3, 0.9]])
HOCL = (["H", "O", "Cl"], [[0.0, 0.9, 0.3], [0.0, 0.0, 0.0], [0.0, -0.2, 1.68]])


class _Channel:
    def put(self, item: object) -> None:
        pass


def _solution(molecule: tuple[list[str], Any], **settings: Any) -> tuple[Any, scf.Settings]:
    s = scf.Settings.from_payload(QcSettings(**{"basis": "STO-3G", "grid": "fine", **settings}).model_dump())
    return scf.run_scf(scf.make_scf(scf.build_mol(molecule[0], np.array(molecule[1]), s), s)), s


@pytest.mark.parametrize("method", ["LSDA", "PBEPBE", "TPSSTPSS", "B3LYP", "M062X", "wB97XD"])
@pytest.mark.parametrize(("molecule", "settings"), [
    (HOCL, {}), (OH, {"multiplicity": 2}), (OH, {"multiplicity": 2, "reference": "restricted-open"})])
def test_it_is_pyscfs_own(method: str, molecule: tuple[list[str], Any], settings: dict[str, Any]) -> None:
    """PySCF has the same term, with arrays that grow with the square of the number of atoms, and wrong with a core potential."""
    mf, _ = _solution(molecule, method=method, **settings)
    gradient = mf.nuc_grad_method()
    without = gradient.kernel()
    gradient.grid_response = True
    ours = moving_grid.gradient(mf)
    assert np.abs(ours - without).max() > 1e-8  # (there is something to compare)
    assert np.abs(ours - gradient.kernel()).max() < 1e-11


def test_the_forces_are_the_derivative_of_the_energy() -> None:
    mf, s = _solution(CO, method="wB97XD", basis="6-31G(d)", grid="ultrafine")
    forces = scf.total_gradient(mf, s, scf.correlated(mf, s))
    assert np.abs(forces.sum(0)).max() < 1e-10
    energies = [_solution((CO[0], [CO[1][0], [0.0, 0.0, 1.13 + d]]), method="wB97XD", basis="6-31G(d)", grid="ultrafine")[0].e_tot
                for d in (0.001, -0.001)]
    dispersion = [scf.correlated(mf, s).total - mf.e_tot]  # D2 and D3 have gradients of their own
    assert dispersion == [pytest.approx(0, abs=1e-3)]
    assert forces[1, 2] == pytest.approx((energies[0] - energies[1]) / (0.002 / scf.BOHR), abs=8e-6)


def test_a_very_tight_optimisation_ends() -> None:
    settings = QcSettings(method="wB97XD", basis="STO-3G", grid="fine").model_dump()
    task = QcTask(type="opt", optimization={"convergence": "verytight"}, population=[]).model_dump(exclude_none=True)
    payload = {"symbols": CO[0], "coordinates": CO[1], "settings": settings, "task": task}
    result = worker.Job(payload, worker.Reporter(_Channel())).run()
    assert result["optimization"]["converged"] and result["optimization"]["steps"] < 15


H2O2 = (["O", "O", "H", "H"], np.array([[-0.089, 0.7188, -0.0353], [0.089, -0.7188, -0.0353],
                                        [0.762, 0.989, 0.4853], [-0.762, -0.989, 0.4853]]))


def test_frequencies_do_not_depend_on_how_the_molecule_lies() -> None:
    """PySCF's second derivatives take the grid for fixed too: H2O2's torsion came out at 353, 373 or 395 cm⁻¹, by its
    place in the grid."""
    torsion = []
    for turn in (None, 1, 2):
        rotation = np.eye(3) if turn is None else Rotation.random(random_state=turn).as_matrix()
        payload = {"symbols": H2O2[0], "coordinates": (H2O2[1] @ rotation.T).tolist(),
                   "settings": QcSettings(method="wB97XD", basis="STO-3G", grid="fine").model_dump(),
                   "task": QcTask(frequencies=True, population=[]).model_dump(exclude_none=True)}
        job = worker.Job(payload, worker.Reporter(_Channel()))
        mf, energies, _ = job.evaluate(job.coords, gradient=False)
        hessian = job._hessian(mf, energies, job.coords)
        assert np.abs(hessian.sum(1)).max() < 1e-9  # moving the whole molecule changes nothing
        torsion.append(vib.harmonic(hessian, job.coords, job.masses)["frequencies"][0])
    assert max(torsion) - min(torsion) < 1.5
    assert torsion[0] == pytest.approx(201.0, abs=1.5)  # with ten times as many points
