"""Simulation warnings in two forms.

``warnings`` keeps an English sentence per warning (raw-data exports and the assistant read it);
``warningCodes`` carries the same warning as a code with parameters, which the UI renders in the
user's language (``simWarning.<code>`` in ``ui/src/locales/<locale>/common.json``).
"""

from __future__ import annotations

from typing import Any

TEXT: dict[str, str] = {
    "cached": "Result served from the local cache (same structure and method).",
    "dockingEstimate": "Educational/research estimate: rigid receptor, empirical scoring (typical error ≈ 2–3 kcal/mol), no explicit solvent.",
    "openShell": "No force field has parameters for the unpaired electron on {atom}: {method} can put the bonds at it up to "
                 "0.2 Å out. Repair refines such a structure with GFN2-xTB.",
    "receptorWater": "{count} water molecule(s) left out of the receptor: a rigid receptor's water would only block the site.",
    "mdGasPhase": "Gas-phase single-molecule dynamics; averages are canonical-ensemble estimates with block-averaged uncertainties.",
    "metalSpin": "A metal complex can have several spin states, and its structure does not tell which is the lowest. {unpaired} unpaired electron(s) assumed, from the metal's d electrons and its ligands. Other multiplicities can be computed and compared on the Quantum screen.",
    "minimizeStepLimit": "Stopped after {steps} steps before reaching the gradient tolerance.",
    "isomerLost": "{method} cannot hold this isomer: its forces turn a double bond or a stereocentre over. The structure shown is still this isomer, but not an energy minimum.",
    "isomerChanged": "{method} turned a double bond or a stereocentre over: the structure it ended with is another isomer than the one it started with.",
    "otherShape": "{method} gives {atom} a shape other than the one VSEPR predicts; values computed at this geometry may be far off.",
    "heldFlat": "The C=O groups on either side of the bond {bond} were held in one plane, as experiments find them. GFN2-xTB alone twists such groups too easily.",
    "stretched": "GFN2-xTB makes the bond {bond} {length:.2f} Å long, where {usual:.2f} Å is usual. The method is not reliable for such bonds: check values that matter with DFT on the Quantum screen.",
    "inWater": "Without a solvent GFN2-xTB breaks the bond {bond}, so the calculation was done again in water (ALPB model); its values are those in water.",
    "parted": "{method} breaks the bond {bond}: the structure is not stable as drawn, and the values belong to what it turns into.",
    "pm7Parted": "PM7 breaks the bond {bond}; its heat of formation would be that of another structure and is left out.",
    "imaginaryFrequencies": "Imaginary frequencies found: the structure is not a true minimum at the GFN2-xTB level.",
    "isotopeIntensities": "Frequencies and thermochemistry use the labelled isotopes' masses; IR intensities are left out, since GFN2-xTB gives no dipole derivatives to recompute them with. The Quantum workspace computes both.",
    "hessianSizeLimit": "Vibrational analysis skipped: {atoms} atoms exceed the {level} limit of {limit}.",
    "xtbFailed": "GFN2-xTB step skipped: {reason}",
    "xtbElements": "GFN2-xTB covers H–Rn only; tight-binding properties were not computed.",
    "pm7Failed": "PM7 heat of formation unavailable: {reason}",
    "dftNotConverged": "DFT SCF did not fully converge; DFT values are approximate.",
    "dftFailed": "DFT step skipped: {reason}",
    "dftUnavailable": "DFT skipped: PySCF is not available on this platform; tight-binding values are reported.",
    "dftSizeLimit": "DFT skipped: {heavy} heavy atoms exceed the {level} limit of {limit}; tight-binding values are reported.",
}


class Notes:
    """Collects warnings for one result."""

    def __init__(self) -> None:
        self.text: list[str] = []
        self.codes: list[dict[str, Any]] = []

    def add(self, code: str, **params: str | int | float) -> None:
        self.text.append(TEXT[code].format(**params))
        self.codes.append({"code": code, "params": params})

    def as_result(self) -> dict[str, Any]:
        return {"warnings": list(self.text), "warningCodes": [dict(c) for c in self.codes]}


def single(code: str, **params: str | int | float) -> dict[str, Any]:
    notes = Notes()
    notes.add(code, **params)
    return notes.as_result()
