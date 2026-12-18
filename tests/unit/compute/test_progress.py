"""Progress details: every code the engine sends is known, sent with exactly its template's
parameters, and travels as a code (for the UI's languages) with its English text."""

from __future__ import annotations

import ast
import queue
import re
from pathlib import Path
from typing import get_args

import pytest

from mfcompute import progress
from mfcompute.jobs import JobContext
from mfcompute.progress import TEXT, ProgressCode, relayed, say

PACKAGE = Path(progress.__file__).resolve().parent


def _placeholders(template: str) -> set[str]:
    return set(re.findall(r"\{(\w+)\}", template))


def _literal_codes(node: ast.expr) -> list[str]:
    """The code(s) a call names: a string, or either branch of `"a" if c else "b"`."""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return [node.value]
    if isinstance(node, ast.IfExp):
        return _literal_codes(node.body) + _literal_codes(node.orelse)
    return []


def _call_sites() -> list[tuple[str, int, str, set[str]]]:
    """(file, line, code, parameters) for every literal code: say(code, ...), the quantum worker's
    rep.progress(fraction, code, ...) and _on_step(kind, n, code, ...) (which adds `step`), and the
    DFT workers' _report(out, percent, code, ...) (whose relay adds `method`)."""
    sites = []
    for path in sorted(PACKAGE.rglob("*.py")):
        if path.name == "progress.py":
            continue
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if not isinstance(node, ast.Call):
                continue
            func = node.func
            name = func.attr if isinstance(func, ast.Attribute) else func.id if isinstance(func, ast.Name) else ""
            owner = func.value if isinstance(func, ast.Attribute) else None
            if name == "say" and node.args:
                arg, added = node.args[0], set()
            elif name == "progress" and isinstance(owner, ast.Attribute) and owner.attr == "rep" and len(node.args) > 1:
                arg, added = node.args[1], set()
            elif name == "_on_step" and len(node.args) > 2:
                arg, added = node.args[2], {"step"}
            elif name == "_report" and len(node.args) > 2:
                arg, added = node.args[2], {"method"}
            else:
                continue
            params = {k.arg for k in node.keywords if k.arg is not None} | added
            for code in _literal_codes(arg):
                sites.append((str(path.relative_to(PACKAGE)), node.lineno, code, params))
    return sites


def test_the_code_type_names_every_template() -> None:
    assert set(get_args(ProgressCode)) == set(TEXT)


def test_every_call_site_sends_a_known_code_with_its_parameters() -> None:
    sites = _call_sites()
    assert len(sites) > 40
    for file, line, code, params in sites:
        assert code in TEXT, f"{file}:{line} sends unknown progress code {code!r}"
        assert params == _placeholders(TEXT[code]), f"{file}:{line}: {code} needs {sorted(_placeholders(TEXT[code]))}, gets {sorted(params)}"
    unsent = set(TEXT) - {code for _, _, code, _ in sites}
    assert not unsent, f"progress codes never sent: {sorted(unsent)}"


def test_a_notification_carries_the_code_and_its_english() -> None:
    sent: list[tuple[str, dict[str, object]]] = []
    ctx = JobContext("job-1", lambda method, params: sent.append((method, params)))
    ctx.progress(12.345, "minimize", say("methodStep", method="MMFF94", step=25), {"frame": [[0.0, 0.0, 0.0]]}, force=True)
    ctx.progress(20, "minimize", None, {"log": "a log line"}, force=True)
    assert sent[0] == ("progress", {
        "jobId": "job-1", "percent": 12.35, "stage": "minimize", "message": "MMFF94: step 25",
        "detail": {"code": "methodStep", "params": {"method": "MMFF94", "step": 25}}, "data": {"frame": [[0.0, 0.0, 0.0]]},
    })
    # Log lines and frames say nothing new: the UI keeps the last detail of the stage.
    assert sent[1][1]["message"] == "" and "detail" not in sent[1][1]


def test_codes_from_another_process_are_checked_where_they_arrive() -> None:
    assert relayed("methodScf", {"method": "B3LYP/def2-SVPD (PySCF)"}).text == "B3LYP/def2-SVPD (PySCF): SCF"
    with pytest.raises(KeyError):
        relayed("SCF", {})
    with pytest.raises(KeyError):
        say("Done")  # type: ignore[arg-type]


def test_the_quantum_worker_reports_codes_within_its_span() -> None:
    from mfcompute.qc.worker import Reporter

    channel: queue.Queue[tuple[object, ...]] = queue.Queue()
    rep = Reporter(channel)
    rep.stage(50.0, 100.0)
    rep.progress(0.5, "hessianDisplacement", done=3, total=12)
    assert channel.get_nowait() == ("progress", 75.0, "hessianDisplacement", {"done": 3, "total": 12})
    with pytest.raises(KeyError):
        rep.progress(0.5, "Hessian 3/12")  # type: ignore[arg-type]
    assert channel.empty()
