"""Gaussian inputs the Quantum workspace writes, checked keyword by keyword against Gaussian 16's documentation
(audit loop 53).

Found there: a frozen-core option written as a second pair of brackets (CCSD(T)(Full)); TDA asked of
Hartree–Fock, whose Tamm–Dancoff form is CIS; several charge fits in one job step, where Gaussian fits one; a scan
or reaction path asking for frequencies, NMR and charges the workspace does not compute for it (IRC with Freq is no
job Gaussian runs); a scan that started from the structure's value instead of the scan's first value; and, for the
149 solvents Gaussian has no keyword for, a line no keyword of Gaussian's ("stoichiometry=Generic") and SMD
descriptors each read from its neighbour's column.
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np
import pytest

from mfcompute.qc import catalog, gaussian_io
from mfcompute.qc.scf import Settings

WATER = [[0.0, 0.0, 0.1173], [0.0, 0.7572, -0.4692], [0.0, -0.7572, -0.4692]]
WATER_BONDS = [(0, 1), (0, 2)]


def _route(settings: dict[str, Any], task: dict[str, Any]) -> list[str]:
    return gaussian_io.route(Settings.from_payload(settings), {"population": [], **task}).split()


def _text(settings: dict[str, Any], task: dict[str, Any], symbols: list[str] | None = None,
          coords: list[list[float]] | None = None, **kwargs: Any) -> str:
    """The input, without the stability step unless the settings ask for it (tested on its own below)."""
    return gaussian_io.write_input(symbols or ["O", "H", "H"], coords or WATER, Settings.from_payload({"stable": False, **settings}),
                                   {"population": [], **task}, **kwargs)


# ------------------------------------------------------------------------------------------------ method


@pytest.mark.parametrize(("settings", "method"), [
    ({"method": "CCSD(T)", "basis": "cc-pVTZ", "frozenCore": False}, "CCSD(T,Full)/cc-pVTZ"),
    ({"method": "CCSD(T)", "basis": "cc-pVTZ"}, "CCSD(T)/cc-pVTZ"),
    ({"method": "CCSD(T)", "basis": "cc-pVTZ", "frozenCore": False, "multiplicity": 3, "charge": 0}, "UCCSD(T,Full)/cc-pVTZ"),
    ({"method": "MP2", "basis": "6-31G(d)", "frozenCore": False}, "MP2(Full)/6-31G(d)"),
    ({"method": "B2PLYP", "basis": "6-31G(d)", "frozenCore": False}, "B2PLYP(Full)/6-31G(d)"),
    ({"method": "B3LYP", "basis": "6-31G(d)"}, "B3LYP/6-31G(d)"),
])
def test_method_options_are_one_list(settings: dict[str, Any], method: str) -> None:
    assert _route(settings, {"type": "energy"})[1] == method


def test_tamm_dancoff_is_cis_for_hartree_fock() -> None:
    td = {"type": "energy", "excitedStates": {"states": 5, "triplets": False, "tda": True}}
    assert "CIS=(NStates=5)" in _route({"method": "HF", "basis": "6-31G(d)"}, td)
    assert "TDA=(NStates=5)" in _route({"method": "B3LYP", "basis": "6-31G(d)"}, td)
    triplets = {"type": "energy", "excitedStates": {"states": 4, "triplets": True, "tda": True}}
    assert "CIS=(NStates=4,Triplets)" in _route({"method": "HF", "basis": "6-31G(d)"}, triplets)
    full = {"type": "energy", "excitedStates": {"states": 5, "triplets": False, "tda": False}}
    assert "TD=(NStates=5)" in _route({"method": "HF", "basis": "6-31G(d)"}, full)


# ------------------------------------------------------------------------------------------------ properties


@pytest.mark.parametrize("kind", ["irc", "scan"])
def test_a_path_asks_for_nothing_but_the_path(kind: str) -> None:
    """The workspace computes no properties along a scan or reaction path, so its input asks for none."""
    task: dict[str, Any] = {"type": kind, "frequencies": True, "raman": True, "nmr": True, "polarizability": True,
                            "population": ["npa", "chelpg", "mk"], "excitedStates": {"states": 5, "triplets": False, "tda": False},
                            "irc": {"direction": "both", "maxPoints": 10, "stepSize": 0.1},
                            "scan": {"coordinate": {"type": "distance", "atoms": [1, 2]}, "start": 0.9572, "stop": 1.9572, "steps": 10}}
    words = _route({"method": "HF", "basis": "STO-3G"}, task)
    assert not any(w.startswith(("Freq", "NMR", "TD", "CIS", "Pop", "Polar")) for w in words), words
    assert "--Link1--" not in _text({"method": "HF", "basis": "STO-3G"}, task)
    energy = _route({"method": "HF", "basis": "STO-3G"}, {**task, "type": "energy"})
    assert {"Freq=Raman", "NMR=GIAO", "TD=(NStates=5)", "Pop=NPA", "Polar"} <= set(energy)


def test_each_charge_fit_is_a_job_step_of_its_own() -> None:
    """Gaussian: "only one density and method of charge fitting can be used in a job step"; further schemes are
    further steps on the first step's density (Guess=Only Density=Check)."""
    task = {"type": "energy", "population": ["mk", "npa", "chelpg"]}
    text = _text({"method": "B3LYP", "basis": "def2-SVPD"}, task, title="water, three schemes", processors=4, memory_mb=2000)
    steps = text.split("--Link1--\n")
    assert len(steps) == 3
    assert "Pop=NPA" in steps[0].split("\n\n")[0] and "Pop=(" not in text
    for step, scheme in zip(steps[1:], ("CHelpG", "MK"), strict=True):
        link0, route_line = step.split("\n")[:3], step.split("\n")[3]
        assert link0 == ["%chk=water_three_schemes.chk", "%nprocshared=4", "%mem=2000MB"]
        assert route_line == f"#P B3LYP/ChkBasis Geom=AllCheck Guess=Only Density=Check Pop={scheme}"
        assert step.endswith(f"Pop={scheme}\n\n")  # Geom=AllCheck: no title or molecule follows
    assert steps[0].startswith("%chk=water_three_schemes.chk\n")
    assert steps[0].count("****") == 2 and "****" not in "".join(steps[1:])  # the Gen basis (O, H) once; ChkBasis after
    one = _text({"method": "B3LYP", "basis": "6-31G(d)"}, {"type": "energy", "population": ["chelpg", "mulliken"]})
    assert "Pop=CHelpG" in one and "--Link1--" not in one and "%chk" not in one


# ------------------------------------------------------------------------------------------------ solvents


def _pyscf_descriptors(name: str) -> tuple[float, ...]:
    from pyscf.solvent import _solvent_data

    return tuple(float(v) for v in _solvent_data.solvent_db[name])


def _read_section(text: str) -> dict[str, float]:
    section = text.rstrip("\n").split("\n\n")[-1]
    return {k: float(v) for k, v in (line.split("=") for line in section.splitlines())}


@pytest.mark.parametrize("name", ["1,1,1-trichloroethane", "bromobenzene", "2-methylpyridine"])
def test_a_solvent_gaussian_does_not_name_is_described_in_its_seven_items(name: str) -> None:
    n, _n25, alpha, beta, gamma, eps, phi, psi = _pyscf_descriptors(name)
    assert not catalog.solvent(name).gaussian
    smd = _text({"method": "HF", "basis": "STO-3G", "solventModel": "smd", "solvent": name}, {"type": "energy"})
    assert "SCRF=(SMD,Solvent=Generic,Read)" in smd and "stoichiometry" not in smd.lower()
    assert _read_section(smd) == pytest.approx({
        "Eps": eps, "EpsInf": n * n, "HbondAcidity": alpha, "HbondBasicity": beta, "SurfaceTensionAtInterface": gamma,
        "CarbonAromaticity": phi, "ElectronegativeHalogenicity": psi}, abs=6e-5)
    pcm = _text({"method": "HF", "basis": "STO-3G", "solventModel": "pcm", "solvent": name}, {"type": "energy"})
    assert _read_section(pcm) == pytest.approx({"Eps": eps, "EpsInf": n * n}, abs=6e-5)
    assert all("." in line.split("=")[1] for line in smd.rstrip("\n").split("\n\n")[-1].splitlines())  # real numbers


@pytest.mark.parametrize(("shown", "in_pyscf"), [("formic acid", "formicacid"), ("hexanoic acid", "hexanoicacid"),
                                                 ("N-methylformamide (E/Z mixture)", "N-methylformamide(E/Zmixture)")])
def test_solvents_whose_names_lost_their_spaces_in_pyscfs_table(shown: str, in_pyscf: str) -> None:
    """Three names of the table are written without their spaces. The list offers them as the Minnesota database
    writes them, and PySCF's own name still finds the solvent (a calculation saved before this)."""
    assert [s.name for s in catalog.solvents() if s.key == in_pyscf] == [shown]
    assert catalog.solvent(shown).key == catalog.solvent(in_pyscf).key == in_pyscf
    assert catalog.solvent(shown).epsilon == _pyscf_descriptors(in_pyscf)[5]
    # What the engine is told to use is PySCF's own name, whichever of the two the settings hold.
    text = _text({"method": "HF", "basis": "STO-3G", "solventModel": "smd", "solvent": shown}, {"type": "energy"})
    assert _read_section(text)["Eps"] == pytest.approx(_pyscf_descriptors(in_pyscf)[5], abs=6e-5)
    assert {s.key: s.name for s in catalog.solvents() if s.name != s.key} == catalog.SOLVENT_NAMES


def test_a_named_solvent_needs_no_section() -> None:
    text = _text({"method": "HF", "basis": "STO-3G", "solventModel": "smd", "solvent": "water"}, {"type": "energy"})
    assert "SCRF=(SMD,Solvent=Water)" in text and "Eps=" not in text


def test_extra_sections_come_in_gaussians_order() -> None:
    """Gaussian 16's input page: coordinate modifications (ModRedundant), then the basis (Gen), then SCRF=Read."""
    task = {"type": "scan", "scan": {"coordinate": {"type": "distance", "atoms": [1, 2]}, "start": 0.9572, "stop": 1.9572, "steps": 10}}
    text = _text({"method": "HF", "basis": "def2-SVPD", "solventModel": "smd", "solvent": "bromobenzene"}, task)
    assert text.index("B 1 2 S 10") < text.index("****") < text.index("Eps=")
    assert text.endswith("\n\n")


# ------------------------------------------------------------------------------------------------ scans


def _distance(x: np.ndarray, i: int, j: int) -> float:
    return float(np.linalg.norm(x[i] - x[j]))


def _scan(kind: str, atoms: list[int], start: float) -> dict[str, Any]:
    return {"type": "scan", "scan": {"coordinate": {"type": kind, "atoms": atoms}, "start": start, "stop": start + 1, "steps": 4}}


def test_a_scan_starts_where_it_was_asked_to() -> None:
    """Gaussian's scan has no starting value, so the structure is set to the first value, as GaussView sets it."""
    x = np.array(gaussian_io.scan_start(WATER, WATER_BONDS, _scan("distance", [1, 2], 1.2)))
    assert _distance(x, 0, 1) == pytest.approx(1.2, abs=1e-9)
    assert np.allclose(x[[0, 2]], np.array(WATER)[[0, 2]])  # the bond's far side (one H) moved, nothing else
    x = np.array(gaussian_io.scan_start(WATER, WATER_BONDS, _scan("angle", [2, 1, 3], 120.0)))
    assert gaussian_io._angle(x, 1, 0, 2) == pytest.approx(120.0, abs=1e-9)
    assert _distance(x, 0, 2) == pytest.approx(_distance(np.array(WATER), 0, 2), abs=1e-12)  # turned, not stretched
    already = math.dist(WATER[0], WATER[1])
    assert gaussian_io.scan_start(WATER, WATER_BONDS, _scan("distance", [1, 2], already)) == WATER  # already there
    assert gaussian_io.scan_start(WATER, WATER_BONDS, {"type": "energy"}) == WATER


def _ethane() -> tuple[list[list[float]], list[tuple[int, int]]]:
    from rdkit import Chem
    from rdkit.Chem import AllChem

    mol = Chem.AddHs(Chem.MolFromSmiles("CC"))
    AllChem.EmbedMolecule(mol, randomSeed=11)
    AllChem.MMFFOptimizeMolecule(mol)
    coords = mol.GetConformer().GetPositions().tolist()
    return coords, [(b.GetBeginAtomIdx(), b.GetEndAtomIdx()) for b in mol.GetBonds()]


def test_a_dihedral_scan_turns_the_far_group() -> None:
    coords, bonds = _ethane()  # C0, C1, H2-H4 on C0, H5-H7 on C1
    x0 = np.array(coords)
    for target in (60.0, -120.0, 180.0):
        x = np.array(gaussian_io.scan_start(coords, bonds, _scan("dihedral", [3, 1, 2, 6], target)))
        assert (gaussian_io._dihedral(x, 2, 0, 1, 5) - target + 180) % 360 - 180 == pytest.approx(0.0, abs=1e-9)
        assert np.allclose(x[[0, 1, 2, 3, 4]], x0[[0, 1, 2, 3, 4]])  # the near methyl and the axis stay
        for h in (5, 6, 7):  # the far methyl turns as a whole
            assert _distance(x, 1, h) == pytest.approx(_distance(x0, 1, h), abs=1e-12)


def test_in_a_ring_only_the_last_atom_moves() -> None:
    from rdkit import Chem
    from rdkit.Chem import AllChem

    mol = Chem.AddHs(Chem.MolFromSmiles("C1CC1"))
    AllChem.EmbedMolecule(mol, randomSeed=5)
    coords = mol.GetConformer().GetPositions().tolist()
    bonds = [(b.GetBeginAtomIdx(), b.GetEndAtomIdx()) for b in mol.GetBonds()]
    x = np.array(gaussian_io.scan_start(coords, bonds, _scan("distance", [1, 2], 1.8)))
    assert _distance(x, 0, 1) == pytest.approx(1.8, abs=1e-9)
    moved = [i for i in range(len(coords)) if not np.allclose(x[i], coords[i])]
    assert moved == [1]
    assert gaussian_io._far_side(3, [(0, 1), (1, 2), (2, 0)], 0, 1, 1) == {1}
    assert gaussian_io._far_side(4, [(0, 1), (1, 2), (1, 3)], 0, 1, 1) == {1, 2, 3}
    assert gaussian_io._far_side(4, [(0, 1), (1, 2), (2, 3)], 0, 2, 2) == {2}  # 1,3: one molecule, not bonded
    assert gaussian_io._far_side(5, [(0, 1), (2, 3), (3, 4)], 1, 3, 3) == {2, 3, 4}  # another molecule moves whole


def test_a_distance_between_two_molecules_moves_the_second_whole() -> None:
    """A water dimer's hydrogen bond O–H···O set to 2.0 Å: the second molecule moves without changing shape."""
    dimer = [*WATER, [0.0, 2.3, -0.9], [0.0, 2.3, 0.05], [0.9, 2.6, -1.2]]
    bonds = [*WATER_BONDS, (3, 4), (3, 5)]
    x = np.array(gaussian_io.scan_start(dimer, bonds, _scan("distance", [2, 4], 2.0)))
    assert _distance(x, 1, 3) == pytest.approx(2.0, abs=1e-9)
    assert np.allclose(x[:3], np.array(dimer)[:3])
    shift = x[3:] - np.array(dimer)[3:]
    assert np.allclose(shift, shift[0], atol=1e-12) and np.linalg.norm(shift[0]) > 0.1  # a rigid move


def test_the_written_structure_and_scan_line_agree() -> None:
    task = _scan("distance", [1, 2], 1.2)
    coords = gaussian_io.scan_start(WATER, WATER_BONDS, task)
    text = _text({"method": "HF", "basis": "STO-3G"}, task, coords=coords)
    atoms = np.array([[float(v) for v in line.split()[1:]] for line in text.split("\n\n")[2].splitlines()[1:]])
    assert math.dist(atoms[0], atoms[1]) == pytest.approx(1.2, abs=1e-7)
    assert "B 1 2 S 4 0.250000" in text


# ------------------------------------------------------------------------------------------------ stability (loop 54)


def _steps(settings: dict[str, Any], task: dict[str, Any], **kwargs: Any) -> list[str]:
    text = gaussian_io.write_input(["O", "H", "H"], WATER, Settings.from_payload(settings), {"population": [], **task}, **kwargs)
    return text.split("--Link1--\n")


def _route_line(step: str) -> str:
    return next(line for line in step.splitlines() if line.startswith("#"))


@pytest.mark.parametrize(("settings", "scf"), [
    ({"method": "B3LYP", "basis": "6-31G(d)"}, "B3LYP/6-31G(d)"),
    ({"method": "B3LYP", "basis": "6-31G(d)", "reference": "unrestricted"}, "UB3LYP/6-31G(d)"),
    ({"method": "HF", "basis": "STO-3G"}, "HF/STO-3G"),
    ({"method": "MP2", "basis": "6-31G(d)", "frozenCore": False}, "HF/6-31G(d)"),
    ({"method": "CCSD(T)", "basis": "cc-pVTZ", "reference": "unrestricted"}, "UHF/cc-pVTZ"),
    ({"method": "B2PLYP", "basis": "6-31G(d)", "frozenCore": False}, "B2PLYP/6-31G(d)"),
])
def test_the_input_tests_stability_first_as_the_workspace_does(settings: dict[str, Any], scf: str) -> None:
    """The workspace tests the SCF at the starting structure for a lower solution of the same kind and starts the job
    from it (the default); the input does the same: Stable=(Opt,Int) on the SCF the method stands on, then the job
    with Guess=Read, the two sharing a checkpoint."""
    first, job = _steps(settings, {"type": "opt", "frequencies": True}, title="water")
    stability = _route_line(first).split()
    assert stability[:5] == ["#P", scf, "Stable=(Opt,Int)", "Int=UltraFine", "SCF=Tight"] and len(stability) == 7  # and 5D 7F or 6D 10F
    assert first.startswith("%chk=water.chk\n") and job.startswith("%chk=water.chk\n")
    words = _route_line(job).split()
    assert words[2] == "Guess=Read" and "Opt" in words and "Freq" in words and "Stable" not in " ".join(words)
    assert first.split("\n\n")[2] == job.split("\n\n")[2]  # the same structure in both


def test_no_stability_step_where_there_is_none_to_write() -> None:
    assert len(_steps({"method": "B3LYP", "basis": "6-31G(d)", "stable": False}, {"type": "energy"})) == 1
    # Gaussian's stability options are for restricted and unrestricted wavefunctions, not restricted open-shell ones.
    rohf = _steps({"method": "HF", "basis": "STO-3G", "reference": "restricted-open", "charge": 1, "multiplicity": 2}, {"type": "energy"})
    assert len(rohf) == 1 and "Stable" not in rohf[0] and "Guess=Read" not in rohf[0]


def test_every_step_carries_what_its_scf_needs() -> None:
    """Gen basis and a generic solvent in both steps (each reads its own input); ModRedundant and isotopes where they
    belong; further charge fits after the job."""
    task = {"type": "scan", "scan": {"coordinate": {"type": "distance", "atoms": [1, 2]}, "start": 0.9578, "stop": 1.9578, "steps": 4}}
    first, job = _steps({"method": "B3LYP", "basis": "def2-SVPD", "solventModel": "smd", "solvent": "bromobenzene"}, task)
    for step in (first, job):
        assert step.count("****") == 2 and "Eps=" in step and "SCRF=(SMD,Solvent=Generic,Read)" in step
    assert "S 4" not in first and "B 1 2 S 4" in job
    steps = _steps({"method": "B3LYP", "basis": "6-31G(d)"}, {"type": "energy", "population": ["npa", "mk"]}, isotopes=[None, 2, None])
    assert ["Stable=(Opt,Int)" in step for step in steps] == [True, False, False]
    assert "Pop=NPA" in _route_line(steps[1]) and "Pop=MK" in _route_line(steps[2])
    assert "H(Iso=2)" in steps[0] and "H(Iso=2)" in steps[1]
