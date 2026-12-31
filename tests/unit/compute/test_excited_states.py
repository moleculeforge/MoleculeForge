"""Excited states (mfcompute/qc/excited.py) against the eigenvalues of the full A and B matrices: none is left out,
whether it lies low, below the reference, or has a symmetry of its own, and where TD has no real solution the
Tamm–Dancoff form stands in and the result says so."""

from __future__ import annotations

import functools
import warnings
from typing import Any

import numpy as np
import pytest

pytest.importorskip("pyscf")

from pyscf.tdscf import rks as td_rks
from pyscf.tdscf import uks as td_uks

from mfcompute.models import QcSettings, QcTask
from mfcompute.qc import excited, scf, worker

EV = 27.211386245988

# symbols, coordinates (Å), multiplicity
MOLECULES: dict[str, tuple[list[str], list[list[float]], int]] = {
    "C2": (["C", "C"], [[0, 0, 0], [0, 0, 1.24]], 1),
    "HNO": (["N", "O", "H"], [[0, 0, 0], [0, 0, 1.21], [0.99, 0, -0.36]], 1),
    "H2CO": (["C", "O", "H", "H"], [[0, 0, 0], [0, 0, 1.21], [0, 0.94, -0.58], [0, -0.94, -0.58]], 1),
    "CH2": (["C", "H", "H"], [[0, 0, 0], [0, 0.86, 0.69], [0, -0.86, 0.69]], 1),
    "CN": (["C", "N"], [[0, 0, 0], [0, 0, 1.17]], 2),
}


@functools.cache
def reference(name: str, method: str, solvent: str | None = None) -> Any:
    symbols, coordinates, multiplicity = MOLECULES[name]
    extra = {"solvent": solvent, "solventModel": "pcm"} if solvent else {}
    settings = scf.Settings.from_payload(QcSettings(method=method, basis="3-21G", grid="fine", multiplicity=multiplicity, **extra).model_dump())
    mf = scf.make_scf(scf.build_mol(symbols, np.array(coordinates, dtype=float), settings), settings)
    if method != "HF":
        mf.grids.atom_grid = (35, 110)  # coarse: the states are compared with matrices on the same grid
    scf.run_scf(mf, stable=True)
    assert mf.converged
    return mf


def matrices(mf: Any, triplets: bool) -> tuple[np.ndarray, np.ndarray]:
    """A and B, one column at a time from PySCF's product with them."""
    if getattr(mf, "xc", None) is None:
        td = mf.TDHF()
    elif hasattr(mf, "with_solvent"):  # with the solvent's fast response
        td = (td_uks if np.ndim(mf.mo_occ) == 2 else td_rks).TDDFT(mf)
        td.gen_response = mf.TDDFT().gen_response
    else:
        td = (td_uks if np.ndim(mf.mo_occ) == 2 else td_rks).TDDFT(mf)
    td.singlet = not triplets
    product, diagonal = td.gen_vind()
    n = np.size(diagonal) // 2
    out = np.asarray(product(np.hstack([np.eye(n), np.zeros((n, n))])))
    return out[:, :n].T, -out[:, n:].T


def all_states(mf: Any, triplets: bool, tda: bool) -> np.ndarray:
    """Every energy in eV; imaginary ones as nan, which sort last."""
    a, b = matrices(mf, triplets)
    if tda:
        return np.sort(np.linalg.eigvalsh((a + a.T) / 2)) * EV
    square = np.sort(np.linalg.eigvals((a - b) @ (a + b)).real)
    with np.errstate(invalid="ignore"):
        return np.sort(np.sqrt(square)) * EV


def energies(states: list[dict[str, Any]]) -> np.ndarray:
    assert all(s["converged"] for s in states)
    return np.array([s["energyEv"] for s in states])


@pytest.mark.parametrize(("name", "method", "triplets", "tda"), [
    ("C2", "BP86", False, False),   # two states at 0.4 eV, which PySCF drops for a functional without exact exchange
    ("C2", "BP86", True, True),     # two below the reference
    ("CH2", "HF", True, True),      # the lowest triplet below the singlet
    ("CN", "BP86", False, True),    # the fifth has a symmetry that no starting vector had
    ("CN", "BP86", False, False),
    ("CN", "B3LYP", False, False),
    ("H2CO", "B3LYP", False, False),
    ("H2CO", "B3LYP", True, False),
    ("H2CO", "B3LYP", False, True),
    ("HNO", "HF", False, False),
])
def test_no_state_is_left_out(name: str, method: str, triplets: bool, tda: bool) -> None:
    mf = reference(name, method)
    states, stood_in = excited.run(mf, 5, triplets=triplets, tda=tda)
    assert stood_in is tda
    assert energies(states) == pytest.approx(all_states(mf, triplets, tda)[:5], abs=2e-3)


@pytest.mark.parametrize(("name", "method", "triplets"), [
    ("HNO", "B3LYP", True),   # A + B gives way: the triplet at 0.3 eV has an imaginary energy, and 4.9 eV looked the lowest
    ("H2CO", "HF", True),
    ("HNO", "BP86", True),
    ("C2", "B3LYP", False),   # A − B gives way, where PySCF stops with an internal error
])
def test_where_td_has_no_real_solution_tda_stands_in(name: str, method: str, triplets: bool) -> None:
    mf = reference(name, method)
    a, b = matrices(mf, triplets)
    assert min(np.linalg.eigvalsh(m + m.T).min() for m in (a + b, a - b)) < 0
    states, stood_in = excited.run(mf, 5, triplets=triplets)
    assert stood_in
    assert energies(states) == pytest.approx(all_states(mf, triplets, True)[:5], abs=2e-3)


@pytest.mark.parametrize("method", ["BP86", "B3LYP"])
def test_in_a_solvent(method: str) -> None:
    gas, wet = reference("H2CO", method), reference("H2CO", method, "water")
    states, stood_in = excited.run(wet, 4)
    assert not stood_in
    assert energies(states) == pytest.approx(all_states(wet, False, False)[:4], abs=2e-3)
    assert abs(energies(states)[0] - energies(excited.run(gas, 4)[0])[0]) > 0.02


class Channel:
    def put(self, item: Any) -> None:
        pass


def job(name: str, method: str, **what: Any) -> dict[str, Any]:
    symbols, coordinates, multiplicity = MOLECULES[name]
    settings = QcSettings(method=method, basis="3-21G", grid="fine", multiplicity=multiplicity)
    task = QcTask(population=[], excitedStates={"states": 3, **what})
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        return worker.Job({"symbols": symbols, "coordinates": coordinates, "settings": settings.model_dump(),
                           "task": task.model_dump(exclude_none=True)}, worker.Reporter(Channel())).run()


def test_the_result_says_what_was_computed() -> None:
    result = job("HNO", "B3LYP", triplets=True)
    assert result["excitedStatesMethod"] == "TDA-DFT"
    assert [note["code"] for note in result["warningCodes"]] == ["tdUnstable"]
    result = job("CH2", "HF", triplets=True, tda=True)
    assert result["excitedStatesMethod"] == "TDA-HF"
    assert result["warningCodes"] == [{"code": "excitedBelow", "params": {"count": 1}}]
    assert result["excitedStates"][0]["energyEv"] < -0.5 and result["excitedStates"][0]["wavelengthNm"] is None
    result = job("H2CO", "B3LYP")
    assert result["excitedStatesMethod"] == "TD-DFT" and result["warningCodes"] == []


def test_states_that_did_not_converge_are_counted(monkeypatch: pytest.MonkeyPatch) -> None:
    states, _ = excited.run(reference("H2CO", "HF"), 3)
    states[1]["converged"] = False
    monkeypatch.setattr(worker.excited, "run", lambda *_: (states, False))
    assert job("H2CO", "HF")["warningCodes"] == [{"code": "excitedNotConverged", "params": {"count": 1}}]


def test_more_states_than_there_are() -> None:
    """H2 with STO-3G has a single excitation."""
    settings = scf.Settings.from_payload(QcSettings(method="HF", basis="STO-3G").model_dump())
    for distance, below in ((0.74, False), (1.6, True)):  # stretched, its triplet lies under the closed shell
        mf = scf.make_scf(scf.build_mol(["H", "H"], np.array([[0, 0, 0], [0, 0, distance]]), settings), settings)
        scf.run_scf(mf)
        states, _ = excited.run(mf, 10, triplets=True)
        assert len(states) == 1 and (states[0]["energyEv"] < 0) is below
