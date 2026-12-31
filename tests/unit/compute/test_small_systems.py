"""Atoms, ions with one electron, and radicals in the quantum workspace, with the worker in this process.

Audit loop 60 ran every option on the smallest systems. The hydrogen atom and H₂⁺ stopped with internal errors in a
frequency calculation (both are needed for bond energies), an atom could not be optimised, the energy of OH took a minute
and a half, and with a restricted open-shell wavefunction the fluorine atom had more than three times its polarisability
and CISD's gradient was off by 4e-3 hartree/bohr.
"""

from __future__ import annotations

from typing import Any

import numpy as np
import pytest

pytest.importorskip("pyscf")

from mfcompute.models import QcSettings, QcTask
from mfcompute.qc import gaussian_io, nmr, scf, worker
from mfcompute.qc.errors import QcError


class _Channel:
    def __init__(self) -> None:
        self.items: list[Any] = []

    def put(self, item: Any) -> None:
        self.items.append(item)


def _settings(**settings: Any) -> dict[str, Any]:
    return QcSettings(**{"method": "HF", "basis": "6-31G(d)", "grid": "fine", **settings}).model_dump()


def _ready(symbols: list[str], length: float = 0.0, task: dict[str, Any] | None = None, channel: _Channel | None = None,
           **settings: Any) -> worker.Job:
    """A job on one atom, or on two along z at this distance (Å), before anything is computed."""
    asked = QcTask(**{"population": [], **(task or {})}).model_dump(exclude_none=True)
    payload = {"symbols": symbols, "coordinates": [[0.0, 0.0, length * i] for i in range(len(symbols))],
               "settings": _settings(**settings), "task": asked}
    return worker.Job(payload, worker.Reporter(channel or _Channel()))


def _job(*args: Any, **kwargs: Any) -> dict[str, Any]:
    return _ready(*args, **kwargs).run()


def _solution(symbols: list[str], length: float = 0.0, **settings: Any) -> tuple[Any, scf.Settings]:
    s = scf.Settings.from_payload(_settings(**settings))
    mol = scf.build_mol(symbols, np.array([[0.0, 0.0, length * i] for i in range(len(symbols))]), s)
    return scf.run_scf(scf.make_scf(mol, s)), s


def _refused(code: str, *args: Any, **kwargs: Any) -> QcError:
    """The refusal of a job, which comes before the calculation: hours of it were lost to one that came at its end."""
    with pytest.raises(QcError) as caught:
        _ready(*args, **kwargs)
    assert caught.value.code == code
    return caught.value


# -- a hole in one of two equal orbitals ----------------------------------------------------------------

@pytest.mark.parametrize(("symbols", "length", "multiplicity", "energy"), [
    (["O"], 0.0, 3, -75.0606215), (["O", "H"], 0.98, 2, -75.7234470)])
def test_an_scf_that_stands_still_has_converged(symbols: list[str], length: float, multiplicity: int, energy: float) -> None:
    """The grid turns the hole so slowly that OH took 518 cycles, and was then called unstable over 1e-6 hartree."""
    result = _job(symbols, length, method="B3LYP", grid="ultrafine", multiplicity=multiplicity)
    assert result["scf"]["cycles"] < 60
    assert result["energy"]["total"] == pytest.approx(energy, abs=1.5e-6)  # with the hole in the grid's lowest direction
    assert not result.get("warningCodes")


def test_it_has_converged_in_a_field_too() -> None:
    """The fields of a Raman spectrum have tighter thresholds, and PySCF looks at them once more after its last cycle:
    for OH the frequencies stopped with "the SCF did not converge"."""
    payload = {"symbols": ["O", "H"], "coordinates": [[0, 0, 0], [0, 0, 0.97]],
               "settings": _settings(method="B3LYP", multiplicity=2), "task": QcTask(frequencies=True, raman=True).model_dump()}
    job = worker.Job(payload, worker.Reporter(_Channel()))
    job.scf(job.coords)
    mf = job.scf(job.coords, field=np.array([0.001, 0.0, 0.0]))
    assert mf.converged and mf.cycles < 60


def test_second_order_steps_get_below_the_threshold_of_a_field(monkeypatch: pytest.MonkeyPatch) -> None:
    """With PySCF's own thresholds they take steps of zero below a gradient of 1e-7, above the one that a field's SCF has to reach."""
    mf, _ = _solution(["O"], multiplicity=3)
    monkeypatch.setattr(scf, "_diis", lambda mf, dm0: False)  # where DIIS does not get to the end
    mf.conv_tol_grad = 1e-9
    scf._converge(mf, mf.make_rdm1(), None)
    assert mf.converged
    assert np.linalg.norm(mf.get_grad(mf.mo_coeff, mf.mo_occ)) < 1e-9


def test_a_radical_in_a_solvent_gets_its_ccsd_energy() -> None:
    """One amplitude, that of turning the hole, creeps long after the energy stands still: "CCSD did not converge"."""
    result = _job(["O", "H"], 0.98, method="CCSD(T)", multiplicity=2, solventModel="pcm")
    assert result["energy"]["correlation"] == pytest.approx(-0.1536702, abs=1e-6)
    assert result["energy"]["triples"] == pytest.approx(-0.0012863, abs=1e-6)


# -- restricted open shells -----------------------------------------------------------------------------

def test_whether_a_restricted_wavefunction_has_open_shells_the_multiplicity_says() -> None:
    """A doublet with the wavefunction "Restricted" ran as a restricted open-shell one but was called RHF, and its
    Gaussian input asked for a plain HF, which Gaussian runs unrestricted: another energy."""
    def named(**settings: Any) -> tuple[str, str]:
        s = scf.Settings.from_payload(_settings(**settings))
        return s.label(), gaussian_io.method_keyword(s)

    for reference in ("restricted", "restricted-open"):
        assert named(multiplicity=2, reference=reference) == ("ROHF/6-31G(d)", "ROHF")
        assert named(method="MP2", multiplicity=2, reference=reference) == ("ROMP2/6-31G(d)", "ROMP2")
        assert named(reference=reference) == ("RHF/6-31G(d)", "HF")
        assert named(method="CCSD(T)", reference=reference) == ("CCSD(T)/6-31G(d)", "CCSD(T)")
    assert named(method="CCSD(T)", multiplicity=2)[0] == "UCCSD(T)/6-31G(d)"
    assert _job(["He"], task={"nmr": True}, reference="restricted-open")["nmr"]["atoms"][0]["isotropic"] == pytest.approx(59.80, abs=0.01)


def test_restricted_open_triples_do_not_depend_on_how_the_orbitals_were_mixed() -> None:
    """ROCCSD(T) is defined with each spin's orbitals canonical; PySCF took them as the SCF left them."""
    mf, s = _solution(["O", "H"], 0.98, method="CCSD(T)", multiplicity=2, reference="restricted-open", frozenCore=False)
    before = scf.correlated(mf, s)
    closed = np.flatnonzero(mf.mo_occ == 2)
    turn, _ = np.linalg.qr(np.random.default_rng(1).normal(size=(len(closed), len(closed))))
    mf.mo_coeff[:, closed] = mf.mo_coeff[:, closed] @ turn
    after = scf.correlated(mf, s)
    assert before.triples < -1e-3
    assert after.correlation == pytest.approx(before.correlation, abs=1e-8)
    assert after.triples == pytest.approx(before.triples, abs=1e-8)


@pytest.mark.parametrize("method", ["MP2", "CISD", "CCSD", "CCSD(T)"])
def test_a_correlated_gradient_needs_an_unrestricted_wavefunction(method: str) -> None:
    for task in ({"type": "opt"}, {"frequencies": True}):
        error = _refused("QC_GRADIENT_RESTRICTED_OPEN", ["O", "H"], 0.98, task, method=method, multiplicity=2, reference="restricted-open")
        assert error.params == {"method": method}
    assert _job(["O", "H"], 0.98, {"type": "energy"}, method=method, multiplicity=2, reference="restricted-open")["energy"]["correlation"] < -0.1


def test_the_polarisability_of_a_restricted_open_shell() -> None:
    """Its singly occupied orbital counted as doubly occupied: 5.63 bohr³ for the fluorine atom."""
    restricted, unrestricted = (_job(["F"], task={"polarizability": True}, multiplicity=2, reference=r)["polarizability"]["isotropic"]
                                for r in ("restricted-open", "unrestricted"))
    assert restricted == pytest.approx(unrestricted, abs=0.01)
    assert unrestricted == pytest.approx(1.651, abs=0.002)


# -- one electron, and one atom ---------------------------------------------------------------------------

def test_the_hydrogen_molecular_ion() -> None:
    """Hartree–Fock is exact for one electron: r = 1.997 bohr, ω = 2323 cm⁻¹ and α = 5.08 and 1.76 bohr³ at 2 bohr."""
    result = _job(["H", "H"], 1.1, {"type": "opt", "frequencies": True, "raman": True}, basis="cc-pVTZ", charge=1, multiplicity=2)
    (a, b), [frequency] = np.array(result["coordinates"]), result["vibrations"]["frequencies"]
    assert np.linalg.norm(a - b) == pytest.approx(1.057, abs=0.003)
    assert frequency == pytest.approx(2323, abs=15)
    assert result["vibrations"]["ir"] == pytest.approx([0.0], abs=1e-6) and result["vibrations"]["raman"][0] > 1
    for reference in ("auto", "restricted-open"):
        tensor = _job(["H", "H"], 2 * scf.BOHR, {"polarizability": True}, basis="aug-cc-pVTZ", charge=1, multiplicity=2,
                      reference=reference)["polarizability"]["tensor"]
        assert (tensor[2][2], tensor[0][0]) == (pytest.approx(5.077, abs=0.02), pytest.approx(1.757, abs=0.02))


@pytest.mark.parametrize("method", ["HF", "B3LYP", "MP2", "CCSD(T)", "B2PLYP"])
def test_a_hydrogen_atom_is_optimised_and_has_its_thermochemistry(method: str) -> None:
    channel = _Channel()
    result = _job(["H"], task={"type": "opt", "frequencies": True, "raman": True}, channel=channel, method=method, multiplicity=2)
    assert result["optimization"]["converged"] and result["optimization"]["energies"] == [result["energy"]["total"]]
    assert [item[1]["maxForce"] for item in channel.items if item[0] == "frame"] == [0.0]
    assert result["vibrations"]["frequencies"] == result["vibrations"]["ir"] == result["vibrations"]["raman"] == []
    thermo = result["thermochemistry"]
    assert thermo["pointGroup"] == result["pointGroup"] == "Kh"
    assert thermo["entropy"]["total"] == pytest.approx(114.606, abs=0.01)  # J/(mol K) at 1 atm; 114.717 at 1 bar
    assert thermo["thermalEnthalpyCorrection"] == pytest.approx(0.0023604, abs=1e-6)  # 5/2 kT
    assert not result.get("warningCodes")


@pytest.mark.parametrize("method", ["MP2", "CISD", "CCSD", "CCSD(T)", "B2PLYP"])
def test_where_nothing_can_be_excited_the_correlation_energy_is_zero(method: str) -> None:
    for symbols, settings in ((["H"], {"multiplicity": 2}), (["H"], {"charge": 1}), (["Li"], {"charge": 1}),
                              (["Ne"], {"basis": "STO-3G"}), (["Li", "Li"], {"charge": 1, "multiplicity": 2})):
        energy = _job(symbols, 3.1, method=method, **settings)["energy"]
        assert (energy["correlation"], energy["triples"]) == (0.0, 0.0)
        assert energy["total"] == pytest.approx(energy["scf"], abs=1e-12)
    assert _job(["H", "H"], 0.74, method=method)["energy"]["correlation"] < -0.005


def test_triples_need_three_electrons_and_three_places() -> None:
    """The nitrogen atom with STO-3G has no empty orbital for a fourth electron of its majority spin."""
    energy = _job(["N"], method="CCSD(T)", basis="STO-3G", multiplicity=4)["energy"]
    assert energy["triples"] == 0.0
    assert _job(["N"], method="CCSD(T)", multiplicity=4)["energy"]["triples"] < -1e-5


def test_a_bare_proton() -> None:
    assert _job(["H"], task={"excitedStates": {"states": 3}}, charge=1)["excitedStates"] == []
    assert _job(["H"], task={"polarizability": True}, charge=1)["polarizability"]["isotropic"] == 0.0
    assert not nmr.shielding(_solution(["H"], charge=1)[0]).any()


# -- what cannot be computed says why -------------------------------------------------------------------

def test_a_basis_set_without_empty_orbitals() -> None:
    assert _refused("QC_BASIS_TOO_SMALL", ["He"], task={"excitedStates": {"states": 3}}, basis="STO-3G").params == {"basis": "STO-3G"}
    _refused("QC_BASIS_TOO_SMALL", ["He"], basis="STO-3G", multiplicity=3)
    assert _job(["He"], task={"polarizability": True}, basis="STO-3G")["polarizability"]["isotropic"] == pytest.approx(0.0, abs=1e-6)


def test_references_that_give_no_excited_states() -> None:
    states = {"excitedStates": {"states": 3}}
    _refused("QC_EXCITED_RESTRICTED_OPEN", ["O", "H"], 0.98, states, multiplicity=2, reference="restricted-open")
    _refused("QC_EXCITED_RESTRICTED_OPEN", ["O", "H"], 0.98, states, multiplicity=2, reference="restricted", method="B3LYP")
    triplets = {"excitedStates": {"states": 3, "triplets": True}}
    _refused("QC_EXCITED_SPIN", ["O", "H"], 0.98, triplets, multiplicity=2)
    _refused("QC_EXCITED_SPIN", ["H", "H"], 0.74, triplets, reference="unrestricted")
    _ready(["H", "H"], 0.74, triplets)
    _ready(["O", "H"], 0.98, states, multiplicity=2)


def test_a_multiplicity_with_more_unpaired_electrons_than_there_are() -> None:
    error = _refused("QC_CHARGE_MULTIPLICITY", ["H", "H"], 0.74, multiplicity=5)
    assert error.params == {"charge": 0, "multiplicity": 5, "electrons": 2}
    _refused("QC_CHARGE_MULTIPLICITY", ["H", "H"], 0.74, multiplicity=2)
    _refused("QC_CHARGE_MULTIPLICITY", ["H"], charge=3)


def test_searches_that_need_three_atoms() -> None:
    """For one bond, the search for a transition state gave the minimum, or stopped with an internal error."""
    for kind in ("ts", "irc"):
        _refused("QC_TOO_FEW_ATOMS", ["H", "H"], 0.8, {"type": kind})
        _refused("QC_TOO_FEW_ATOMS", ["He"], task={"type": kind})
    scan = {"coordinate": {"type": "distance", "atoms": [1, 2]}, "start": 0.7, "stop": 0.9, "steps": 2}
    _refused("QC_SCAN_COORDINATE", ["He"], task={"type": "scan", "scan": scan})
    assert len(_job(["H", "H"], 0.8, {"type": "scan", "scan": scan})["scan"]["points"]) == 3
