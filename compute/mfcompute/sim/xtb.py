"""GFN2-xTB / GFN-FF via the bundled ``xtb`` executable (LGPL-3.0, separate process)."""

from __future__ import annotations

import json
import re
import shutil
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
from rdkit import Chem
from rdkit.Chem import rdMolTransforms

from .. import capabilities, paths
from ..chem import shapes, spin
from ..jobs import JobContext, run_process
from ..progress import say
from ..rpc import ENGINE_UNAVAILABLE, RpcError

HARTREE_TO_EV = 27.211386245988
HARTREE_TO_KCAL = 627.509474
AU_DIPOLE_TO_DEBYE = 2.541746473
BOHR3_TO_ANG3 = 0.148184711
MAX_Z = 86  # GFN parametrisations cover H–Rn
#: Up to this size an optimised structure's vibrations take no longer than its optimisation.
CHECKED_ATOMS = 60
MAX_ROUNDS = 6
#: Imaginary vibrations up to this (cm⁻¹) are taken for the noise of xtb's Hessian, as xtb takes them itself.
NOISE = 20.0
IMAGINARY = -10.0  # cm⁻¹; the search for a minimum follows weaker ones too, where the energy then tells which they are
PUSH = 0.25  # Å, of the atom that moves most
#: What a push past a saddle point has to gain (Eh, 0.01 kcal/mol): methyl groups that turn freely have vibrations that come
#: out imaginary by the noise of the calculation.
LEVEL = 1.6e-5
#: Along a vibration as slow as this (cm⁻¹) the forces are too weak to tell where the energy is lowest: the acetyl group of
#: ethyl acetate came to rest 15° short of its place.
SLOW = 40.0
#: Two C=O groups side by side in an open chain lie flat, their oxygens on opposite sides, as measured and by SCS-MP2/
#: def2-TZVP. GFN2-xTB is 1 to 5.6 kcal/mol too low when they are at right angles, so it turns oxalic acid by 91°, dimethyl
#: oxalate by 73° and biacetyl by 29°. A term k(1 − cos φ), nil where they are flat, holds those that start within 45° of it;
#: what it adds at 30° (1.1 kcal/mol) is what GFN2-xTB lacks there (0.1 to 1.2). Crowded ones (benzil) are turned in truth, so
#: one that still ends up more than ``LET_GO`` from flat is let go; carboxylates may be turned too.
HOLD = 0.0128  # Eh
LET_GO = 15.0  # degrees
DIONE = Chem.MolFromSmarts("[OX1]=[CX3;!$(C[O-])]-&!@[CX3;!$(C[O-])]=[OX1]")
#: GFN2-xTB's bonds to mercury, thallium and lead, and those of divalent tin and germanium, are 0.1 to 0.4 Å too long: Hg(CH₃)₂
#: 2.35 Å (measured 2.08), PbF₂ 2.48 (2.04). The app's rule is within 0.05 of 45 measured ones, so a bond this much (Å)
#: longer than the rule has it is the method's error.
STRETCHED = 0.12


@dataclass
class XtbResult:
    method: str
    energy_hartree: float | None = None
    gap_ev: float | None = None
    homo_ev: float | None = None
    lumo_ev: float | None = None
    # The highest occupied level's index in ``orbital_energies_ev`` (None: no orbitals, as with GFN-FF).
    homo: int | None = None
    dipole_debye: float | None = None
    dipole_vector_debye: list[float] | None = None
    charges: list[float] = field(default_factory=list)
    orbital_energies_ev: list[float] = field(default_factory=list)
    occupations: list[float] = field(default_factory=list)
    polarizability_au: float | None = None
    coordinates: list[list[float]] | None = None
    frequencies: list[float] = field(default_factory=list)
    ir_intensities: list[float] = field(default_factory=list)
    reduced_masses: list[float] = field(default_factory=list)
    normal_modes: list[list[list[float]]] = field(default_factory=list)
    # The Cartesian Hessian (Eh/bohr², 3N × 3N, row-major) of a --hess or --ohess run, at ``coordinates``.
    hessian: list[float] | None = None
    converged: bool = True
    cycles: int = 0
    # Whether ``optimize`` came upon a saddle point first, the structure's own or one on its way, and went on from it.
    from_saddle: bool = False
    # The bonds held flat (``HOLD``), as the app names them (C2–C4).
    held: list[str] = field(default_factory=list)
    # The bonds that came apart (``shapes.parted``), and the solvent that holds them, in which the calculation was then done again.
    parted: list[str] = field(default_factory=list)
    solvent: str | None = None
    version: str = ""
    raw_tail: str = ""


def available() -> bool:
    return paths.executable("xtb", "xtb") is not None


def supports(mol: Chem.Mol) -> bool:
    return all(a.GetAtomicNum() <= MAX_Z for a in mol.GetAtoms())


def _write_xyz(mol: Chem.Mol, path: Path) -> None:
    conf = mol.GetConformer()
    lines = [str(mol.GetNumAtoms()), "MoleculeForge"]
    for atom in mol.GetAtoms():
        p = conf.GetAtomPosition(atom.GetIdx())
        lines.append(f"{atom.GetSymbol():<3}{p.x:16.10f}{p.y:16.10f}{p.z:16.10f}")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _folded(mol: Chem.Mol, four: tuple[int, ...]) -> float:
    """How far (degrees) an O=C–C=O group is from flat with its oxygens on opposite sides."""
    return float(180.0 - abs(rdMolTransforms.GetDihedralDeg(mol.GetConformer(), *four)))


def flat_diones(mol: Chem.Mol) -> list[tuple[int, ...]]:
    """The O=C–C=O groups to be held flat, each by its four atoms."""
    return [four for four in mol.GetSubstructMatches(DIONE) if _folded(mol, four) < 45]


def _holding(mol: Chem.Mol, held: list[tuple[int, ...]]) -> float:
    """What ``HOLD`` adds to the energy (Eh)."""
    return float(sum(HOLD * (1 - np.cos(np.radians(_folded(mol, four)))) for four in held))


@dataclass
class Stretched:
    """A bond that GFN2-xTB makes far longer (Å) than it is, as the app names it (Hg2–C1)."""

    bond: str
    length: float
    usual: float


def _weakly_bound(atom: Chem.Atom) -> bool:
    z = atom.GetAtomicNum()
    return z in (80, 81, 82) or (z in (32, 50) and shapes.electron_pairs(atom) > atom.GetDegree())


def stretched(mol: Chem.Mol) -> Stretched | None:
    """The bond that is furthest beyond ``STRETCHED``, if any is."""
    position = mol.GetConformer().GetPositions()
    worst: Stretched | None = None
    for bond in mol.GetBonds():
        ends = bond.GetBeginAtom(), bond.GetEndAtom()
        for metal, other in (ends, ends[::-1]):
            if not _weakly_bound(metal) or metal.GetDegree() > 4 or metal.GetFormalCharge() < 0 or bond.IsInRing() or shapes.holds_twice(other, metal):
                continue
            length = float(np.linalg.norm(position[metal.GetIdx()] - position[other.GetIdx()]))
            usual = shapes.bond_length(metal, other.GetIdx())
            if length - usual > max(STRETCHED, worst.length - worst.usual if worst else 0.0):
                worst = Stretched(f"{metal.GetSymbol()}{metal.GetIdx() + 1}–{other.GetSymbol()}{other.GetIdx() + 1}", round(length, 2), round(usual, 2))
    return worst


def run(
    mol: Chem.Mol,
    ctx: JobContext,
    *,
    task: str = "sp",
    gfn: str = "2",
    opt_level: str = "normal",
    percent_from: float = 0.0,
    percent_to: float = 100.0,
    stage: str = "xtb",
    solvent: str | None = None,
    timeout: float = 3600.0,
    max_cycles: int | None = None,
    held: list[tuple[int, ...]] | None = None,
) -> XtbResult:
    exe, method = paths.executable("xtb", "xtb"), method_name(gfn)
    if exe is None:
        raise RpcError(ENGINE_UNAVAILABLE, "xtb is not bundled on this platform", {"code": "ENGINE_NOT_BUNDLED", "engine": "xtb", "program": method})
    if not supports(mol):
        raise RpcError(ENGINE_UNAVAILABLE, "GFN methods cover elements up to Rn (Z=86)", {"code": "ELEMENT_COVERAGE", "engine": "xtb"})
    work = paths.scratch_dir() / f"xtb-{uuid.uuid4().hex[:10]}"
    work.mkdir(parents=True)
    try:
        _write_xyz(mol, work / "input.xyz")
        charge, unpaired = Chem.GetFormalCharge(mol), spin.unpaired(mol, f_shell=False)
        args = [str(exe), "input.xyz", "--chrg", str(charge), "--uhf", str(unpaired)]
        args += ["--gfnff"] if gfn == "ff" else ["--gfn", gfn, "--json"]
        if task == "opt":
            args += ["--opt", opt_level]
        elif task == "ohess":
            args += ["--ohess", opt_level]
        elif task == "hess":
            args += ["--hess"]
        if solvent:
            args += ["--alpb", solvent]
        if held:
            angles = [f"   dihedral: {','.join(str(i + 1) for i in four)},180.0" for four in held]
            (work / "held.inp").write_text("\n".join(["$constrain", f"   force constant={HOLD}", *angles, "$end", ""]), encoding="utf-8")
            args += ["--input", "held.inp"]
        if task in ("opt", "ohess"):
            # xtb's default cycle budget can stop floppy molecules short of the minimum.
            args += ["--cycles", str(max_cycles or max(500, 12 * mol.GetNumAtoms()))]
        threads = capabilities.recommended_threads()
        args += ["--parallel", str(threads)]
        env = capabilities.engine_env("xtb")
        n_atoms = mol.GetNumAtoms()
        expected_cycles = max(10, min(400, 3 * n_atoms))
        cycles = 0
        conf_lines: list[str] = []

        def on_line(line: str) -> None:
            nonlocal cycles
            match = re.search(r"CYCLE\s+(\d+)", line)
            if match:
                cycles = int(match.group(1))
                frac = min(0.95, cycles / expected_cycles)
                ctx.progress(percent_from + (percent_to - percent_from) * frac, stage, say("methodCycle", method=method, cycle=cycles))
            elif "Hessian" in line and "calculation" in line.lower():
                ctx.progress(percent_from + (percent_to - percent_from) * 0.6, stage, say("vibrationalHessian"))
            conf_lines.append(line)

        code, output = run_process(ctx, args, cwd=str(work), env=env, timeout=timeout, on_line=on_line)
        result = None if code else _parse(work, output, gfn, unpaired)
        if result is None or (task in ("opt", "ohess") and result.coordinates is None):
            tail = "".join(output.splitlines(True)[-25:])
            raise RpcError(ENGINE_UNAVAILABLE, "xtb calculation failed",
                           {"code": "ENGINE_FAILED", "engine": "xtb", "exitCode": code, "log": tail, "program": method})
        result.cycles, result.solvent = cycles, solvent
        if solvent:
            result.method += f"/ALPB({solvent})"
        result.converged = "FAILED TO CONVERGE" not in output.upper() and "NOT CONVERGED" not in output.upper()
        return result
    finally:
        shutil.rmtree(work, ignore_errors=True)


def optimize(
    mol: Chem.Mol,
    ctx: JobContext,
    *,
    gfn: str = "2",
    checked: int = CHECKED_ATOMS,
    percent_from: float = 0.0,
    percent_to: float = 100.0,
    stage: str = "xtb",
) -> XtbResult:
    """Optimise ``mol``, in place, until it is at a minimum (``_to_minimum``). Nothing is around it there, and some molecules turn
    into others then: a proton of glycine's zwitterion goes over to the carboxylate, one of NH₄Cl to the chloride. Where a bond
    comes apart, the calculation starts anew in water (ALPB), where those exist. What water does not hold either (the 1-propyl
    cation, which becomes the 2-propyl one) stays as it came out, its broken bonds named in ``parted``."""
    start = mol.GetConformer().GetPositions()
    result = _to_minimum(mol, ctx, gfn=gfn, checked=checked, percent_from=percent_from, percent_to=percent_to, stage=stage)
    result.parted = shapes.parted(mol)
    if not result.parted or gfn != "2":
        return result
    place(mol, start.tolist())
    try:
        wet = _to_minimum(mol, ctx, gfn=gfn, checked=checked, percent_from=(percent_from + percent_to) / 2, percent_to=percent_to, stage=stage, solvent="water")
        if not shapes.parted(mol):
            wet.parted = result.parted
            return wet
    except RpcError as exc:
        if (exc.data or {}).get("code") != "ENGINE_FAILED":  # cancelled
            raise
    place(mol, result.coordinates)
    return result


def _to_minimum(
    mol: Chem.Mol,
    ctx: JobContext,
    *,
    gfn: str,
    checked: int,
    percent_from: float,
    percent_to: float,
    stage: str,
    solvent: str | None = None,
) -> XtbResult:
    """Optimise ``mol``, in place, until it is at a minimum. The forces vanish on a saddle point as well, where a structure
    stays that symmetry holds there (biphenyl drawn flat, the flat NH₂ groups of urea), so one of up to ``checked`` atoms is
    looked at by its vibrations: where one is imaginary, the next round starts a little further along it, and where that ends on
    a slope too gentle to feel, a little further still. An O=C–C=O group that is flat is held so (``HOLD``)."""
    task = "ohess" if 1 < mol.GetNumAtoms() <= checked else "opt"
    held = flat_diones(mol) if gfn == "2" else []
    found: list[XtbResult] = []  # where the forces vanish, each lower than the one before
    ahead, reach, resting = np.zeros(0), 1, False
    cycles, start, width = 0, percent_from, (percent_to - percent_from) / 2
    for left in reversed(range(MAX_ROUNDS)):
        result = run(mol, ctx, task=task, gfn=gfn, opt_level="tight", percent_from=start, percent_to=start + width, stage=stage, held=held, solvent=solvent)
        cycles, start, width = cycles + result.cycles, start + width, width / 2
        place(mol, result.coordinates)
        if not result.converged:
            continue
        flat = [four for four in held if _folded(mol, four) < LET_GO]
        if len(flat) < len(held) and left:
            held, found = flat, []
            continue
        gain = (found[-1].energy_hartree or 0.0) - (result.energy_hartree or 0.0) if found else np.inf
        step = _downhill(result)
        if gain > LEVEL or (step is None and gain > -LEVEL and not resting):
            resting = step is None
            if resting and (not found or min(result.frequencies, default=np.inf) > SLOW):
                found.append(result)
                break
            if step is None:
                step = ahead
            elif found and np.vdot(step, _displacement(found[-1], result)) < 0:
                step = -step  # on along the way it came, not back over the top
            found.append(result)
            ahead, reach = step, 1
        elif resting:
            break
        elif reach == 1:
            reach = 2
        else:
            break  # nothing to gain: a methyl group that turns freely
        if left:
            place(mol, (np.array(found[-1].coordinates) + reach * ahead).tolist())
    if found:
        result = found[-1]
        place(mol, result.coordinates)
        result.from_saddle = (found[0].energy_hartree or 0.0) - (result.energy_hartree or 0.0) > LEVEL
    result.cycles = cycles
    if held and result.energy_hartree is not None:
        result.energy_hartree -= _holding(mol, held)  # GFN2-xTB's own
    result.held = ["–".join(f"{mol.GetAtomWithIdx(i).GetSymbol()}{i + 1}" for i in sorted(four[1:3])) for four in held]
    return result


def _downhill(result: XtbResult) -> np.ndarray | None:
    """A step along the lowest vibration if that is imaginary, the same way on every computer."""
    if not result.frequencies or min(result.frequencies) > IMAGINARY:
        return None
    mode = np.array(result.normal_modes[int(np.argmin(result.frequencies))])
    mode *= PUSH / np.linalg.norm(mode, axis=1).max()
    return mode if mode.flat[int(np.argmax(np.abs(mode)))] > 0 else -mode


def _displacement(before: XtbResult, after: XtbResult) -> np.ndarray:
    """How each atom has moved, but for a move of the whole molecule."""
    a, b = (p - p.mean(axis=0) for p in (np.array(before.coordinates), np.array(after.coordinates)))
    u, _, vt = np.linalg.svd(a.T @ b)
    turn = u @ np.diag([1.0, 1.0, np.sign(np.linalg.det(u @ vt))]) @ vt
    return np.asarray(b - a @ turn)


def place(mol: Chem.Mol, coordinates: list[list[float]] | None) -> None:
    conf = mol.GetConformer()
    for idx, xyz in enumerate(coordinates or []):
        conf.SetAtomPosition(idx, xyz)


def load_xtb_json(path: Path) -> dict[str, Any]:
    """xtbout.json, which is not always valid JSON.

    xtb copies its command line into the file ("program call") as it is, so on Windows the
    backslashes in the path to xtb.exe are invalid escapes. xtb writes no escapes of its own, so when
    the file does not parse, every backslash in it is a literal one and is escaped. The path is in
    the system code page there, not necessarily UTF-8 (a Thai user name in an installation path)."""
    text = path.read_text(encoding="utf-8", errors="replace")
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        data = json.loads(text.replace("\\", "\\\\"))
    if not isinstance(data, dict):
        raise ValueError(f"{path.name} does not hold a JSON object")
    return data


def method_name(gfn: str) -> str:
    return "GFN-FF" if gfn == "ff" else f"GFN{gfn}-xTB"


def _parse(work: Path, output: str, gfn: str, unpaired: int = 0) -> XtbResult | None:
    """What xtb has written; None if its results are missing. The force field writes no xtbout.json: its energy and xtb's version are
    read from what it prints, and there are no orbitals."""
    if gfn == "ff":
        energies = re.findall(r"TOTAL ENERGY\s+(-?\d+\.\d+) Eh", output)
        version = re.search(r"xtb version (\S+(?: \(\w+\))?)", output)
        data = {"total energy": energies[-1], "xtb version": version[1] if version else ""} if energies else {}
    else:
        data = load_xtb_json(work / "xtbout.json") if (work / "xtbout.json").exists() else {}
    if not data:
        return None
    result = XtbResult(method=method_name(gfn), version=str(data.get("xtb version", "")))
    result.energy_hartree = float(data["total energy"]) if "total energy" in data else None
    dip = data.get("dipole / a.u.")
    if dip:
        vec = [float(x) * AU_DIPOLE_TO_DEBYE for x in dip]
        result.dipole_vector_debye = [round(v, 5) for v in vec]
        result.dipole_debye = round(sum(v * v for v in vec) ** 0.5, 5)
    result.charges = [float(q) for q in data.get("partial charges", [])]
    energies = [float(e) for e in data.get("orbital energies / eV", [])]
    occ = [float(o) for o in data.get("fractional occupation", [])]
    result.orbital_energies_ev = energies
    result.occupations = occ
    if energies and len(energies) == len(occ):
        # xtb spreads the electrons over near levels (an electron temperature of 300 K), so a level holding a
        # thousandth of one is not the HOMO: that is the last level the electrons fill one after another, the
        # unpaired ones each a level of its own. xtb's own gap is counted the same way.
        filled = (round(sum(occ)) + unpaired) // 2
        if 0 < filled <= len(energies):
            result.homo, result.homo_ev = filled - 1, energies[filled - 1]
        if filled < len(energies):
            result.lumo_ev = energies[filled]
        if result.homo is not None and result.lumo_ev is not None and "HOMO-LUMO gap / eV" in data:  # H has no LUMO, Na⁺ no HOMO: xtb says 0
            result.gap_ev = float(data["HOMO-LUMO gap / eV"])
    match = re.search(r"Mol\.\s+α\(0\)\s+/au\s+:\s+([-\d.Ee+]+)", output)
    if match:
        result.polarizability_au = float(match.group(1))
    result.coordinates = _read_xyz(work / "xtbopt.xyz")
    if (work / "g98.out").exists():
        _parse_g98(work / "g98.out", result)
    if (work / "hessian").exists():
        result.hessian = _parse_hessian(work / "hessian")
    result.raw_tail = "".join(output.splitlines(True)[-12:])
    return result


def _read_xyz(path: Path) -> list[list[float]] | None:
    if not path.exists():
        return None
    return [[float(v) for v in row.split()[1:4]] for row in path.read_text(encoding="utf-8").splitlines()[2:] if row.strip()]


def _parse_hessian(path: Path) -> list[float] | None:
    """xtb's ``hessian`` file (Turbomole's $hessian block: the 3N × 3N matrix, five numbers to a line), or None
    when it is not a whole square matrix."""
    values: list[float] = []
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        text = line.strip()
        if not text or text.startswith("$"):
            continue
        try:
            values.extend(float(v) for v in text.split())
        except ValueError:
            return None
    side = round(len(values) ** 0.5)
    return values if values and side * side == len(values) and side % 3 == 0 else None


def _parse_g98(path: Path, result: XtbResult) -> None:
    lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    i = 0
    while i < len(lines):
        line = lines[i]
        if line.strip().startswith("Frequencies --"):
            freqs = [float(x) for x in line.split("--")[1].split()]
            block: dict[str, list[float]] = {"freq": freqs}
            j = i + 1
            while j < len(lines) and "--" in lines[j]:
                key, values = lines[j].split("--", 1)
                block[key.strip()] = [float(x) for x in values.split()]
                j += 1
            # lines[j] is the "Atom AN X Y Z" header
            j += 1
            displacements: list[list[list[float]]] = [[] for _ in freqs]
            while j < len(lines):
                parts = lines[j].split()
                if len(parts) != 2 + 3 * len(freqs) or not parts[0].isdigit():
                    break  # the next block's mode numbers
                vals = [float(x) for x in parts[2:]]
                for k in range(len(freqs)):
                    displacements[k].append(vals[3 * k: 3 * k + 3])
                j += 1
            result.frequencies.extend(freqs)
            result.ir_intensities.extend(block.get("IR Inten", [0.0] * len(freqs)))
            result.reduced_masses.extend(block.get("Red. masses", [0.0] * len(freqs)))
            result.normal_modes.extend(displacements)
            i = j
        else:
            i += 1


def as_properties(result: XtbResult) -> dict[str, dict[str, Any]]:
    """Map an xtb result onto spec 6.4 property records (value + unit + method)."""
    method = result.method
    props: dict[str, dict[str, Any]] = {}
    if result.energy_hartree is not None:
        props["totalEnergy"] = {"value": round(result.energy_hartree, 8), "unit": "Eh", "method": method}
    if result.homo_ev is not None:
        props["homo"] = {"value": round(result.homo_ev, 4), "unit": "eV", "method": method}
    if result.lumo_ev is not None:
        props["lumo"] = {"value": round(result.lumo_ev, 4), "unit": "eV", "method": method}
    if result.gap_ev is not None:
        props["homoLumoGap"] = {"value": round(result.gap_ev, 4), "unit": "eV", "method": method}
    if result.dipole_debye is not None:
        props["dipoleMoment"] = {"value": round(result.dipole_debye, 3), "unit": "D", "method": method}
        props["dipoleVector"] = {"value": result.dipole_vector_debye, "unit": "D", "method": method}
    if result.charges:
        props["partialChargesXtb"] = {"value": [round(q, 4) for q in result.charges], "unit": "e", "method": f"{method} Mulliken"}
    if result.polarizability_au is not None:
        props["polarizability"] = {
            "value": round(result.polarizability_au * BOHR3_TO_ANG3, 4),
            "unit": "Å³",
            "method": f"{method} D4 model static α(0)",
        }
    return props
