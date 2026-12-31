"""Molecules no force field covers, and radicals, through the sidecar as the app runs them.

Properties and the automatic Minimise refused sulfur hexafluoride, cisplatin and xenon tetrafluoride, because they began with
MMFF94 or UFF; and of a radical only the α electrons' orbitals were reported, with their empty level as the LUMO.
"""

from __future__ import annotations

import itertools
from typing import Any

import numpy as np
import pytest


def _shape(molecule: dict[str, Any], centre: int = 0) -> tuple[list[float], list[float]]:
    """The centre's bond lengths (Å) and the angles between its bonds (degrees), smallest first."""
    p = np.array([[a["x"], a["y"], a["z"]] for a in molecule["atoms"]])
    around = [b["b"] if b["a"] == centre else b["a"] for b in molecule["bonds"] if centre in (b["a"], b["b"])]
    ways = [p[i] - p[centre] for i in around]
    angles = [np.degrees(np.arccos(np.clip(a @ b / np.linalg.norm(a) / np.linalg.norm(b), -1, 1))) for a, b in itertools.combinations(ways, 2)]
    return sorted(float(np.linalg.norm(w)) for w in ways), sorted(float(a) for a in angles)


@pytest.mark.parametrize(("name", "smiles", "centre", "lengths", "angles", "within"), [
    # Electron diffraction; cisplatin by X-ray diffraction, from which GFN2-xTB's free molecule is 0.14 Å off.
    ("sulfur hexafluoride", "FS(F)(F)(F)(F)F", "S", [1.561] * 6, [90] * 12 + [180] * 3, 0.06),
    ("xenon tetrafluoride", "F[Xe](F)(F)F", "Xe", [1.935] * 4, [90] * 4 + [180] * 2, 0.06),
    ("cisplatin", "[NH3+][Pt-2]([NH3+])(Cl)Cl", "Pt", [2.01, 2.01, 2.33, 2.33], [90] * 4 + [180] * 2, 0.16),
])
def test_what_no_force_field_covers(sidecar: Any, name: str, smiles: str, centre: str, lengths: list[float], angles: list[float], within: float) -> None:
    molecule = sidecar.molecule(smiles, name)
    at = next(a["i"] for a in molecule["atoms"] if a["el"] == centre)
    minimised = sidecar.call("sim.minimize", {"molecule": molecule, "method": "auto"})
    assert minimised["converged"] and (minimised["forceField"], minimised["hamiltonian"]) == (None, "GFN2-xTB")
    found = sidecar.call("sim.properties", {"molecule": molecule, "level": "standard", "include": []})
    assert "potentialEnergy" not in found["properties"]
    assert found["properties"]["imaginaryFrequencyCount"]["value"] == 0
    for geometry in (minimised["geometry"], found["geometry"]):
        bonds, between = _shape(geometry, at)
        assert bonds == pytest.approx(lengths, abs=within)
        assert between == pytest.approx(angles, abs=9)


@pytest.mark.parametrize(("name", "smiles", "unpaired", "valence"), [("methyl radical", "[CH3]", 1, 7), ("dioxygen", "[O][O]", 2, 12)])
def test_the_orbitals_of_radicals(sidecar: Any, name: str, smiles: str, unpaired: int, valence: int) -> None:
    result = sidecar.call("sim.properties", {"molecule": sidecar.molecule(smiles, name), "level": "thorough", "include": []})
    by_xtb = result["data"]["orbitals"]
    assert by_xtb["homo"] == (valence + unpaired) // 2 - 1
    assert sum(by_xtb["occupations"]) == pytest.approx(valence, abs=1e-3)
    if sidecar.call("system.capabilities", {})["engines"]["libraries"].get("pyscf") == "unavailable":
        return
    alpha, value = result["data"]["orbitalsDft"], lambda key: result["properties"][key]["value"]
    beta = alpha["beta"]
    assert sum(alpha["occupations"]) - sum(beta["occupations"]) == unpaired
    assert {*alpha["occupations"], *beta["occupations"]} == {0.0, 1.0}
    # The electron that leaves is an α one; the one that arrives goes into the β level it left empty.
    assert value("homo") == pytest.approx(alpha["energiesEv"][alpha["homo"]], abs=1e-3)
    assert value("lumo") == pytest.approx(beta["energiesEv"][beta["homo"] + 1], abs=1e-3)
    assert value("lumo") < alpha["energiesEv"][alpha["homo"] + 1] - 1
    assert value("homoLumoGap") == pytest.approx(value("lumo") - value("homo"), abs=1e-3)


@pytest.mark.parametrize(("name", "smiles", "centre", "angles"), [
    ("sulfur hexafluoride", "FS(F)(F)(F)(F)F", "S", [90] * 12 + [180] * 3),
    ("cisplatin", "[NH3+][Pt-2]([NH3+])(Cl)Cl", "Pt", [90] * 4 + [180] * 2),
])
def test_atoms_in_one_line(sidecar: Any, name: str, smiles: str, centre: str, angles: list[float]) -> None:
    """As in a file that has lost two of its columns. xtb looked for a way out of that for minutes, and ended 299 kcal/mol above
    the octahedron of SF₆."""
    molecule = sidecar.molecule(smiles, name)
    at = next(a["i"] for a in molecule["atoms"] if a["el"] == centre)
    proper = sidecar.call("sim.minimize", {"molecule": molecule, "method": "auto"})
    line = {**molecule, "atoms": [{**a, "x": 1.2 * a["i"], "y": 0.0, "z": 0.7} for a in molecule["atoms"]]}
    minimised = sidecar.call("sim.minimize", {"molecule": line, "method": "auto"})
    assert minimised["converged"] and minimised["hamiltonian"] == "GFN2-xTB"
    assert _shape(minimised["geometry"], at)[1] == pytest.approx(angles, abs=9)
    energies = [r["properties"]["potentialEnergy"] for r in (proper, minimised)]
    assert energies[0]["unit"] == energies[1]["unit"] == "Eh"
    assert energies[1]["value"] == pytest.approx(energies[0]["value"], abs=1e-4)
