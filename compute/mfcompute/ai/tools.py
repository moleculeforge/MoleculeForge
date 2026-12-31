"""Tools the assistant may call (spec 7.10). Each returns compact JSON with values, units and methods."""

from __future__ import annotations

import json
import re
import time
from collections.abc import Callable
from typing import Any

from ..chem import convert, descriptors, formula, geometry, validate
from ..data import elements, library
from ..jobs import JobContext
from ..models import DockParams, LibraryListParams, Molecule, PropertiesParams
from ..rpc import RpcError

ToolFn = Callable[[dict[str, Any], "ToolContext"], dict[str, Any]]

_MOLECULE_ARG = {
    "smiles": {"type": "string", "description": ("SMILES of a molecule other than the one open in MoleculeForge, as the user wrote it or "
                                                 "lookupMolecule returned it. Omit to use the open molecule.")},
}
#: Metals, charges and hydrogen atoms written outside brackets, as in "Na+Cl-": seen in a SMILES that cannot be read.
_UNBRACKETED = re.compile(r"\+|[ADEGHJKLMQRTUVWXYZ]|(?!Cl|Br)[BCFINOPS][adefghijklmqrtuvwxyz]")


class ToolContext:
    def __init__(self, molecule: Molecule | None, job: JobContext, vouch: Callable[[str, Molecule | None], None] | None = None) -> None:
        self.molecule = molecule
        self.job = job
        #: Raises an RpcError for a SMILES (with its structure) or a formula that nobody but the model has given.
        self.vouch = vouch
        #: Each structure a tool was run on, in order: the SMILES the model gave ("" for the open
        #: molecule) and the structure. The assistant checks that the answer is about what was computed.
        self.structures: list[tuple[str, Molecule]] = []

    def resolve(self, args: dict[str, Any]) -> Molecule:
        smiles = args.get("smiles")
        if isinstance(smiles, str) and smiles.strip():
            try:
                molecule = convert.parse("smiles", smiles.strip())[0]
            except RpcError as err:
                if _UNBRACKETED.search(re.sub(r"\[[^\]]*\]", "", smiles)):
                    raise RpcError(err.code, f"{err.message}. In SMILES, metals, ions and hydrogen atoms stand in brackets, and a dot separates "
                                             "the parts of a salt: sodium chloride is [Na+].[Cl-].", err.data) from None
                raise
            if self.vouch is not None:
                self.vouch(smiles.strip(), molecule)
            self.structures.append((smiles.strip(), molecule))
            return molecule
        if self.molecule is None or not self.molecule.atoms:
            raise RpcError(-32002, "No molecule is open and no SMILES was given", {"code": "NO_MOLECULE"})
        self.structures.append(("", self.molecule))
        return self.molecule


def _pv(props: dict[str, Any], keys: list[str]) -> dict[str, Any]:
    out = {}
    for key in keys:
        item = props.get(key)
        if item is None:
            continue
        value = item["value"] if isinstance(item, dict) else getattr(item, "value", None)
        unit = item["unit"] if isinstance(item, dict) else getattr(item, "unit", "")
        method = item["method"] if isinstance(item, dict) else getattr(item, "method", "")
        out[key] = {"value": value, "unit": unit, "method": method}
    return out


def tool_sanitize(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    mol = ctx.resolve(args)
    result = validate.sanitize(mol)
    return {"valid": result["valid"], "formula": result["molecule"].formula, "smiles": result["molecule"].meta.smiles,
            "issues": [{"code": i.code, "severity": i.severity, "message": i.message} for i in result["issues"]]}


def tool_validate_bonds(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    mol = ctx.resolve(args)
    result = validate.validate(mol, [], [], True)
    return {"status": result["status"], "message": result["message"],
            "fixesProposed": [f["fix"]["description"] for f in result["fixes"]],
            "remainingIssues": [{"code": i.code, "message": i.message} for i in result["issues"] if i.severity != "info"],
            "note": "Fixes are proposals; the user's document is only changed if they accept them in the editor."}


def tool_repair_geometry(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    mol = ctx.resolve(args)
    report = geometry.repair(mol, refine="auto", force_field="auto", ctx=ctx.job)
    if report["status"] == "failed":
        return {"status": "failed", "reason": report.get("reason")}
    changes = report["changes"]
    return {
        "status": report["status"],
        "methods": [m["method"] for m in report["methods"]],
        "residualEnergy": report["residualEnergy"],
        "fixesApplied": [f["fix"]["description"] for f in report["fixesApplied"]],
        "largestBondChanges": changes["bonds"][:5],
        "largestAngleChanges": changes["angles"][:5],
        "counts": {k: changes[f"{k}Total"] for k in ("bonds", "angles", "dihedrals")},
        "bondTable": [{k: row[k] for k in ("type", "aromatic", "count", "mean", "unit", "withinRange", "reference")}
                      for row in report["geometryCheck"]["bondTable"]],
        "angleTable": [{k: row[k] for k in ("element", "class", "count", "mean", "unit", "ideal", "range", "withinRange")}
                       for row in report["geometryCheck"]["angleTable"]],
        "minNonBondedDistance": report["geometryCheck"]["minNonBondedDistance"],
    }


def tool_descriptors(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    mol = ctx.resolve(args)
    props = descriptors.compute(mol)
    return {"formula": props["formula"]["value"], **_pv(props, [
        "molecularWeight", "exactMass", "logP", "tpsa", "hBondDonors", "hBondAcceptors", "rotatableBonds", "ringCount",
        "aromaticRingCount", "qed", "lipinski", "veber", "pKaEstimates", "molarRefractivity", "netCharge"])}


def tool_simulate(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    from ..sim import properties

    mol = ctx.resolve(args)
    level = args.get("level") if args.get("level") in ("fast", "standard") else "fast"
    result = properties.run(PropertiesParams(molecule=mol, level=level), ctx.job)
    props = result["properties"]
    keys = ["molecularWeight", "potentialEnergy", "totalEnergy", "homo", "lumo", "homoLumoGap", "dipoleMoment", "polarizability",
            "heatOfFormation", "zeroPointEnergy", "entropy", "gibbsCorrection", "sasa", "molecularVolume", "logP", "tpsa", "qed"]
    out = {"methods": result["data"].get("methods", []), "warnings": result["warnings"], **_pv(props, keys)}
    freqs = props.get("vibrationalFrequencies")
    if freqs is not None:
        values = freqs["value"] if isinstance(freqs, dict) else freqs.value
        ir = props.get("irIntensities")
        if ir is not None:
            intens = ir["value"] if isinstance(ir, dict) else ir.value
            strongest = sorted([(f, i) for f, i in zip(values, intens, strict=False) if f > 10], key=lambda x: -x[1])[:6]
            out["strongestIrBands"] = [{"frequency": round(f, 1), "unit": "cm-1", "intensity": round(i, 2), "intensityUnit": "km/mol"}
                                       for f, i in strongest]
        else:
            # Isotope labels: the frequencies are redone with the isotopes' masses, and come without intensities.
            out["vibrationalFrequencies"] = {"value": [round(f, 1) for f in values if f > 10], "unit": "cm-1"}
    return out


def tool_dock(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    from ..sim import dock

    receptor_query = str(args.get("receptor", "")).strip()
    hits = library.STORE().list(LibraryListParams(query=receptor_query, limit=1))["items"] if receptor_query else []
    if not hits:
        return {"error": f"No library molecule matches receptor '{receptor_query}'."}
    receptor = Molecule.model_validate(library.STORE().load(hits[0]["id"])["molecule"])
    ligand = ctx.resolve(args)
    result = dock.run(DockParams(receptor=receptor, ligand=ligand, exhaustiveness=8), ctx.job)
    return {"receptor": hits[0]["name"], "modes": result["data"]["modes"][:5], "warnings": result["warnings"],
            **_pv(result["properties"], ["bestAffinity", "interactionEnergy", "hydrogenBondCount", "hydrophobicContactCount"])}


def tool_molar_mass(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    text = str(args.get("formula", "")).strip()
    atoms = formula.composition(text)
    if atoms is None:
        return {"error": f"{text[:80]!r} cannot be read as a chemical formula. Write it like KMnO4, Ca(OH)2 or CuSO4·5H2O."}
    if ctx.vouch is not None:
        ctx.vouch(text, None)
    shares = formula.mass_percentages(atoms)
    return {"formula": text, "molarMass": {"value": round(formula.molar_mass(atoms), 4), "unit": "g/mol", "method": "IUPAC standard atomic weights"},
            "massPercent": {symbol: round(share, 2) for symbol, share in shares.items()}, "atoms": atoms}


def tool_get_element(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    query = str(args.get("element", "")).strip()
    record = elements.named(query)
    if record is None:
        return {"error": f"Unknown element '{query}'. Give its symbol (Au), its atomic number (79) or its English name (gold)."}
    plain = ["Z", "symbol", "nameEn", "category", "group", "period", "block", "commonUses"]
    quantities = ["electronegativityPauling", "radiusVanDerWaals", "electronAffinity", "density", "meltingPointK", "boilingPointK",
                  "heatOfFusion", "heatOfVaporization", "molarHeatCapacity", "thermalConductivity", "electricalType", "crystalStructure"]
    ionisation = {**record["ionizationEnergies"], "value": (record["ionizationEnergies"]["values"] or [None])[0]}
    out: dict[str, Any] = {k: record[k] for k in plain}
    out["atomicMass"] = {k: record["atomicMass"][k] for k in ("value", "unit", "isMassNumberOfLongestLived")}
    out["electronConfiguration"] = record["electronConfiguration"]["nobleGasShorthand"]
    out["commonOxidationStates"] = record["oxidationStates"]["common"]
    out["firstIonizationEnergy"] = _quantity(ionisation)
    out["radiusCovalent"] = {order: _quantity(q) for order, q in record["radiusCovalent"].items()}
    out.update({k: _quantity(record[k]) for k in quantities})
    out["naturalIsotopes"] = [{"massNumber": i["massNumber"], "abundance": i["abundance"]["value"]}
                              for i in record["isotopes"] if (i["abundance"]["value"] or 0) > 0]
    out["discovery"] = {"by": record["discoveredBy"]["value"], "year": record["yearDiscovered"]["value"],
                        "knownSinceAntiquity": record["discoveredBy"]["knownSinceAntiquity"]}
    if record["notes"]:
        out["notes"] = record["notes"]
    out["source"] = "MoleculeForge element dataset (IUPAC/CIAAW, NIST, CRC Handbook; the element's card names the source of each value)"
    return out


def _quantity(record: dict[str, Any]) -> dict[str, Any]:
    """An element's value with its unit, and its status where nobody has measured it."""
    out: dict[str, Any] = {k: record[k] for k in ("value", "unit") if k in record}
    return out if record["status"] == "measured" else {**out, "status": record["status"]}


def tool_lookup_molecule(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    query = str(args.get("query", "")).strip()
    items = library.STORE().list(LibraryListParams(query=query, limit=5))["items"] or library.STORE().named(query)[:5]  # "n-hexane"
    if not items:  # asked in Spanish, a model looks up "cafeína", and gave up
        return {"matches": [], "next": ("The library has English names only. If this was the name in another language, call lookupMolecule again "
                                        "with the English one. Otherwise the library does not have it: say so, and that the user can draw it, open "
                                        "a file of it or type its SMILES.")}
    return {"matches": [{"name": i["name"], "formula": i["formula"], "smiles": i["smiles"], "category": i["category"],
                         "source": i["source"], "descriptors": i["descriptors"]} for i in items]}


TOOLS: dict[str, tuple[ToolFn, str, dict[str, Any], list[str]]] = {
    "sanitize": (tool_sanitize, "Check valence, charges, aromaticity and radicals of a molecule.", _MOLECULE_ARG, []),
    "validateBonds": (tool_validate_bonds, "Validate every bond and propose minimal fixes for invalid ones.", _MOLECULE_ARG, []),
    "repairGeometry": (tool_repair_geometry,
                       "Repair chemistry and optimise 3D geometry; returns bond lengths and angles by type, their changes, methods and energy.",
                       _MOLECULE_ARG, []),
    "descriptors": (tool_descriptors,
                    "Cheminformatics descriptors: MW, exact mass, logP, TPSA, H-bond donors/acceptors, Lipinski, Veber, QED, pKa estimates.",
                    _MOLECULE_ARG, []),
    "simulate": (tool_simulate,
                 "Run the local quantum/force-field property battery: energies, HOMO/LUMO, dipole, polarisability, heat of formation, IR bands, thermochemistry.",
                 {**_MOLECULE_ARG, "level": {"type": "string", "enum": ["fast", "standard"], "description": "fast (seconds) or standard (includes DFT for small molecules)."}},
                 []),
    "dock": (tool_dock, "Dock the molecule onto a receptor from the library with AutoDock Vina (educational estimate).",
             {**_MOLECULE_ARG, "receptor": {"type": "string", "description": "Library name of the receptor molecule."}}, ["receptor"]),
    "molarMass": (tool_molar_mass, "Molar mass and mass percentages from a formula that the user wrote, such as Ca(OH)2 or CuSO4·5H2O.",
                  {"formula": {"type": "string", "description": "The formula as the user wrote it."}}, ["formula"]),
    "getElement": (tool_get_element, "Look up an element's data (mass, configuration, electronegativity, radii, physical properties, isotopes).",
                   {"element": {"type": "string", "description": "Symbol, name or atomic number."}}, ["element"]),
    "lookupMolecule": (tool_lookup_molecule, "Look up a substance other than the open one by its English name: formula, SMILES and descriptors.",
                       {"query": {"type": "string", "description": "English name, formula or SMILES fragment."}}, ["query"]),
}


def schemas() -> list[dict[str, Any]]:
    return [
        {"type": "function", "function": {"name": name, "description": desc,
                                          "parameters": {"type": "object", "properties": props, "required": required}}}
        for name, (_fn, desc, props, required) in TOOLS.items()
    ]


def execute(name: str, raw_arguments: str, ctx: ToolContext) -> tuple[bool, dict[str, Any], int]:
    started = time.perf_counter()
    if name not in TOOLS:
        return False, {"error": f"Unknown tool {name}"}, 0
    try:
        args = json.loads(raw_arguments) if raw_arguments.strip() else {}
        if not isinstance(args, dict):
            raise ValueError("arguments must be an object")
    except (ValueError, RecursionError) as exc:
        return False, {"error": f"Invalid arguments: {exc}"}, 0
    try:
        result = TOOLS[name][0](args, ctx)
        ok = "error" not in result
    except RpcError as err:
        if err.code == -32000:
            raise
        result, ok = {"error": err.message}, False
    except Exception as exc:
        result, ok = {"error": f"{type(exc).__name__}: {exc}"}, False
    return ok, result, int((time.perf_counter() - started) * 1000)
