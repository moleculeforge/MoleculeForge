"""RPC method implementations (spec 4.3). Importing this module registers every method."""

from __future__ import annotations

import contextlib
from typing import Any

from . import capabilities
from .jobs import JobContext
from .models import (
    QC_MAX_ATOMS,
    AiConfigParams,
    AiQueryParams,
    ConvertParams,
    DockParams,
    ElementParams,
    JobRef,
    LibraryExportParams,
    LibraryFavoriteParams,
    LibraryIdParams,
    LibraryImportParams,
    LibraryListParams,
    LibrarySaveParams,
    MdParams,
    MinimizeParams,
    MoleculeParams,
    PropertiesParams,
    QcExportParams,
    QcImportParams,
    QcRunParams,
    QcVolumeParams,
    RelaxParams,
    RepairParams,
    ReportExportParams,
    SymmetrizeParams,
    ValidateParams,
    WedgesParams,
)
from .registry import method
from .rpc import CHEMISTRY_ERROR, INVALID_PARAMS, RpcError

# ---------------------------------------------------------------------------
# system / jobs
# ---------------------------------------------------------------------------


@method("system.ping", kind="control")
def ping(params: dict[str, Any], ctx: JobContext) -> dict[str, Any]:
    """Liveness probe."""
    from . import __version__

    return {"pong": True, "version": __version__}


@method("system.capabilities", kind="interactive")
def system_capabilities(params: dict[str, Any], ctx: JobContext) -> dict[str, Any]:
    """CPU cores, vector extensions, RAM, GPUs and bundled engines."""
    return capabilities.detect(refresh=bool(params.get("refresh", False)))


@method("system.shutdown", kind="control")
def system_shutdown(params: dict[str, Any], ctx: JobContext) -> dict[str, Any]:
    """Stop all jobs and exit after replying."""
    from . import runtime

    if runtime.SERVER is not None:
        runtime.SERVER.shutting_down.set()  # first: a job starting from now on is cancelled as it starts
        runtime.SERVER.cancel_all()
    return {"ok": True}


@method("job.cancel", JobRef, kind="control")
def job_cancel(params: JobRef, ctx: JobContext) -> dict[str, Any]:
    """Cancel a running job by id."""
    from . import runtime

    found = runtime.SERVER.cancel(params.jobId) if runtime.SERVER is not None else False
    return {"jobId": params.jobId, "cancelled": found}


@method("ai.cancel", JobRef, kind="control")
def ai_cancel(params: JobRef, ctx: JobContext) -> dict[str, Any]:
    """Cancel a running assistant turn."""
    result: dict[str, Any] = job_cancel(params, ctx)
    return result


# ---------------------------------------------------------------------------
# chemistry
# ---------------------------------------------------------------------------


@method("chem.sanitize", MoleculeParams)
def chem_sanitize(params: MoleculeParams, ctx: JobContext) -> dict[str, Any]:
    """Validity pass: valence, charge, aromaticity, radicals; returns issues and the sanitized molecule."""
    from .chem import validate

    return validate.sanitize(params.molecule)


@method("chem.validateBonds", ValidateParams)
def chem_validate_bonds(params: ValidateParams, ctx: JobContext) -> dict[str, Any]:
    """Classify atoms/bonds as valid or invalid and apply the minimal correct fix."""
    from .chem import validate

    return validate.validate(params.molecule, params.focusAtoms, params.focusBonds, params.autoFix)


@method("chem.repairGeometry", RepairParams, kind="job")
def chem_repair_geometry(params: RepairParams, ctx: JobContext) -> dict[str, Any]:
    """One-click repair: fix chemistry, rebuild/relax 3D geometry and return a detailed report."""
    from .chem import geometry

    return geometry.repair(params.molecule, refine=params.refine, force_field=params.forceField, ctx=ctx)


@method("chem.relax", RelaxParams, kind="job")
def chem_relax(params: RelaxParams, ctx: JobContext) -> dict[str, Any]:
    """Fast local force-field relaxation used while editing (streams frames); optionally adds hydrogens."""
    from .chem import geometry

    return {"molecule": geometry.quick_relax(params.molecule, ctx, max_steps=params.maxSteps, add_hydrogens=params.addHydrogens)}


@method("chem.descriptors", MoleculeParams)
def chem_descriptors(params: MoleculeParams, ctx: JobContext) -> dict[str, Any]:
    """Cheminformatics descriptors (MW, logP, TPSA, HBD/HBA, Lipinski, Veber, QED, pKa estimates...)."""
    from .chem import descriptors

    return {"properties": descriptors.compute(params.molecule)}


@method("chem.convertFormat", ConvertParams)
def chem_convert_format(params: ConvertParams, ctx: JobContext) -> dict[str, Any]:
    """Convert between the canonical molecule JSON and SDF/MOL/SMILES/InChI/XYZ/PDB."""
    from .chem import convert

    if params.source == "molecule":
        molecules = params.molecules or ([params.molecule] if params.molecule else [])
        if not molecules:
            raise RpcError(CHEMISTRY_ERROR, "No molecule supplied", {"code": "EMPTY_INPUT"})
    else:
        if params.data is None:
            raise RpcError(CHEMISTRY_ERROR, "No input data", {"code": "EMPTY_INPUT"})
        molecules = convert.parse(params.source, params.data, charge=params.charge, embed3d=params.embed3d, name=params.name)
    if params.target == "molecule":
        assumed = convert.assumed(params.data, molecules[0]) if params.source == "xyz" and params.data and not params.charge else None
        return {"molecules": molecules, **({"assumed": assumed} if assumed else {})}
    return {"data": convert.write(params.target, molecules), "format": params.target, "count": len(molecules)}


@method("chem.layout2d", MoleculeParams)
def chem_layout_2d(params: MoleculeParams, ctx: JobContext) -> dict[str, Any]:
    """Publication-style 2D depiction coordinates (skeleton via CoordGen, hydrogens placed around it)."""
    from .chem import convert, depict

    mol = convert.to_rdkit(params.molecule, sanitize=False)
    mol.UpdatePropertyCache(strict=False)
    return {"layout2d": depict.layout_2d(mol)}


@method("chem.wedges", WedgesParams)
def chem_wedges(params: WedgesParams, ctx: JobContext) -> dict[str, Any]:
    """Wedge/hash bonds expressing the 3D stereocentres in the given 2D layout."""
    from .chem import convert, depict

    rd = convert.to_rdkit(params.molecule)
    return {"wedges": depict.wedges(rd, [[x, y] for x, y in params.layout2d], explicit_h=params.explicitH)}


@method("chem.symmetrize", SymmetrizeParams)
def chem_symmetrize(params: SymmetrizeParams, ctx: JobContext) -> dict[str, Any]:
    """The point group within a tolerance, and the geometry with that symmetry made exact."""
    import numpy as np

    from .chem import symmetry

    m = params.molecule
    coords = np.array([(a.x, a.y, a.z) for a in m.atoms], dtype=np.float64).reshape(-1, 3)
    result = symmetry.symmetrize([a.el for a in m.atoms], coords, params.tolerance)
    atoms = [a.model_copy(update={"x": float(x), "y": float(y), "z": float(z)}) for a, (x, y, z) in zip(m.atoms, result.coords, strict=True)]
    return {
        "pointGroup": result.point_group,
        "order": result.order,
        "maxShift": result.max_shift,
        "equivalent": [list(e) for e in result.equivalent],
        "molecule": m.model_copy(update={"atoms": atoms}),
    }


# ---------------------------------------------------------------------------
# simulation
# ---------------------------------------------------------------------------


@method("sim.minimize", MinimizeParams, kind="job")
def sim_minimize(params: MinimizeParams, ctx: JobContext) -> dict[str, Any]:
    """Energy minimisation with MMFF94/MMFF94s/UFF, GFN-FF or GFN2-xTB."""
    from .sim import minimize

    return minimize.run(params, ctx)


@method("sim.md", MdParams, kind="job")
def sim_md(params: MdParams, ctx: JobContext) -> dict[str, Any]:
    """Langevin molecular dynamics (OpenMM, MMFF94 or UFF) with thermodynamic averages."""
    from .sim import md

    return md.run(params, ctx)


@method("sim.properties", PropertiesParams, kind="job")
def sim_properties(params: PropertiesParams, ctx: JobContext) -> dict[str, Any]:
    """Full property battery (descriptors, FF, GFN2-xTB, PM7, DFT, vibrations, thermochemistry, SASA)."""
    from .sim import properties

    return properties.run(params, ctx)


@method("sim.dock", DockParams, kind="job")
def sim_dock(params: DockParams, ctx: JobContext) -> dict[str, Any]:
    """AutoDock Vina docking of a ligand onto a receptor plus interaction analysis."""
    from .sim import dock

    return dock.run(params, ctx)


# ---------------------------------------------------------------------------
# elements & library
# ---------------------------------------------------------------------------


@method("elements.get", ElementParams)
def elements_get(params: ElementParams, ctx: JobContext) -> dict[str, Any]:
    """One element by atomic number or symbol."""
    from .data import elements

    return elements.get(params.z, params.symbol)


@method("elements.all")
def elements_all(params: dict[str, Any], ctx: JobContext) -> dict[str, Any]:
    """All 118 elements with sources and the status legend."""
    from .data import elements

    data = elements.dataset()
    return {"elements": data["elements"], "statusLegend": data["statusLegend"], "sources": data["sources"]}


@method("library.list", LibraryListParams)
def library_list(params: LibraryListParams, ctx: JobContext) -> dict[str, Any]:
    """Search/list prebuilt and user molecules."""
    from .data import library

    return library.STORE().list(params)


@method("library.load", LibraryIdParams)
def library_load(params: LibraryIdParams, ctx: JobContext) -> dict[str, Any]:
    """Load one molecule (with its 2D layout) by id."""
    from .data import library

    return library.STORE().load(params.id)


@method("library.save", LibrarySaveParams)
def library_save(params: LibrarySaveParams, ctx: JobContext) -> dict[str, Any]:
    """Save a user molecule; auto-categorises and detects duplicates by InChIKey."""
    from .data import library

    return library.STORE().save(params)


@method("library.delete", LibraryIdParams)
def library_delete(params: LibraryIdParams, ctx: JobContext) -> dict[str, Any]:
    """Delete a user molecule (prebuilt molecules are read-only)."""
    from .data import library

    return library.STORE().delete(params.id)


@method("library.favorite", LibraryFavoriteParams)
def library_favorite(params: LibraryFavoriteParams, ctx: JobContext) -> dict[str, Any]:
    """Mark or unmark a favourite."""
    from .data import library

    return library.STORE().favorite(params.id, params.favorite)


@method("library.categories")
def library_categories(params: dict[str, Any], ctx: JobContext) -> dict[str, Any]:
    """Category grid definition with counts."""
    from .data import library

    return library.STORE().categories()


@method("library.import", LibraryImportParams, kind="job")
def library_import(params: LibraryImportParams, ctx: JobContext) -> dict[str, Any]:
    """Import SDF or JSON molecules into the user library."""
    from .data import library

    return library.STORE().import_data(params, ctx)


@method("library.export", LibraryExportParams)
def library_export(params: LibraryExportParams, ctx: JobContext) -> dict[str, Any]:
    """Export molecules as SDF or JSON."""
    from .data import library

    return library.STORE().export_data(params)


# ---------------------------------------------------------------------------
# reports & AI
# ---------------------------------------------------------------------------


@method("report.export", ReportExportParams, kind="job")
def report_export(params: ReportExportParams, ctx: JobContext) -> dict[str, Any]:
    """Render a repair report as Markdown or PDF (base64)."""
    from .chem import report

    return report.export(params.report, params.format, params.locale, params.strings)


@method("ai.query", AiQueryParams, kind="ai")
def ai_query(params: AiQueryParams, ctx: JobContext) -> dict[str, Any]:
    """Ask the local chemistry assistant; it computes answers by calling MoleculeForge tools."""
    from .ai import assistant

    return assistant.answer(params, ctx)


@method("ai.status", kind="interactive")
def ai_status(params: dict[str, Any], ctx: JobContext) -> dict[str, Any]:
    """Model availability and runtime state."""
    from .ai import llm

    return llm.status()


@method("ai.configure", AiConfigParams, kind="interactive")
def ai_configure(params: AiConfigParams, ctx: JobContext) -> dict[str, Any]:
    """Select a different local GGUF model or context size (restarts the runtime lazily)."""
    from .ai import llm

    return llm.configure(params)


# ---------------------------------------------------------------------------
# Quantum workspace
# ---------------------------------------------------------------------------


QC_MIN_DISTANCE = 0.4  # Å; closer atoms are a drawing error, not a structure


def _qc_structure(params: QcRunParams | QcExportParams) -> None:
    """Refuse structures a quantum calculation cannot start from: more atoms than QC_MAX_ATOMS (checked
    first: the overlap test below compares every pair), no 3D coordinates (a fresh 2D sketch) or two
    atoms on top of each other. Missing hydrogens are the interface's to point out: a radical drawn
    without its hydrogen is a legitimate input."""
    import numpy as np

    from .chem import convert, isotopes
    from .qc.engine import failure

    molecule = params.molecule
    isotopes.check(molecule)
    if len(molecule.atoms) > QC_MAX_ATOMS:
        raise failure(INVALID_PARAMS, "QC_TOO_MANY_ATOMS", limit=QC_MAX_ATOMS, atomCount=len(molecule.atoms))
    if not convert.is_3d(molecule) or convert._wedge_sketch(molecule):
        raise failure(CHEMISTRY_ERROR, "QC_NO_3D")
    xyz = np.array([[a.x, a.y, a.z] for a in molecule.atoms], dtype=float)
    if len(xyz) > 1:
        d = np.sqrt(((xyz[:, None, :] - xyz[None, :, :]) ** 2).sum(-1))
        np.fill_diagonal(d, np.inf)
        i, j = np.unravel_index(int(np.argmin(d)), d.shape)
        if d[i, j] < QC_MIN_DISTANCE:
            raise failure(CHEMISTRY_ERROR, "QC_ATOMS_OVERLAP", {"atoms": [int(i), int(j)]},
                          first=int(i) + 1, second=int(j) + 1, distance=round(float(d[i, j]), 2))


def _qc_request(params: QcRunParams | QcExportParams) -> dict[str, Any]:
    from .chem import isotopes

    _qc_structure(params)
    request: dict[str, Any] = {"symbols": [a.el for a in params.molecule.atoms],
                               "coordinates": [[a.x, a.y, a.z] for a in params.molecule.atoms],
                               "settings": params.settings.model_dump(), "task": params.task.model_dump(exclude_none=True)}
    if isotopes.labelled(params.molecule):
        request["isotopes"] = [a.isotope or None for a in params.molecule.atoms]
    return request


@method("qc.catalog", kind="interactive")
def qc_catalog(params: dict[str, Any], ctx: JobContext) -> dict[str, Any]:
    """Methods, basis sets, solvents and grids of the Quantum workspace (Gaussian keywords), and the
    largest structure it takes."""
    from .qc import catalog, engine

    return {**catalog.as_json(), "available": engine.available(), "maxAtoms": QC_MAX_ATOMS}


@method("qc.run", QcRunParams, kind="job")
def qc_run(params: QcRunParams, ctx: JobContext) -> dict[str, Any]:
    """Run a quantum-chemistry calculation (energy, optimisation, TS, IRC, scan; frequencies, NMR, ...)."""
    from .qc import engine

    request = _qc_request(params)
    request["threads"] = params.threads
    request["keepWavefunction"] = params.keepWavefunction
    return engine.run(request, ctx)


@method("qc.volume", QcVolumeParams, kind="job")
def qc_volume(params: QcVolumeParams, ctx: JobContext) -> dict[str, Any]:
    """An orbital, the electron density or the electrostatic potential of a finished calculation on a grid."""
    from .qc import engine

    return engine.volume(params.model_dump(exclude={"jobId"}), ctx)


@method("qc.exportInput", QcExportParams)
def qc_export_input(params: QcExportParams, ctx: JobContext) -> dict[str, Any]:
    """A Gaussian 16 input file (.gjf) that reproduces this calculation."""
    from .qc import gaussian_io
    from .qc.errors import QcError
    from .qc.scf import Settings

    request = _qc_request(params)
    try:
        coordinates = gaussian_io.scan_start(request["coordinates"], [(b.a, b.b) for b in params.molecule.bonds], request["task"])
        text = gaussian_io.write_input(request["symbols"], coordinates, Settings.from_payload(request["settings"]),
                                       request["task"], title=params.title or params.molecule.name,
                                       processors=params.processors, memory_mb=params.memoryMb,
                                       isotopes=request.get("isotopes"))
    except QcError as exc:
        raise RpcError(CHEMISTRY_ERROR, str(exc), exc.data()) from None
    except ValueError as exc:
        raise RpcError(CHEMISTRY_ERROR, str(exc)) from None
    # The route of each job step (a stability step, the job, further charge fits), as the set-up panel shows it.
    return {"text": text, "route": "\n".join(line for line in text.splitlines() if line.startswith("#"))}


@method("qc.importOutput", QcImportParams, kind="job")
def qc_import_output(params: QcImportParams, ctx: JobContext) -> dict[str, Any]:
    """Read the results in a Gaussian (or ORCA, Q-Chem, NWChem, Psi4, ...) output file."""
    from .chem import convert
    from .qc import gaussian_io
    from .qc.errors import QcError

    try:
        result = gaussian_io.read_output(params.text, params.name)
    except QcError as exc:
        raise RpcError(CHEMISTRY_ERROR, str(exc), exc.data()) from None
    except ValueError as exc:
        raise RpcError(CHEMISTRY_ERROR, str(exc)) from None
    # The results stand without the bonds, which the output does not state: a structure they cannot be read off is shown by its
    # atoms' distances alone.
    with contextlib.suppress(RpcError):
        result["molecule"] = convert.from_coordinates(result["symbols"], result["coordinates"], result["charge"],
                                                      isotopes=result.get("isotopes"))
    return result
