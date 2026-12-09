"""Errors of quantum calculations (mfcompute/qc/errors.py): each code is raised somewhere with exactly the
parameters its English template names, the interface has its text in every locale using them, and the
worker hands the code and parameters on with the message (the engine puts them in the JSON-RPC error)."""

from __future__ import annotations

import ast
import json
import re
import string
from pathlib import Path
from typing import Any

import pytest

from mfcompute.qc import errors

COMPUTE = Path(errors.__file__).resolve().parents[1]
LOCALES = Path(__file__).resolve().parents[3] / "ui" / "src" / "locales"


def _placeholders(template: str) -> set[str]:
    return {field for _, field, _, _ in string.Formatter().parse(template) if field}


def _raised() -> dict[str, list[set[str]]]:
    """Every error raised in mfcompute: QcError("CODE", name=...) and engine.failure(rpc, "CODE", data, name=...)."""
    found: dict[str, list[set[str]]] = {}
    for path in sorted(COMPUTE.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        # engine.failure builds its QcError from the code it is given.
        inside = {id(n) for f in ast.walk(tree) if isinstance(f, ast.FunctionDef) and f.name == "failure" for n in ast.walk(f)}
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call) or id(node) in inside:
                continue
            name = node.func.id if isinstance(node.func, ast.Name) else node.func.attr if isinstance(node.func, ast.Attribute) else ""
            position = {"QcError": 0, "failure": 1}.get(name)
            if position is None or len(node.args) <= position or path.name == "errors.py":
                continue
            code = node.args[position]
            assert isinstance(code, ast.Constant), f"{path.name}:{node.lineno}: an error code must be a literal"
            assert not any(kw.arg is None for kw in node.keywords), f"{path.name}:{node.lineno}: name the parameters"
            found.setdefault(str(code.value), []).append({str(kw.arg) for kw in node.keywords})
    return found


def test_every_error_is_raised_with_its_parameters() -> None:
    raised = _raised()
    assert set(raised) == set(errors.TEXT), "codes never raised, or raised without an English template"
    for code, calls in raised.items():
        for params in calls:
            assert params == _placeholders(errors.TEXT[code]), (code, params)  # type: ignore[index]
    for code, template in errors.TEXT.items():
        assert re.fullmatch(r"QC_[A-Z0-9_]+", code), code
        assert not _placeholders(template) & errors.RESERVED, code


def test_every_error_is_localised_with_its_parameters() -> None:
    """The interface shows error.code.<code> (src/lib/errors.ts): every locale has text for every code,
    using every parameter of the English template."""
    locales = sorted(p for p in LOCALES.iterdir() if (p / "common.json").exists())
    assert len(locales) >= 12
    for path in locales:
        table = json.loads((path / "common.json").read_text(encoding="utf-8"))["error"]["code"]
        for code, english in errors.TEXT.items():
            assert code in table, (path.name, code)
            missing = _placeholders(english) - set(re.findall(r"{(\w+)[,}]", table[code]))
            assert not missing, (path.name, code, missing)


def test_an_error_carries_its_code_and_parameters() -> None:
    err = errors.QcError("QC_BASIS_ELEMENTS", basis="6-31G(d)", elements="I, Xe")
    assert str(err) == "6-31G(d) has no functions for I, Xe; choose a def2 basis set or LANL2DZ for heavier elements"
    assert err.data() == {"code": "QC_BASIS_ELEMENTS", "basis": "6-31G(d)", "elements": "I, Xe"}
    with pytest.raises(KeyError):
        errors.QcError("QC_NO_SUCH_ERROR")  # type: ignore[arg-type]


class _Channel:
    def __init__(self) -> None:
        self.items: list[Any] = []

    def put(self, item: Any) -> None:
        self.items.append(item)


def test_the_worker_hands_on_the_code_with_the_message() -> None:
    pytest.importorskip("pyscf")
    from mfcompute.qc import worker

    channel = _Channel()
    worker._fail(channel, "input", errors.QcError("QC_NOT_CONVERGED", method="CCSD"))
    worker._fail(channel, "internal", errors.QcError("QC_INTERNAL", reason="ZeroDivisionError: x"), "Traceback ...")
    assert channel.items == [
        ("error", "CCSD did not converge", "input", {"code": "QC_NOT_CONVERGED", "method": "CCSD"}),
        ("error", "the calculation failed unexpectedly: ZeroDivisionError: x", "internal",
         {"code": "QC_INTERNAL", "reason": "ZeroDivisionError: x", "traceback": "Traceback ..."}),
    ]
