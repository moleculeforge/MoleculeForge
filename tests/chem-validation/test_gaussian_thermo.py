"""The workspace's thermochemistry against Gaussian 16's own, for the same structure and frequencies.

tests/fixtures/gaussian-thermo-dvb.json holds the numbers of a real Gaussian 16 frequency job (B3LYP/STO-3G
trans-divinylbenzene, from cclib's regression data): the structure, the 54 frequencies and the energy Gaussian
computed its thermochemistry from, and every value it printed. mfcompute.qc.vib must give each one to the digits
Gaussian printed it with: hartree values to 1e-6, and its E, Cv and S table to 1e-3 in kcal/mol and cal/(mol K) (the
workspace keeps them in kJ/mol and J/(mol K); the interface shows them in Gaussian's units). Ideal gas, rigid rotor,
harmonic oscillator, as J. W. Ochterski, "Thermochemistry in Gaussian" (2000).

Where PySCF is not installed (it gives the atomic masses) these tests are skipped.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np
import pytest

pytest.importorskip("pyscf")

from mfcompute.qc import vib
from mfcompute.qc.scf import BOHR

FIXTURE = Path(__file__).resolve().parent.parent / "fixtures" / "gaussian-thermo-dvb.json"
JOB: dict[str, Any] = json.loads(FIXTURE.read_text(encoding="utf-8"))
CAL = 4.184


@pytest.fixture(scope="module")
def ours() -> dict[str, Any]:
    return vib.thermochemistry(JOB["symbols"], np.asarray(JOB["coordinates"]) / BOHR, np.asarray(JOB["frequencies"]),
                               JOB["energy"], JOB["multiplicity"], temperature=JOB["temperature"],
                               pressure_atm=JOB["pressure"])


HARTREE_VALUES = ("zeroPointCorrection", "thermalEnergyCorrection", "thermalEnthalpyCorrection",
                  "thermalGibbsCorrection", "sumZeroPoint", "sumThermalEnergy", "sumEnthalpy", "sumGibbs")


@pytest.mark.parametrize("key", HARTREE_VALUES)
def test_corrections_and_sums_match_gaussians_to_the_digits_it_printed(ours: dict[str, Any], key: str) -> None:
    gaussian = JOB["gaussian"][key]
    assert abs(ours[key] - gaussian) <= 1e-6, f"{key}: {ours[key]:.7f} vs Gaussian 16 {gaussian:.6f}"


def test_point_group_and_rotational_symmetry_number_match(ours: dict[str, Any]) -> None:
    assert (ours["pointGroup"], ours["symmetryNumber"]) == (JOB["gaussian"]["pointGroup"], JOB["gaussian"]["symmetryNumber"])


@pytest.mark.parametrize(("ours_key", "gaussian_key"), [("thermalEnergy", "kcalPerMol"), ("heatCapacityCv", "cvCalPerMolK"),
                                                         ("entropy", "sCalPerMolK")])
def test_the_energy_heat_capacity_and_entropy_table_matches(ours: dict[str, Any], ours_key: str, gaussian_key: str) -> None:
    for part, gaussian in JOB["gaussian"][gaussian_key].items():
        value = ours[ours_key][part] / CAL
        assert abs(value - gaussian) <= 1e-3, f"{ours_key} {part}: {value:.4f} vs Gaussian 16 {gaussian:.3f}"
