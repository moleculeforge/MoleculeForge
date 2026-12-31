"""``sim.dock``: AutoDock Vina docking of a ligand onto a (rigid) receptor + interaction analysis.

Ligand and receptor are typed with Meeko (AutoDock atom types, Gasteiger charges). Results
are educational/research estimates: rigid receptor, implicit solvation in the Vina scoring
function, no entropy beyond Vina's torsional term.
"""

from __future__ import annotations

import re
import shutil
import time
import uuid
from typing import Any

import numpy as np
from rdkit import Chem, DataStructs, RDLogger, rdBase
from rdkit.Chem import Crippen, Lipinski, rdFingerprintGenerator

from .. import capabilities, paths
from ..chem import convert
from ..jobs import JobContext, run_process
from ..models import DockParams
from ..progress import say
from ..rpc import CHEMISTRY_ERROR, ENGINE_UNAVAILABLE, RpcError
from . import forcefield, mmff
from .notes import Notes

VINA_METHOD = "AutoDock Vina 1.2.7 scoring function"
MAX_RECEPTOR_ATOMS = 5000


def _is_water(mol: Chem.Mol, piece: tuple[int, ...]) -> bool:
    return len(piece) <= 3 and all(mol.GetAtomWithIdx(i).GetAtomicNum() in (1, 8) for i in piece) and any(mol.GetAtomWithIdx(i).GetAtomicNum() == 8 for i in piece)


def _prepared(molecule: Any, role: str, notes: Notes) -> Chem.Mol:
    """The molecule with every hydrogen as an atom, the receptor without its water, which docking has no place for (a rigid
    receptor's water would only block the site)."""
    mol = convert.with_hydrogens(convert.to_rdkit(molecule))
    if role == "receptor":
        pieces = Chem.GetMolFrags(mol)
        water = [piece for piece in pieces if _is_water(mol, piece)]
        if water and len(water) < len(pieces):
            notes.add("receptorWater", count=len(water))
            mol = Chem.RWMol(mol)
            for i in sorted({i for piece in water for i in piece}, reverse=True):
                mol.RemoveAtom(i)
            mol = mol.GetMol()
            convert.sanitise(mol)  # RWMol leaves no ring information behind, which the descriptors below need
        if mol.GetNumAtoms() > MAX_RECEPTOR_ATOMS:
            raise RpcError(CHEMISTRY_ERROR, f"Receptor exceeds {MAX_RECEPTOR_ATOMS} atoms",
                           {"code": "RECEPTOR_TOO_LARGE", "limit": MAX_RECEPTOR_ATOMS})
    return mol


def _meeko() -> Any:
    """Meeko, which is loaded only for docking. In doing so it switches RDKit's log on for the whole program and sends it through
    Python's, where a message that quotes half a letter of a damaged file ends the reading of that file in an error of its own."""
    import meeko

    rdBase.LogToCppStreams()
    RDLogger.DisableLog("rdApp.*")
    return meeko


def _typed(mol: Chem.Mol) -> str:
    meeko = _meeko()
    prep = meeko.MoleculePreparation(rigid_macrocycles=True, merge_these_atom_types=("H",))
    try:
        setups = prep.prepare(mol)
        text, ok, err = meeko.PDBQTWriterLegacy.write_string(setups[0])
    except (ValueError, RuntimeError, KeyError) as exc:  # Meeko has no types for this molecule, or cannot lay it out
        ok, err, text = False, str(exc), ""
    if not ok:
        raise RpcError(CHEMISTRY_ERROR, f"Could not type molecule for docking: {err}", {"code": "PDBQT_FAILED", "reason": str(err)})
    return str(text)


def _pdbqt(mol: Chem.Mol, rigid: bool) -> str:
    """The molecule as AutoDock's atom types and charges. A receptor is rigid, and may be of several pieces (chains, cofactors,
    ions), which Meeko types one at a time."""
    if not rigid:
        return _typed(mol)
    pieces = Chem.GetMolFrags(mol, asMols=True) if mol.GetNumAtoms() > 1 else [mol]
    keep = [ln for piece in pieces for ln in _typed(piece).splitlines() if ln.startswith(("ATOM", "HETATM"))]
    return "\n".join(keep) + "\n"


def _parse_modes(output: str) -> list[dict[str, float]]:
    modes = []
    for match in re.finditer(r"(?m)^\s+(\d+)\s+(-?\d+\.\d+)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*$", output):
        modes.append({"mode": int(match.group(1)), "affinity": float(match.group(2)),
                      "rmsdLowerBound": float(match.group(3)), "rmsdUpperBound": float(match.group(4))})
    return modes


def _contacts(rec: Chem.Mol, lig: Chem.Mol) -> dict[str, Any]:
    rp, lp = rec.GetConformer().GetPositions(), lig.GetConformer().GetPositions()
    from scipy.spatial import cKDTree

    tree = cKDTree(rp)
    hbonds, hydrophobic = [], []
    for i, atom in enumerate(lig.GetAtoms()):
        for j in tree.query_ball_point(lp[i], 4.0):
            ra = rec.GetAtomWithIdx(j)
            d = float(np.linalg.norm(lp[i] - rp[j]))
            pair = {atom.GetSymbol(), ra.GetSymbol()}
            if pair <= {"N", "O"} and d <= 3.5:
                donors = [a for a in (atom, ra) if a.GetTotalNumHs() > 0]
                if donors:
                    hbonds.append({"ligandAtom": i, "receptorAtom": j, "distance": round(d, 3), "unit": "Å"})
            elif atom.GetSymbol() == "C" and ra.GetSymbol() == "C" and d <= 4.0:
                hydrophobic.append({"ligandAtom": i, "receptorAtom": j, "distance": round(d, 3), "unit": "Å"})
    return {"hydrogenBonds": hbonds, "hydrophobicContacts": len(hydrophobic),
            "closestContact": round(float(tree.query(lp)[0].min()), 3)}


def _interaction_energy(rec: Chem.Mol, lig: Chem.Mol) -> dict[str, Any] | None:
    if not (forcefield.covers(rec, "MMFF94") and forcefield.covers(lig, "MMFF94")):
        return None
    complex_ = Chem.CombineMols(rec, lig)
    Chem.SanitizeMol(complex_)

    coupled = mmff.couples(complex_)  # in all three or in none of them
    together, receptor, ligand = (mmff.Field(mol, coupled=coupled).CalcEnergy() for mol in (complex_, rec, lig))
    e = together - receptor - ligand
    return {"value": round(e, 3), "unit": "kcal/mol", "method": "MMFF94 single point: E(complex) − E(receptor) − E(ligand), gas phase"}


def _compatibility(rec: Chem.Mol, lig: Chem.Mol) -> dict[str, Any]:
    gen = rdFingerprintGenerator.GetMorganGenerator(radius=2, fpSize=2048)
    fa, fb = gen.GetFingerprint(Chem.RemoveHs(rec)), gen.GetFingerprint(Chem.RemoveHs(lig))
    return {
        "tanimotoSimilarity": {"value": round(DataStructs.TanimotoSimilarity(fa, fb), 4), "unit": "", "method": "Morgan r=2, 2048 bits"},
        "donorAcceptorComplementarity": {
            "value": min(Lipinski.NumHDonors(rec), Lipinski.NumHAcceptors(lig)) + min(Lipinski.NumHDonors(lig), Lipinski.NumHAcceptors(rec)),
            "unit": "", "method": "min(HBD_A, HBA_B) + min(HBD_B, HBA_A) (educational heuristic)"},
        "logPDifference": {"value": round(abs(Crippen.MolLogP(rec) - Crippen.MolLogP(lig)), 3), "unit": "", "method": "|ΔlogP| Wildman–Crippen"},
        "chargeProduct": {"value": Chem.GetFormalCharge(rec) * Chem.GetFormalCharge(lig), "unit": "e²", "method": "formal charge product (<0 attractive)"},
    }


def run(params: DockParams, ctx: JobContext) -> dict[str, Any]:
    started = time.perf_counter()
    exe = paths.executable("vina", "vina")
    if exe is None:
        raise RpcError(ENGINE_UNAVAILABLE, "AutoDock Vina is not bundled on this platform",
                       {"code": "ENGINE_NOT_BUNDLED", "engine": "vina", "program": "AutoDock Vina"})
    ctx.progress(3, "prepare", say("dockPrepare"), force=True)
    notes = Notes()
    notes.add("dockingEstimate")
    rec = _prepared(params.receptor, "receptor", notes)
    lig = _prepared(params.ligand, "ligand", notes)
    rec_pos = rec.GetConformer().GetPositions()
    center = (rec_pos.max(axis=0) + rec_pos.min(axis=0)) / 2
    lig_extent = float(np.ptp(lig.GetConformer().GetPositions(), axis=0).max())
    size = np.clip(np.ptp(rec_pos, axis=0) + 2 * params.boxPadding + lig_extent / 2, 16.0, 80.0)
    work = paths.scratch_dir() / f"vina-{uuid.uuid4().hex[:10]}"
    work.mkdir(parents=True)
    try:
        (work / "receptor.pdbqt").write_text(_pdbqt(rec, rigid=True), encoding="utf-8")
        (work / "ligand.pdbqt").write_text(_pdbqt(lig, rigid=False), encoding="utf-8")
        args = [str(exe), "--receptor", "receptor.pdbqt", "--ligand", "ligand.pdbqt",
                "--center_x", f"{center[0]:.3f}", "--center_y", f"{center[1]:.3f}", "--center_z", f"{center[2]:.3f}",
                "--size_x", f"{size[0]:.2f}", "--size_y", f"{size[1]:.2f}", "--size_z", f"{size[2]:.2f}",
                "--exhaustiveness", str(params.exhaustiveness), "--num_modes", str(params.numModes),
                "--seed", str(params.seed), "--cpu", str(capabilities.recommended_threads()), "--out", "out.pdbqt"]
        stars = 0

        def on_line(line: str) -> None:
            nonlocal stars
            stars += line.count("*")
            ctx.progress(5 + min(85, stars * 85 / 51), "dock", say("dockSearch"))

        code, output = run_process(ctx, args, cwd=str(work), env=capabilities.engine_env("vina"), timeout=3600, on_line=on_line)
        modes = _parse_modes(output)
        if code != 0 or not modes or not (work / "out.pdbqt").exists():
            raise RpcError(ENGINE_UNAVAILABLE, "Vina docking failed",
                           {"code": "ENGINE_FAILED", "engine": "vina", "log": output[-1200:], "program": "AutoDock Vina"})
        out_text = (work / "out.pdbqt").read_text(encoding="utf-8")
    finally:
        shutil.rmtree(work, ignore_errors=True)
    ctx.progress(92, "analyse", say("dockAnalyse"), force=True)
    meeko = _meeko()
    docked = meeko.RDKitMolCreate.from_pdbqt_mol(meeko.PDBQTMolecule(out_text, skip_typing=True))[0]
    best = Chem.Mol(docked, confId=docked.GetConformers()[0].GetId())
    best_h = convert.place_hydrogens(best)
    contacts = _contacts(rec, best_h)
    inter = _interaction_energy(rec, best_h)
    complex_mol = Chem.CombineMols(rec, best_h)
    convert.sanitise(complex_mol)
    geometry = convert.from_rdkit(complex_mol, name=f"{params.receptor.name or 'receptor'} + {params.ligand.name or 'ligand'}")
    properties: dict[str, dict[str, Any]] = {
        "bestAffinity": {"value": modes[0]["affinity"], "unit": "kcal/mol", "method": VINA_METHOD, "uncertainty": 2.85},
        "poseCount": {"value": len(modes), "unit": "", "method": VINA_METHOD},
        "hydrogenBondCount": {"value": len(contacts["hydrogenBonds"]), "unit": "", "method": "D···A ≤ 3.5 Å (N, O) with donor H"},
        "hydrophobicContactCount": {"value": contacts["hydrophobicContacts"], "unit": "", "method": "C···C ≤ 4.0 Å"},
        "closestContact": {"value": contacts["closestContact"], "unit": "Å", "method": "minimum interatomic distance"},
        **_compatibility(rec, lig),
    }
    if inter is not None:
        properties["interactionEnergy"] = inter
    ctx.progress(100, "done", say("dockDone"), force=True)
    pose_coords = [np.round(conf.GetPositions(), 4).tolist() for conf in docked.GetConformers()]
    return {
        "jobId": ctx.job_id,
        "method": "molecular docking",
        "engine": "AutoDock Vina 1.2.7 + Meeko",
        "forceField": "Vina empirical scoring",
        "hamiltonian": None,
        "converged": True,
        "durationMs": int((time.perf_counter() - started) * 1000),
        "geometry": geometry,
        "properties": properties,
        **notes.as_result(),
        "data": {"modes": modes, "box": {"center": center.round(3).tolist(), "size": size.round(2).tolist(), "unit": "Å"},
                 "poses": pose_coords, "ligandAtomCount": docked.GetNumAtoms(), "receptorAtomCount": rec.GetNumAtoms(),
                 "contacts": contacts},
    }
