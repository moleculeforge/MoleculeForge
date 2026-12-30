"""Progress details in two forms.

Each progress notification says what the engine is doing as a code with parameters (``detail``),
which the UI renders in the user's language (``progress.<code>`` in
``ui/src/locales/<locale>/common.json``), and as English text (``message``) for logs and tools.
The web edition's engine keeps the same codes in ``ui/src/lite/engine/progress.ts``; a code both
engines send has the same English template in both (``ui/scripts/check-i18n.mjs`` checks this).
"""

from __future__ import annotations

from typing import Literal, NamedTuple

ProgressCode = Literal[
    "detect",
    "perceive",
    "embed",
    "report",
    "repairDone",
    "prepare",
    "cached",
    "descriptors",
    "forcefield",
    "surface",
    "propertiesMd",
    "propertiesDone",
    "methodStep",
    "methodIteration",
    "methodCycle",
    "methodOptimisation",
    "methodSinglePoint",
    "methodDone",
    "methodScf",
    "methodFiniteField",
    "vibrationalHessian",
    "minimizeDone",
    "mdTime",
    "mdDone",
    "dockPrepare",
    "dockSearch",
    "dockAnalyse",
    "dockDone",
    "scf",
    "scfDone",
    "nmr",
    "excitedStates",
    "polarisability",
    "charges",
    "optimisationStep",
    "ircStep",
    "scanStep",
    "hessian",
    "hessianDisplacement",
    "derivatives",
    "fieldGradient",
    "done",
    "importing",
    "modelLoading",
]

TEXT: dict[ProgressCode, str] = {
    # Repair
    "detect": "Checking valence, charges and aromaticity",
    "perceive": "Perceiving hybridisation and VSEPR geometry",
    "embed": "Generating 3D coordinates ({method})",
    "report": "Writing the repair report",
    "repairDone": "Repair complete",
    # Properties
    "prepare": "Preparing the structure",
    "cached": "Loaded the cached result",
    "descriptors": "Cheminformatics descriptors",
    "forcefield": "Force-field optimisation",
    "surface": "Surface area, volume and shape",
    "propertiesMd": "Molecular dynamics ({ps} ps, {kelvin} K)",
    "propertiesDone": "Properties complete",
    # Methods
    "methodStep": "{method}: step {step}",
    "methodIteration": "{method}: iteration {iteration}",
    "methodCycle": "{method}: optimisation cycle {cycle}",
    "methodOptimisation": "{method}: geometry optimisation",
    "methodSinglePoint": "{method}: single-point energy",
    "methodDone": "{method}: complete",
    "methodScf": "{method}: SCF",
    "methodFiniteField": "{method}: SCF in a finite field along {sign}{axis}",
    "vibrationalHessian": "Computing the Hessian (vibrational analysis)",
    "minimizeDone": "Minimisation complete",
    # Dynamics and docking
    "mdTime": "{time} ps",
    "mdDone": "Dynamics complete",
    "dockPrepare": "Preparing the receptor and ligand",
    "dockSearch": "Searching poses (Monte Carlo + BFGS)",
    "dockAnalyse": "Analysing interactions",
    "dockDone": "Docking complete",
    # Quantum chemistry workspace
    "scf": "Solving the SCF equations",
    "scfDone": "SCF finished",
    "nmr": "Computing NMR shielding (GIAO)",
    "excitedStates": "Computing excited states",
    "polarisability": "Computing the polarisability",
    "charges": "Computing atomic charges and bond orders",
    "optimisationStep": "Optimisation step {step}",
    "ircStep": "IRC step {step}",
    "scanStep": "Scan point {point}, step {step}",
    "hessian": "Computing the Hessian",
    "hessianDisplacement": "Hessian: displacement {done} of {total}",
    "derivatives": "Computing dipole and polarisability derivatives",
    "fieldGradient": "Finite-field gradient {done} of {total}",
    "done": "Done",
    # Library and assistant
    "importing": "{name}",
    "modelLoading": "Loading the local model into memory",
}

Param = str | int | float


class Say(NamedTuple):
    """What a job is doing: a ``TEXT`` code and the values of its placeholders."""

    code: ProgressCode
    params: dict[str, Param]

    @property
    def text(self) -> str:
        return TEXT[self.code].format(**self.params)

    def as_detail(self) -> dict[str, object]:
        return {"code": self.code, "params": dict(self.params)}


def say(code: ProgressCode, **params: Param) -> Say:
    """A progress detail. mypy checks the code; the check here covers callers it cannot see."""
    if code not in TEXT:
        raise KeyError(f"unknown progress code {code!r}")
    return Say(code, params)


def relayed(code: str, params: dict[str, Param]) -> Say:
    """A detail that crossed a process boundary as plain data, checked against ``TEXT`` here."""
    if code not in TEXT:
        raise KeyError(f"unknown progress code {code!r}")
    return Say(code, dict(params))
