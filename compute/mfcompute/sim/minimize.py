"""``sim.minimize``: energy minimisation with a classical force field or a tight-binding method."""

from __future__ import annotations

import time
from typing import Any

import openmm
from openmm import unit
from rdkit import Chem

from ..chem import convert, shapes, spin
from ..jobs import JobContext
from ..models import MinimizeParams
from ..progress import say
from ..rpc import ENGINE_UNAVAILABLE, RpcError
from . import forcefield, openmm_mmff, xtb
from .notes import Notes

OPENMM_THRESHOLD = 1500  # atoms; larger MMFF systems minimise on OpenMM (cutoffs, multithreaded/GPU)
XTB_OPEN_SHELL_MAX_ATOMS = 300  # as geometry.AUTO_XTB_MAX_ATOMS: where a radical is refined instead of left to a force field


def run(params: MinimizeParams, ctx: JobContext) -> dict[str, Any]:
    started = time.perf_counter()
    mol = convert.with_hydrogens(convert.to_rdkit(params.molecule))
    method: str = params.method
    open_shell = [f"{a.GetSymbol()}{a.GetIdx() + 1}" for a in mol.GetAtoms() if shapes.open_shell(a)]
    if method == "auto":
        try:
            method = forcefield.choose_force_field(mol)
            # No force field has parameters for an unpaired electron on nitrogen, oxygen or a halogen (shapes.open_shell):
            # GFN2-xTB does these, as it does the molecules no force field covers at all.
            if (open_shell and mol.GetNumAtoms() <= XTB_OPEN_SHELL_MAX_ATOMS
                    and xtb.available() and xtb.supports(mol)):
                method = "GFN2-xTB"
        except RpcError:
            if not (xtb.available() and xtb.supports(mol)):
                raise
            method = "GFN2-xTB"  # SF₆, cisplatin
    properties: dict[str, dict[str, Any]] = {}
    notes = Notes()
    engine = "RDKit"
    converged = False
    if method in ("GFN2-xTB", "GFN-FF"):
        if not xtb.available():
            raise RpcError(ENGINE_UNAVAILABLE, "xtb is not available on this platform",
                           {"code": "ENGINE_NOT_BUNDLED", "engine": "xtb", "program": method})
        res = xtb.optimize(mol, ctx, gfn="ff" if method == "GFN-FF" else "2", stage="minimize")
        engine, converged = f"xtb {res.version}", res.converged
        if res.energy_hartree is not None:
            properties["potentialEnergy"] = {"value": round(res.energy_hartree, 8), "unit": "Eh", "method": res.method}
        properties.update({k: v for k, v in xtb.as_properties(res).items() if k not in ("totalEnergy",)})
        properties["optimizationCycles"] = {"value": res.cycles, "unit": "", "method": f"{res.method} ANC optimiser"}
        if res.parted:
            notes.add("inWater" if res.solvent else "parted", method=method, bond=res.parted[0])
        if method == "GFN2-xTB" and spin.uncertain(mol):
            notes.add("metalSpin", unpaired=spin.unpaired(mol))
        for bond in res.held[:1]:
            notes.add("heldFlat", bond=bond)
        if method == "GFN2-xTB" and (long := xtb.stretched(mol)):
            notes.add("stretched", bond=long.bond, length=long.length, usual=long.usual)
    elif method in ("MMFF94", "MMFF94s") and mol.GetNumAtoms() > OPENMM_THRESHOLD:
        engine, converged = _openmm_minimize(mol, method, params.maxSteps, ctx, properties)
    else:
        result = forcefield.minimize(mol, method, ctx, max_steps=params.maxSteps, stream=params.streamFrames, stage="minimize")
        converged = result.converged
        properties["potentialEnergy"] = {"value": round(result.energy_final, 5), "unit": "kcal/mol", "method": method}
        properties["initialEnergy"] = {"value": round(result.energy_initial, 5), "unit": "kcal/mol", "method": method}
        properties["gradientRms"] = {"value": round(result.gradient_rms, 6), "unit": "kcal/(mol·Å)", "method": method}
        properties["iterations"] = {"value": result.iterations, "unit": "", "method": "RDKit BFGS"}
        if result.isomer_lost:
            notes.add("isomerLost", method=method)
        elif not converged:
            notes.add("minimizeStepLimit", steps=params.maxSteps)
    if open_shell and method != "GFN2-xTB":
        notes.add("openShell", method=method, atom=open_shell[0])
    for atom in shapes.strayed(mol)[:1]:
        notes.add("otherShape", method=method, atom=atom)
    geometry = convert.from_rdkit(mol, mol_id=params.molecule.id, name=params.molecule.name,
                                  source=params.molecule.meta.source, props=params.molecule.props,
                                  category=params.molecule.meta.category)
    ctx.progress(100, "done", say("minimizeDone"), force=True)
    return {
        "jobId": ctx.job_id,
        "method": "energy minimisation",
        "engine": engine,
        "forceField": method if method not in ("GFN2-xTB",) else None,
        "hamiltonian": method if method == "GFN2-xTB" else None,
        "converged": converged,
        "durationMs": int((time.perf_counter() - started) * 1000),
        "geometry": geometry,
        "properties": properties,
        **notes.as_result(),
    }


def _openmm_minimize(mol: Chem.Mol, method: str, max_steps: int, ctx: JobContext, properties: dict[str, Any]) -> tuple[str, bool]:
    system, _ = openmm_mmff.build_system(mol, method)
    context, _ = openmm_mmff.open_context(system, lambda: openmm.VerletIntegrator(0.001))
    context.setPositions(openmm_mmff.positions_nm(mol))
    e0 = context.getState(getEnergy=True).getPotentialEnergy().value_in_unit(unit.kilocalorie_per_mole)

    class Reporter(openmm.MinimizationReporter):  # type: ignore[misc]
        def report(self, iteration, x, grad, args):  # type: ignore[no-untyped-def]
            if ctx.cancelled:
                return True
            if iteration % 10 == 0:
                ctx.progress(min(95.0, 100 * iteration / max_steps), "minimize", say("methodIteration", method="OpenMM L-BFGS", iteration=iteration))
            return False

    openmm.LocalEnergyMinimizer.minimize(context, 0.5, max_steps, Reporter())
    ctx.check()
    state = context.getState(getEnergy=True, getPositions=True, getForces=True)
    e1 = state.getPotentialEnergy().value_in_unit(unit.kilocalorie_per_mole)
    pos = state.getPositions(asNumpy=True).value_in_unit(unit.angstrom)
    conf = mol.GetConformer()
    for idx, (x, y, z) in enumerate(pos):
        conf.SetAtomPosition(idx, (float(x), float(y), float(z)))
    import numpy as np

    forces = np.asarray(state.getForces(asNumpy=True).value_in_unit(unit.kilocalorie_per_mole / unit.angstrom))
    grms = float(np.sqrt((forces**2).mean()))
    properties["potentialEnergy"] = {"value": round(e1, 5), "unit": "kcal/mol", "method": f"{method} (OpenMM, 1.2 nm cutoff)"}
    properties["initialEnergy"] = {"value": round(e0, 5), "unit": "kcal/mol", "method": method}
    properties["gradientRms"] = {"value": round(grms, 6), "unit": "kcal/(mol·Å)", "method": method}
    name = context.getPlatform().getName()
    del context
    return f"OpenMM ({name})", grms < 0.5
