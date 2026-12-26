"""The SCF stability analysis (audit loop 54), with the quantum worker in this process.

H₂ stretched to 2.5 Å, UHF/6-31G singlet: the default guess converges to a solution with α and β alike (⟨S²⟩ = 0)
that is unstable towards spin polarisation; the stable, broken-symmetry UHF solution lies 0.1405 hartree lower
(⟨S²⟩ ≈ 1). The workspace tests the SCF by default (Gaussian's Stable=(Opt,Int)): before audit loop 54 it did so
only for a single point, after the fact, so an optimisation ran on the unstable solution with the setting on.
Now the starting structure is tested before every job, the job starts from the stable solution, and the result
says so (``scfUnstable``).
"""

from __future__ import annotations

from typing import Any

import pytest

pytest.importorskip("pyscf")

from mfcompute.models import QcSettings
from mfcompute.qc import scf, worker

H2 = [[0.0, 0.0, 0.0], [0.0, 0.0, 2.5]]
RESTRICTED_LIKE, BROKEN_SYMMETRY = -0.856896, -0.997408  # UHF/6-31G at 2.5 Å


class _Channel:
    def __init__(self) -> None:
        self.items: list[Any] = []

    def put(self, item: Any) -> None:
        self.items.append(item)


def _job(task: dict[str, Any], *, stable: bool, channel: _Channel | None = None, symbols: list[str] | None = None,
         coords: list[list[float]] | None = None, **settings: Any) -> dict[str, Any]:
    options = {"method": "HF", "basis": "6-31G", "reference": "unrestricted", **settings}
    payload = {"symbols": symbols or ["H", "H"], "coordinates": coords or H2,
               "settings": QcSettings(stable=stable, **options).model_dump(), "task": {"population": [], **task}}
    return worker.Job(payload, worker.Reporter(channel or _Channel())).run()


def _notes(result: dict[str, Any], code: str) -> list[dict[str, Any]]:
    return [w for w in result.get("warningCodes", []) if w["code"] == code]


def test_a_single_point_follows_the_instability_and_says_so() -> None:
    plain = _job({"type": "energy"}, stable=False)
    stable = _job({"type": "energy"}, stable=True)
    assert plain["energy"]["total"] == pytest.approx(RESTRICTED_LIKE, abs=2e-6)
    assert stable["energy"]["total"] == pytest.approx(BROKEN_SYMMETRY, abs=2e-6)
    assert stable["scf"]["s2"] > 0.9 and abs(plain["scf"]["s2"]) < 1e-6
    [note] = _notes(stable, "scfUnstable")
    assert note["params"]["lowered"] == pytest.approx(RESTRICTED_LIKE - BROKEN_SYMMETRY, abs=4e-6)
    assert not _notes(plain, "scfUnstable")


def test_an_optimisation_runs_on_the_stable_solution() -> None:
    """The setting did nothing in an optimisation: every step ran on the solution with ⟨S²⟩ = 0."""
    frames: dict[bool, list[float]] = {}
    for stable in (False, True):
        channel = _Channel()
        result = _job({"type": "opt", "optimization": {"maxSteps": 3}}, stable=stable, channel=channel)
        frames[stable] = [data["energy"] for kind, *rest in channel.items if kind == "frame" for data in rest]
        assert bool(_notes(result, "scfUnstable")) is stable
    assert frames[False][0] == pytest.approx(RESTRICTED_LIKE, abs=2e-6)
    assert frames[True][0] == pytest.approx(BROKEN_SYMMETRY, abs=2e-6)
    assert all(e < -0.99 for e in frames[True])  # every step on the broken-symmetry solution


def test_a_stable_solution_is_left_alone() -> None:
    water = [[0.0, 0.0, 0.1173], [0.0, 0.7572, -0.4692], [0.0, -0.7572, -0.4692]]
    plain = _job({"type": "energy"}, stable=False, symbols=["O", "H", "H"], coords=water, basis="STO-3G", reference="auto")
    stable = _job({"type": "energy"}, stable=True, symbols=["O", "H", "H"], coords=water, basis="STO-3G", reference="auto")
    assert stable["energy"]["total"] == pytest.approx(plain["energy"]["total"], abs=1e-9)
    assert not _notes(stable, "scfUnstable")


def test_the_scf_reports_how_far_it_fell() -> None:
    from pyscf import gto
    from pyscf import scf as pyscf_scf

    mol = gto.M(atom=[("H", (0.0, 0.0, 0.0)), ("H", (0.0, 0.0, 2.5))], basis="6-31g", unit="Angstrom", verbose=0)
    fell: list[float] = []
    mf = scf.run_scf(pyscf_scf.UHF(mol), stable=True, on_unstable=fell.append)
    assert fell == [pytest.approx(RESTRICTED_LIKE - BROKEN_SYMMETRY, abs=4e-6)] and mf.e_tot == pytest.approx(BROKEN_SYMMETRY, abs=2e-6)
    fell.clear()
    scf.run_scf(pyscf_scf.UHF(mol), stable=False, on_unstable=fell.append)
    assert fell == []


def test_the_workspace_tests_restricted_open_shells_too() -> None:
    """Gaussian has no stability analysis for ROHF (so an exported input has no stability step); PySCF has one, and
    the workspace uses it: the default ROHF guess of O₂ in 6-31G is internally unstable."""
    o2 = [[0.0, 0.0, 0.0], [0.0, 0.0, 1.21]]
    options = {"symbols": ["O", "O"], "coords": o2, "reference": "restricted-open", "multiplicity": 3}
    plain = _job({"type": "energy"}, stable=False, **options)
    stable = _job({"type": "energy"}, stable=True, **options)
    assert stable["energy"]["total"] < plain["energy"]["total"] - 1e-6
    [note] = _notes(stable, "scfUnstable")
    assert note["params"]["lowered"] == pytest.approx(plain["energy"]["total"] - stable["energy"]["total"], abs=2e-6)
