"""Warnings of a quantum calculation, in two forms (as sim/notes.py does for simulations).

``warnings`` keeps an English sentence per warning: exports, the assistant and logs read it.
``warningCodes`` carries the same warning as a code with its parameters, which the interface shows in
the user's language (``qcWarning.<code>`` in ``ui/src/locales/<locale>/common.json``; check-i18n.mjs
checks every code has a translation using only the parameters sent with it).
"""

from __future__ import annotations

from typing import Any, Literal

QcWarning = Literal[
    "basisUnchecked", "basisCartesianF", "spinContamination", "optNotConverged", "freqNotConverged",
    "notStationary", "scanPointFailed", "tsImaginary", "imaginaryFrequencies", "nmrReferenceFailed",
    "chargesFailed", "importNotConverged", "importIncomplete", "importStepEnergiesScf", "scfUnstable",
    "tdUnstable", "excitedBelow", "excitedNotConverged", "bondBroken",
]

TEXT: dict[QcWarning, str] = {
    "basisUnchecked": "{basis} for {elements} was not checked against Gaussian's definition; energies may differ from a Gaussian run by 1e-4 to 1e-2 Eh",
    "basisCartesianF": "{elements}: Gaussian uses pure 7F f functions with {basis}; this calculation uses Cartesian 10F, as an exported Gaussian input states with 6D 10F",
    "spinContamination": "spin contamination: <S²> = {s2}, expected {exact}",
    "optNotConverged": "the optimisation did not converge in {steps} steps; the last geometry is reported",
    "freqNotConverged": "the optimisation did not converge, so frequencies were not computed",
    "notStationary": "this geometry is not a stationary point (largest force {force} hartree/bohr, Gaussian's limit {limit}), so the frequencies and thermochemistry are approximate; optimise it first",
    "scanPointFailed": "scan point {point} ({value}) could not be computed and is left out",
    "tsImaginary": "a transition state has one imaginary frequency; this structure has {count}",
    "imaginaryFrequencies": "{count} imaginary frequencies: this structure is not a minimum",
    "nmrReferenceFailed": "the SCF of the NMR reference {compound} did not converge; its shifts are omitted",
    "chargesFailed": "{scheme} charges could not be computed: {reason}",
    "importNotConverged": "the optimisation in this file did not converge",
    "importIncomplete": "the calculation in this file did not end normally; the results are the last values it printed",
    "importStepEnergiesScf": "the file gives the {method} energy only for the final structure, so the profile shows each step's SCF energy",
    "scfUnstable": "the SCF solution at the starting structure was unstable; the calculation continued from a lower, stable solution of the same kind, {lowered} hartree lower (Gaussian's Stable=(Opt,Int))",
    "tdUnstable": "TD has no real solution for these states because the wavefunction is unstable against one of the excitations; the states listed come from the Tamm-Dancoff approximation (TDA) instead",
    "excitedBelow": "{count} of the excited states lie below the state the calculation started from (negative energy), which is therefore not the ground state; compute the molecule with another spin multiplicity or an unrestricted wavefunction and compare the energies",
    "excitedNotConverged": "{count} of the excited states did not converge; their energies are approximate",
    "bondBroken": "the bond {bond} broke during the optimisation: the results belong to what the structure has turned into, not to the one drawn; ions that only a solvent keeps as they are, such as an amino acid's zwitterion, need a solvent model",
}

# Charge schemes as chargesFailed names them: proper names, the same in every language.
SCHEME_NAMES: dict[str, str] = {"mulliken": "Mulliken", "lowdin": "Löwdin", "npa": "NPA", "chelpg": "CHelpG", "mk": "Merz–Kollman"}

Param = str | int | float


class Notes:
    """The warnings of one result."""

    def __init__(self) -> None:
        self.text: list[str] = []
        self.codes: list[dict[str, Any]] = []

    def add(self, code: QcWarning, **params: Param) -> None:
        if code not in TEXT:
            raise KeyError(f"unknown quantum warning {code!r}")
        self.text.append(TEXT[code].format(**params))
        self.codes.append({"code": code, "params": dict(params)})

    def as_result(self) -> dict[str, Any]:
        return {"warnings": list(self.text), "warningCodes": [{"code": c["code"], "params": dict(c["params"])} for c in self.codes]}
