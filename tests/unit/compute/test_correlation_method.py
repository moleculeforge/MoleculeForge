"""The method a correlation energy is of, sent as a code the interface names in the reader's language (audit loop 55).

The Summary labelled the correlation energy's row with the engine's English sentence ("CCSD correlation") in all
twelve languages. The sentence stays in the result for exports and the assistant; correlationMethod names the
method (CCSD(T)'s correlation energy is CCSD's: its triples are a row of their own) and correlationScale a double
hybrid's share of MP2, which the interface writes with the reader's decimal mark.
"""

from __future__ import annotations

from typing import Any

import pytest

pytest.importorskip("pyscf")

from mfcompute.models import QcSettings
from mfcompute.qc import worker

H2 = [[0.0, 0.0, 0.0], [0.0, 0.0, 0.74]]


class _Channel:
    def put(self, item: Any) -> None:
        pass


def _energy(method: str, basis: str = "6-31G") -> dict[str, Any]:
    payload = {"symbols": ["H", "H"], "coordinates": H2,
               "settings": QcSettings(method=method, basis=basis, stable=False, frozenCore=False).model_dump(),
               "task": {"type": "energy", "population": []}}
    return worker.Job(payload, worker.Reporter(_Channel())).run()["energy"]


@pytest.mark.parametrize(("method", "code", "label"), [
    ("MP2", "MP2", "MP2 correlation"),
    ("CISD", "CISD", "CISD correlation"),
    ("CCSD", "CCSD", "CCSD correlation"),
    ("CCSD(T)", "CCSD", "CCSD correlation"),
])
def test_a_correlated_method_names_its_correlation_energy(method: str, code: str, label: str) -> None:
    energy = _energy(method)
    assert energy["correlationMethod"] == code
    assert energy["correlationLabel"] == label  # English, for exports and the assistant
    assert "correlationScale" not in energy
    assert energy["correlation"] < 0


def test_a_double_hybrid_names_its_share_of_mp2() -> None:
    energy = _energy("B2PLYP")
    assert (energy["correlationMethod"], energy["correlationScale"]) == ("MP2", 0.27)
    assert energy["correlation"] < 0


@pytest.mark.parametrize("method", ["HF", "B3LYP"])
def test_an_scf_method_has_no_correlation_energy_to_name(method: str) -> None:
    energy = _energy(method)
    assert "correlationMethod" not in energy and "correlationScale" not in energy
    assert energy["correlation"] == 0.0
