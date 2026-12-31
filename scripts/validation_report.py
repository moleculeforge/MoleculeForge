#!/usr/bin/env python3
"""Generate docs/VALIDATION_REPORT.md from the real compute sidecar (spec §8 / §13 D6).

Every number in the report is computed here, through the same JSON-RPC calls the desktop app
makes: SMILES → chem.convertFormat → chem.repairGeometry → sim.properties (standard level).
Each molecule is computed twice in fresh processes to demonstrate reproducibility. The quantum
workspace (qc.run) is checked against the Gaussian 16 energies in tests/fixtures/gaussian-parity.json, and
heavy water against water (both engines) against the Teller–Redlich product rule.

    compute/.venv/bin/python scripts/validation_report.py
"""

from __future__ import annotations

import itertools
import json
import math
import platform
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tests"))
from conftest import Sidecar  # noqa: E402

BOND_TOL, ANGLE_TOL, DIPOLE_TOL = 0.03, 2.0, 0.3
# name, SMILES, MW, dipole (D), bonds {(a, b, order): Å}, angles {(a, centre, b): °}
REFERENCE = [
    ("Water", "O", 18.015, 1.85, {("H", "O", "single"): 0.958}, {("H", "O", "H"): 104.5}),
    ("Methane", "C", 16.043, 0.0, {("C", "H", "single"): 1.087}, {("H", "C", "H"): 109.47}),
    ("Ammonia", "N", 17.031, 1.47, {("H", "N", "single"): 1.012}, {("H", "N", "H"): 106.7}),
    ("Benzene", "c1ccccc1", 78.11, 0.0, {("C", "C", "aromatic"): 1.39, ("C", "H", "single"): 1.09},
     {("C", "C", "C"): 120.0, ("C", "C", "H"): 120.0}),
    ("Carbon dioxide", "O=C=O", 44.009, 0.0, {("C", "O", "double"): 1.16}, {("O", "C", "O"): 180.0}),
    ("Ethene", "C=C", 28.054, 0.0, {("C", "C", "double"): 1.33}, {}),
    ("Ethyne", "C#C", 26.038, 0.0, {("C", "C", "triple"): 1.20}, {("C", "C", "H"): 180.0}),
    ("Ethane", "CC", 30.070, 0.0, {("C", "C", "single"): 1.54}, {}),
    ("Methanol", "CO", 32.042, None, {}, {}),
    ("Ethanol", "CCO", 46.069, None, {}, {}),
]


def measure(molecule: dict[str, Any]) -> tuple[dict[tuple[str, str, str], list[float]], dict[tuple[str, str, str], list[float]]]:
    pos = {a["i"]: np.array([a["x"], a["y"], a["z"]]) for a in molecule["atoms"]}
    el = {a["i"]: a["el"] for a in molecule["atoms"]}
    bonds: dict[tuple[str, str, str], list[float]] = {}
    nb: dict[int, list[int]] = {i: [] for i in pos}
    for b in molecule["bonds"]:
        a1, a2 = sorted((el[b["a"]], el[b["b"]]))
        bonds.setdefault((a1, a2, b["order"]), []).append(float(np.linalg.norm(pos[b["a"]] - pos[b["b"]])))
        nb[b["a"]].append(b["b"])
        nb[b["b"]].append(b["a"])
    angles: dict[tuple[str, str, str], list[float]] = {}
    for c, ns in nb.items():
        for i, j in itertools.combinations(ns, 2):
            x, y = sorted((el[i], el[j]))
            u, v = pos[i] - pos[c], pos[j] - pos[c]
            angles.setdefault((x, el[c], y), []).append(
                math.degrees(math.acos(np.clip(u @ v / (np.linalg.norm(u) * np.linalg.norm(v)), -1, 1))))
    return bonds, angles


def run_once() -> dict[str, Any]:
    with tempfile.TemporaryDirectory() as tmp:
        client = Sidecar(Path(tmp))
        try:
            caps = client.call("system.capabilities", {})
            out: dict[str, Any] = {"caps": caps}
            for name, smiles, *_ in REFERENCE:
                started = time.perf_counter()
                molecule = client.molecule(smiles, name)
                repair = client.call("chem.repairGeometry", {"molecule": molecule})
                props = client.call("sim.properties", {"molecule": repair["molecule"], "level": "standard", "include": ["nocache"]})
                desc = client.call("chem.descriptors", {"molecule": repair["molecule"]})["properties"]
                out[name] = {"repair": repair, "props": props["properties"], "desc": desc, "seconds": time.perf_counter() - started}
            caffeine = client.call("chem.descriptors", {"molecule": client.molecule("Cn1cnc2c1c(=O)n(C)c(=O)n2C")})["properties"]
            peptide = client.call("chem.descriptors", {"molecule": client.molecule(
                "C[C@H](N)C(=O)" + "N[C@@H](C)C(=O)" * 8 + "N[C@@H](C)C(=O)O")})["properties"]
            out["lipinski"] = {"caffeine": caffeine["lipinski"]["value"], "deca-alanine": peptide["lipinski"]["value"]}
            benzene = client.molecule("C1=CC=CC=C1")
            out["aromatic"] = sum(1 for b in benzene["bonds"] if b["order"] == "aromatic")
            return out
        finally:
            client.close()


PARITY = json.loads((ROOT / "tests" / "fixtures" / "gaussian-parity.json").read_text(encoding="utf-8"))
FREQUENCIES = json.loads((ROOT / "tests" / "fixtures" / "gaussian-frequencies.json").read_text(encoding="utf-8"))
SUBSCRIPT = str.maketrans("0123456789", "₀₁₂₃₄₅₆₇₈₉")


def qc_parity() -> list[dict[str, Any]] | None:
    """Each Gaussian parity case as a single point through qc.run, at the reference geometry, with
    Gaussian's defaults (no stability analysis, as Gaussian runs none unless asked). None when this
    build has no PySCF."""
    with tempfile.TemporaryDirectory() as tmp:
        client = Sidecar(Path(tmp))
        try:
            if not client.call("system.capabilities", {})["engines"]["libraries"].get("pyscf"):
                return None
            out = []
            for case in PARITY["cases"]:
                molecule = {"id": case["formula"], "name": case["formula"], "bonds": [],
                            "atoms": [{"i": i, "el": el, "x": x, "y": y, "z": z} for i, (el, x, y, z) in enumerate(case["atoms"])]}
                settings = {"method": case["method"], "basis": case["basis"], "stable": False,
                            "frozenCore": bool(case["options"].get("frozenCore", True))}
                started = time.perf_counter()
                result = client.call("qc.run", {"molecule": molecule, "settings": settings,
                                                "task": {"type": "energy", "population": []}}, timeout=3600)
                out.append({"case": case, "energy": result["energy"]["total"], "seconds": time.perf_counter() - started})
            return out
        finally:
            client.close()


def qc_frequencies() -> list[dict[str, Any]] | None:
    """Each frequency case as a job of qc.run at the structure CCCBDB lists. None when this build has no PySCF."""
    with tempfile.TemporaryDirectory() as tmp:
        client = Sidecar(Path(tmp))
        try:
            if not client.call("system.capabilities", {})["engines"]["libraries"].get("pyscf"):
                return None
            out = []
            for case in FREQUENCIES["cases"]:
                molecule = {"id": case["formula"], "name": case["formula"], "bonds": [],
                            "atoms": [{"i": i, "el": el, "x": x, "y": y, "z": z} for i, (el, x, y, z) in enumerate(case["atoms"])]}
                vibrations = client.call("qc.run", {"molecule": molecule, "settings": {"method": case["method"], "basis": case["basis"],
                                                                                       "stable": False},
                                                    "task": {"type": "energy", "frequencies": True, "population": []}}, timeout=3600)["vibrations"]
                out.append({"case": case, "modes": sorted(zip(vibrations["frequencies"], vibrations["ir"], strict=True))})
            return out
        finally:
            client.close()


def _product_rule(xyz: np.ndarray, light: np.ndarray, heavy: np.ndarray) -> float:
    """Teller–Redlich: Π ν'/ν = [Π (m/m')³ · (M'/M)³ · I'a I'b I'c / Ia Ib Ic]^½ for a non-linear molecule."""
    def inertia(m: np.ndarray) -> float:
        r = xyz - (m @ xyz) / m.sum()
        return float(np.linalg.det(sum(mi * (np.dot(v, v) * np.eye(3) - np.outer(v, v)) for mi, v in zip(m, r, strict=True))))
    return math.sqrt(float(np.prod((light / heavy) ** 3)) * (heavy.sum() / light.sum()) ** 3 * inertia(heavy) / inertia(light))


def isotope_checks() -> list[dict[str, Any]]:
    """Heavy water against water. An isotopic pair's harmonic frequencies obey the Teller–Redlich product rule exactly,
    whatever the method, at a stationary point: the Quantum workspace at HF/STO-3G's minimum (optimised very tightly)
    and, where xtb is present, Simulate's GFN2-xTB, whose two optimisations stop at slightly different points."""
    water = [("O", 0.0, 0.0, 0.119662), ("H", 0.0, 0.761641, -0.478648), ("H", 0.0, -0.761641, -0.478648)]

    def molecule(atoms: list[tuple[str, float, float, float]], labels: list[int | None]) -> dict[str, Any]:
        return {"id": "w", "name": "water", "bonds": [{"a": 0, "b": 1, "order": "single"}, {"a": 0, "b": 2, "order": "single"}],
                "atoms": [{"i": i, "el": el, "x": x, "y": y, "z": z, "isotope": labels[i]} for i, (el, x, y, z) in enumerate(atoms)]}

    out: list[dict[str, Any]] = []
    with tempfile.TemporaryDirectory() as tmp:
        client = Sidecar(Path(tmp))
        try:
            caps = client.call("system.capabilities", {})
            settings = {"method": "HF", "basis": "STO-3G"}
            if caps["engines"]["libraries"].get("pyscf"):
                opt = client.call("qc.run", {"molecule": molecule(water, [None] * 3), "settings": settings,
                                             "task": {"type": "opt", "frequencies": True, "optimization": {"convergence": "verytight"}}},
                                  timeout=3600)
                xyz = np.array(opt["coordinates"])
                atoms = [(el, *c) for el, c in zip(opt["symbols"], opt["coordinates"], strict=True)]
                h2o = np.sort(opt["vibrations"]["frequencies"])
                light = np.array([15.9949146, 1.0078250, 1.0078250])
                for name, labels in (("D₂O", [None, 2, 2]), ("HDO", [None, 2, None])):
                    run = client.call("qc.run", {"molecule": molecule(atoms, labels), "settings": settings,
                                                 "task": {"type": "energy", "frequencies": True}}, timeout=3600)
                    heavy = np.array([2.0141018 if label else m for m, label in zip(light, labels, strict=True)])
                    thermo = run["thermochemistry"]
                    out.append({"pair": f"{name} / H₂O", "engine": "Quantum, HF/STO-3G at its minimum",
                                "frequencies": np.sort(run["vibrations"]["frequencies"]), "reference": h2o,
                                "ratio": float(np.prod(np.sort(run["vibrations"]["frequencies"]) / h2o)),
                                "rule": _product_rule(xyz, light, heavy), "tolerance": 1e-6,
                                "group": f"{thermo['pointGroup']}, σ = {thermo['symmetryNumber']}"})
            if caps["engines"].get("xtb", {}).get("available"):
                results = []
                for smiles in ("O", "[2H]O[2H]"):
                    mol = client.call("chem.convertFormat", {"source": "smiles", "target": "molecule", "data": smiles})["molecules"][0]
                    results.append(client.call("sim.properties", {"molecule": mol, "level": "standard", "include": ["nocache"]},
                                               timeout=3600)["properties"])
                light, heavy = np.array([15.999, 1.008, 1.008]), np.array([15.999, 2.014101778, 2.014101778])
                freqs = [np.sort(r["vibrationalFrequencies"]["value"]) for r in results]
                moments = [float(np.prod(r["principalMoments"]["value"])) for r in results]
                rule = math.sqrt(float(np.prod((light / heavy) ** 3)) * (heavy.sum() / light.sum()) ** 3 * moments[1] / moments[0])
                out.append({"pair": "D₂O / H₂O", "engine": "Simulate, GFN2-xTB", "frequencies": freqs[1], "reference": freqs[0],
                            "ratio": float(np.prod(freqs[1] / freqs[0])), "rule": rule, "tolerance": 2e-3,
                            "group": "σ = " + str(results[1]["rotationalSymmetryNumber"]["value"])})
        finally:
            client.close()
    return out


THERMO_HARTREE = (("zeroPointCorrection", "Zero-point correction"), ("thermalEnergyCorrection", "Thermal correction to energy"),
                  ("thermalEnthalpyCorrection", "Thermal correction to enthalpy"),
                  ("thermalGibbsCorrection", "Thermal correction to Gibbs energy"),
                  ("sumZeroPoint", "Electronic + zero-point energy"), ("sumThermalEnergy", "Electronic + thermal energy"),
                  ("sumEnthalpy", "Enthalpy"), ("sumGibbs", "Gibbs energy"))
THERMO_TABLE = (("thermalEnergy", "kcalPerMol", "E (thermal)", "kcal/mol"), ("heatCapacityCv", "cvCalPerMolK", "Cv", "cal/(mol K)"),
                ("entropy", "sCalPerMolK", "S", "cal/(mol K)"))


def thermo_checks() -> dict[str, Any] | None:
    """The workspace's thermochemistry (mfcompute.qc.vib) from the structure, frequencies and energy of a real Gaussian 16
    frequency job (tests/fixtures/gaussian-thermo-dvb.json), against every value Gaussian printed for it; None where
    PySCF, which gives the atomic masses, is missing."""
    try:
        import pyscf  # noqa: F401

        from mfcompute.qc import vib
        from mfcompute.qc.scf import BOHR
    except ImportError:
        return None
    job = json.loads((ROOT / "tests" / "fixtures" / "gaussian-thermo-dvb.json").read_text(encoding="utf-8"))
    ours = vib.thermochemistry(job["symbols"], np.asarray(job["coordinates"]) / BOHR, np.asarray(job["frequencies"]),
                               job["energy"], job["multiplicity"], temperature=job["temperature"], pressure_atm=job["pressure"])
    g = job["gaussian"]
    rows = [{"quantity": label, "unit": "Eh", "gaussian": g[key], "ours": ours[key], "digits": 6, "tolerance": 1e-6}
            for key, label in THERMO_HARTREE]
    for ours_key, g_key, label, unit in THERMO_TABLE:
        rows += [{"quantity": f"{label}, {part}", "unit": unit, "gaussian": value, "ours": ours[ours_key][part] / 4.184,
                  "digits": 3, "tolerance": 1e-3} for part, value in g[g_key].items()]
    return {"rows": rows, "frequencies": len(job["frequencies"]),
            "group": (ours["pointGroup"], ours["symmetryNumber"]), "gaussianGroup": (g["pointGroup"], g["symmetryNumber"])}


def geometry_method(repair: dict[str, Any]) -> str:
    """Name the geometry that was actually reported. A structure already at the refined minimum
    (within the idempotency thresholds) keeps its input coordinates, which come from SMILES
    conversion (ETKDGv3 + MMFF94s); otherwise the refinement method produced them."""
    energy = repair["residualEnergy"]
    refined = energy.get("model") or energy["method"].replace(" total energy", "").replace(" potential energy", "")
    if repair["status"] == "already-optimal":
        return f"MMFF94s input geometry; {refined}: already optimal"
    return f"{refined} geometry"


def fmt(v: float | None, d: int = 3) -> str:
    return "—" if v is None else f"{v:.{d}f}"


def main() -> int:
    first, second = run_once(), run_once()
    parity = qc_parity()
    frequencies = qc_frequencies()
    isotopes = isotope_checks()
    thermo = thermo_checks()
    rows, failures = [], 0

    def check(ok: bool) -> str:
        nonlocal failures
        failures += 0 if ok else 1
        return "✅" if ok else "❌"

    for name, _smiles, mw_ref, dip_ref, bond_ref, angle_ref in REFERENCE:
        r = first[name]
        bonds, angles = measure(r["repair"]["molecule"])
        mw = r["desc"]["molecularWeight"]["value"]
        rows.append(f"| **{name}** | Molecular weight | {mw_ref:.3f} g/mol | {mw:.3f} g/mol | exact to 0.01 | {r['desc']['molecularWeight']['method']} | {check(round(mw, 2) == round(mw_ref, 2))} |")
        for key, ref in bond_ref.items():
            vals = bonds.get(key, [])
            worst = max(vals, key=lambda v: abs(v - ref)) if vals else float("nan")
            label = f"{key[0]}–{key[1]} ({key[2]})"
            rows.append(f"| | Bond {label} | {ref:.3f} Å | {worst:.4f} Å | ±{BOND_TOL} Å | {geometry_method(r['repair'])} | {check(bool(vals) and abs(worst - ref) <= BOND_TOL)} |")
        for key, ref in angle_ref.items():
            vals = angles.get((min(key[0], key[2]), key[1], max(key[0], key[2])), [])
            worst = max(vals, key=lambda v: abs(v - ref)) if vals else float("nan")
            rows.append(f"| | Angle {key[0]}–{key[1]}–{key[2]} | {ref:.2f}° | {worst:.2f}° | ±{ANGLE_TOL}° | {geometry_method(r['repair'])} | {check(bool(vals) and abs(worst - ref) <= ANGLE_TOL)} |")
        dip = r["props"].get("dipoleMoment")
        if dip_ref is not None and dip:
            ok = dip["value"] < 0.05 if dip_ref == 0 else abs(dip["value"] - dip_ref) <= DIPOLE_TOL
            ref_text = "0 (symmetric)" if dip_ref == 0 else f"{dip_ref:.2f} D"
            tol = "< 0.05 D" if dip_ref == 0 else f"±{DIPOLE_TOL} D"
            rows.append(f"| | Dipole moment | {ref_text} | {dip['value']:.3f} D | {tol} | {dip['method']} | {check(ok)} |")
        if name in ("Methanol", "Ethanol"):
            d = r["desc"]
            rows.append(f"| | H-bond donors / acceptors | 1 / 1 | {d['hBondDonors']['value']} / {d['hBondAcceptors']['value']} | exact | {d['hBondDonors']['method']} | {check(d['hBondDonors']['value'] == 1 and d['hBondAcceptors']['value'] == 1)} |")
            if dip:
                rows.append(f"| | Dipole moment (polar) | > 1 D (exp. {'1.70' if name == 'Methanol' else '1.69'} D) | {dip['value']:.3f} D | polar | {dip['method']} | {check(dip['value'] > 1.0)} |")
        if name == "Ethanol":
            logp = r["desc"]["logP"]
            rows.append(f"| | logP | ≈ −0.14 | {logp['value']:.3f} | ±0.3 | {logp['method']} | {check(abs(logp['value'] + 0.14) <= 0.3)} |")
    lip = first["lipinski"]
    rows.append(f"| **Caffeine** | Lipinski rule of five | passes | {'passes' if lip['caffeine']['passes'] else 'fails'} ({lip['caffeine']['violations']} violations) | — | RDKit descriptors | {check(lip['caffeine']['passes'])} |")
    rows.append(f"| **Deca-alanine** | Lipinski rule of five | fails | {'passes' if lip['deca-alanine']['passes'] else 'fails'} ({lip['deca-alanine']['violations']} violations) | — | RDKit descriptors | {check(not lip['deca-alanine']['passes'])} |")
    rows.append(f"| **Benzene** (Kekulé input) | Aromaticity perceived | 6 aromatic bonds | {first['aromatic']} aromatic bonds | exact | RDKit aromaticity model | {check(first['aromatic'] == 6)} |")

    # Reproducibility: two fresh processes must agree.
    max_dev, max_de = 0.0, 0.0
    for name, *_ in REFERENCE:
        a = np.array([[p["x"], p["y"], p["z"]] for p in first[name]["repair"]["molecule"]["atoms"]])
        b = np.array([[p["x"], p["y"], p["z"]] for p in second[name]["repair"]["molecule"]["atoms"]])
        max_dev = max(max_dev, float(np.max(np.abs(a - b))))
        ea, eb = first[name]["repair"]["residualEnergy"]["value"], second[name]["repair"]["residualEnergy"]["value"]
        if ea is not None and eb is not None:
            max_de = max(max_de, abs(ea - eb))
    reproducible = max_dev < 1e-4 and max_de < 1e-6
    failures += 0 if reproducible else 1

    qc_rows = []
    for item in parity or []:
        case, energy = item["case"], item["energy"]
        diff = energy - case["reference"]
        qc_rows.append(f"| {case['formula'].translate(SUBSCRIPT)} | {case['method']}/{case['basis']} | {case['checks']} | "
                       f"{case['reference']:.6f} | {energy:.7f} | {diff:+.1e} | {case['tolerance']:.0e} | "
                       f"{check(abs(diff) < case['tolerance'])} |")
    frequency_rows = []
    for item in frequencies or []:
        case, modes = item["case"], item["modes"]
        off = max(abs(f - g) for (f, _), g in zip(modes, case["frequencies"], strict=True))
        ir_off = max(abs(i - g) for (_, i), g in zip(modes, case["intensities"], strict=True))
        frequency_rows.append(f"| {case['formula'].translate(SUBSCRIPT)} | {case['method']}/{case['basis']} | {case['checks']} | "
                              f"{', '.join(str(g) for g in case['frequencies'])} | {', '.join(f'{f:.1f}' for f, _ in modes)} | "
                              f"{off:.1f} (< {case['tolerance']}) | {ir_off:.2f} (< {case['intensityTolerance']}) | "
                              f"{check(off < case['tolerance'] and ir_off < case['intensityTolerance'])} |")
    isotope_rows = []
    for item in isotopes:
        diff = (item["ratio"] - item["rule"]) / item["rule"]
        cm = " / ".join(f"{f:.1f}" for f in item["frequencies"] if f > 10)
        ref = " / ".join(f"{f:.1f}" for f in item["reference"] if f > 10)
        isotope_rows.append(f"| {item['pair']} | {item['engine']} | {cm} (H₂O: {ref}) | {item['group']} | {item['ratio']:.9f} | "
                            f"{item['rule']:.9f} | {diff:+.1e} | {item['tolerance']:.0e} | {check(abs(diff) < item['tolerance'])} |")
    isotope_section = [
        "An atom labelled with an isotope has that isotope's mass in the frequencies, thermochemistry and reaction paths.",
        "Two molecules that differ only in isotopes share one energy surface, so the product of their harmonic frequency",
        "ratios is fixed by masses and geometry alone (Teller–Redlich): Π ν'/ν = [Π (m/m')³ · (M'/M)³ · I'a I'b I'c / Ia Ib Ic]^½.",
        "The relative difference is shown; Simulate optimises the two molecules separately, so its tolerance is wider.",
        "",
        "| Pair | Engine | Frequencies (cm⁻¹) | Symmetry | Π ν'/ν | Teller–Redlich | Difference | Tolerance | |",
        "|---|---|---|---|---|---|---|---|---|",
        *isotope_rows,
        "",
    ] if isotope_rows else ["Neither PySCF nor xtb is available in this build, so isotopes were not checked.", ""]
    if thermo is None:
        thermo_section = ["PySCF is not available in this build, so the thermochemistry was not checked.", ""]
    else:
        thermo_rows = [f"| {r['quantity']} ({r['unit']}) | {r['gaussian']:.{r['digits']}f} | {r['ours']:.{r['digits'] + 1}f} | "
                       f"{r['ours'] - r['gaussian']:+.1e} | {r['tolerance']:.0e} | {check(abs(r['ours'] - r['gaussian']) <= r['tolerance'])} |"
                       for r in thermo["rows"]]
        group, gaussian_group = thermo["group"], thermo["gaussianGroup"]
        thermo_section = [
            f"The structure, the {thermo['frequencies']} harmonic frequencies and the energy of a real Gaussian 16 frequency job",
            "(B3LYP/STO-3G trans-divinylbenzene, from cclib's regression data; `tests/fixtures/gaussian-thermo-dvb.json`",
            "holds the numbers only), through the workspace's own thermochemistry (`qc/vib.py`), against every value",
            "Gaussian printed for it: hartree values to the 6 decimals it printed, its E, Cv and S table to its 3 (the",
            "workspace keeps the table in kJ/mol and J/(mol K) and shows it, as here, in Gaussian's kcal and cal). Point group",
            f"and rotational symmetry number: {group[0]}, σ = {group[1]} (Gaussian: {gaussian_group[0]}, σ = {gaussian_group[1]})"
            f" {check(group == gaussian_group)}.",
            "",
            "| Quantity | Gaussian 16 | MoleculeForge | Difference | Tolerance | |",
            "|---|---|---|---|---|---|",
            *thermo_rows,
            "",
        ]
    if parity is None:
        qc_section = ["PySCF is not available in this build, so the quantum workspace was not checked.", ""]
    else:
        worst = max(abs(i["energy"] - i["case"]["reference"]) for i in parity)
        qc_section = [
            "Total energies from the Quantum workspace (`qc.run`, single points at the reference geometries) against",
            "the Gaussian 16 values that NIST CCCBDB lists for the same molecule, geometry, method and basis",
            "(Release 22). Each case pins down one of the Gaussian conventions the engine follows; the tolerance is",
            "2 × 10⁻⁶ Eh where Gaussian defines the method and basis identically, a little more where its integration",
            "grid's pruning or a functional's implementation differs at the 10⁻⁵ Eh level (`docs/QUANTUM.md`,",
            f"*Agreement with Gaussian*). Largest difference: {worst:.1e} Eh; "
            f"{sum(i['seconds'] for i in parity):.0f} s for all {len(parity)} cases.",
            "",
            "| Molecule | Level | What it checks | Gaussian 16 (Eh) | MoleculeForge (Eh) | Difference | Tolerance | |",
            "|---|---|---|---|---|---|---|---|",
            *qc_rows,
            "",
        ]
    frequency_section = [
        "Harmonic frequencies (cm⁻¹) and IR intensities (km/mol) of whole jobs of the Quantum workspace, against those that NIST CCCBDB",
        "lists for Gaussian at the same level, each at the structure CCCBDB lists with them. It gives frequencies as whole numbers and",
        "structures to four decimals, which leaves about 1 cm⁻¹ in a stretch of a bond to hydrogen, and does not say which integration",
        "grid was used.",
        "",
        "| Molecule | Level | What it checks | Gaussian | MoleculeForge | Largest difference | Largest difference in IR | |",
        "|---|---|---|---|---|---|---|---|",
        *frequency_rows,
        "",
    ] if frequency_rows else ["PySCF is not available in this build, so the frequencies were not checked.", ""]
    caps = first["caps"]
    lines = [
        "# Validation report",
        "",
        "Generated by `scripts/validation_report.py` on the real compute sidecar, using exactly the calls the app",
        "makes: SMILES → `chem.convertFormat` → `chem.repairGeometry` (one-click repair) → `sim.properties`",
        "(standard level) and `chem.descriptors`. Reference values and tolerances are those of the specification",
        "(§8): bond lengths ±0.03 Å, angles ±2°, molecular weight exact to two decimals, dipole moments ±0.3 D.",
        "",
        f"**Result: {'all checks pass' if failures == 0 else f'{failures} check(s) failed'}.** "
        f"Reproducibility: two independent runs in fresh processes differ by at most {max_dev:.1e} Å in any coordinate "
        f"and {max_de:.1e} Eh in energy ({'✅' if reproducible else '❌'}).",
        "",
        "| Molecule | Quantity | Reference | MoleculeForge | Tolerance | Method | |",
        "|---|---|---|---|---|---|---|",
        *rows,
        "",
        "## Quantum chemistry against Gaussian 16",
        "",
        *qc_section,
        "## Vibrations against Gaussian",
        "",
        *frequency_section,
        "## Isotopes against the Teller–Redlich product rule",
        "",
        *isotope_section,
        "## Thermochemistry against Gaussian 16",
        "",
        *thermo_section,
        "## Methods",
        "",
        "* **Geometry.** SMILES input arrives in the lowest of up to 40 forms (RDKit ETKDGv3, seed 0x5EED, and MMFF94s).",
        "  Repair minimises it with MMFF94, then refines it: hydrides of a single heavy atom (H₂O, NH₃, CH₄) with",
        "  B3LYP/def2-TZVPD (PySCF, PyBerny optimiser), larger molecules with GFN2-xTB (xtb 6.8.0, tight convergence).",
        "  A structure already within 0.005 Å RMSD or 0.05 kcal/mol of the refined minimum is reported as already",
        "  optimal and returned unchanged; the table says where the force field's geometry was kept.",
        "* **Dipole moments.** B3LYP/def2-SVPD single point (PySCF) at the GFN2-xTB geometry of the property battery.",
        "* **Builds without PySCF.** PySCF 2.15 is published for Windows, macOS and Linux and every installer",
        "  carries it. Should a build lack it, the three hydrides keep their force-field geometry and dipole moments",
        "  come from GFN2-xTB, so the ±0.3 D dipole check does not apply; the tests then check the geometries, and",
        "  that each dipole names GFN2-xTB and warns that DFT was skipped.",
        "* **Molecular weight.** The sum of IUPAC's standard atomic weights (CIAAW 2024), as the periodic table has them.",
        "* **H-bond donors/acceptors, logP, Lipinski.** RDKit (Lipinski definitions, Wildman–Crippen logP).",
        "",
        "## Environment",
        "",
        f"* MoleculeForge compute {caps['app']['computeVersion']} on {platform.system()} {platform.machine()},"
        f" {caps['cpu'].get('physicalCores')} physical cores; engines: "
        + ", ".join(f"{label} {caps['engines'][key]['version']}" for key, label in (("xtb", "xtb"), ("mopac", "MOPAC"), ("vina", "AutoDock Vina"))
                    if caps["engines"].get(key, {}).get("available"))
        + f"; PySCF {caps['engines']['libraries'].get('pyscf', 'unavailable')}; OpenMM {caps['engines']['libraries'].get('openmm')}; "
        + f"RDKit {caps['engines']['libraries'].get('rdkit')}",
        "* Wall time per molecule (repair + standard properties): "
        + ", ".join(f"{name} {first[name]['seconds']:.1f} s" for name, *_ in REFERENCE),
        "",
    ]
    out = ROOT / "docs" / "VALIDATION_REPORT.md"
    out.parent.mkdir(exist_ok=True)
    out.write_text("\n".join(lines), encoding="utf-8")
    print(f"wrote {out.relative_to(ROOT)}: {failures} failure(s)")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
