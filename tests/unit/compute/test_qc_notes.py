"""Warnings of quantum calculations (mfcompute/qc/notes.py): each code is raised somewhere with exactly the
parameters its English template names (the interface's translations may use only those; check-i18n.mjs
checks that side), and a frequency job flags a geometry that is not a stationary point."""

from __future__ import annotations

import ast
import json
import re
import string
from pathlib import Path
from typing import Any

import pytest

from mfcompute.qc import gaussian_basis, notes

QC = Path(notes.__file__).parent


def _placeholders(template: str) -> set[str]:
    return {field for _, field, _, _ in string.Formatter().parse(template) if field}


def _raised() -> dict[str, list[set[str]]]:
    """Every warning raised in mfcompute/qc: notes.add("code", name=...) calls, and ("code", {...}) pairs
    (gaussian_basis.warnings returns those)."""
    found: dict[str, list[set[str]]] = {}
    for path in sorted(QC.glob("*.py")):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "add"
                    and ast.unparse(node.func.value) in ("notes", "self.notes")):
                if any(kw.arg is None for kw in node.keywords):
                    continue  # code, **params passed on from a ("code", {...}) pair, counted where it is made
                code = node.args[0]
                assert isinstance(code, ast.Constant), f"{path.name}:{node.lineno}: a warning code must be a literal"
                found.setdefault(str(code.value), []).append({str(kw.arg) for kw in node.keywords})
            elif (isinstance(node, ast.Tuple) and len(node.elts) == 2 and isinstance(node.elts[0], ast.Constant)
                  and node.elts[0].value in notes.TEXT and isinstance(node.elts[1], ast.Dict)):
                keys = {str(k.value) for k in node.elts[1].keys if isinstance(k, ast.Constant)}
                found.setdefault(str(node.elts[0].value), []).append(keys)
    return found


def test_every_warning_is_raised_with_its_parameters() -> None:
    raised = _raised()
    assert set(raised) == set(notes.TEXT), "codes never raised or not in TEXT"
    for code, calls in raised.items():
        for params in calls:
            assert params == _placeholders(notes.TEXT[code]), (code, params)  # type: ignore[index]


def test_every_warning_is_localised_with_its_parameters() -> None:
    """The interface shows qcWarning.<code> (src/lib/warnings.ts): every locale has text for every code,
    using every parameter the English template has, and no other codes."""
    locales = sorted(p for p in (Path(__file__).resolve().parents[3] / "ui" / "src" / "locales").iterdir()
                     if (p / "common.json").exists())
    assert len(locales) >= 12
    for path in locales:
        table = json.loads((path / "common.json").read_text(encoding="utf-8"))["qcWarning"]
        assert set(table) == set(notes.TEXT), path.name
        for code, english in notes.TEXT.items():
            missing = _placeholders(english) - set(re.findall(r"{(\w+)[,}]", table[code]))
            assert not missing, (path.name, code, missing)


def test_a_warning_comes_as_text_and_as_a_code() -> None:
    n = notes.Notes()
    n.add("optNotConverged", steps=100)
    n.add("spinContamination", s2=0.7731, exact=0.75)
    assert n.as_result() == {
        "warnings": ["the optimisation did not converge in 100 steps; the last geometry is reported",
                     "spin contamination: <S²> = 0.7731, expected 0.75"],
        "warningCodes": [{"code": "optNotConverged", "params": {"steps": 100}},
                         {"code": "spinContamination", "params": {"s2": 0.7731, "exact": 0.75}}],
    }
    with pytest.raises(KeyError):
        n.add("noSuchWarning")  # type: ignore[arg-type]


def test_charge_schemes_are_named_as_printed() -> None:
    from typing import get_args

    from mfcompute.models import QcPopulation

    assert set(notes.SCHEME_NAMES) == set(get_args(QcPopulation))


def test_basis_warnings_name_the_basis_and_elements() -> None:
    assert gaussian_basis.warnings("6-31G(d)", ["Fe", "C", "H"]) == [
        ("basisUnchecked", {"basis": "6-31G(d)", "elements": "Fe"}),
        ("basisCartesianF", {"basis": "6-31G(d)", "elements": "Fe"}),
    ]
    assert gaussian_basis.warnings("def2-SVP", ["Fe", "C"]) == []


class _Channel:
    def __init__(self) -> None:
        self.items: list[Any] = []

    def put(self, item: Any) -> None:
        self.items.append(item)


def _run(coordinates: list[list[float]], task: dict[str, Any]) -> dict[str, Any]:
    pytest.importorskip("pyscf")
    from mfcompute.models import QcSettings
    from mfcompute.qc import worker

    settings = QcSettings(method="HF", basis="STO-3G").model_dump()
    payload = {"symbols": ["O", "H", "H"], "coordinates": coordinates, "settings": settings, "task": task}
    return worker.Job(payload, worker.Reporter(_Channel())).run()


def test_frequencies_away_from_a_stationary_point_are_flagged() -> None:
    """Frequencies and thermochemistry describe a stationary point; at a geometry with forces above
    Gaussian's Max Force (0.00045 hartree/bohr) the result says so, as Gaussian's own check does."""
    stretched = [[0.0, 0.0, 0.12], [0.0, 0.80, -0.48], [0.0, -0.80, -0.48]]
    codes = [w["code"] for w in _run(stretched, {"type": "energy", "frequencies": True, "population": []})["warningCodes"]]
    assert "notStationary" in codes
    optimised = _run(stretched, {"type": "opt", "population": []})
    assert optimised["optimization"]["converged"]
    at_minimum = _run(optimised["coordinates"], {"type": "energy", "frequencies": True, "population": []})
    assert at_minimum["warningCodes"] == [] and at_minimum["warnings"] == []
    assert at_minimum["vibrations"]["imaginary"] == 0
