"""One-click structure repair (``chem.repairGeometry``) and geometric analysis helpers.

Pipeline: detect → auto-correct chemistry → perceive hybridisation/VSEPR → add hydrogens →
choose starting coordinates (keep usable user geometry, else ETKDGv3) → minimise (MMFF94,
UFF fallback) → optional GFN2-xTB refinement → diff + report.

Idempotency: when the input is already chemically valid with a usable geometry, only the
final-stage method is run from the current coordinates; if the structure moves less than
``OPTIMAL_RMSD`` (or the energy changes by less than ``OPTIMAL_DE``) the original coordinates are
returned unchanged and the report says
``already-optimal``.
"""

from __future__ import annotations

import contextlib
import math
import time
from collections.abc import Callable
from typing import Any

import numpy as np
from rdkit import Chem
from rdkit.Chem import rdMolAlign

from .. import capabilities
from ..data import elements
from ..jobs import JobContext
from ..models import Molecule
from ..progress import say
from ..rpc import RpcError
from ..sim import dft, forcefield, xtb
from . import conformers, convert, large, reference, shapes, uff, validate

OPTIMAL_RMSD = 0.005  # Å: a fresh optimisation moves further; a re-run of a converged one does not
# A force field knows only the structures it was fitted to, so "auto" refinement finishes small and medium systems with
# GFN2-xTB.
AUTO_XTB_MAX_ATOMS = 300
OPTIMAL_DE = 0.05  # kcal/mol
DFT_FINAL = dft.OPT_LEVEL
MAX_LISTED_CHANGES = 2000
OVERLAPS = ("ATOMS_OVERLAP", "CLASH")
HYBRID_STERIC = {
    Chem.HybridizationType.SP: 2,
    Chem.HybridizationType.SP2: 3,
    Chem.HybridizationType.SP3: 4,
    Chem.HybridizationType.SP3D: 5,
    Chem.HybridizationType.SP3D2: 6,
}
#: The methods a repair report names, in English, by key. Each methods entry carries "methodKey" and,
#: for its details, "detailsKey" with "detailsParams", so the interface shows them in the reader's
#: language (common.json repair.methodName.<key>, repair.details.<key>); tests keep both in step.
METHOD_NAMES = {
    "sanitize": "RDKit sanitisation + MoleculeForge minimal-fix rules",
    "perceive": "RDKit hybridisation + VSEPR (Gillespie) domain counting",
    "etkdg": "RDKit ETKDGv3 distance geometry",
    "classicalForceField": "classical force field",
    "xtbOpt": "GFN2-xTB (ANC optimiser, tight)",
    "dftOpt": dft.OPT_METHOD,
}


def _count(n: int, noun: str) -> str:
    return f"{n} {noun}{'' if n == 1 else 's'}"


def _outcome(converged: bool) -> str:
    return "converged" if converged else "not converged"


DETAILS: dict[str, Callable[[dict[str, Any]], str]] = {
    "corrections": lambda p: _count(p["count"], "automatic correction"),
    "seed": lambda p: f"random seed {p['seed']}",
    "lowestForm": lambda p: f"lowest in energy of up to {_count(p['count'], 'structure')}, random seed {p['seed']}",
    # Steps are counted in whole chunks (forcefield.minimize), so a converged count is an upper bound.
    "steps": lambda p: f"converged within {_count(p['count'], 'step')}" if p["converged"] else f"not converged after {_count(p['count'], 'step')}",
    "cycles": lambda p: f"{_count(p['count'], 'cycle')}, {_outcome(p['converged'])}",
    "heldFlat": lambda p: f"{_count(p['count'], 'cycle')}, {_outcome(p['converged'])}; the C=O groups on either side of {p['bond']} were held in one plane, because GFN2-xTB alone twists such groups too easily",
    "isomerLost": lambda p: "not used: its forces turn a double bond or a stereocentre over",
    "inWater": lambda p: f"{_count(p['count'], 'cycle')}, {_outcome(p['converged'])}; in water (ALPB model), because without a solvent the bond {p['bond']} breaks",
    "parted": lambda p: f"not used: it breaks the bond {p['bond']}",
    "otherShape": lambda p: f"not used: it gives {p['atom']} a shape other than the one VSEPR predicts",
    "stretched": lambda p: f"not used: it makes the bond {p['bond']} {p['length']:.2f} Å long, where {p['usual']:.2f} Å is usual",
    "failed": lambda p: "not used: the calculation failed; the geometry from before it was kept",
    "skippedXtb": lambda p: "skipped: GFN2-xTB is unavailable or an element lies outside H–Rn",
    "skippedForceField": lambda p: "skipped: no MMFF94 or UFF atom types; GFN2-xTB used directly",
    "skippedDft": lambda p: f"skipped: PySCF is not available on this platform; the {p['forceField']} geometry was kept",
}
#: Why a repair could not run, by key (common.json repair.reason.<key>).
REASONS = {"noEnergyModel": "No force field or tight-binding method in MoleculeForge covers every element in this structure."}


def _method(stage: str, *, name: str | None = None, method: str | None = None,
            details: tuple[str, dict[str, Any]] | None = None) -> dict[str, Any]:
    """One methods-list entry: the English text, plus the keys the interface translates.

    ``name`` is a METHOD_NAMES key; ``method`` is a proper name shown as it is (MMFF94s, GFN2-xTB).
    """
    entry: dict[str, Any] = {"stage": stage, "method": METHOD_NAMES[name] if name else str(method), "details": ""}
    if name:
        entry["methodKey"] = name
    if details:
        key, params = details
        entry.update(details=DETAILS[key](params), detailsKey=key, detailsParams=params)
    return entry


HYBRID_LABEL = {
    Chem.HybridizationType.S: "s",
    Chem.HybridizationType.SP: "sp",
    Chem.HybridizationType.SP2: "sp2",
    Chem.HybridizationType.SP3: "sp3",
    Chem.HybridizationType.SP3D: "sp3d",
    Chem.HybridizationType.SP3D2: "sp3d2",
}


# ---------------------------------------------------------------------------
# Measurement
# ---------------------------------------------------------------------------


def _angle(a: np.ndarray, b: np.ndarray, c: np.ndarray) -> float:
    u, v = a - b, c - b
    cosang = float(np.dot(u, v) / (np.linalg.norm(u) * np.linalg.norm(v) + 1e-12))
    return math.degrees(math.acos(max(-1.0, min(1.0, cosang))))


def _dihedral(p0: np.ndarray, p1: np.ndarray, p2: np.ndarray, p3: np.ndarray) -> float:
    b0, b1, b2 = p0 - p1, p2 - p1, p3 - p2
    b1n = b1 / (np.linalg.norm(b1) + 1e-12)
    v = b0 - np.dot(b0, b1n) * b1n
    w = b2 - np.dot(b2, b1n) * b1n
    x = float(np.dot(v, w))
    y = float(np.dot(np.cross(b1n, v), w))
    return math.degrees(math.atan2(y, x))


def measure(mol: Chem.Mol, conf_id: int = -1) -> dict[str, list[dict[str, Any]]]:
    pos = mol.GetConformer(conf_id).GetPositions()
    symbols = [a.GetSymbol() for a in mol.GetAtoms()]
    bonds, angles, dihedrals = [], [], []
    for bond in large.bonds(mol):
        i, j = bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()
        bonds.append({"atoms": [i, j], "elements": [symbols[i], symbols[j]], "order": reference.bond_order(bond),
                      "value": float(np.linalg.norm(pos[i] - pos[j]))})
    for atom in mol.GetAtoms():
        j = atom.GetIdx()
        nbrs = sorted(n.GetIdx() for n in atom.GetNeighbors())
        for x in range(len(nbrs)):
            for y in range(x + 1, len(nbrs)):
                i, k = nbrs[x], nbrs[y]
                angles.append({"atoms": [i, j, k], "elements": [symbols[i], symbols[j], symbols[k]],
                               "value": _angle(pos[i], pos[j], pos[k])})
    for bond in large.bonds(mol):
        j, k = bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()
        for ni in mol.GetAtomWithIdx(j).GetNeighbors():
            i = ni.GetIdx()
            if i == k:
                continue
            for nl in mol.GetAtomWithIdx(k).GetNeighbors():
                l_idx = nl.GetIdx()
                if l_idx in (j, i):
                    continue
                dihedrals.append({"atoms": [i, j, k, l_idx], "elements": [symbols[i], symbols[j], symbols[k], symbols[l_idx]],
                                  "value": _dihedral(pos[i], pos[j], pos[k], pos[l_idx])})
    return {"bonds": bonds, "angles": angles, "dihedrals": dihedrals}


def perceive(mol: Chem.Mol) -> list[dict[str, Any]]:
    """Hybridisation, steric number, lone pairs and VSEPR class for every heavy atom (no class for a metal or a terminal atom)."""
    ring_info = mol.GetRingInfo()
    flat = set(conformers.flat_lone_pairs(mol))
    out = []
    for atom in mol.GetAtoms():
        if atom.GetAtomicNum() == 1:
            continue
        sigma = atom.GetDegree()
        hyb = _hybridization(atom, flat)
        steric = HYBRID_STERIC.get(hyb)
        lone_pairs = max(0, steric - sigma) if steric is not None else 0
        vclass = reference.vsepr_class(sigma, lone_pairs) if sigma >= 2 and not elements.is_metal(atom.GetSymbol()) else None
        ideal = reference.VSEPR_ANGLES.get(vclass) if vclass else None
        small_ring = ring_info.MinAtomRingSize(atom.GetIdx()) if ring_info.NumAtomRings(atom.GetIdx()) else 0
        out.append({
            "atom": atom.GetIdx(),
            "element": atom.GetSymbol(),
            "hybridization": HYBRID_LABEL.get(hyb, str(hyb).lower()),
            "stericNumber": steric,
            "sigmaBonds": sigma,
            "lonePairs": lone_pairs,
            "vsepr": vclass,
            "idealAngle": ideal[0] if ideal else None,
            "aromatic": atom.GetIsAromatic(),
            "smallestRing": small_ring or None,
        })
    return out


def _hybridization(atom: Chem.Atom, flat: set[int]) -> Chem.HybridizationType:
    """RDKit's, but for three kinds of atom it has as others: a carbon with an unpaired electron is flat (CH₃, benzyl; CF₃ is a
    pyramid), and so is a nitrogen or an oxygen whose lone pair fills an empty orbital beside it (``flat``: borazine). The
    phosphorus of a phosphole is a pyramid, though its ring counts as aromatic."""
    z, hyb = atom.GetAtomicNum(), atom.GetHybridization()
    if hyb == Chem.HybridizationType.SP3:
        lending = sum(n.GetAtomicNum() in (7, 8, 9, 17) for n in atom.GetNeighbors())
        radical = z == 6 and atom.GetDegree() == 3 and atom.GetNumRadicalElectrons() == 1 and lending < 2
        return Chem.HybridizationType.SP2 if radical or (z in (7, 8) and atom.GetIdx() in flat) else hyb
    paired = z in (15, 33) and atom.GetDegree() == 3 and (shapes.electron_pairs(atom) == 4 or (atom.GetIsAromatic() and not atom.GetFormalCharge()))
    return Chem.HybridizationType.SP3 if paired and hyb == Chem.HybridizationType.SP2 else hyb


#: These take part of the lone pair of a nitrogen beside them: silicon, phosphorus, sulfur and the elements below.
TAKES_PART = {14, 15, 16, 32, 33, 34, 50, 51, 52}


def _soft(atom: Chem.Atom) -> bool:
    """An angle that bends easily: at an oxygen bound to a heavier atom or boron, at the nitrogen of X=C=N–R or of a phosphazene,
    or at one with three neighbours beside silicon, phosphorus or sulfur."""
    neighbours = atom.GetNeighbors()
    if atom.GetAtomicNum() == 8:
        return any(n.GetAtomicNum() > 10 or n.GetAtomicNum() == 5 for n in neighbours)
    if atom.GetAtomicNum() != 7:
        return False
    if atom.GetDegree() == 3:
        return any(n.GetAtomicNum() in TAKES_PART for n in neighbours)
    return any(n.GetAtomicNum() in (14, 15) or (n.GetDegree() == 2 and all(b.GetBondType() == Chem.BondType.DOUBLE for b in n.GetBonds())) for n in neighbours)


def _by_rings(atom: Chem.Atom, i: int, k: int) -> tuple[float, float]:
    """The least and the widest angle that rings of five leave between two of an atom's neighbours: 94 to 98° at an atom that
    bridges a ring of six (C7 of norbornane), and all that two such rings leave outside them, 144°."""
    fives = [set(ring) for ring in atom.GetOwningMol().GetRingInfo().AtomRings() if len(ring) == 5 and atom.GetIdx() in ring]
    inside = sum({i, k} <= ring for ring in fives)
    return 93.0 if inside > 1 else 180.0, 147.0 if len(fives) > 1 and not inside and atom.GetDegree() == 3 else 0.0


def kabsch_rmsd(a: np.ndarray, b: np.ndarray) -> float:
    if len(a) == 0:
        return 0.0
    pa = a - a.mean(axis=0)
    pb = b - b.mean(axis=0)
    h = pa.T @ pb
    u, _s, vt = np.linalg.svd(h)
    d = np.sign(np.linalg.det(vt.T @ u.T))
    corr = np.diag([1.0, 1.0, d])
    rot = vt.T @ corr @ u.T
    diff = (rot @ pa.T).T - pb
    return float(np.sqrt((diff**2).sum() / len(a)))


# ---------------------------------------------------------------------------
# Repair pipeline
# ---------------------------------------------------------------------------


def _usable_geometry(molecule: Molecule) -> bool:
    if not convert.is_3d(molecule):
        return False
    issues = validate.geometry_issues(molecule)
    if any(i.code in OVERLAPS for i in issues):
        return False
    long_or_short = sum(1 for i in issues if i.code in ("BOND_TOO_LONG", "BOND_TOO_SHORT"))
    return long_or_short == 0


def _diff(before: dict[str, list[dict[str, Any]]], after: dict[str, list[dict[str, Any]]], mapping: dict[int, int],
          method: str) -> dict[str, Any]:
    def keyed(items: list[dict[str, Any]], remap: bool) -> dict[tuple[int, ...], dict[str, Any]]:
        out = {}
        for item in items:
            atoms = [mapping.get(a, -1) for a in item["atoms"]] if remap else item["atoms"]
            if -1 in atoms:
                continue
            key = tuple(atoms)
            if key[0] <= key[-1]:
                out[key] = item
            else:  # read from the other end, its elements too, so each atom number keeps its own element
                out[key[::-1]] = {**item, "elements": item["elements"][::-1]}
        return out

    result: dict[str, Any] = {}
    for kind, unit, threshold in (("bonds", "Å", 0.005), ("angles", "°", 0.5), ("dihedrals", "°", 2.0)):
        old = keyed(before[kind], True)
        new = keyed(after[kind], False)
        changes = []
        for key, item in new.items():
            if key not in old:
                continue
            delta = item["value"] - old[key]["value"]
            if kind == "dihedrals":
                delta = (delta + 180.0) % 360.0 - 180.0
            if abs(delta) >= threshold:
                changes.append({
                    "atoms": list(key), "elements": item["elements"],
                    "old": round(old[key]["value"], 4), "new": round(item["value"], 4),
                    "delta": round(delta, 4), "unit": unit, "rule": method,
                    **({"order": item["order"]} if kind == "bonds" else {}),
                })
        changes.sort(key=lambda c: -abs(c["delta"]))
        result[kind] = changes[:MAX_LISTED_CHANGES]
        result[f"{kind}Total"] = len(changes)
    return result


def _within(values: np.ndarray, low: float, high: float) -> bool:
    return bool(np.all((values >= low) & (values <= high)))


def geometry_tables(mol: Chem.Mol) -> dict[str, Any]:
    """The bonds by type and the angles by atom, against their expected ranges, and the closest contact."""
    data = measure(mol)
    groups: dict[tuple[str, bool], list[tuple[float, reference.BondRef]]] = {}
    for bond, (label, aromatic, ref) in zip(data["bonds"], map(shapes.expected_bond, large.bonds(mol)), strict=True):
        groups.setdefault((label, aromatic), []).append((bond["value"], ref))
    margin = reference.BOND_MARGIN
    bond_table = []
    for (label, aromatic), of_type in sorted(groups.items(), key=lambda g: g[0]):
        vals = np.array([value for value, _ in of_type])
        refs = [ref for _, ref in of_type]  # a metal's bonds of one name can differ (a carbonyl's to it and to its neighbour)
        bond_table.append({
            "type": label, "aromatic": aromatic, "count": int(vals.size), "mean": round(float(vals.mean()), 4),
            "min": round(float(vals.min()), 4), "max": round(float(vals.max()), 4), "unit": "Å",
            "reference": {"typical": round(sum(r.typical for r in refs) / len(refs), 3), "low": min(r.low for r in refs),
                          "high": max(r.high for r in refs), "source": refs[0].source},
            "withinRange": all(r.low * (1 - margin) <= value <= r.high * (1 + margin) for value, r in of_type),
        })
    perceived = {p["atom"]: p for p in perceive(mol)}
    angle_groups: dict[tuple[str, str], list[tuple[float, tuple[float, float, float]]]] = {}
    for ang in data["angles"]:
        info = perceived.get(ang["atoms"][1])
        if info is None or info["vsepr"] is None or (info["smallestRing"] or 9) <= 4:
            continue  # in small rings the ring sets the angles
        atom = mol.GetAtomWithIdx(info["atom"])
        expected = reference.angle_reference(info["element"], info["vsepr"], soft=_soft(atom))
        if expected is not None:
            least, widest = _by_rings(atom, ang["atoms"][0], ang["atoms"][2])
            expected = expected[0], min(expected[1], least), max(expected[2], widest)
            angle_groups.setdefault((info["element"], info["vsepr"]), []).append((ang["value"], expected))
    angle_table = []
    for (element, cls), found in sorted(angle_groups.items()):
        vals = np.array([value for value, _ in found])
        low, high = min(e[1] for _, e in found), max(e[2] for _, e in found)
        angle_table.append({
            "element": element, "class": cls, "count": int(vals.size), "mean": round(float(vals.mean()), 3),
            "min": round(float(vals.min()), 3), "max": round(float(vals.max()), 3), "unit": "°", "ideal": found[0][1][0], "range": [low, high],
            "withinRange": all(e[1] - reference.ANGLE_MARGIN <= value <= e[2] + reference.ANGLE_MARGIN for value, e in found),
        })
    pos = mol.GetConformer().GetPositions()
    min_nb: dict[str, Any] = {"value": None, "unit": "Å", "atoms": None}
    if len(pos) > 1:
        from scipy.spatial import cKDTree

        excluded = set()
        for bond in large.bonds(mol):
            excluded.add((min(bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()), max(bond.GetBeginAtomIdx(), bond.GetEndAtomIdx())))
        for atom in mol.GetAtoms():
            nbrs = [n.GetIdx() for n in atom.GetNeighbors()]
            for x in range(len(nbrs)):
                for y in range(x + 1, len(nbrs)):
                    excluded.add((min(nbrs[x], nbrs[y]), max(nbrs[x], nbrs[y])))
        tree = cKDTree(pos)
        best = math.inf
        for i, j in tree.query_pairs(3.0):
            if (i, j) in excluded:
                continue
            d = float(np.linalg.norm(pos[i] - pos[j]))
            if d < best:
                best, min_nb["atoms"] = d, [int(i), int(j)]
        if math.isfinite(best):
            min_nb["value"] = round(best, 4)
    return {"bondTable": bond_table, "angleTable": angle_table, "minNonBondedDistance": min_nb}


def repair(molecule: Molecule, *, refine: str, force_field: str, ctx: JobContext) -> dict[str, Any]:
    started = time.perf_counter()
    methods: list[dict[str, Any]] = []
    ctx.progress(2, "detect", say("detect"), force=True)
    initial_issues, _ = validate.detect(molecule)
    fix = validate.validate(molecule, [], [], True)
    fixed: Molecule = fix["molecule"]
    # Atoms on top of each other are what a repair is for: it builds a new geometry (_usable_geometry).
    blocking = [i for i in fix["issues"] if i.severity == "error" and i.code not in OVERLAPS]
    if blocking:
        return {
            "status": "failed",
            "reason": blocking[0].message,
            "issuesFound": initial_issues,
            "fixesApplied": fix["fixes"],
            "remainingIssues": blocking,
            "molecule": fixed,
            "durationMs": int((time.perf_counter() - started) * 1000),
        }
    methods.append(_method("sanitize", name="sanitize", details=("corrections", {"count": len(fix["fixes"])})))
    atom_map = {old: new for old, new in enumerate(fix["atomMap"]) if new >= 0}

    ctx.progress(8, "perceive", say("perceive"), force=True)
    rd = convert.to_rdkit(fixed)
    before_measure: dict[str, list[dict[str, Any]]] = {"bonds": [], "angles": [], "dihedrals": []}
    if molecule.atoms and not any(i.code in ("SELF_BOND", "DUPLICATE_BOND", "UNKNOWN_ELEMENT") for i in initial_issues):
        with contextlib.suppress(Exception):  # an unmeasurable input simply yields no "before" values
            before_measure = measure(convert.to_rdkit(molecule, sanitize=False))
    usable = _usable_geometry(fixed) and not shapes.is_drawing(rd) and not shapes.misshapen(rd)
    n_before = rd.GetNumAtoms()
    rd_h = convert.place_hydrogens(rd) if rd.GetNumConformers() and rd.GetConformer().Is3D() else Chem.AddHs(rd)
    added = list(range(n_before, rd_h.GetNumAtoms()))
    methods.append(_method("perceive", name="perceive"))
    chemically_clean = not any(i.severity == "error" for i in initial_issues)

    try:
        ff_name: str | None = forcefield.choose_force_field(rd_h, force_field)
    except RpcError:
        ff_name = None  # e.g. octahedral S in SF6 or tetrahedral Os(VIII): no UFF atom type
    xtb_ok = xtb.available() and xtb.supports(rd_h)
    use_xtb = xtb_ok and (
        refine == "gfn2-xtb" or ff_name is None or (refine == "auto" and rd_h.GetNumAtoms() <= AUTO_XTB_MAX_ATOMS)
    )
    if ff_name is None and not use_xtb:
        return {
            "status": "failed",
            "reason": REASONS["noEnergyModel"],
            "reasonKey": "noEnergyModel",
            "issuesFound": initial_issues, "fixesApplied": fix["fixes"], "remainingIssues": [], "molecule": fixed,
            "durationMs": int((time.perf_counter() - started) * 1000),
        }
    final_method = "GFN2-xTB" if use_xtb else str(ff_name)
    # Tiny molecules get a B3LYP geometry: GFN2-xTB is too coarse there (water opens to 107°).
    # A build without PySCF keeps the force-field geometry, which is closer to experiment for these
    # hydrides than GFN2-xTB.
    dft_unavailable = False
    if refine == "auto" and dft.tiny_hydride(rd_h):
        if dft.can_optimize_here():
            final_method = DFT_FINAL
            usable = usable and not shapes.flat_peroxide(rd_h)
        elif ff_name is not None:
            final_method = str(ff_name)
            dft_unavailable = True
    if refine == "gfn2-xtb" and final_method != "GFN2-xTB":
        methods.append(_method("refine", method="GFN2-xTB", details=("skippedXtb", {})))
    if ff_name is None:
        methods.append(_method("minimize", name="classicalForceField", details=("skippedForceField", {})))

    start_coords = rd_h.GetConformer().GetPositions().copy()
    embedded = tidied = candidate_optimal = False
    ff_result = None

    def rebuild() -> None:
        """New coordinates, whatever the present ones are."""
        nonlocal rd_h, embedded, added
        ctx.progress(15, "embed", say("embed", method="ETKDGv3"), force=True)
        rd_h = convert.embed_3d(rd_h)
        embedded = True
        added = list(range(n_before, rd_h.GetNumAtoms()))
        forms = conformers.compared(rd_h.GetNumAtoms())
        methods.append(_method("embed", name="etkdg", details=("lowestForm", {"count": forms, "seed": convert.EMBED_SEED}) if forms > 1 else ("seed", {"seed": convert.EMBED_SEED})))

    def by_force_field() -> None:
        nonlocal ff_result, candidate_optimal
        if ff_name is None:
            return
        ff_result = forcefield.minimize(rd_h, ff_name, ctx, max_steps=5000, stage="minimize", percent_from=25, percent_to=70)
        candidate_optimal = candidate_optimal and not ff_result.isomer_lost
        methods.append(_method("minimize", method=ff_name, details=("isomerLost", {}) if ff_result.isomer_lost else (
            "steps", {"count": int(ff_result.iterations), "converged": bool(ff_result.converged)})))

    if not (usable and not added) and (not usable or not rd_h.GetConformer().Is3D()):
        rebuild()
    candidate_optimal = chemically_clean and usable and not added and not embedded
    if final_method not in ("GFN2-xTB", DFT_FINAL) or embedded or added or not usable:
        by_force_field()
    xtb_result = None
    xtb_start_energy: float | None = None
    if final_method == "GFN2-xTB" and rd_h.GetNumAtoms() > 1:
        without_xtb = METHOD_NAMES["etkdg"] if ff_name is None else ff_name
        start = Chem.Mol(rd_h), embedded, added, ff_result, candidate_optimal
        steps_before = len(methods)
        for last in (embedded, True):
            before = Chem.Mol(rd_h)
            try:
                if candidate_optimal:
                    xtb_start_energy = xtb.run(rd_h, ctx, task="sp", gfn="2", percent_from=60, percent_to=70, stage="refine").energy_hartree
                xtb_result = xtb.optimize(rd_h, ctx, percent_from=70, percent_to=95, stage="refine")
                if xtb_result.solvent and candidate_optimal:  # what the start is worth there
                    xtb_start_energy = xtb.run(before, ctx, percent_from=95, percent_to=95, stage="refine", solvent=xtb_result.solvent).energy_hartree
                break
            except RpcError as exc:  # no solution for the electrons at these coordinates (XeF₂ bent to 100°)
                nothing_else = ff_name is None and not start[1]
                if (exc.data or {}).get("code") != "ENGINE_FAILED" or (last and nothing_else):
                    raise
                if not last:
                    candidate_optimal, xtb_start_energy = False, None
                    rebuild()
                    by_force_field()
        if xtb_result is None:
            (rd_h, embedded, added, ff_result, candidate_optimal), final_method = start, without_xtb
            del methods[steps_before:]
            if ff_result is None:
                by_force_field()
            methods.append(_method("refine", name="xtbOpt", details=("failed", {})))
        elif ((parted := xtb_result.parted if not xtb_result.solvent else []) or (strayed := shapes.strayed(rd_h)) or xtb.stretched(rd_h)
              or forcefield.changed_isomer(before, rd_h)):
            if parted:
                methods.append(_method("refine", name="xtbOpt", details=("parted", {"bond": parted[0]})))
            elif strayed:
                methods.append(_method("refine", name="xtbOpt", details=("otherShape", {"atom": strayed[0]})))
            elif long := xtb.stretched(rd_h):
                methods.append(_method("refine", name="xtbOpt", details=("stretched", {"bond": long.bond, "length": long.length, "usual": long.usual})))
            else:
                methods.append(_method("refine", name="xtbOpt", details=("isomerLost", {})))
            rd_h, xtb_result, final_method = before, None, without_xtb
            if ff_name is None:
                tidied = uff.tidy(rd_h, shapes.shapes(rd_h)) is not None
            elif ff_result is None:
                by_force_field()
        else:
            candidate_optimal = candidate_optimal and not xtb_result.from_saddle  # however little lower the minimum is
            count, converged, final_method = int(xtb_result.cycles), bool(xtb_result.converged), xtb_result.method
            if xtb_result.solvent:
                methods.append(_method("refine", name="xtbOpt", details=("inWater", {"count": count, "converged": converged, "bond": xtb_result.parted[0]})))
            elif xtb_result.held:
                methods.append(_method("refine", name="xtbOpt", details=("heldFlat", {"count": count, "converged": converged, "bond": xtb_result.held[0]})))
            else:
                methods.append(_method("refine", name="xtbOpt", details=("cycles", {"count": count, "converged": converged})))

    if dft_unavailable:
        methods.append(_method("refine", name="dftOpt", details=("skippedDft", {"forceField": str(ff_name)})))
    dft_result: dict[str, Any] | None = None
    if final_method == DFT_FINAL:
        dft_result = dft.optimize(rd_h, ctx, threads=capabilities.recommended_threads(), percent_from=60, percent_to=95, stage="refine")
        conf = rd_h.GetConformer()
        for idx, (x, y, z) in enumerate(dft_result["coordinates"]):
            conf.SetAtomPosition(idx, (x, y, z))
        methods.append(_method("refine", name="dftOpt", details=(
            "steps", {"count": int(dft_result["steps"]), "converged": bool(dft_result["converged"])})))

    final_coords = rd_h.GetConformer().GetPositions()
    common = min(len(start_coords), len(final_coords))
    rmsd = kabsch_rmsd(np.asarray(start_coords[:common]), np.asarray(final_coords[:common])) if not embedded else None
    energy_change: float | None
    if dft_result is not None:
        energy_change = abs(dft_result["initialEnergy"] - dft_result["energy"]) * dft.HARTREE_TO_KCAL
    elif xtb_result is not None and xtb_start_energy is not None and xtb_result.energy_hartree is not None:
        energy_change = abs(xtb_start_energy - xtb_result.energy_hartree) * xtb.HARTREE_TO_KCAL
    elif ff_result is not None:
        energy_change = abs(ff_result.energy_final - ff_result.energy_initial)
    else:
        energy_change = None if tidied else 0.0
    # "Already optimal" = nothing material changes: either the atoms barely move, or they drift along a
    # flat coordinate (e.g. a free benzyl rotation) with a negligible energy change.
    already_optimal = candidate_optimal and rmsd is not None and (rmsd < OPTIMAL_RMSD or (energy_change is not None and energy_change < OPTIMAL_DE))
    if already_optimal:
        final_molecule = molecule
        rd_report = convert.to_rdkit(molecule)
    else:
        final_molecule = convert.calculated(rd_h, molecule)
        # Re-embedding keeps the input's stereocentres; a connectivity fix may not, so it resets the origin.
        kept = molecule.meta.stereo if not fix["fixes"] else ""
        final_molecule = final_molecule.model_copy(update={"meta": final_molecule.meta.model_copy(update={"stereo": kept})})
        rd_report = rd_h
    ctx.progress(97, "report", say("report"), force=True)
    after_measure = measure(rd_report)
    changes = {"bonds": [], "angles": [], "dihedrals": [], "bondsTotal": 0, "anglesTotal": 0, "dihedralsTotal": 0}
    if not already_optimal and before_measure["bonds"]:
        changes = _diff(before_measure, after_measure, atom_map, final_method)
    tables = geometry_tables(rd_report)
    final_issues, _ = validate.detect(final_molecule)
    residual: dict[str, Any]
    if dft_result is not None:
        residual = {"value": round(dft_result["energy"], 8), "unit": "Eh", "method": f"{DFT_FINAL} total energy",
                    "kind": "total", "model": DFT_FINAL}
    elif xtb_result is not None and xtb_result.energy_hartree is not None:
        residual = {"value": round(xtb_result.energy_hartree, 8), "unit": "Eh", "method": f"{xtb_result.method} total energy",
                    "kind": "total", "model": xtb_result.method}
    else:
        if ff_name is not None:
            residual = {"value": round(forcefield.energy(rd_report, ff_name), 6), "unit": "kcal/mol",
                        "method": f"{ff_name} potential energy", "kind": "potential", "model": ff_name}
        else:
            residual = {"value": None, "unit": "kcal/mol", "method": "not applicable (single atom or no energy model)"}
    report = {
        "status": "already-optimal" if already_optimal else "repaired",
        "molecule": final_molecule,
        "issuesFound": initial_issues,
        "fixesApplied": fix["fixes"],
        "hybridization": perceive(rd_report),
        "changes": {**changes, "addedAtoms": [] if already_optimal else [
            {"atom": i, "element": rd_report.GetAtomWithIdx(i).GetSymbol(), "reason": "implicit hydrogen made explicit"}
            for i in added if i < rd_report.GetNumAtoms()
        ], "removedAtoms": [{"atom": old, "reason": "removed by valence fix"} for old, new in enumerate(fix["atomMap"]) if new < 0]},
        "methods": methods,
        "convergence": {
            "forceField": ff_result.as_dict() if ff_result else None,
            "xtb": {"method": xtb_result.method, "converged": xtb_result.converged, "cycles": xtb_result.cycles,
                    "energy": xtb_result.energy_hartree, "unit": "Eh"} if xtb_result else None,
            "dft": {"method": dft.OPT_METHOD, "converged": dft_result["converged"], "steps": dft_result["steps"],
                    "energy": dft_result["energy"], "unit": "Eh"} if dft_result else None,
        },
        "residualEnergy": residual,
        "rmsd": {"value": round(rmsd, 4) if rmsd is not None else None, "unit": "Å",
                 "note": "Kabsch-aligned RMSD between input and output coordinates" if rmsd is not None else "new coordinates generated"},
        "geometryCheck": tables,
        "finalIssues": final_issues,
        "atomMap": fix["atomMap"],
        "durationMs": int((time.perf_counter() - started) * 1000),
    }
    ctx.progress(100, "done", say("repairDone"), force=True)
    return report


def quick_relax(molecule: Molecule, ctx: JobContext, max_steps: int = 300, add_hydrogens: bool = False) -> Molecule:
    """Fast local relaxation for live editing feedback (no embedding, no report).

    Implicit hydrogens are included in the force field so heavy-atom geometry is realistic, then
    dropped again unless ``add_hydrogens`` is set, so the document's atom list never changes
    underneath the editor. Frames are streamed for the original atoms only. What no force field
    knows (SF₆, cisplatin) stays where it is, but gets its shape if it is a drawing or its bonds are far from their lengths.
    """
    n_original = len(molecule.atoms)
    rd = convert.to_rdkit(molecule)
    has_coords = rd.GetNumConformers() > 0 and rd.GetConformer().Is3D()
    rd_h = convert.place_hydrogens(rd) if has_coords else convert.embed_3d(rd)
    try:
        ff: str | None = forcefield.choose_force_field(rd_h)
    except RpcError:
        ff = None
    # UFF leaves a flat PF₅ in a tangle, and MMFF94 a flat cubane
    unshaped = (shapes.is_drawing(rd) and (ff != "MMFF94" or conformers.fused(rd))) or (ff != "MMFF94" and shapes.misshapen(rd))
    if has_coords and rd_h.GetNumAtoms() <= convert.LARGEST_BUILT and (unshaped or (ff is None and not _usable_geometry(molecule))):
        rd_h = convert.embed_3d(rd_h)
        rdMolAlign.AlignMol(rd_h, rd, atomMap=[(i, i) for i in range(n_original)])  # as near what is on screen as it can be
    stream_ctx = ctx
    if not add_hydrogens:
        def forward(method: str, params: dict[str, Any]) -> None:
            data = params.get("data")
            if method == "progress" and isinstance(data, dict) and isinstance(data.get("frame"), list):
                params = {**params, "data": {**data, "frame": data["frame"][:n_original]}}
            if ctx_emit is not None:
                ctx_emit(method, params)

        ctx_emit = ctx._emit
        stream_ctx = ctx.derive(forward)
    if ff is not None:
        start = Chem.Mol(rd_h)
        forcefield.nudge(rd_h)
        forcefield.minimize(rd_h, ff, stream_ctx, max_steps=max_steps, stream=True, stage="relax", start=start)
    if not add_hydrogens:
        rw = Chem.RWMol(rd_h)
        for idx in sorted(range(n_original, rd_h.GetNumAtoms()), reverse=True):
            rw.RemoveAtom(idx)
        rd_out = rw.GetMol()
        rd_out.UpdatePropertyCache(strict=False)
        relaxed = rd_out.GetConformer().GetPositions()
        atoms = [a.model_copy(update={"x": round(float(p[0]), 6), "y": round(float(p[1]), 6), "z": round(float(p[2]), 6)})
                 for a, p in zip(molecule.atoms, relaxed, strict=True)]
        return molecule.model_copy(update={"atoms": atoms})
    return convert.calculated(rd_h, molecule)
