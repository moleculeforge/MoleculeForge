"""The web edition's tests compare it with tests/fixtures/lite-parity.json, the desktop engine's answers. Those must be the answers it
gives today: a slip in how it writes names stayed unseen because the file was older than the slip."""

from __future__ import annotations

import importlib.util
import json
import re
from pathlib import Path
from typing import Any

import pytest

from mfcompute.models import Molecule

ROOT = Path(__file__).resolve().parents[3]


def recorder() -> Any:
    spec = importlib.util.spec_from_file_location("gen_lite_parity", ROOT / "scripts" / "gen_lite_parity.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def differences(then: Any, now: Any, at: str = "") -> list[str]:
    """Where two answers differ by more than another computer's arithmetic does."""
    if isinstance(then, dict) and isinstance(now, dict):
        return [found for key in then.keys() | now.keys() for found in differences(then.get(key), now.get(key), f"{at}.{key}")]
    if isinstance(then, list) and isinstance(now, list) and len(then) == len(now):
        return [found for k, (a, b) in enumerate(zip(then, now, strict=True)) for found in differences(a, b, f"{at}[{k}]")]
    if isinstance(then, float) and isinstance(now, float | int):
        return [] if abs(then - now) < 0.02 else [f"{at}: {then} is now {now}"]
    if isinstance(then, str) and isinstance(now, str):
        then, now = (re.sub(r"\d+\.\d+", "#", text) for text in (then, now))
    return [] if then == now else [f"{at}: {then} is now {now}"]


def angles_only(answers: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """RDKit draws a crowded chelate now this way, now that, and the drawing says which of its ligands are opposite each other: the
    angles of its shape count, not between which atoms they are (cornersAside in tests/unit/lite/parity.test.ts)."""
    for molecule in (m for answer in answers for m in answer.get("molecules", [])):
        molecule["shapes"] = [[atom, sorted(angle[2:] for angle in angles)] for atom, angles in molecule["shapes"]]
    return answers


def test_the_energies_are_what_the_engine_answers() -> None:
    """At the recorded coordinates: which form of a molecule is built can differ from computer to computer."""
    then = json.loads((ROOT / "tests" / "fixtures" / "lite-parity.json").read_text(encoding="utf-8"))["fields"]
    now = [recorder().run_energies(Molecule.model_validate(row["molecule"])) for row in then]
    assert len(then) > 50
    assert not differences([row["energies"] for row in then], now), "run scripts/gen_lite_parity.py if this is meant, and the web edition's tests"


@pytest.mark.parametrize("part", ["validation", "library", "texts"])
def test_the_recording_is_what_the_engine_answers(part: str) -> None:
    then = json.loads((ROOT / "tests" / "fixtures" / "lite-parity.json").read_text(encoding="utf-8"))[part]
    now = json.loads(json.dumps(recorder().record(part)))
    assert not differences(angles_only(then), angles_only(now)), "run scripts/gen_lite_parity.py if this is meant, and the web edition's tests"
