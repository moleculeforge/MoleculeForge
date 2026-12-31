"""How the SCF gets to its solution (audit loop 59).

OH, HF⁺ and the oxygen atom have a hole that can turn about the axis at no cost but the integration grid's unevenness. DIIS has their
energy to the last digit after about ten cycles, but the orbital gradient stays just above the threshold: until audit loop 59 it ran
through its 256 cycles, then as many with level shifting, and only then went over to the second-order SCF, a minute for OH.

Restricted open-shell PBE is worse off there. Its singly occupied orbital lies below a doubly occupied one, and an SCF that fills them
in the order of their energies never settles. With level shifting it does, but the last diagonalisation, without the shift, went back to
the wrong orbitals, and OH came out 2.3 kcal/mol too high as a converged result.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest

pytest.importorskip("pyscf")

from mfcompute.qc import catalog, scf

NEWTON = "finishing with second-order SCF (Newton)"
SHIFT = "SCF did not converge with DIIS; retrying with level shifting and damping"
WATER = (["O", "H", "H"], [[0.0, 0.0, 0.1173], [0.0, 0.7572, -0.4692], [0.0, -0.7572, -0.4692]])
OH = (["O", "H"], [[0.0, 0.0, 0.0], [0.1, 0.2, 0.96]])


def _mean_field(symbols: list[str], coords: list[list[float]], method: str = "PBE1PBE", **settings: Any) -> tuple[Any, list[int]]:
    """A calculation with 6-31G(d) as the workspace sets it up, and a count of its cycles, one more than those of the SCF."""
    s = scf.Settings(method=catalog.method(method), basis=catalog.basis("6-31G(d)"), stable=False, **settings)
    mf = scf.make_scf(scf.build_mol(symbols, np.array(coords), s), s)
    cycles, energy_tot = [0], mf.energy_tot

    def counted(*args: Any, **kwargs: Any) -> Any:
        cycles[0] += 1
        return energy_tot(*args, **kwargs)

    mf.energy_tot = counted
    return mf, cycles


@pytest.mark.parametrize(("molecule", "multiplicity", "energy"), [
    ((["O"], [[0.0, 0.0, 0.0]]), 3, -74.984987),
    (OH, 2, -75.642935),
], ids=["O", "OH"])
def test_a_hole_that_turns_freely_does_not_hold_up_the_scf(molecule: Any, multiplicity: int, energy: float) -> None:
    for _ in range(3):  # rounding decides which way an atom's hole lies
        mf, cycles = _mean_field(*molecule, multiplicity=multiplicity)
        log: list[str] = []
        scf.run_scf(mf, log=log.append)
        assert mf.converged and SHIFT not in log and cycles[0] < 60
        # The solution that hundreds of cycles led to: which way the hole lies makes up to 2e-6 hartree on this grid.
        assert mf.e_tot == pytest.approx(energy, abs=3e-6)
        assert np.linalg.norm(mf.get_grad(mf.mo_coeff, mf.mo_occ)) < scf.UNEVEN * mf.conv_tol_grad


def test_a_gradient_that_stalls_too_high_is_finished_to_second_order(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(scf, "UNEVEN", 0.5)
    mf, cycles = _mean_field(*OH, multiplicity=2)
    log: list[str] = []
    scf.run_scf(mf, log=log.append)
    assert log == [NEWTON] and cycles[0] < 60
    assert mf.converged and mf.e_tot == pytest.approx(-75.642935, abs=3e-6)
    assert np.linalg.norm(mf.get_grad(mf.mo_coeff, mf.mo_occ)) < 2 * mf.conv_tol_grad


def test_an_scf_that_converges_is_left_to_diis() -> None:
    plain, expected = _mean_field(*WATER)
    plain.kernel()
    mf, cycles = _mean_field(*WATER)
    log: list[str] = []
    scf.run_scf(mf, log=log.append)
    assert log == [] and cycles == expected and mf.e_tot == pytest.approx(plain.e_tot, abs=1e-11)
    assert mf.check_convergence is None


def test_an_scf_without_convergence_is_shifted_and_then_finished_to_second_order() -> None:
    whole, _ = _mean_field(*WATER)
    whole.kernel()
    mf, _ = _mean_field(*WATER)
    mf.max_cycle = 5  # stands for a molecule that DIIS does not get to the end with
    log: list[str] = []
    scf.run_scf(mf, log=log.append)
    assert log == [SHIFT, NEWTON]
    assert (mf.level_shift, mf.damp, mf.check_convergence) == (0.0, 0.0, None)
    assert mf.converged and mf.e_tot == pytest.approx(whole.e_tot, abs=1e-9)


@pytest.mark.parametrize("threshold", ["tight", "verytight"])
def test_orbitals_that_take_turns_do_not_pass_for_a_solution(threshold: str) -> None:
    mf, cycles = _mean_field(*OH, method="PBEPBE", multiplicity=2, reference="restricted-open", scf=threshold)
    log: list[str] = []
    scf.run_scf(mf, log=log.append)
    assert log == [SHIFT, NEWTON] and cycles[0] < 150
    assert mf.converged and mf.e_tot == pytest.approx(-75.635585, abs=3e-6)
    assert np.linalg.norm(mf.get_grad(mf.mo_coeff, mf.mo_occ)) < scf.UNEVEN * mf.conv_tol_grad
    singly, doubly = mf.mo_energy[mf.mo_occ == 1], mf.mo_energy[mf.mo_occ == 2]
    assert singly.min() < doubly.max()  # what keeps the plain SCF from settling


def test_the_second_order_scf_does_not_go_to_and_fro() -> None:
    """The hole starts where it costs nothing to turn it. With steps of PySCF's size it went past the next minimum, 3e-6 hartree up, back,
    and past it again, for ever: the job failed, or it reported whichever orientation the last cycle had."""
    settings: dict[str, Any] = {"method": "LSDA", "multiplicity": 2, "reference": "restricted-open", "scf": "verytight"}
    along_z = (["O", "H"], [[0.0, 0.0, 0.0], [0.0, 0.0, 0.9857]])
    start, _ = _mean_field(*along_z, **settings)
    scf.run_scf(start)
    points = start.mo_coeff[start.mol.search_ao_label("O 2p[xy]")]
    turning = [int(np.flatnonzero(start.mo_occ == 1)[0]), int(np.argmax(np.linalg.norm(points, axis=0) * (start.mo_occ == 2)))]
    a, b = np.linalg.solve(points[:, turning], [np.cos(0.353), np.sin(0.353)])
    start.mo_coeff[:, turning] = start.mo_coeff[:, turning] @ np.array([[a, -b], [b, a]]) / np.hypot(a, b)
    mf, cycles = _mean_field(*along_z, grid="ultrafine", **settings)
    mf.max_cycle = 40
    scf._second_order(mf, start.make_rdm1())
    assert mf.converged and cycles[0] < 30 and mf.e_tot == pytest.approx(-75.327103, abs=3e-6)
    assert np.linalg.norm(mf.get_grad(mf.mo_coeff, mf.mo_occ)) < scf.UNEVEN * mf.conv_tol_grad


def _course(watch: Any, course: list[tuple[float, float]], last: tuple[float, float] | None = None, solver: Any = None) -> tuple[int, bool | None]:
    """How many cycles the watch lets pass of a course (energies above the solution's, orbital gradients) at the threshold "tight", and
    what it says to the last diagonalisation. ``solver``: whose step size the watch may change."""
    before = 1.0
    for cycle, (energy, gradient) in enumerate(course):
        if watch({"e_tot": energy, "last_hf_e": before, "norm_gorb": gradient, "conv_tol": 1e-10, "conv_tol_grad": 1e-6, "scf_conv": False,
                  "mf": solver or SimpleNamespace(max_stepsize=1.0)}):
            if last is None:
                return cycle + 1, None
            return cycle + 1, watch({"e_tot": last[0], "last_hf_e": energy, "norm_gorb": last[1], "conv_tol": 1e-9, "conv_tol_grad": 3e-6,
                                     "scf_conv": True})
        before = energy
    return len(course), None


def test_where_the_watch_ends_an_scf() -> None:
    falling = [(10.0**(-2 * k - 1), 10.0**-k) for k in range(1, 6)]  # to an energy of 1e-11 and a gradient of 1e-5
    # Converged: in the first cycle in which both are below their thresholds, whatever came before.
    assert _course(scf._Watch(), [*falling, (0.0, 5e-7)], last=(0.0, 1e-7)) == (6, True)
    # Creeping: over seven cycles the gradient falls by less than a fifth. Near the threshold that is a solution, ...
    watch = scf._Watch()
    assert _course(watch, [*falling, *[(0.0, 4e-6)] * 20], last=(0.0, 4e-6)) == (12, True) and not watch.stalled
    # ... further away from it the second-order SCF has to finish it.
    watch = scf._Watch()
    assert _course(watch, [*falling, *[(0.0, 2e-5)] * 20], last=(0.0, 2e-5)) == (11, True) and watch.stalled
    # Where the last diagonalisation goes to other orbitals there is no solution at all.
    assert _course(scf._Watch(), [*falling, *[(0.0, 4e-6)] * 20], last=(3.6e-3, 0.11)) == (12, False)
    assert _course(scf._Watch(), [*falling, (0.0, 5e-7)], last=(3.6e-3, 0.11)) == (6, False)
    watch = scf._Watch()
    assert _course(watch, [*falling, *[(0.0, 4e-6)] * 20], last=(1e-9, 1e-3)) == (12, True) and watch.stalled
    # Wandering: no new least gradient for a long time.
    wandering = [(1e-3 * (k % 2), 0.05 + 0.05 * (k % 2)) for k in range(200)]
    assert _course(scf._Watch(), [*falling[:1], *wandering], last=(3.6e-3, 0.11)) == (scf.WANDERING + 2, False)
    slowly = [(0.99**(2 * k), 0.99**k) for k in range(200)]
    assert _course(scf._Watch(), slowly) == (200, None)
    # The second-order SCF is the last resort: it stops short near the threshold only, and may wander.
    assert _course(scf._Watch(last=True), [*falling, *[(0.0, 4e-6)] * 20]) == (12, None)
    assert _course(scf._Watch(last=True), [*falling, *[(0.0, 2e-5)] * 20]) == (25, None)
    assert _course(scf._Watch(last=True), wandering) == (200, None)


def test_a_step_that_raises_the_energy_makes_the_next_ones_shorter() -> None:
    for last, energies, left in [
        (True, [1e-2, 1e-4, 1e-6, 1e-7], 1.0),
        (True, [1e-2, 1e-4, 1e-6, 1e-4, 1e-6, 1e-4], scf.SHORTER**2),
        (True, [1e-2, 0.0, 9e-9, 0.0, 9e-9], 1.0),  # rises of less than a hundred thresholds are rounding
        (False, [1e-2, 1e-4, 1e-6, 1e-4, 1e-6, 1e-4], 1.0),  # DIIS has no such steps
    ]:
        solver = SimpleNamespace(max_stepsize=1.0)
        _course(scf._Watch(last=last), [(energy, 10.0**-k) for k, energy in enumerate(energies)], solver=solver)
        assert solver.max_stepsize == left
