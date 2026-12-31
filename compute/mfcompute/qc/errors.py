"""Errors of a quantum calculation, in two forms (as notes.py gives its warnings).

The message is an English sentence: logs, the assistant and the JSON-RPC error's ``message`` carry it.
The error's data carries the same error as a code with its parameters beside it, which the interface
shows in the reader's language (``error.code.<code>`` in ``ui/src/locales/<locale>/common.json``;
check-i18n.mjs checks every code has a translation using only the parameters sent with it, and
tests/unit/compute/test_qc_errors.py that each code is raised with exactly those).
"""

from __future__ import annotations

from typing import Any, Literal

QcErrorCode = Literal[
    "QC_NO_ATOMS", "QC_UNKNOWN_JOB", "QC_DISPERSION_ELEMENTS", "QC_DISPERSION_METHOD", "QC_NO_GRADIENT",
    "QC_GRADIENT_RESTRICTED_OPEN", "QC_TOO_FEW_ATOMS", "QC_BASIS_TOO_SMALL", "QC_NMR_METHOD",
    "QC_NMR_OPEN_SHELL", "QC_NMR_SOLVENT", "QC_EXCITED_METHOD", "QC_EXCITED_DOUBLE_HYBRID", "QC_EXCITED_RESTRICTED_OPEN", "QC_EXCITED_SPIN",
    "QC_SCAN_INCOMPLETE", "QC_SCAN_COORDINATE", "QC_SCAN_STEPS", "QC_SCAN_FAILED", "QC_SOLVENT_GRADIENT",
    "QC_SCF_NOT_CONVERGED", "QC_NOT_CONVERGED", "QC_IRC_FAILED", "QC_BASIS_ELEMENTS", "QC_CHARGE_MULTIPLICITY",
    "QC_BUILD_FAILED", "QC_INVALID_CONSTRAINT", "QC_OPTIMISER_STOPPED", "QC_UNSUPPORTED", "QC_OUT_OF_MEMORY",
    "QC_INTERNAL", "QC_GRID_FAILED", "QC_TIMEOUT", "QC_PROCESS_STOPPED", "QC_ENGINE_MISSING", "QC_WAVEFUNCTION_GONE",
    "QC_NO_3D", "QC_ATOMS_OVERLAP", "QC_TOO_MANY_ATOMS", "QC_EXPORT_ECP", "QC_IMPORT_UNREADABLE", "QC_IMPORT_UNKNOWN", "QC_IMPORT_PROGRAM",
    "QC_IMPORT_NO_STRUCTURE", "QC_IMPORT_GHOST_ATOMS", "QC_IMPORT_BAD_COORDINATES",
]

TEXT: dict[QcErrorCode, str] = {
    "QC_NO_ATOMS": "the molecule has no atoms",
    "QC_UNKNOWN_JOB": "unknown job type {job}",
    "QC_DISPERSION_ELEMENTS": "{dispersion} has no parameters for one of these elements",
    "QC_DISPERSION_METHOD": "there are no {dispersion} parameters for {method}; choose another dispersion correction, or none",
    "QC_NO_GRADIENT": "{method} has no analytic gradient here: optimise and compute frequencies with a hybrid functional such as B3LYP-D3BJ, then run {method} as a single point",
    "QC_GRADIENT_RESTRICTED_OPEN": "{method} has no analytic gradient with a restricted open-shell reference: use the unrestricted reference, or run {method} as a single point",
    "QC_TOO_FEW_ATOMS": "a transition state search and a reaction path need at least three atoms; with two, scan the distance between them instead",
    "QC_BASIS_TOO_SMALL": "{basis} has too few orbitals for this calculation; choose a larger basis set",
    "QC_NMR_METHOD": "GIAO NMR is available for Hartree–Fock and LDA, GGA and hybrid functionals, not {method}",
    "QC_NMR_OPEN_SHELL": "GIAO NMR needs a closed-shell molecule (multiplicity 1, restricted reference)",
    "QC_NMR_SOLVENT": "GIAO NMR is computed in the gas phase here; turn the solvent model off",
    "QC_EXCITED_METHOD": "excited states come from TD-DFT or TD-HF: choose Hartree–Fock or a functional",
    "QC_EXCITED_DOUBLE_HYBRID": "excited states with double hybrids are not available; use a hybrid such as CAM-B3LYP",
    "QC_EXCITED_RESTRICTED_OPEN": "excited states need a restricted closed-shell or an unrestricted reference, not a restricted-open one",
    "QC_EXCITED_SPIN": "an unrestricted reference gives states of every spin; ask for singlets",
    "QC_SCAN_INCOMPLETE": "a scan needs a coordinate, a start, an end and a number of steps",
    "QC_SCAN_COORDINATE": "a scan needs a distance, angle or dihedral",
    "QC_SCAN_STEPS": "a scan takes between 1 and 200 steps",
    "QC_SCAN_FAILED": "no point of the scan could be computed; check the structure and the coordinate's range",
    "QC_SOLVENT_GRADIENT": "{method} gradients with a solvent model are not available; optimise in the gas phase or with a functional",
    "QC_SCF_NOT_CONVERGED": "the SCF did not converge at this geometry; check the charge and multiplicity, or try a different reference or a smaller basis set first",
    "QC_NOT_CONVERGED": "{method} did not converge",
    "QC_IRC_FAILED": "the reaction path could not be followed from this structure; it should be a transition state (one imaginary frequency)",
    "QC_BASIS_ELEMENTS": "{basis} has no functions for {elements}; choose a def2 basis set or LANL2DZ for heavier elements",
    "QC_CHARGE_MULTIPLICITY": "charge {charge} and multiplicity {multiplicity} do not fit this molecule ({electrons} electrons)",
    "QC_BUILD_FAILED": "could not build the molecule: {reason}",
    "QC_INVALID_CONSTRAINT": "invalid constraint {constraint}",
    "QC_OPTIMISER_STOPPED": "the optimiser stopped: {reason}",
    "QC_UNSUPPORTED": "this combination is not available ({reason})",
    "QC_OUT_OF_MEMORY": "the calculation ran out of memory; use a smaller basis set or fewer atoms",
    "QC_INTERNAL": "the calculation failed unexpectedly: {reason}",
    "QC_GRID_FAILED": "cannot compute this grid: {reason}",
    "QC_TIMEOUT": "the calculation took longer than its time limit",
    "QC_PROCESS_STOPPED": "the calculation process stopped unexpectedly (out of memory?)",
    "QC_ENGINE_MISSING": "the quantum-chemistry engine is not installed in this build",
    "QC_WAVEFUNCTION_GONE": "the wavefunction of this calculation is no longer stored; run it again",
    "QC_NO_3D": "the structure has no 3D coordinates yet; build or clean it up in 3D first",
    "QC_ATOMS_OVERLAP": "atoms {first} and {second} are only {distance} Å apart",
    "QC_TOO_MANY_ATOMS": "quantum calculations take at most {limit} atoms; this structure has {atomCount}",
    "QC_EXPORT_ECP": "{basis} needs an effective core potential for {elements}; Gaussian has no built-in copy of this basis set, so export with def2-TZVP or LANL2DZ instead",
    "QC_IMPORT_UNREADABLE": "could not read this file: {reason}",
    "QC_IMPORT_UNKNOWN": "this file is not the output of a quantum-chemistry program that MoleculeForge can read",
    "QC_IMPORT_PROGRAM": "MoleculeForge does not read {program} files",
    "QC_IMPORT_NO_STRUCTURE": "the file holds no molecular structure",
    "QC_IMPORT_GHOST_ATOMS": "the structure has ghost or dummy atoms, which MoleculeForge does not read",
    "QC_IMPORT_BAD_COORDINATES": "the file's coordinates are not all numbers",
}

Param = str | int | float

#: Keys the error data already uses; a parameter may not take one of these names.
RESERVED = frozenset({"code", "engine", "category", "traceback", "exitCode", "atoms"})


class QcError(Exception):
    """A calculation that cannot be done as asked: a code, its parameters and the English sentence."""

    def __init__(self, code: QcErrorCode, **params: Param) -> None:
        if code not in TEXT:
            raise KeyError(f"unknown quantum error {code!r}")
        super().__init__(TEXT[code].format(**params))
        self.code: QcErrorCode = code
        self.params: dict[str, Param] = dict(params)

    def data(self) -> dict[str, Any]:
        """The JSON-RPC error data: the code, with its parameters beside it."""
        return {"code": self.code, **self.params}
