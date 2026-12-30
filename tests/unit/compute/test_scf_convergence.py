"""How the SCF gets to its solution (audit loop 59).

OH, HF⁺ and the oxygen atom have a hole that can turn about the axis at no cost but the integration grid's unevenness. DIIS has their
energy to the last digit after about ten cycles, but the orbital gradient stays just above the threshold: until audit loop 59 it ran
through its 256 cycles, then as many with level shifting, and only then went over to the second-order SCF, a minute for OH.
"""

from __future__ import annotations

from typing import Any

import numpy as np
import pytest

pytest.importorskip("pyscf")

from mfcompute.qc import catalog, scf

NEWTON = "finishing with second-order SCF (Newton)"
SHIFT = "SCF did not converge with DIIS; retrying with level shifting and damping"
WATER = (["O", "H", "H"], [[0.0, 0.0, 0.1173], [0.0, 0.7572, -0.4692], [0.0, -0.7572, -0.4692]])
OH = (["O", "H"], [[0.0, 0.0, 0.0], [0.1, 0.2, 0.96]])


def _mean_field(symbols: list[str], coords: list[list[float]], **settings: Any) -> tuple[Any, list[int]]:
    """A PBE1PBE/6-31G(d) calculation as the workspace sets it up, and a count of its cycles, one more than those of the SCF."""
    s = scf.Settings(method=catalog.method("PBE1PBE"), basis=catalog.basis("6-31G(d)"), stable=False, **settings)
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
