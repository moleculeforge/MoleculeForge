"""The Quantum set-up's choices and number ranges (QC_CHOICES, QC_LIMITS, QC_SCAN_LIMITS in
ui/src/ipc/qc.ts) against the request models the engine checks (mfcompute/models.py). The interface
offers only these and drops a saved set-up's values outside them, so a value it allows must never be
one the engine refuses with "Invalid params", and an option the engine adds or drops must show up here."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, get_args

import pytest
from pydantic import BaseModel, ValidationError

from mfcompute import models

ROOT = Path(__file__).resolve().parents[3]
QC_TS = (ROOT / "ui" / "src" / "ipc" / "qc.ts").read_text(encoding="utf-8")


def _block(name: str) -> str:
    match = re.search(rf"^export const {name} = \{{\n(.*?)\n\}} as const", QC_TS, re.M | re.S)
    assert match, f"{name} not found in ui/src/ipc/qc.ts (this test needs updating)"
    return match.group(1)


def _choices() -> dict[str, list[str]]:
    out = {}
    for line in _block("QC_CHOICES").splitlines():
        m = re.fullmatch(r"\s*(\w+): \[((?:\"[^\"]+\",? ?)+)\],", line)
        assert m, f"QC_CHOICES: cannot read {line!r}"
        out[m.group(1)] = re.findall(r"\"([^\"]+)\"", m.group(2))
    return out


def _limits(name: str) -> dict[str, tuple[float, float, bool]]:
    out = {}
    for line in _block(name).splitlines():
        m = re.fullmatch(r"\s*(\w+): \{ min: (-?[\d_.]+), max: (-?[\d_.]+)(, integer: true)? \},", line)
        assert m, f"{name}: cannot read {line!r}"
        out[m.group(1)] = (float(m.group(2)), float(m.group(3)), m.group(4) is not None)
    return out


def _literal(model: type[BaseModel], field: str) -> set[str]:
    annotation = model.model_fields[field].annotation
    args = get_args(annotation)
    if args and all(not isinstance(a, str) for a in args):  # list[Literal[...]] or Literal | None
        args = tuple(x for a in args for x in get_args(a))
    return set(args)


# Where each choice list and number member lives in the engine's models.
CHOICE_FIELDS: dict[str, tuple[type[BaseModel], str]] = {
    "reference": (models.QcSettings, "reference"),
    "grid": (models.QcSettings, "grid"),
    "scf": (models.QcSettings, "scf"),
    "dispersion": (models.QcSettings, "dispersion"),
    "solventModel": (models.QcSettings, "solventModel"),
    "type": (models.QcTask, "type"),
    "population": (models.QcTask, "population"),
    "convergence": (models.QcOptimization, "convergence"),
    "direction": (models.QcIrc, "direction"),
    "coordinate": (models.QcCoordinate, "type"),
}
NUMBER_FIELDS: dict[str, tuple[type[BaseModel], str]] = {
    "charge": (models.QcSettings, "charge"),
    "multiplicity": (models.QcSettings, "multiplicity"),
    "maxMemoryMb": (models.QcSettings, "maxMemoryMb"),
    "states": (models.QcExcitedStates, "states"),
    "maxSteps": (models.QcOptimization, "maxSteps"),
    "maxPoints": (models.QcIrc, "maxPoints"),
    "stepSize": (models.QcIrc, "stepSize"),
    "steps": (models.QcScan, "steps"),
    "temperature": (models.QcThermo, "temperature"),
    "pressure": (models.QcThermo, "pressure"),
    "scale": (models.QcThermo, "scale"),
}
SCAN_ATOMS = {"distance": [1, 2], "angle": [1, 2, 3], "dihedral": [1, 2, 3, 4]}


def _build(model: type[BaseModel], field: str, value: Any) -> BaseModel:
    """`model` with `field` set to `value` and every other member at a value the model accepts."""
    if model is models.QcScan:
        base: dict[str, Any] = {"coordinate": {"type": "dihedral", "atoms": [1, 2, 3, 4]}, "start": 0, "stop": 90}
        return model.model_validate({**base, field: value})
    return model.model_validate({field: value})


def test_every_choice_list_matches_the_engine() -> None:
    choices = _choices()
    assert set(choices) == set(CHOICE_FIELDS), "map each QC_CHOICES list to its model field here"
    for name, (model, field) in CHOICE_FIELDS.items():
        assert set(choices[name]) == _literal(model, field), name
        assert len(choices[name]) == len(set(choices[name])), name


def test_every_number_range_is_one_the_engine_accepts() -> None:
    limits = _limits("QC_LIMITS")
    assert set(limits) == set(NUMBER_FIELDS), "map each QC_LIMITS member to its model field here"
    for name, (lo, hi, integer) in limits.items():
        model, field = NUMBER_FIELDS[name]
        assert lo < hi, name
        for value in (lo, hi):
            _build(model, field, int(value) if integer else value)
        inside = lo + (hi - lo) * 0.37
        if integer:
            assert lo.is_integer() and hi.is_integer(), name
            # The engine takes only whole numbers here, so the interface must too.
            with pytest.raises(ValidationError):
                _build(model, field, int(inside) + 0.5)
        else:
            _build(model, field, inside)


@pytest.mark.parametrize("coordinate", sorted(SCAN_ATOMS))
def test_scan_ranges_are_ones_the_engine_accepts(coordinate: str) -> None:
    lo, hi, integer = _limits("QC_SCAN_LIMITS")[coordinate]
    assert not integer and lo < hi
    for start, stop in ((lo, hi), (hi, lo)):
        models.QcScan.model_validate({"coordinate": {"type": coordinate, "atoms": SCAN_ATOMS[coordinate]}, "start": start, "stop": stop})


def test_scan_ranges_cover_every_scannable_coordinate() -> None:
    scannable = _literal(models.QcCoordinate, "type") - {"xyz"}
    assert set(_limits("QC_SCAN_LIMITS")) == scannable == set(SCAN_ATOMS)
