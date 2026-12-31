"""``sim.properties``: the full property battery, every value with unit and method.

Stages (each gated by element coverage and system size, all local):

1. RDKit descriptors, Gasteiger charges, drug-likeness, pKa estimates.
2. Force-field geometry (MMFF94 / UFF) and potential energy.
3. GFN2-xTB optimisation: energy, frontier orbitals, dipole, charges, D4 polarisability.
4. GFN2-xTB Hessian: harmonic frequencies, IR intensities, normal modes, RRHO/qRRHO thermochemistry.
5. PM7 (MOPAC) heat of formation.
6. B3LYP/def2-SVPD (PySCF) single point: dipole, orbitals, Mulliken charges, finite-field polarisability.
7. Surface area, volume, radius of gyration, rotational constants.
8. Optional short Langevin MD for thermodynamic averages.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import logging
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any

import numpy as np
from rdkit import Chem
from rdkit.Chem import AllChem, rdFreeSASA, rdMolDescriptors

from .. import __version__, capabilities, paths
from ..chem import convert, descriptors, isotopes, shapes, spin
from ..data import elements
from ..jobs import JobContext
from ..models import MdParams, PropertiesParams
from ..progress import say
from ..rpc import RpcError
from . import dft, forcefield, md, mopac, thermo, xtb
from .notes import Notes, single

LIMITS = {
    #            xtb opt, xtb hess, pm7, dft heavy atoms, dft polarisability heavy atoms
    "fast": {"xtb": 400, "hess": 0, "pm7": 0, "dft": 0, "pol": 0},
    "standard": {"xtb": 1000, "hess": 120, "pm7": 300, "dft": 12, "pol": 3},
    "thorough": {"xtb": 2500, "hess": 250, "pm7": 600, "dft": 30, "pol": 16},
}
_CACHE_LOCK = threading.Lock()
log = logging.getLogger(__name__)
# SQLite's primary result codes for a file it cannot read as a database (damaged pages, or no database at all).
_SQLITE_CORRUPT, _SQLITE_NOTADB = 11, 26


def _cache_path() -> Path:
    return paths.user_dir() / "results-cache.sqlite"


def _open_cache() -> sqlite3.Connection:
    conn = sqlite3.connect(_cache_path(), check_same_thread=False)
    try:
        conn.execute("CREATE TABLE IF NOT EXISTS results (key TEXT PRIMARY KEY, created REAL, payload TEXT)")
    except sqlite3.Error:
        conn.close()
        raise
    return conn


def _cache_failed(exc: sqlite3.Error, doing: str) -> None:
    """A cache that cannot be used costs a run its time, never its result. One SQLite cannot read as a database
    (damaged by a crash, or not a database at all) is only a cache: it is removed, and the next run starts a new
    one. Any other failure (a full disk, a read-only folder, another copy of the app holding it past the wait)
    leaves it as it is."""
    if (getattr(exc, "sqlite_errorcode", 0) & 0xFF) in (_SQLITE_CORRUPT, _SQLITE_NOTADB):
        log.warning("results cache unreadable (%s): removed, a new one is started", exc)
        for suffix in ("", "-journal", "-wal", "-shm"):
            with contextlib.suppress(OSError):
                Path(f"{_cache_path()}{suffix}").unlink(missing_ok=True)
    else:
        log.warning("results cache not %s: %s", doing, exc)


def _cached(key: str) -> dict[str, Any] | None:
    """The result kept for ``key``, if the cache has a readable one."""
    try:
        with _CACHE_LOCK, contextlib.closing(_open_cache()) as conn:
            row = conn.execute("SELECT payload FROM results WHERE key = ?", (key,)).fetchone()
    except sqlite3.Error as exc:
        _cache_failed(exc, "read")
        return None
    try:
        value = json.loads(row[0]) if row else None
    except (TypeError, ValueError):
        return None
    return value if isinstance(value, dict) else None


def _keep(key: str, result: dict[str, Any]) -> None:
    """Keep ``result`` for the next run with the same key, if the cache can be written."""
    payload = json.dumps(result, default=lambda o: o.model_dump(mode="json") if hasattr(o, "model_dump") else str(o))
    try:
        with _CACHE_LOCK, contextlib.closing(_open_cache()) as conn, conn:
            conn.execute("INSERT OR REPLACE INTO results VALUES (?, ?, ?)", (key, time.time(), payload))
    except sqlite3.Error as exc:
        _cache_failed(exc, "written")


def _cache_key(params: PropertiesParams) -> str:
    """Of the structure as it stands, its shape included, and of what computes it. Not of its InChIKey: the conformers of a molecule have
    one, and so have its tautomers, or an amino acid and its zwitterion."""
    caps = capabilities.detect()
    engines = {k: caps["engines"][k].get("version") for k in ("xtb", "mopac") if isinstance(caps["engines"].get(k), dict)}
    atoms = [[a.el, a.charge, a.isotope, a.hCount, *(round(v, 4) + 0.0 for v in (a.x, a.y, a.z))] for a in params.molecule.atoms]
    bonds = [[b.a, b.b, b.order, b.stereo] for b in params.molecule.bonds]
    material = json.dumps({"atoms": atoms, "bonds": bonds, "level": params.level, "include": sorted(params.include), "md": params.md,
                           "engines": engines, "compute": __version__, "libs": caps["engines"]["libraries"]}, sort_keys=True)
    return hashlib.sha256(material.encode()).hexdigest()


def _pv(value: Any, unit: str, method: str, uncertainty: float | None = None) -> dict[str, Any]:
    out: dict[str, Any] = {"value": value, "unit": unit, "method": method}
    if uncertainty is not None:
        out["uncertainty"] = uncertainty
    return out


def _surface_and_shape(mol: Chem.Mol) -> dict[str, dict[str, Any]]:
    props: dict[str, dict[str, Any]] = {}
    radii = [elements.vdw_radius(a.GetSymbol()) for a in mol.GetAtoms()]
    opts = rdFreeSASA.SASAOpts()
    opts.algorithm = rdFreeSASA.LeeRichards
    opts.probeRadius = 1.4
    sasa = rdFreeSASA.CalcSASA(mol, radii, confIdx=-1, opts=opts)
    polar = sum(float(a.GetProp("SASA")) for a in mol.GetAtoms() if a.HasProp("SASA") and a.GetSymbol() in ("N", "O", "S", "P"))
    props["sasa"] = _pv(round(float(sasa), 2), "Å²", "Lee–Richards (FreeSASA), Alvarez/Bondi vdW radii, 1.4 Å probe")
    props["polarSasa"] = _pv(round(polar, 2), "Å²", "Lee–Richards SASA of N, O, S, P atoms")
    with contextlib.suppress(Exception):  # volume grid can fail for exotic elements
        props["molecularVolume"] = _pv(round(float(AllChem.ComputeMolVolume(mol, gridSpacing=0.2)), 2), "Å³",
                                       "van der Waals volume, 0.2 Å grid (RDKit)")
    if mol.GetNumAtoms() > 1:
        props["radiusOfGyration"] = _pv(round(float(rdMolDescriptors.CalcRadiusOfGyration(mol)), 4), "Å", "mass-weighted (RDKit)")
        rot = thermo.rotational_constants(mol)
        props["rotationalConstants"] = _pv([round(x, 6) if x else None for x in rot["ghz"]], "GHz", "rigid rotor from principal moments")
        props["principalMoments"] = _pv([round(x, 4) for x in rot["momentsAmuA2"]], "amu·Å²", "inertia tensor eigenvalues")
    props["rotationalSymmetryNumber"] = _pv(thermo.symmetry_number(mol), "", "proper rotations of the 3D structure")
    return props


def _isotope_modes(mol: Chem.Mol, res: xtb.XtbResult) -> tuple[list[float], list[float], list[list[list[float]]]] | None:
    """Frequencies, reduced masses and normal modes of a molecule whose atoms carry isotope labels, or None.

    GFN2-xTB weighs each atom with its element's standard atomic weight and knows no isotopes, so for D₂O it
    gave water's frequencies. The harmonic analysis of its Hessian is redone with the atoms' masses as RDKit
    gives them (the labelled isotope's, else the standard atomic weight, as xtb and the thermochemistry use), at
    the geometry the Hessian was computed at (the molecule's, set from xtb's optimisation)."""
    if res.hessian is None or not any(a.GetIsotope() for a in mol.GetAtoms()):
        return None
    from ..qc import vib

    n = mol.GetNumAtoms()
    if len(res.hessian) != (3 * n) ** 2:
        return None
    hessian = np.asarray(res.hessian, dtype=float).reshape(n, 3, n, 3).transpose(0, 2, 1, 3)
    coords_bohr = np.asarray(mol.GetConformer().GetPositions(), dtype=float) / (vib.BOHR_M * 1e10)
    masses = np.array([a.GetMass() for a in mol.GetAtoms()], dtype=float)
    modes = vib.harmonic(hessian, coords_bohr, masses)
    return ([float(f) for f in modes["frequencies"]], [float(m) for m in modes["reducedMasses"]],
            modes["displacements"].round(5).tolist())


def _by_xtb(mol: Chem.Mol, given: list[list[float]], ctx: JobContext, *, checked: int) -> xtb.XtbResult:
    """GFN2-xTB's optimisation from where the force field left the atoms, or from where they were given if the electrons have no
    solution there: KOH with its three atoms in a line."""
    at = mol.GetConformer().GetPositions().tolist()
    for last, start in enumerate((at, given)):
        xtb.place(mol, start)
        try:
            return xtb.optimize(mol, ctx, checked=checked, percent_from=20, percent_to=60, stage="gfn2-xtb")
        except RpcError as exc:
            if last or (exc.data or {}).get("code") != "ENGINE_FAILED":
                xtb.place(mol, at)
                raise
    raise AssertionError("unreachable")


def run(params: PropertiesParams, ctx: JobContext) -> dict[str, Any]:
    # Frequencies and thermochemistry use the labelled isotopes' masses; a label no nuclide has is refused, whoever
    # asks (the interface or the assistant).
    isotopes.check(params.molecule)
    started = time.perf_counter()
    limits = LIMITS[params.level]
    notes = Notes()
    failed_steps: list[str] = []
    methods_used: list[str] = []
    ctx.progress(1, "prepare", say("prepare"), force=True)
    mol = convert.with_hydrogens(convert.to_rdkit(params.molecule))
    use_cache = "nocache" not in params.include
    key = _cache_key(params) if use_cache else ""
    cached = _cached(key) if use_cache else None
    if cached is not None:
        cached["jobId"] = ctx.job_id
        if isinstance(geometry := cached.get("geometry"), dict):  # the structure may have another name by now
            geometry.update(id=params.molecule.id, name=params.molecule.name, props=params.molecule.props)
            geometry["meta"].update(source=params.molecule.meta.source, category=params.molecule.meta.category)
        served = single("cached")
        cached["warnings"] = [*cached.get("warnings", []), *served["warnings"]]
        cached["warningCodes"] = [*cached.get("warningCodes", []), *served["warningCodes"]]
        ctx.progress(100, "done", say("cached"), force=True)
        return cached

    props: dict[str, dict[str, Any]] = {}
    data: dict[str, Any] = {}
    n_atoms = mol.GetNumAtoms()
    n_heavy = mol.GetNumHeavyAtoms()
    multiplicity = spin.unpaired(mol) + 1

    ctx.progress(4, "descriptors", say("descriptors"))
    props.update(descriptors.compute_rdkit(mol))
    methods_used.append("RDKit descriptors")

    ctx.progress(8, "forcefield", say("forcefield"))
    use_xtb = xtb.available() and xtb.supports(mol) and n_atoms <= limits["xtb"]
    ff_name: str | None = None
    ff_res = None
    given = mol.GetConformer().GetPositions().tolist()
    geometry_method = ""
    try:
        ff_name = forcefield.choose_force_field(mol)
    except RpcError:
        if not use_xtb:
            raise
    if ff_name is not None:  # GFN2-xTB takes SF₆ or cisplatin as it is
        ff_res = forcefield.minimize(mol, ff_name, ctx, max_steps=4000, stream=True, stage="forcefield", percent_from=8, percent_to=20)
        props["potentialEnergy"] = _pv(round(ff_res.energy_final, 4), "kcal/mol", f"{ff_name} (RDKit)")
        methods_used.append(ff_name)
        geometry_method = ff_name

    xtb_res = None
    if use_xtb:
        try:
            xtb_res = _by_xtb(mol, given, ctx, checked=limits["hess"])
            geometry_method = level = xtb_res.method
            props.update(xtb.as_properties(xtb_res))
            if spin.uncertain(mol):
                notes.add("metalSpin", unpaired=multiplicity - 1)
            if xtb_res.parted:
                notes.add("inWater" if xtb_res.solvent else "parted", method="GFN2-xTB", bond=xtb_res.parted[0])
            for atom in shapes.strayed(mol)[:1]:
                notes.add("otherShape", method="GFN2-xTB", atom=atom)
            for bond in xtb_res.held[:1]:
                notes.add("heldFlat", bond=bond)
            if long := xtb.stretched(mol):
                notes.add("stretched", bond=long.bond, length=long.length, usual=long.usual)
            methods_used.append(level)
            data["orbitals"] = {"energiesEv": xtb_res.orbital_energies_ev, "occupations": xtb_res.occupations, "homo": xtb_res.homo,
                                "method": level}
            if xtb_res.frequencies:
                real = [f for f in xtb_res.frequencies]
                intensities, reduced, displacements = xtb_res.ir_intensities, xtb_res.reduced_masses, xtb_res.normal_modes
                harmonic_method = f"{level} harmonic"
                isotopic = _isotope_modes(mol, xtb_res)
                if isotopic is not None:
                    real, reduced, displacements = isotopic
                    intensities = []
                    harmonic_method = f"{level} Hessian, isotope masses"
                    notes.add("isotopeIntensities")
                props["vibrationalFrequencies"] = _pv([round(f, 2) for f in real], "cm⁻¹", harmonic_method)
                if intensities:
                    props["irIntensities"] = _pv([round(i, 3) for i in intensities], "km/mol", f"{level} dipole derivatives")
                props["reducedMasses"] = _pv([round(m, 4) for m in reduced], "amu", harmonic_method)
                props["imaginaryFrequencyCount"] = _pv(sum(1 for f in real if f < -xtb.NOISE), "", f"{level} Hessian")
                data["normalModes"] = {"frequencies": real, "intensities": intensities, "displacements": displacements}
                soft = [f if f < -xtb.NOISE else abs(f) for f in real]  # a methyl group that turns freely counts either way
                thermochem = thermo.thermochemistry(mol, soft, xtb_res.energy_hartree, multiplicity=multiplicity)
                data["thermochemistry"] = thermochem
                method = f"RRHO on {level} frequencies, 298.15 K, 1 atm"
                props["zeroPointEnergy"] = _pv(thermochem["zeroPointEnergy"]["value"], "kJ/mol", method)
                props["enthalpyCorrection"] = _pv(thermochem["thermalEnthalpyCorrection"]["value"], "kJ/mol", method)
                props["entropy"] = _pv(thermochem["entropy"]["value"], "J/(mol·K)", method)
                props["entropyQuasiRRHO"] = _pv(thermochem["entropyQuasiRRHO"]["value"], "J/(mol·K)", "quasi-RRHO (Grimme 2012), 100 cm⁻¹")
                props["heatCapacityCp"] = _pv(thermochem["heatCapacityCp"]["value"], "J/(mol·K)", method)
                props["gibbsCorrection"] = _pv(thermochem["gibbsCorrectionQuasiRRHO"]["value"], "kJ/mol", "quasi-RRHO, 298.15 K")
                if "gibbsFreeEnergy" in thermochem:
                    props["gibbsFreeEnergy"] = _pv(thermochem["gibbsFreeEnergy"]["value"], "Eh", f"{level} + quasi-RRHO")
                    props["enthalpy"] = _pv(thermochem["enthalpy"]["value"], "Eh", f"{level} + RRHO")
                if props["imaginaryFrequencyCount"]["value"]:
                    notes.add("imaginaryFrequencies")
            elif limits["hess"]:
                notes.add("hessianSizeLimit", atoms=n_atoms, level=params.level, limit=limits["hess"])
        except RpcError as err:
            if err.code == -32000 or ff_res is None:  # cancelled, or no other method has a geometry
                raise
            notes.add("xtbFailed", reason=err.message)
            failed_steps.append("GFN2-xTB")
    elif not xtb.supports(mol):
        notes.add("xtbElements")
    if ff_res is not None and ff_res.isomer_lost and geometry_method == ff_name:
        notes.add("isomerLost", method=ff_name)

    if limits["pm7"] and mopac.available() and mopac.supports(mol) and n_atoms <= limits["pm7"]:
        try:
            props.update(mopac.heat_of_formation(mol, ctx, optimize=True, percent_from=60, percent_to=68))
            methods_used.append("PM7")
        except mopac.Parted as other:  # a zwitterion's proton goes over: the heat of formation of a neutral amino acid
            notes.add("pm7Parted", bond=other.bond)
        except RpcError as err:
            if err.code == -32000:
                raise
            notes.add("pm7Failed", reason=err.message)
            failed_steps.append("PM7")

    if limits["dft"] and dft.supported(mol) and n_heavy <= limits["dft"]:
        try:
            res = dft.single_point(mol, ctx, polarizability=n_heavy <= limits["pol"], threads=capabilities.recommended_threads(),
                                   percent_from=68, percent_to=92)
            vec = res["dipole"]
            props["dipoleMoment"] = _pv(round(float(np.linalg.norm(vec)), 3), "D", f"{dft.METHOD} at {geometry_method} geometry")
            props["dipoleVector"] = _pv([round(v, 4) for v in vec], "D", dft.METHOD)
            props["homo"] = _pv(round(res["homo"], 4), "eV", dft.METHOD)
            if res["lumo"] is not None:
                props["lumo"] = _pv(round(res["lumo"], 4), "eV", dft.METHOD)
                props["homoLumoGap"] = _pv(round(res["lumo"] - res["homo"], 4), "eV", dft.METHOD)
            props["dftEnergy"] = _pv(round(res["energy"], 8), "Eh", dft.METHOD)
            props["partialChargesMulliken"] = _pv([round(q, 4) for q in res["mulliken"]], "e", f"{dft.METHOD} Mulliken")
            # A radical has orbitals for each spin: the first set is then the alpha electrons'.
            data["orbitalsDft"] = {**res["orbitals"][0], **({"beta": res["orbitals"][1]} if len(res["orbitals"]) > 1 else {}),
                                   "method": dft.METHOD}
            if "polarizability" in res:
                iso = res["polarizability"]["isotropicAu"]
                props["polarizability"] = _pv(round(iso * dft.AU_POL_TO_A3, 4), "Å³", f"{dft.METHOD} finite field (±0.002 au)")
                props["polarizabilityTensor"] = _pv([[round(v * dft.AU_POL_TO_A3, 4) for v in row] for row in res["polarizability"]["tensorAu"]],
                                                    "Å³", dft.METHOD)
            if not res["converged"]:
                notes.add("dftNotConverged")
            methods_used.append(dft.METHOD)
        except RpcError as err:
            if err.code == -32000:
                raise
            notes.add("dftFailed", reason=err.message)
            failed_steps.append("DFT")
    elif limits["dft"] and not dft.available():
        notes.add("dftUnavailable")
    elif limits["dft"] and n_heavy > limits["dft"]:
        notes.add("dftSizeLimit", heavy=n_heavy, level=params.level, limit=limits["dft"])

    ctx.progress(93, "surface", say("surface"))
    props.update(_surface_and_shape(mol))

    if params.md:
        ctx.progress(94, "md", say("propertiesMd", ps=10, kelvin=300))
        geometry = convert.from_rdkit(mol, mol_id=params.molecule.id, name=params.molecule.name)
        md_res = md.run(MdParams(molecule=geometry, steps=10_000, reportEvery=100, jobId=None), ctx)
        for k, v in md_res["properties"].items():
            props[f"md.{k}"] = v
        data["md"] = md_res["data"]
        methods_used.append(f"MD ({md_res['engine']})")

    geometry_out = convert.from_rdkit(mol, mol_id=params.molecule.id, name=params.molecule.name, source=params.molecule.meta.source,
                                      props=params.molecule.props, category=params.molecule.meta.category)
    result = {
        "jobId": ctx.job_id,
        "method": "property battery (" + params.level + ")",
        "engine": "MoleculeForge " + __version__,
        "forceField": ff_name,
        "hamiltonian": "GFN2-xTB" if xtb_res else None,
        "converged": all(r.converged for r in (ff_res, xtb_res) if r is not None),
        "durationMs": int((time.perf_counter() - started) * 1000),
        "geometry": geometry_out,
        "properties": props,
        **notes.as_result(),
        "data": {**data, "methods": methods_used, "geometryMethod": geometry_method},
    }
    # A result in which an engine failed (rather than being skipped by a size limit) is not
    # reproducible, so it is never cached: the next run must try the engine again.
    if use_cache and not failed_steps:
        _keep(key, result)
    ctx.progress(100, "done", say("propertiesDone"), force=True)
    return result
