"""Second derivatives that obey translational and rotational invariance (mfcompute.qc.vib.invariant).

Audit loop 60: an integration grid fixed in space breaks both. With ωB97X-D at the default grid the torsion of H2O2 came
out at 353, 373 or 395 cm⁻¹, by how the molecule lay in the grid (test_grid_response.py has the calculations). Here the
molecules are atoms held by forces along the lines between them, whose derivatives are known exactly.
"""

from __future__ import annotations

from typing import Any

import numpy as np
import pytest

from mfcompute.qc import vib

SHAPES = {
    "bent": [[0.0, 0.0, 0.1], [0.0, 1.5, -1.0], [0.0, -1.5, -1.0]],
    "chain": [[-0.2, 1.36, -0.07], [0.2, -1.36, -0.07], [1.5, 1.9, 0.9], [-1.5, -1.9, 0.9]],
    "linear": [[0.0, 0.0, -2.2], [0.0, 0.0, 0.0], [0.0, 0.0, 2.3]],
    "two atoms": [[0.0, 0.0, 0.0], [1.2, 0.5, 1.7]],
    "far apart": [[0.0, 0.0, 0.0], [0.0, 0.0, 2.1], [40.0, 3.0, 0.0], [41.5, 3.0, 1.2], [0.0, 60.0, 0.0]],
}


def _pair_forces(x: np.ndarray[Any, Any]) -> tuple[np.ndarray[Any, Any], np.ndarray[Any, Any]]:
    """Gradient and second derivatives of Σ over pairs of (1 − exp(2 − r))²: not at rest, so that the forces count too."""
    n = len(x)
    gradient, hessian = np.zeros((n, 3)), np.zeros((n, n, 3, 3))
    for a in range(n):
        for b in range(n):
            if a == b:
                continue
            r = np.linalg.norm(x[a] - x[b])
            along, e = (x[a] - x[b]) / r, np.exp(2 - r)
            slope, bend = 2 * (1 - e) * e, 2 * e * (2 * e - 1)
            gradient[a] += slope * along
            block = bend * np.outer(along, along) + slope / r * (np.eye(3) - np.outer(along, along))
            hessian[a, a] += block
            hessian[a, b] -= block
    return gradient, hessian


def _broken(hessian: np.ndarray[Any, Any], gradient: np.ndarray[Any, Any], x: np.ndarray[Any, Any]) -> tuple[float, float]:
    """How far a shift and a turn of the whole molecule are from changing nothing."""
    turns = [np.einsum("abij,bj->ai", hessian, np.cross(e, x)) - np.cross(e, gradient) for e in np.eye(3)]
    return float(np.abs(hessian.sum(1)).max()), float(np.abs(turns).max())


@pytest.mark.parametrize("shape", SHAPES)
def test_true_second_derivatives_stay_as_they_are(shape: str) -> None:
    x = np.array(SHAPES[shape])
    gradient, hessian = _pair_forces(x)
    assert np.abs(gradient).max() > 1e-3  # (the forces have a part in this)
    assert _broken(hessian, gradient, x) == (pytest.approx(0, abs=1e-12), pytest.approx(0, abs=1e-12))
    assert np.abs(vib.invariant(hessian, gradient, x) - hessian).max() < 1e-10


@pytest.mark.parametrize("shape", SHAPES)
def test_inaccurate_ones_get_better_and_never_worse(shape: str) -> None:
    x = np.array(SHAPES[shape])
    gradient, true = _pair_forces(x)
    pairs = np.triu_indices(len(x), 1)
    size = np.linalg.norm(true[pairs], axis=(1, 2))[:, None, None]
    for seed in range(20):
        rng = np.random.default_rng(seed)
        error = 1e-3 * size * rng.normal(size=(len(size), 3, 3))
        rough = true + np.einsum("ab,abij->abij", np.eye(len(x)), 0.1 * rng.normal(size=true.shape))  # the atoms' own blocks
        rough[pairs] += error
        rough[pairs[::-1]] += error.transpose(0, 2, 1)
        ours = vib.invariant(rough, gradient, x)
        assert _broken(ours, gradient, x) == (pytest.approx(0, abs=1e-10), pytest.approx(0, abs=1e-6))
        assert np.abs(ours - ours.transpose(1, 0, 3, 2)).max() < 1e-12
        # As the true ones lie among those that obey the conditions, the nearest of these are never further from them
        assert np.linalg.norm((ours[pairs] - true[pairs]) / size) < np.linalg.norm(error / size) * 1.001
        own = [ours[a, a] - true[a, a] for a in range(len(x))]
        assert np.abs(own).max() < 0.02  # was 0.1 and more


def test_forces_that_would_turn_the_molecule_do_not_contradict_the_rule() -> None:
    """On a grid the forces have a small torque; no second derivatives could fulfil the conditions with them."""
    x = np.array(SHAPES["chain"])
    gradient, hessian = _pair_forces(x)
    turning = gradient + 1e-3 * np.cross([0.3, -0.5, 0.8], x - x.mean(0))
    ours = vib.invariant(hessian, turning, x)
    assert np.abs(ours.sum(1)).max() < 1e-12
    assert np.abs(ours - hessian).max() < 1e-10
