"""The reaction path (IRC) of ammonia's inversion at HF/STO-3G, run by the quantum worker in this process (audit loop 52).

Three faults are covered. A path in one direction always failed ("could not be followed"): geomeTRIC writes it to
job_forward_irc.xyz or job_backward_irc.xyz and only job_irc.xyz was read. The step was 0.1·√μ amu^½·bohr (μ the
reduced mass of the imaginary mode) where Gaussian's is 0.1 amu^½·bohr. The reaction coordinate counted the drift and
turn of geomeTRIC's frames as progress along the path (80% too long for ammonia), and the frames wandered as the path
played. With isotope labels, the masses reach the path (Gaussian's Iso=).
"""

from __future__ import annotations

import itertools
import math
from typing import Any

import numpy as np
import pytest

pytest.importorskip("pyscf")

from mfcompute.models import QcSettings
from mfcompute.qc import optimize, vib, worker

SYMBOLS = ["N", "H", "H", "H"]
# Planar ammonia, the transition state of its inversion, at HF/STO-3G (N–H 1.0055 Å).
PLANAR = [[0.0, 0.0, 0.0]] + [[1.0055 * math.cos(2 * math.pi * k / 3), 1.0055 * math.sin(2 * math.pi * k / 3), 0.0] for k in range(3)]


class _Channel:
    def __init__(self) -> None:
        self.items: list[Any] = []

    def put(self, item: Any) -> None:
        self.items.append(item)


def _irc(direction: str, isotopes: list[int | None] | None = None, points: int = 4, channel: _Channel | None = None,
         method: str = "HF", start: list[list[float]] | None = None) -> dict[str, Any]:
    payload: dict[str, Any] = {"symbols": SYMBOLS, "coordinates": start or PLANAR, "settings": QcSettings(method=method, basis="STO-3G").model_dump(),
                               "task": {"type": "irc", "population": [], "irc": {"direction": direction, "maxPoints": points, "stepSize": 0.1}}}
    if isotopes:
        payload["isotopes"] = isotopes
    return worker.Job(payload, worker.Reporter(channel or _Channel())).run()


def _distances(xyz: Any) -> np.ndarray:
    x = np.asarray(xyz, dtype=float)
    return np.linalg.norm(x[:, None] - x[None], axis=-1)


def _check_path(result: dict[str, Any], masses: np.ndarray, direction: str) -> None:
    irc = result["irc"]
    s, energies, frames = irc["reactionCoordinate"], irc["energies"], [np.array(c) for c in irc["coordinates"]]
    ts = irc["transitionStateIndex"]
    assert len(s) == len(energies) == len(frames) == (9 if direction == "both" else 5)
    assert ts == {"forward": 0, "backward": 4, "both": 4}[direction]
    assert energies[ts] == max(energies) and s[ts] == 0.0
    assert all(b > a for a, b in itertools.pairwise(s))  # from the backward end to the forward end
    # Gaussian's step: 0.1 amu^½·bohr between points (geomeTRIC's first steps from the saddle are a little shorter).
    steps = np.diff(s)
    assert ((steps > 0.08) & (steps < 0.105)).all(), steps
    assert float(np.median(steps)) == pytest.approx(0.1, abs=0.01)
    # The frames neither drift nor turn: the centre of mass stays put, and the transition state is the input.
    centres = [(masses @ f) / masses.sum() for f in frames]
    assert max(float(np.linalg.norm(c - centres[ts])) for c in centres) < 2e-6  # coordinates are given to 1e-6 Å
    assert np.allclose(frames[ts], PLANAR, atol=1e-6)
    # Each step is the mass-weighted distance between neighbouring frames, as shown.
    bohr = [f / vib.BOHR_M / 1e10 for f in frames]
    lengths = [math.sqrt(float((masses[:, None] * (b - a) ** 2).sum())) for a, b in itertools.pairwise(bohr)]
    assert lengths == pytest.approx(list(steps), abs=1e-5)


@pytest.mark.parametrize("direction", ["forward", "backward", "both"])
def test_every_direction_follows_the_path_with_gaussians_step(direction: str) -> None:
    _check_path(_irc(direction), vib.masses(SYMBOLS), direction)


def test_a_method_without_an_analytic_hessian_takes_gaussians_step_too() -> None:
    """MP2 has no analytic Hessian here: the transition state's is made from gradients, and the step set from it."""
    settings = QcSettings(method="MP2", basis="STO-3G").model_dump()
    ts = worker.Job({"symbols": SYMBOLS, "coordinates": PLANAR, "settings": settings, "task": {"type": "ts", "population": []}},
                    worker.Reporter(_Channel())).run()
    assert ts["optimization"]["converged"]
    steps = np.diff(_irc("forward", points=3, method="MP2", start=ts["coordinates"])["irc"]["reactionCoordinate"])
    assert len(steps) == 3 and ((steps > 0.08) & (steps < 0.105)).all(), steps


def test_a_path_from_a_minimum_is_refused_as_not_a_transition_state() -> None:
    """geomeTRIC stops with IRCError when the start has no imaginary mode (or more than one); it reached the interface
    as an internal error with a traceback. It is the input's fault, said in the reader's language: QC_IRC_FAILED."""
    from mfcompute.qc.errors import QcError

    pyramidal = [[0.0, 0.0, 0.1162], [0.0, 0.9397, -0.2713], [0.8138, -0.4699, -0.2713], [-0.8138, -0.4699, -0.2713]]
    with pytest.raises(QcError) as err:
        _irc("both", points=2, start=pyramidal)
    assert err.value.code == "QC_IRC_FAILED"


def test_one_point_each_way() -> None:
    """MaxPoints=1: the transition state and one point on each side (geomeTRIC, asked for none, takes no step)."""
    assert len(_irc("forward", points=1)["irc"]["energies"]) == 2
    assert len(_irc("both", points=1)["irc"]["energies"]) == 3


def test_no_point_is_computed_and_thrown_away() -> None:
    """geomeTRIC takes one step past its iteration limit, so it is asked for one fewer: each gradient the path
    costs belongs to a point it returns, the last computed being the last returned."""
    channel = _Channel()
    result = _irc("forward", points=4, channel=channel)
    frames = [data for kind, *rest in channel.items if kind == "frame" for data in rest if data["kind"] == "IRC"]
    assert len(frames) == 5  # the transition state and four points
    assert _distances(frames[-1]["coordinates"]) == pytest.approx(_distances(result["irc"]["coordinates"][-1]), abs=2e-6)


def test_the_path_is_weighted_with_the_labelled_isotopes(monkeypatch: pytest.MonkeyPatch) -> None:
    lent: list[Any] = []
    real = optimize.run

    def spy(*args: Any, **kwargs: Any) -> Any:
        lent.append(kwargs.get("masses"))
        return real(*args, **kwargs)

    monkeypatch.setattr(optimize, "run", spy)
    labels: list[int | None] = [None, 2, 2, 2]
    heavy = vib.masses(SYMBOLS, labels)
    nd3 = _irc("forward", labels)
    assert lent and np.allclose(lent[0], heavy)  # geomeTRIC steps in deuterium-weighted coordinates
    _check_path(nd3, heavy, "forward")
    nh3 = _irc("forward")
    # One path, two weightings: the same shapes, each step 0.1 amu^½·bohr in its own masses, so deuterium's
    # points lie closer together and the energy falls more slowly per point.
    assert nd3["irc"]["energies"][-1] > nh3["irc"]["energies"][-1]
    assert nd3["isotopes"] == labels and "isotopes" not in nh3


def test_a_reaction_path_is_aligned_from_its_anchor() -> None:
    """align_path on a path that drifts and turns as a whole: what remains is the internal motion."""
    rng = np.random.default_rng(7)
    masses = vib.masses(SYMBOLS, [None, 2, None, 3])
    base = np.array(PLANAR) / 0.52917721092
    shapes, frames = [], []
    for k in range(6):
        shape = base.copy()
        shape[1:, 2] += 0.05 * (k - 2)  # the umbrella opens; frame 2 is planar
        shape[1, 0] += 0.02 * k  # and one arm stretches, so the shapes are not all alike
        angle = 0.2 * k
        rotation = np.array([[math.cos(angle), -math.sin(angle), 0.0], [math.sin(angle), math.cos(angle), 0.0], [0.0, 0.0, 1.0]])
        shapes.append(shape)
        frames.append(shape @ rotation.T + rng.normal(size=3))
    aligned = optimize.align_path(frames, masses, 2)
    assert np.array_equal(aligned[2], frames[2])
    centre = (masses @ frames[2]) / masses.sum()
    for k, f in enumerate(aligned):
        assert (masses @ f) / masses.sum() == pytest.approx(centre, abs=1e-12)
        # Distances within each frame are kept: alignment moves the molecule, never its shape.
        assert np.linalg.norm(f[1] - f[0]) == pytest.approx(np.linalg.norm(frames[k][1] - frames[k][0]), abs=1e-12)
    # What is left between neighbours is the change of shape alone: the same as for the path that never moved.
    def steps(path: list[np.ndarray]) -> list[float]:
        return [math.sqrt(float((masses[:, None] * (b - a) ** 2).sum())) for a, b in itertools.pairwise(path)]

    assert steps(aligned) == pytest.approx(steps(optimize.align_path(shapes, masses, 2)), abs=1e-12)
    assert max(steps(aligned)) < 0.2 < min(steps(frames))  # the drift and turn were most of the raw distance
    assert optimize.align_path([], masses, 0) == []


@pytest.mark.parametrize(("direction", "keyword"), [
    ("forward", "IRC=(CalcFC,MaxPoints=10,StepSize=10,Forward)"),
    ("backward", "IRC=(CalcFC,MaxPoints=10,StepSize=10,Reverse)"),
    ("both", "IRC=(CalcFC,MaxPoints=10,StepSize=10)"),
])
def test_gaussian_input_names_the_direction_as_gaussian_does(direction: str, keyword: str) -> None:
    """Gaussian follows one direction with IRC=Forward or IRC=Reverse; "Backward" stopped the exported input."""
    from mfcompute.qc import gaussian_io
    from mfcompute.qc.scf import Settings

    route = gaussian_io.route(Settings.from_payload({"method": "HF", "basis": "STO-3G"}),
                              {"type": "irc", "irc": {"direction": direction, "maxPoints": 10, "stepSize": 0.1}})
    assert keyword in route.split()
