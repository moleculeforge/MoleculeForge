"""Results read back from Gaussian outputs, against what each file says (audit loop 55).

Checked against real Gaussian 16 outputs (cclib's own regression files, read locally and not redistributed), the
import gave a CCSD(T) job the MP4(SDQ) energy it printed on the way, a formatted checkpoint its Hartree–Fock energy
(33 kcal/mol from the CCSD(T) one the file states), a double hybrid its SCF part, every DFT job the level
"B/3/L/Y/P" (the functional joined character by character) and every formatted checkpoint "/STO-3G"; it read an
input of several job steps, as every input MoleculeForge exports is, as one optimisation of all the steps'
structures, at the level of the charge step that re-read the checkpoint; and it read no ESP charges, NMR shieldings
or polarisability that Gaussian printed.

The fixtures in tests/fixtures/gaussian/ are written in Gaussian 16's layout for these tests (each says so; no
Gaussian run produced them). Values must come back exactly as the files print them.
"""

from __future__ import annotations

import math
import time
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from mfcompute.qc import gaussian_io, gaussian_log
from mfcompute.qc.gaussian_log import Archive, Fchk, Point, Step
from mfcompute.qc.scf import BOHR

FIXTURES = Path(__file__).resolve().parents[2] / "fixtures" / "gaussian"


def text(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


def read(name: str, body: str | None = None) -> dict:
    return gaussian_io.read_output(text(name) if body is None else body, name)


def codes(result: dict) -> list[str]:
    return [w["code"] for w in result["warningCodes"]]


# -- energies and levels as the job states them ---------------------------------------------------------------


def test_a_coupled_cluster_job_gives_its_ccsd_t_energy_not_the_mp4_it_printed_on_the_way() -> None:
    out = read("ccsdt-water.log")
    assert out["level"] == "RCCSD(T)-FC/STO-3G"
    # The archive lists CCSD(T)=-75.0163783 (7 decimals); the body printed -0.75016378288D+02, and that is taken.
    assert out["energy"] == {"total": -75.016378288, "scf": -74.9629466565}
    assert out["warnings"] == []


def test_a_formatted_checkpoint_gives_its_total_energy_and_names_its_level() -> None:
    out = read("water-ccsdt.fchk")
    assert out["level"] == "RCCSD(T)-FC/STO-3G"
    assert out["energy"]["total"] == pytest.approx(-75.016378288, abs=1e-12)
    assert out["energy"]["scf"] == pytest.approx(-74.9629466565, abs=1e-12)


def test_an_excited_state_checkpoint_gives_the_ground_state_energy() -> None:
    # Gaussian lists the excited state it followed ("CIS Energy", TD-DFT's too) and makes it the Total Energy.
    td = Fchk("SP", "RB3LYP TD-FC", "6-31G(d)", [("SCF Energy", -382.30826660), ("CIS Energy", -382.11220528),
                                               ("Total Energy", -382.11220528)])
    assert gaussian_io._fchk_energy(td, excited=True) == {"total": -382.30826660, "scf": -382.30826660}
    # CIS(D): its ground state is MP2, listed before the CIS and CIS-MP2 excited-state energies.
    cisd = Fchk("SP", "RCIS-FC", "STO-3G", [("SCF Energy", -74.9643288), ("MP2 Energy", -75.0022821),
                                          ("CIS-MP2 Energy", -74.6308293), ("CIS Energy", -74.5903205),
                                          ("Total Energy", -74.6308293)])
    assert gaussian_io._fchk_energy(cisd, excited=True)["total"] == -75.0022821
    assert gaussian_io._fchk_energy(td, excited=False)["total"] == -382.11220528


def test_a_double_hybrid_total_is_the_one_its_e2_line_prints() -> None:
    out = read("b2plypd3-water.log")
    assert out["level"] == "RB2PLYPD3-FC/6-31G(d)"
    assert out["energy"] == {"total": -76.35593894950, "scf": -76.285512436}
    # The E2 line decides even where the archive entry lists only the SCF part.
    step = gaussian_log.read(text("b2plypd3-water.log"), 3).result
    assert step.archive is not None
    step.archive.energies = [e for e in step.archive.energies if e[0] == "HF"]
    assert gaussian_io._final(step)[1:] == ("DH", -76.35593894950, "B2PLYPD3")  # type: ignore[index]


def test_an_energy_only_the_archive_lists_is_taken_from_it() -> None:
    # QCISD(T) prints no line the step reader knows; the archive entry names it, to 7 decimals.
    point = Point(None, None, {"SCF": -74.9629466565, "MP2": -75.0009, "CORR": -75.0162})
    step = Step(points=[point], archive=Archive("SP", "RQCISD(T)-FC", "STO-3G",
                                                [("HF", -74.9629467), ("QCISD", -75.0162), ("QCISD(T)", -75.0170113)]))
    assert gaussian_io._final(step) == (point, "", -75.0170113, "QCISD(T)")


def test_a_composite_method_gives_its_0_k_energy() -> None:
    body = "\n".join([" SCF Done:  E(RB3LYP) =  -76.4089533000     A.U. after    9 cycles",
                      " CBS-QB3 (0 K)=        -76.337412 CBS-QB3 Energy=          -76.334576",
                      " CBS-QB3 Enthalpy=     -76.333632 CBS-QB3 Free Energy=     -76.355037"])
    log = gaussian_log.read(body, 3)
    assert log.result.composite == ("CBS-QB3", -76.337412)
    assert gaussian_io._gaussian_energy(log) == {"total": -76.337412, "scf": -76.4089533}
    assert gaussian_io._level({}, log, None) == "CBS-QB3"
    g4 = gaussian_log.read(" SCF Done:  E(RB3LYP) =  -76.40  A.U.\n G4(0 K)=            -76.382609 G4 Energy=              -76.379773\n", 3)
    assert g4.result.composite == ("G4", -76.382609)


@pytest.mark.parametrize(("meta", "level"), [
    ({"methods": ["DFT"], "functional": "B3LYP", "basis_set": "6-31G(d)"}, "B3LYP/6-31G(d)"),  # was "B/3/L/Y/P/6-31G(d)"
    ({"methods": ["HF", "MP2", "MP3", "MP4", "CCSD", "CCSD-T"], "basis_set": "STO-3G"}, "CCSD(T)/STO-3G"),
    ({"methods": ["DFT", "MP2", "MP3", "MP4", "MP5"], "functional": "HF", "basis_set": "STO-3G"}, "MP5/STO-3G"),
    ({"methods": ["HF"]}, "HF"),
    ({}, ""),
])
def test_the_level_cclib_reads_is_its_method_or_functional(meta: dict, level: str) -> None:
    assert gaussian_io._cclib_level(meta) == level


def test_another_programs_coupled_cluster_energy_beats_the_mp2_it_printed() -> None:
    # cclib's eV: Psi4 and Q-Chem CCSD(T) outputs list MP2 too; the old import took it.
    data = SimpleNamespace(scfenergies=np.array([-2039.88]), mpenergies=np.array([[-2040.91, -2041.20]]),
                           ccenergies=np.array([-2041.33]))
    energy, kind = gaussian_io._cclib_energy(data)
    assert kind == "cc" and energy is not None
    assert energy["total"] == pytest.approx(gaussian_io._hartree(-2041.33), abs=1e-12)
    energy, kind = gaussian_io._cclib_energy(SimpleNamespace(scfenergies=np.array([-2039.88]),
                                                             mpenergies=np.array([[-2040.91, -2041.20]])))
    assert kind == "mp" and energy is not None and energy["total"] == pytest.approx(gaussian_io._hartree(-2041.20))


# -- files of several job steps, as MoleculeForge exports them ------------------------------------------------

STEPS = [[[0.0, 0.0, 0.1196], [0.0, 0.761, -0.4785], [0.0, -0.761, -0.4785]],
         [[0.0, 0.0, 0.1201], [0.0, 0.7629, -0.4803], [0.0, -0.7629, -0.4803]],
         [[0.0, 0.0, 0.1203], [0.0, 0.7634, -0.481], [0.0, -0.7634, -0.481]]]


def test_a_file_of_several_steps_is_read_from_the_step_that_computed_each_result() -> None:
    out = read("multistep-water.log")
    # The frequency step's level and energy, not "RB3LYP/ChkBas" from the charge step that re-read the checkpoint.
    assert out["level"] == "RB3LYP/6-31G(d)"
    assert out["energy"] == {"total": -76.4089533, "scf": -76.4089533}
    # The optimisation's three structures, each with its own energy: not the stability step's, nor the
    # frequency job's "Step number 1" (its check that the structure is stationary), nor the charge step's.
    opt = out["optimization"]
    assert opt == {"kind": "minimum", "converged": True, "steps": 3, "coordinates": STEPS,
                   "energies": [-76.408945678, -76.408952301, -76.4089533]}
    # Merz–Kollman charges from the charge step, with the fit Gaussian reports.
    assert out["charges"]["mk"] == {"charges": [-0.794101, 0.39705, 0.397051], "rms": 0.00169, "rrms": 0.10247,
                                    "points": 337}
    assert out["warnings"] == []


def test_thermochemistry_is_read_as_gaussian_printed_it_with_the_table_in_si() -> None:
    th = read("multistep-water.log")["thermochemistry"]
    assert {k: th[k] for k in ("temperature", "pressure", "symmetryNumber", "zeroPointCorrection",
                               "thermalEnergyCorrection", "thermalEnthalpyCorrection", "thermalGibbsCorrection",
                               "sumZeroPoint", "sumThermalEnergy", "sumEnthalpy", "sumGibbs")} == {
        "temperature": 298.15, "pressure": 1.0, "symmetryNumber": 2, "zeroPointCorrection": 0.021159,
        "thermalEnergyCorrection": 0.023994, "thermalEnthalpyCorrection": 0.024938, "thermalGibbsCorrection": 0.003496,
        "sumZeroPoint": -76.387794, "sumThermalEnergy": -76.384959, "sumEnthalpy": -76.384015, "sumGibbs": -76.405457}
    # kcal/mol and cal/(mol K) as printed, kept as the workspace's own thermochemistry keeps them: kJ/mol, J/(mol K).
    assert th["entropy"]["total"] == pytest.approx(45.127 * 4.184, abs=1e-9)
    assert th["entropy"]["translational"] == pytest.approx(34.608 * 4.184, abs=1e-9)
    assert th["heatCapacityCv"]["total"] == pytest.approx(6.009 * 4.184, abs=1e-9)
    assert th["thermalEnergy"]["total"] == pytest.approx(15.056 * 4.184, abs=1e-9)


def test_a_frequency_job_is_no_optimisation_and_an_optimisation_is_one() -> None:
    def step(job: str | None, trajectory: list[int], irc: bool = False) -> Step:
        archive = Archive(job, "RB3LYP", "6-31G(d)", []) if job else None
        return Step(trajectory=trajectory, archive=archive, irc=irc)

    assert not step("Freq", [0]).optimised
    assert not step("SP", [0]).optimised
    assert all(step(job, [0, 1]).optimised for job in ("FOpt", "POpt", "FTS", "Scan"))
    assert step(None, [0, 1, 2]).optimised and not step(None, [0]).optimised  # a file that ends before its archive
    assert not step("FOpt", [0, 1], irc=True).optimised


def test_an_optimisation_profile_is_at_the_methods_own_level() -> None:
    out = read("mp2-opt-water.log")
    assert out["level"] == "RMP2-FC/STO-3G"
    assert out["energy"]["total"] == -75.0022821275
    assert out["optimization"]["energies"] == [-75.0009, -75.0019771102, -75.0022821275]
    assert out["optimization"]["converged"] is True and out["warnings"] == []


def test_a_profile_falls_back_to_scf_energies_and_says_so() -> None:
    # A method whose step energies no line gives (QCISD(T): only the archive entry names it).
    log = gaussian_log.read(text("mp2-opt-water.log"), 3)
    path = log.path
    assert path is not None and path.archive is not None
    path.archive.energies = [("HF", -74.9643288), ("QCISD(T)", -75.0170113)]
    out: dict = {}
    notes = gaussian_io.Notes()
    gaussian_io._gaussian_path(log, None, 3, out, notes)
    assert out["optimization"]["energies"] == [-74.9629466565, -74.96421033, -74.9643287914]
    assert notes.codes == [{"code": "importStepEnergiesScf", "params": {"method": "QCISD(T)"}}]


def test_a_file_that_ends_before_gaussians_normal_end_says_so() -> None:
    body = text("mp2-opt-water.log")
    unfinished = body[: body.index(" Optimization completed.")]
    out = read("mp2-opt-water.log", unfinished)
    assert set(codes(out)) == {"importIncomplete", "importNotConverged"}
    assert out["optimization"]["energies"] == [-75.0009, -75.0019771102, -75.0022821275]
    failed = body + " Error termination via Lnk1e in /g16/l9999.exe at Fri Dec 18 10:01:00 2026.\n"
    assert codes(read("mp2-opt-water.log", failed)) == ["importIncomplete"]


ORCA = "\n".join([
    "                                 *****************",
    "                                 * O   R   C   A *",
    "                                 *****************",
    "                       Program Version 5.0.4 -  RELEASE  -",
    "---------------------------------",
    "CARTESIAN COORDINATES (ANGSTROEM)",
    "---------------------------------",
    "  O      0.000000    0.000000    0.117300",
    "  H      0.000000    0.757200   -0.469200",
    "  H      0.000000   -0.757200   -0.469200",
    "",
    "-------------------------   --------------------",
    "FINAL SINGLE POINT ENERGY       -74.962946656",
    "-------------------------   --------------------",
    "",
])


def test_another_programs_file_that_ends_before_its_normal_end_says_so() -> None:
    # cclib records the end of programs that print one (ORCA's last line is its total run time); FChk and Molcas
    # files never say, and are never called unfinished.
    finished = ORCA + "\n                             ****ORCA TERMINATED NORMALLY****\nTOTAL RUN TIME: 0 days 0 hours 0 minutes 1 seconds 500 msec\n"
    assert codes(gaussian_io.read_output(ORCA, "water.out")) == ["importIncomplete"]
    assert codes(gaussian_io.read_output(finished, "water.out")) == []
    assert "importIncomplete" not in codes(read("water-ccsdt.fchk"))


@pytest.mark.parametrize("line_end", ["\r\n", "\r"])
def test_an_output_written_on_windows_is_read_like_any_other(line_end: str) -> None:
    """Audit round 60: no output of ORCA for Windows could be opened, since cclib takes the end of its first table for a row."""
    assert gaussian_io.read_output(ORCA.replace("\n", line_end), "water.out") == gaussian_io.read_output(ORCA, "water.out")
    log = text("mp2-opt-water.log")
    assert read("mp2-opt-water.log", log.replace("\n", line_end)) == read("mp2-opt-water.log", log)


def test_a_path_with_letters_of_another_character_set_does_not_matter() -> None:
    """What the file dialogs hand on where a user's name is written in an old Windows code page."""
    log = " Input=C:\\Users\\\ufffd\ufffd\ufffd\\water.gjf\n" + text("mp2-opt-water.log")
    assert read("mp2-opt-water.log", log) == read("mp2-opt-water.log", text("mp2-opt-water.log"))


def test_a_scan_is_read_as_a_scan_of_its_coordinate() -> None:
    points = [Point([8, 1, 1], STEPS[k], {"SCF": -76.4 - k / 100}) for k in range(3)]
    data = SimpleNamespace(scannames=["D(3,4,9,10)"], scanparm=[[180.0, -150.0, -120.0]])
    scan = gaussian_io._scan(data, points, [True, True, False], [-1.0, -0.9, -0.8], natom=20)
    assert scan == {"coordinate": {"type": "dihedral", "atoms": [3, 4, 9, 10]},
                    "points": [{"value": v, "energy": e, "converged": ok, "coordinates": STEPS[k]}
                               for k, (v, e, ok) in enumerate(zip([180.0, -150.0, -120.0], [-1.0, -0.9, -0.8],
                                                                  [True, True, False], strict=True))]}
    assert gaussian_io._scan(data, points, [True] * 3, [-1.0] * 3, natom=9) is None  # atom 10 of 9
    assert gaussian_io._scan(SimpleNamespace(scannames=["A"], scanparm=[[1, 2, 3]]), points, [True] * 3,
                             [-1.0] * 3, natom=20) is None  # a Z-matrix variable names no atoms
    assert gaussian_io._scan(data, points[:2], [True] * 2, [-1.0] * 2, natom=20) is None  # 3 values, 2 points


# -- properties Gaussian printed that cclib does not read -----------------------------------------------------


def test_nmr_shieldings_are_read_with_their_anisotropies_and_eigenvalues() -> None:
    nmr = read("nmr-water.log")["nmr"]
    assert nmr["reference"] is None
    assert nmr["atoms"] == [
        {"atom": 0, "symbol": "O", "isotropic": 357.8234, "anisotropy": 44.1207,
         "eigenvalues": [316.4291, 370.5713, 386.4698], "shift": None},
        {"atom": 1, "symbol": "H", "isotropic": 31.9105, "anisotropy": 17.5022,
         "eigenvalues": [26.6745, 26.48, 43.577], "shift": None},
        # An "Eigenvalues:" line further on (rotational constants) is not the shielding's.
        {"atom": 2, "symbol": "H", "isotropic": 31.9105, "anisotropy": 17.5022,
         "eigenvalues": [26.6745, 26.48, 43.577], "shift": None}]


def test_gaussian_03s_nmr_layout_is_read_too() -> None:
    body = text("nmr-water.log").replace(" SCF GIAO Magnetic shielding tensor (ppm):", " Magnetic shielding (ppm):")
    body = "\n".join(line for line in body.splitlines() if "Eigenvalues:" not in line)
    atoms = read("nmr-water.log", body)["nmr"]["atoms"]
    assert [a["isotropic"] for a in atoms] == [357.8234, 31.9105, 31.9105]
    assert all("eigenvalues" not in a for a in atoms)


def test_the_polarisability_gaussian_printed_is_read() -> None:
    p = read("nmr-water.log")["polarizability"]
    assert p["tensor"] == [[1.20335, 0.0, 0.0], [0.0, 7.05215, 0.0], [0.0, 0.0, 3.93618]]
    assert p["isotropic"] == pytest.approx((1.20335 + 7.05215 + 3.93618) / 3, abs=1e-12)
    diag = (1.20335 - 7.05215) ** 2 + (7.05215 - 3.93618) ** 2 + (3.93618 - 1.20335) ** 2
    assert p["anisotropy"] == pytest.approx(math.sqrt(diag / 2), abs=1e-12)
    assert p["isotropicA3"] == pytest.approx(p["isotropic"] * BOHR**3, abs=1e-12)


@pytest.mark.parametrize(("radii", "scheme"), [(" Merz-Kollman atomic radii used.", "mk"),
                                               (" Breneman (CHELPG) radii used.", "chelpg")])
def test_esp_charges_are_named_by_the_radii_gaussian_used(radii: str, scheme: str) -> None:
    body = text("multistep-water.log").replace(" Merz-Kollman atomic radii used.", radii)
    charges = read("multistep-water.log", body)["charges"]
    assert set(charges) == {"mulliken", scheme}
    assert charges[scheme]["charges"] == [-0.794101, 0.39705, 0.397051]


def test_esp_charges_of_another_scheme_are_not_named_as_one_of_ours() -> None:
    body = text("multistep-water.log").replace(" Merz-Kollman atomic radii used.",
                                               " Generate Potential Derived Charges using the Hu-Lu-Yang model:")
    assert set(read("multistep-water.log", body)["charges"]) == {"mulliken"}


def test_an_esp_table_of_another_length_is_left_out() -> None:
    body = text("multistep-water.log").replace("     3  H    0.397051\n", "")
    assert "mk" not in read("multistep-water.log", body)["charges"]


def test_each_optimisation_step_is_paired_with_its_own_first_energy() -> None:
    # A gradient taken numerically (CCSD(T), say) computes the energy again at displaced structures after each step's
    # own: the step's energy is the first one after the step before it, not the last.
    lines: list[str] = []
    for line in text("mp2-opt-water.log").splitlines():
        lines.append(line)
        if "EUMP2" in line:
            lines += [" SCF Done:  E(RHF) =  -74.9000000000     A.U. after    5 cycles",
                      " E2 =    -0.1000000000D+00 EUMP2 =    -0.75000000000000D+02"]
    out = read("mp2-opt-water.log", "\n".join(lines) + "\n")
    assert out["optimization"]["energies"] == [-75.0009, -75.0019771102, -75.0022821275]
    assert out["optimization"]["steps"] == 3
    assert out["energy"] == {"total": -75.0022821275, "scf": -74.9643287914} and out["warnings"] == []


def test_a_numerical_frequency_job_gives_its_structures_own_energy() -> None:
    # Freq=Numer computes the SCF again at displaced structures after the structure's own; the archive names the
    # structure's energy, and its SCF is the first.
    point = Point(None, None, {"SCF": -76.4089533})
    displaced = [Point(None, None, {"SCF": -76.4089533 + d}) for d in (2e-5, 3e-5, -1e-5)]
    step = Step(points=[point, *displaced], archive=Archive("Freq", "RB3LYP", "6-31G(d)", [("HF", -76.4089533)]))
    log = gaussian_log.Log(steps=[step], normal=True, esp={}, shieldings=None, thermo=None)
    assert gaussian_io._gaussian_energy(log) == {"total": -76.4089533, "scf": -76.4089533}


def test_only_per_atom_charge_schemes_are_kept() -> None:
    data = SimpleNamespace(atomcharges={"mulliken": [-0.4, 0.2, 0.2], "mulliken_sum": [0.0, 0.0, 0.0],
                                        "natural": [-0.9, 0.45, 0.45], "chelpg": [-0.8, 0.4, 0.4],
                                        "lowdin": [-0.3, 0.3]})
    assert gaussian_io._charges(data, None, 3) == {"mulliken": [-0.4, 0.2, 0.2], "npa": [-0.9, 0.45, 0.45],
                                                   "chelpg": {"charges": [-0.8, 0.4, 0.4]}}


# -- a file is anyone's ---------------------------------------------------------------------------------------


def test_numbers_that_are_no_finite_numbers_are_left_out() -> None:
    assert [gaussian_log.number(v) for v in ("-0.75016378288D+02", "1.5E-3", "NaN", "inf", "******", "")] == [
        -75.016378288, 0.0015, None, None, None, None]
    body = text("ccsdt-water.log").replace("CCSD(T)= -0.75016378288D+02", "CCSD(T)= NaN")
    body = body.replace("Isotropic", "Isotropic")
    out = read("ccsdt-water.log", body)
    assert math.isfinite(out["energy"]["total"])


def test_an_archive_entry_that_never_ends_does_not_swallow_the_file() -> None:
    lines = text("mp2-opt-water.log").splitlines()
    start = next(i for i, line in enumerate(lines) if line.startswith(" 1\\1\\"))
    end = next(i for i in range(start, len(lines)) if "@" in lines[i])
    # The entry loses its end, then the file goes on: the reader still sees what follows.
    broken = "\n".join([*lines[:end], "", *lines[end + 1:]]) + "\n"
    log = gaussian_log.read(broken, 3)
    assert log.normal is True


def test_long_lines_and_large_files_are_read_in_time() -> None:
    hostile = " " + "E2(" * 200_000 + "\n" + " (0 K)=" * 100_000 + "\n" + " SCF Done:  E(RHF) =  -1.0  A.U.\n" * 20_000
    started = time.perf_counter()
    log = gaussian_log.read(hostile, 3)
    assert time.perf_counter() - started < 5
    assert len(log.result.points) == 20_000
