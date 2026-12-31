"""The workspace's vibrations against Gaussian's, from NIST CCCBDB.

Each case in tests/fixtures/gaussian-frequencies.json is a molecule at the structure CCCBDB lists for the level of
theory, with the harmonic frequencies and IR intensities Gaussian gave there. A whole job of the workspace must
reproduce every one. CCCBDB lists frequencies as whole numbers and structures to four decimals, and does not say
which integration grid was used: about 1 cm-1 in all, and more for functionals that depend on the grid.

The cases stand for the ways the workspace gets second derivatives: coupled-perturbed equations with the motion of
the grid for each kind of functional (qc/moving_grid.py), and differences of the analytic gradient for the
correlated methods. B3LYP, and Raman activities, are in tests/integration/compute/test_quantum.py.

Where PySCF is not installed these tests are skipped, as the quantum workspace reports itself unavailable.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

pytest.importorskip("pyscf")

from mfcompute.qc import worker

FIXTURE = Path(__file__).resolve().parent.parent / "fixtures" / "gaussian-frequencies.json"
CASES: list[dict[str, Any]] = json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]


class _Silent:
    def put(self, _message: Any) -> None:
        pass


@pytest.mark.parametrize("case", CASES, ids=[f"{c['formula']}-{c['method']}/{c['basis']}" for c in CASES])
def test_frequencies_and_intensities_match_gaussians(case: dict[str, Any]) -> None:
    job = worker.Job({"symbols": [a[0] for a in case["atoms"]], "coordinates": [a[1:] for a in case["atoms"]],
                      "settings": {"method": case["method"], "basis": case["basis"], "stable": False},
                      "task": {"type": "energy", "frequencies": True, "population": []}}, worker.Reporter(_Silent()))
    vibrations = job.run()["vibrations"]
    ours = sorted(zip(vibrations["frequencies"], vibrations["ir"], strict=True))
    assert len(ours) == len(case["frequencies"])
    for (frequency, intensity), gaussian, gaussian_intensity in zip(ours, case["frequencies"], case["intensities"], strict=True):
        assert abs(frequency - gaussian) < case["tolerance"], f"{frequency:.1f} vs Gaussian {gaussian} cm-1"
        assert abs(intensity - gaussian_intensity) < case["intensityTolerance"], (
            f"at {gaussian} cm-1: {intensity:.2f} vs Gaussian {gaussian_intensity:.2f} km/mol")
