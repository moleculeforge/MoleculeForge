"""PM7 heats of formation with the bundled MOPAC (Apache-2.0, separate process)."""

from __future__ import annotations

import re
import shutil
import uuid
from pathlib import Path
from typing import Any

import numpy as np
from rdkit import Chem

from .. import capabilities, paths
from ..chem import shapes, spin
from ..jobs import JobContext, run_process
from ..progress import say
from ..rpc import ENGINE_UNAVAILABLE, RpcError

METHOD = "PM7 (MOPAC)"
MULTIPLICITY = ("", "DOUBLET", "TRIPLET", "QUARTET", "QUINTET", "SEXTET", "SEPTET", "OCTET", "NONET")
# PM7 covers H–Ba, Hf–Bi and the lanthanides (as sparkles); see MOPAC documentation.
SUPPORTED = set(range(1, 57)) | set(range(72, 84)) | set(range(57, 72))
#: Up to this many atoms one thread is as fast as three (207 atoms: 0.35 s a step with either; 567: 5.6 s and 3.5), and three hold one
#: another up where something else keeps the processors busy: beside a quantum job aspirin took 2 to 5.6 s with them, 0.8 with one.
ONE_THREAD = 250


class Parted(Exception):
    """PM7 has made another molecule of the one asked for: this bond of it (N1–H8) came apart."""

    def __init__(self, bond: str) -> None:
        super().__init__(bond)
        self.bond = bond


def available() -> bool:
    return paths.executable("mopac", "mopac") is not None


def supports(mol: Chem.Mol) -> bool:
    return all(a.GetAtomicNum() in SUPPORTED for a in mol.GetAtoms())


def heat_of_formation(mol: Chem.Mol, ctx: JobContext, *, optimize: bool = True, percent_from: float = 0.0,
                      percent_to: float = 100.0) -> dict[str, Any]:
    """PM7's heat of formation and what it prints beside it; ``Parted`` where its optimisation breaks a bond."""
    exe = paths.executable("mopac", "mopac")
    if exe is None:
        raise RpcError(ENGINE_UNAVAILABLE, "MOPAC is not bundled on this platform", {"code": "ENGINE_NOT_BUNDLED", "engine": "mopac", "program": "MOPAC"})
    unpaired = spin.unpaired(mol, f_shell=False)
    threads = 1 if mol.GetNumAtoms() <= ONE_THREAD else capabilities.recommended_threads()
    keywords = ["PM7", "PRECISE", f"CHARGE={Chem.GetFormalCharge(mol)}", f"THREADS={threads}"]
    if unpaired:
        keywords += ["UHF", MULTIPLICITY[min(unpaired, len(MULTIPLICITY) - 1)]]
    if not optimize:
        keywords.append("1SCF")
    flag = 1 if optimize else 0
    conf = mol.GetConformer()
    lines = [" ".join(keywords), "MoleculeForge heat of formation", ""]
    for atom in mol.GetAtoms():
        p = conf.GetAtomPosition(atom.GetIdx())
        lines.append(f"{atom.GetSymbol():<3}{p.x:14.8f} {flag}{p.y:14.8f} {flag}{p.z:14.8f} {flag}")
    work = paths.scratch_dir() / f"mopac-{uuid.uuid4().hex[:10]}"
    work.mkdir(parents=True)
    try:
        (work / "job.mop").write_text("\n".join(lines) + "\n\n", encoding="utf-8")
        ctx.progress(percent_from, "pm7", say("methodOptimisation" if optimize else "methodSinglePoint", method="PM7"), force=True)
        code, _ = run_process(ctx, [str(exe), "job.mop"], cwd=str(work), env=capabilities.engine_env("mopac", threads), timeout=1800)
        out_path = work / "job.out"
        text = out_path.read_text(encoding="utf-8", errors="replace") if out_path.exists() else ""
        hof = re.search(r"FINAL HEAT OF FORMATION\s*=\s*([-\d.]+)\s*KCAL/MOL\s*=\s*([-\d.]+)\s*KJ/MOL", text)
        if code != 0 or hof is None:
            error = re.search(r"(?m)^\s*(.*(?:ERROR|NOT (?:AVAILABLE|PARAMETERIZED)).*)$", text)
            raise RpcError(ENGINE_UNAVAILABLE, "PM7 calculation failed", {"code": "ENGINE_FAILED", "engine": "mopac", "detail": error.group(1).strip() if error else "",
                                                                           "program": "MOPAC"})
        if optimize and (gone := shapes.parted(_optimised(mol, work / "job.arc"))):
            raise Parted(gone[0])
        result: dict[str, Any] = {
            # PM7 mean absolute error for organic heats of formation is about 4-5 kcal/mol (~20 kJ/mol).
            "heatOfFormation": {"value": float(hof.group(2)), "unit": "kJ/mol", "method": METHOD, "uncertainty": 20.0},
            "heatOfFormationKcal": {"value": float(hof.group(1)), "unit": "kcal/mol", "method": METHOD, "uncertainty": 4.8},
        }
        ip = re.search(r"IONIZATION POTENTIAL\s*=\s*([-\d.]+)\s*EV", text)
        if ip:
            result["ionizationPotential"] = {"value": float(ip.group(1)), "unit": "eV", "method": f"{METHOD} Koopmans"}
        dip = re.search(r"(?m)^\s*SUM\s+[-\d.]+\s+[-\d.]+\s+[-\d.]+\s+([-\d.]+)", text)
        if dip:
            result["dipoleMomentPm7"] = {"value": float(dip.group(1)), "unit": "D", "method": METHOD}
        ctx.progress(percent_to, "pm7", say("methodDone", method="PM7"), force=True)
        return result
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _optimised(mol: Chem.Mol, archive: Path) -> Chem.Mol:
    """The molecule where MOPAC's archive file has its atoms (" N  -0.96000000 +1  1.12000000 +1  0.03000000 +1"), or as it is where that lists others."""
    moved = Chem.Mol(mol)
    text = archive.read_text(encoding="utf-8", errors="replace") if archive.exists() else ""
    place = r"\s+(-?\d+\.\d+)\s+\+[01]"
    rows = re.findall(rf"(?m)^\s*([A-Z][a-z]?){place}{place}{place}", text.partition("FINAL GEOMETRY OBTAINED")[2])
    if [row[0] for row in rows] == [atom.GetSymbol() for atom in mol.GetAtoms()]:
        moved.GetConformer().SetPositions(np.array([row[1:] for row in rows], dtype=float))
    return moved
