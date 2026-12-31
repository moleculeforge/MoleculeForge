"""Gaussian input files that reproduce a MoleculeForge calculation, and results read back from the output
of Gaussian and other programs (with cclib: N. M. O'Boyle, A. L. Tenderholt and K. M. Langner,
J. Comput. Chem. 29, 839 (2008)).

The route states every setting that decides the numbers (basis-function type, grid, SCF convergence,
dispersion, frozen core, cavity), so the same calculation in Gaussian 16 gives the same energy.
"""

from __future__ import annotations

import io
import math
import re
from collections.abc import Iterable
from typing import Any

from . import analysis, catalog, gaussian_log
from .errors import QcError
from .notes import Notes
from .scf import HARTREE_EV, Settings, basis_for

_GRID = {"fine": "Int=FineGrid", "ultrafine": "Int=UltraFine", "superfine": "Int=SuperFineGrid"}
_SCF = {"tight": "SCF=Tight", "verytight": "SCF=VeryTight"}
_OPT = {"loose": "Loose", "normal": "", "tight": "Tight", "verytight": "VeryTight"}
_ICONS = {"distance": "B", "angle": "A", "dihedral": "D", "xyz": "X"}

# Gaussian's input reference asks for titles without @ # ! - _ \ and control characters: at the start
# of a line "@" includes a file, "!" starts a comment and "#" a route. Those, "\" and control
# characters are removed; hyphens and underscores stay inside a name (2-propanol) but never lead it.
_TITLE_UNSAFE = re.compile(r"[@#!\\\x00-\x1f\x7f-\x9f\u2028\u2029]")
DEFAULT_TITLE = "MoleculeForge calculation"


def title_line(title: str) -> str:
    """The title section of a Gaussian input: one line, at most 200 characters, never empty."""
    clean = " ".join(_TITLE_UNSAFE.sub(" ", title).split()).lstrip("-_ ")[:200].rstrip()
    return clean or DEFAULT_TITLE


def _with_option(keyword: str, option: str) -> str:
    """``keyword`` with one more option: Gaussian takes a method's options as one list, CCSD(T,Full), never as a
    second pair of brackets (CCSD(T)(Full) is not an input Gaussian reads)."""
    if keyword.endswith(")") and "(" in keyword:
        return f"{keyword[:-1]},{option})"
    return f"{keyword}({option})"


def method_keyword(s: Settings, basis: str = "") -> str:
    """The method as the route names it: the reference's prefix (U, RO) and, for correlated methods with every
    electron correlated, Full. Which core Gaussian freezes depends on the basis set's name, so a set of the 6-31G and
    6-311G families that is written out (``basis`` is then Gen) needs the core stated."""
    m = s.method
    keyword = m.keyword
    core = "Full" if not s.frozen_core else "FreezeG2" if basis == "Gen" and catalog.freezes_g2(s.basis.keyword) else ""
    if m.family == "wavefunction" and keyword != "HF":
        if core:
            keyword = _with_option(keyword, core)
        if s.unrestricted:
            keyword = "U" + keyword
        elif s.reference == "restricted-open":
            keyword = "RO" + keyword
    elif s.reference == "restricted-open":
        keyword = "RO" + keyword
    elif s.unrestricted and not s.open_shell:
        keyword = "U" + keyword  # Gaussian uses U automatically for open shells
    if m.mp2_fraction and core:
        keyword = _with_option(keyword, core)
    return keyword


# Population analyses the route can ask Gaussian for, in the order they are written. Gaussian fits one set of
# charges per job step ("only one density and method of charge fitting can be used in a job step"), so each
# further scheme gets a job step of its own that reads the first step's density (write_input).
_POPULATION = {"npa": "NPA", "chelpg": "CHelpG", "mk": "MK"}


def _population(task: dict[str, Any]) -> list[str]:
    if task.get("type", "energy") in ("irc", "scan"):
        return []  # a path's points have no population analysis here (nor any other property)
    asked = set(task.get("population") or [])
    return [name for key, name in _POPULATION.items() if key in asked]


def scf_keyword(s: Settings) -> str:
    """The SCF the method stands on, as a stability step names it (Gaussian's Stable is for HF and DFT): Hartree–Fock
    for a correlated method, else the method itself, without the options of a correlation part."""
    keyword = "HF" if s.method.family == "wavefunction" else s.method.keyword
    if s.reference == "restricted-open":
        return "RO" + keyword
    if s.unrestricted and not s.open_shell:
        return "U" + keyword  # Gaussian uses U automatically for open shells
    return keyword


def _scrf(s: Settings) -> str | None:
    if s.solvent_model == "none":
        return None
    solvent = catalog.solvent(s.solvent)
    model = {"pcm": "PCM", "cpcm": "CPCM", "smd": "SMD"}[s.solvent_model]
    return f"SCRF=({model},Solvent={solvent.gaussian or 'Generic,Read'})"


def _tail(s: Settings) -> list[str]:
    """What every step's route states about the SCF itself: solvent, grid, convergence and basis functions."""
    scrf = _scrf(s)
    return [*([scrf] if scrf else []), _GRID[s.grid], _SCF[s.scf], "6D 10F" if s.basis.cartesian else "5D 7F"]


def stability_step(s: Settings) -> bool:
    """Whether the input starts with a stability step: the workspace tests the SCF at the starting structure
    (worker.Job.run) unless asked not to; Gaussian has no stability analysis for restricted open-shell
    wavefunctions (its options are for restricted and unrestricted ones), so none is written for them."""
    return s.stable and s.reference != "restricted-open"


def stability_route(s: Settings, symbols: Iterable[str] = ()) -> str:
    """The stability step, as the workspace's test: a lower solution of the same kind (Int: RHF among RHF, UHF among
    UHF) is sought and followed (Opt)."""
    return " ".join([f"#P {scf_keyword(s)}/{gaussian_basis_keyword(s.basis, symbols)}", "Stable=(Opt,Int)", *_tail(s)])


def route(s: Settings, task: dict[str, Any], *, symbols: Iterable[str] = (), guess_read: bool = False) -> str:
    basis = gaussian_basis_keyword(s.basis, symbols)
    parts = [f"#P {method_keyword(s, basis)}/{basis}"]
    if guess_read:
        parts.append("Guess=Read")  # the stable orbitals of the step before
    kind = task.get("type", "energy")
    # A scan or reaction path computes the energy along it and nothing else (the worker skips properties), so its
    # input asks Gaussian for nothing else either: IRC with Freq is no job Gaussian runs.
    path = kind in ("irc", "scan")
    opt = task.get("optimization") or {}
    if kind in ("opt", "ts", "scan"):
        options = []
        if kind == "ts":
            options += ["TS", "CalcFC", "NoEigenTest"]
        elif opt.get("calcfc"):
            options.append("CalcFC")
        if kind == "scan" or opt.get("frozen"):
            options.append("ModRedundant")
        if _OPT.get(str(opt.get("convergence", "normal"))):
            options.append(_OPT[str(opt.get("convergence", "normal"))])
        max_steps = int(opt.get("maxSteps", 100))
        if max_steps != 100:
            options.append(f"MaxCycles={max_steps}")
        parts.append("Opt" + (f"=({','.join(options)})" if options else ""))
    elif kind == "irc":
        irc = task.get("irc") or {}
        options = ["CalcFC", f"MaxPoints={int(irc.get('maxPoints', 30))}",
                   f"StepSize={max(1, round(float(irc.get('stepSize', 0.1)) * 100))}"]
        # Gaussian's options for one direction are Forward and Reverse (it has no Backward).
        direction = {"forward": "Forward", "backward": "Reverse"}.get(str(irc.get("direction", "both")))
        if direction:
            options.append(direction)
        parts.append(f"IRC=({','.join(options)})")
    if task.get("frequencies") and not path:
        parts.append("Freq=Raman" if task.get("raman") else "Freq")
    if task.get("nmr") and not path:
        parts.append("NMR=GIAO")
    td = task.get("excitedStates")
    if td and not path:
        options = [f"NStates={int(td.get('states', 10))}"]
        if td.get("triplets"):
            options.append("Triplets")
        # Gaussian's TDA is TD-DFT's Tamm–Dancoff form; for Hartree–Fock that form is CIS.
        tda = "CIS" if s.method.keyword == "HF" else "TDA"
        parts.append((tda if td.get("tda") else "TD") + f"=({','.join(options)})")
    pops = _population(task)
    if pops:
        parts.append(f"Pop={pops[0]}")
    if task.get("polarizability") and not path:
        parts.append("Polar")
    if s.dispersion == "gd3":
        parts.append("EmpiricalDispersion=GD3")
    elif s.dispersion == "gd3bj":
        parts.append("EmpiricalDispersion=GD3BJ")
    parts += _tail(s)
    return " ".join(parts)


# Gaussian's own names where they differ from the usual spelling. The sets that are not built into Gaussian 16 (the diffuse
# def2 and the core-valence ones) are written out in full (Gen); so is a Pople set for the elements the workspace has it
# for and Gaussian's own copy does not cover (gaussian.com/basissets: 6-311G up to Kr, 3-21G up to Xe).
_GAUSSIAN_BASIS = {"def2-SVP": "Def2SVP", "def2-TZVP": "Def2TZVP", "def2-TZVPP": "Def2TZVPP", "def2-QZVP": "Def2QZVP",
                   "def2-QZVPP": "Def2QZVPP", "def2-SVPD": "Gen", "def2-TZVPD": "Gen", "cc-pCVDZ": "Gen", "cc-pCVTZ": "Gen",
                   "cc-pCVQZ": "Gen"}
_BEYOND_GAUSSIAN = {"I": ("6-311G", "6-311G(d)", "6-311G(d,p)"), "Cs": ("3-21G", "3-21G*")}


def gaussian_basis_keyword(basis: catalog.Basis, symbols: Iterable[str]) -> str:
    if any(basis.keyword in _BEYOND_GAUSSIAN.get(symbol, ()) for symbol in symbols):
        return "Gen"
    return _GAUSSIAN_BASIS.get(basis.keyword, basis.keyword)


def _gen_basis(symbols: list[str], basis: catalog.Basis) -> str:
    """The basis set in Gaussian's format for the elements present, as the workspace computes with it."""
    from pyscf import gto

    out = io.StringIO()
    shells = basis_for(basis, symbols)
    for sym in dict.fromkeys(symbols):
        out.write(f"{sym} 0\n")
        for shell in shells[sym] if isinstance(shells[sym], list) else gto.basis.load(shells[sym], sym):
            ang = shell[0]
            rows = shell[1:]
            ncontr = len(rows[0]) - 1
            for c in range(ncontr):
                prims = [(row[0], row[1 + c]) for row in rows if row[1 + c] != 0.0]
                out.write(f"{'SPDFGHI'[ang]} {len(prims)} 1.00\n")
                for exp, coef in prims:
                    out.write(f"  {exp:.10E} {coef:.10E}\n".replace("E", "D"))
        out.write("****\n")
    return out.getvalue()


def _checkpoint_name(title: str) -> str:
    """A checkpoint file name from the job's title (letters, digits, dot, hyphen and underscore)."""
    stem = re.sub(r"[^A-Za-z0-9._-]+", "_", title_line(title)).strip("._-")[:60]
    return f"{stem or 'moleculeforge'}.chk"


def write_input(symbols: list[str], coords_angstrom: list[list[float]], s: Settings, task: dict[str, Any], *,
                title: str = "", processors: int | None = None, memory_mb: int | None = None,
                checkpoint: str | None = None, isotopes: list[int | None] | None = None) -> str:
    """A Gaussian 16 input for this calculation. An atom labelled with an isotope is written as ``H(Iso=2)``,
    so Gaussian weights it with that isotope's mass, as the Quantum workspace does. When the workspace tests the
    SCF's stability (the default), the input does too: a first step finds the stable solution at the starting
    structure (Stable=(Opt,Int)) and the job starts from its orbitals (Guess=Read). Each population analysis after
    the first is a further job step (--Link1--) on the job's density, as Gaussian advises."""
    pops = _population(task)
    stable = stability_step(s)
    if (stable or len(pops) > 1) and not checkpoint:
        checkpoint = _checkpoint_name(title)  # the steps hand orbitals and densities on through it
    basis = gaussian_basis_keyword(s.basis, symbols)
    if basis == "Gen" and s.basis.ecp:
        heavy = sorted({sym for sym in symbols if _z(sym) >= 37})
        if heavy:
            raise QcError("QC_EXPORT_ECP", basis=s.basis.keyword, elements=", ".join(heavy))

    def link0(out: io.StringIO) -> None:
        if checkpoint:
            out.write(f"%chk={checkpoint}\n")
        if processors:
            out.write(f"%nprocshared={int(processors)}\n")
        if memory_mb:
            out.write(f"%mem={int(memory_mb)}MB\n")

    def step(out: io.StringIO, route_line: str, modredundant: str) -> None:
        """One job step with its molecule and the sections after it, in Gaussian's order (ModRedundant, Gen,
        SCRF=Read)."""
        link0(out)
        out.write(route_line + "\n\n")
        out.write(f"{title_line(title)}\n\n")
        out.write(f"{s.charge} {s.multiplicity}\n")
        for i, (sym, (x, y, z)) in enumerate(zip(symbols, coords_angstrom, strict=True)):
            iso = isotopes[i] if isotopes else None
            label = f"{sym}(Iso={int(iso)})" if iso else sym
            out.write(f" {label:<2} {x:16.8f} {y:16.8f} {z:16.8f}\n")
        out.write("\n")
        if modredundant:
            out.write(modredundant + "\n")
        if basis == "Gen":
            out.write(_gen_basis(symbols, s.basis) + "\n")
        if s.solvent_model != "none" and not catalog.solvent(s.solvent).gaussian:
            out.write(_generic_solvent(catalog.solvent(s.solvent), s.solvent_model) + "\n")

    out = io.StringIO()
    if stable:
        step(out, stability_route(s, symbols), "")
        out.write("--Link1--\n")
    step(out, route(s, task, symbols=symbols, guess_read=stable), _modredundant(task))
    for scheme in pops[1:]:
        out.write("--Link1--\n")
        link0(out)
        out.write(f"#P {method_keyword(s, basis)}/ChkBasis Geom=AllCheck Guess=Only Density=Check Pop={scheme}\n\n")
    return out.getvalue()


def _generic_solvent(solvent: catalog.Solvent, model: str) -> str:
    """The SCRF=Read input for a solvent Gaussian has no keyword for (Solvent=Generic,Read).

    PySCF's table, which the workspace's own calculations read, holds each solvent as (n at 293 K, n at 298 K,
    α, β, γ, ε, φ, ψ). EpsInf is n² (n at 293 K, as Gaussian's SMD defines it); SMD needs all seven of Gaussian's
    items. Before audit loop 53 the input also had a line "stoichiometry=Generic", which is no keyword
    of Gaussian's, and read the table as if it had seven columns, so every SMD descriptor was its neighbour's."""
    n, _n25, alpha, beta, gamma, eps, phi, psi = solvent.descriptors[:8]
    lines = [f"Eps={eps:.4f}", f"EpsInf={n * n:.4f}"]
    if model == "smd":
        lines += [f"HbondAcidity={alpha:.4f}", f"HbondBasicity={beta:.4f}", f"SurfaceTensionAtInterface={gamma:.4f}",
                  f"CarbonAromaticity={phi:.4f}", f"ElectronegativeHalogenicity={psi:.4f}"]
    return "\n".join(lines) + "\n"


def _far_side(n: int, bonds: list[tuple[int, int]], a: int, b: int, alone: int) -> set[int]:
    """The atoms that move with b when a coordinate from a to b is set: those on b's side of the bond a–b (b with
    them), or the whole molecule b is in when a is in another one (a hydrogen bond between two molecules); {alone}
    when b's side reaches a some other way (a ring, or two atoms of one molecule that are not bonded)."""
    neighbours: dict[int, set[int]] = {i: set() for i in range(n)}
    for x, y in bonds:
        neighbours[x].add(y)
        neighbours[y].add(x)
    seen, stack = {b}, [b]
    while stack:
        u = stack.pop()
        for v in neighbours[u]:
            if u == b and v == a:
                continue
            if v == a:
                return {alone}  # a is reached again without the bond: a ring
            if v not in seen:
                seen.add(v)
                stack.append(v)
    return seen


def _rotated(x: Any, moving: set[int], origin: Any, axis: Any, angle: float) -> Any:
    """``x`` with the atoms ``moving`` turned by ``angle`` (radians) about ``axis`` through ``origin`` (Rodrigues)."""
    import numpy as np

    k = np.asarray(axis, dtype=float)
    k = k / np.linalg.norm(k)
    out = np.array(x, dtype=float)
    for i in moving:
        v = out[i] - origin
        out[i] = origin + v * math.cos(angle) + np.cross(k, v) * math.sin(angle) + k * np.dot(k, v) * (1 - math.cos(angle))
    return out


def _angle(x: Any, i: int, j: int, k: int) -> float:
    import numpy as np

    u, v = x[i] - x[j], x[k] - x[j]
    return math.degrees(math.acos(max(-1.0, min(1.0, float(np.dot(u, v) / (np.linalg.norm(u) * np.linalg.norm(v)))))))


def _dihedral(x: Any, i: int, j: int, k: int, m: int) -> float:
    """Signed dihedral (IUPAC), as the interface and geomeTRIC measure it."""
    import numpy as np

    b0, b1, b2 = x[i] - x[j], x[k] - x[j], x[m] - x[k]
    b1 = b1 / np.linalg.norm(b1)
    v, w = b0 - np.dot(b0, b1) * b1, b2 - np.dot(b2, b1) * b1
    return math.degrees(math.atan2(float(np.dot(np.cross(b1, v), w)), float(np.dot(v, w))))


def scan_start(coords_angstrom: list[list[float]], bonds: list[tuple[int, int]], task: dict[str, Any]) -> list[list[float]]:
    """The structure with a scan's coordinate at the scan's first value.

    Gaussian's relaxed scan (Opt=ModRedundant, "B 1 2 S steps size") steps from the value the structure has: the
    line has no starting value. The workspace's scan starts where it was asked to, so the input's structure is set
    there first, as GaussView does when a bond length, angle or dihedral is typed: the atoms on the far side of the
    coordinate's last bond move, a whole molecule when the coordinate joins two, and the last atom alone when that
    bond is in a ring or the atoms are not bonded within one molecule. Gaussian's first point then relaxes
    everything else, as the workspace's does."""
    import numpy as np

    scan = task.get("scan") if task.get("type") == "scan" else None
    coordinate = (scan or {}).get("coordinate") or {}
    kind, atoms = coordinate.get("type"), [int(a) - 1 for a in coordinate.get("atoms") or []]
    x = np.array(coords_angstrom, dtype=float)
    n = len(x)
    if not scan or kind not in ("distance", "angle", "dihedral") or any(not 0 <= a < n for a in atoms):
        return coords_angstrom
    target = float(scan["start"])
    if kind == "distance":
        i, j = atoms
        d = x[j] - x[i]
        r = float(np.linalg.norm(d))
        if r < 1e-8 or abs(r - target) < 1e-7:
            return coords_angstrom
        shifted = sorted(_far_side(n, bonds, i, j, j))
        x[shifted] += d / r * (target - r)
    elif kind == "angle":
        i, j, k = atoms
        current = _angle(x, i, j, k)
        if abs(current - target) < 1e-6:
            return coords_angstrom
        axis = np.cross(x[i] - x[j], x[k] - x[j])
        if np.linalg.norm(axis) < 1e-8:  # linear: any direction across the bond
            axis = np.cross(x[k] - x[j], [1.0, 0.0, 0.0] if abs(x[k][0] - x[j][0]) < 0.9 * np.linalg.norm(x[k] - x[j]) else [0.0, 1.0, 0.0])
        x = _rotated(x, _far_side(n, bonds, j, k, k), x[j], axis, math.radians(target - current))
    else:
        i, j, k, m = atoms
        delta = (target - _dihedral(x, i, j, k, m) + 180.0) % 360.0 - 180.0
        if abs(delta) < 1e-6:
            return coords_angstrom
        # A right-handed turn about j→k by δ adds δ to the (IUPAC) dihedral.
        x = _rotated(x, _far_side(n, bonds, j, k, m), x[k], x[k] - x[j], math.radians(delta))
    return [[float(v) for v in row] for row in x]


def _modredundant(task: dict[str, Any]) -> str:
    lines = []
    opt = task.get("optimization") or {}
    for item in opt.get("frozen") or []:
        lines.append(f"{_ICONS[item['type']]} {' '.join(str(int(a)) for a in item['atoms'])} F")
    scan = task.get("scan")
    if task.get("type") == "scan" and scan:
        coord = scan["coordinate"]
        steps = int(scan["steps"])
        size = (float(scan["stop"]) - float(scan["start"])) / steps
        lines.append(f"{_ICONS[coord['type']]} {' '.join(str(int(a)) for a in coord['atoms'])} S {steps} {size:.6f}")
    return "\n".join(lines) + ("\n" if lines else "")


# -- reading output files --------------------------------------------------------------------------



def _hartree(ev: Any) -> float:
    """A cclib energy (eV) back in hartree, by cclib's own factor (27.21138505), so the result is the value
    the file printed. Dividing by HARTREE_EV (27.21138503, Gaussian's) would move it by 7e-10 relative."""
    from cclib.parser.utils import convertor

    return float(convertor(float(ev), "eV", "hartree"))


def _ev(wavenumber: Any) -> float:
    """A cclib excitation energy (cm⁻¹) back in eV, by cclib's own factor (8065.54429)."""
    from cclib.parser.utils import convertor

    return float(convertor(float(wavenumber), "wavenumber", "eV"))

# The cclib parsers used here: program output, read as data. Psi3's is left out because it passes a line
# of the file to eval() (cclib 1.8.1, parser/psi3parser.py), so a crafted file could run code; readers of
# files that are not a program's output (CJSON, XYZ, NBO, GAMESS $DATA) are left out too.
# tests/unit/compute/test_security_hardening.py fails if cclib's parser modules ever call eval or exec.
READABLE_PROGRAMS = ("ADF", "DALTON", "FChk", "GAMESS", "GAMESSUK", "Gaussian", "Jaguar", "Molcas", "Molpro",
                     "MOPAC", "NWChem", "ORCA", "Psi4", "QChem", "Turbomole", "XTB")


def _readable(parser: Any) -> bool:
    from cclib import parser as parsers

    return any(type(parser) is getattr(parsers, name) for name in READABLE_PROGRAMS)


def _imported_isotopes(data: Any, symbols: list[str]) -> list[int | None] | None:
    """The isotope each atom of an imported output was computed with where it is not the most abundant one, or
    None when every atom has its most abundant isotope's mass or the output gives no masses.

    Gaussian lists every atom's mass (AtmWgt) before the calculation: 2.0141018 for an atom given as H(Iso=2). The
    molecule made from the output keeps those labels, so a calculation run on it again weights the atoms as the
    output did. A mass that is no nuclide's (Gaussian accepts any, as Iso=2.5) labels nothing: a label is a mass
    number."""
    from pyscf.data import elements

    from ..chem.isotopes import isotope_mass

    raw = getattr(data, "atommasses", None)
    masses = [] if raw is None else [float(m) for m in raw]
    n = len(symbols)
    if not n or len(masses) < n or len(masses) % n:
        return None
    labels: list[int | None] = []
    # An output of several jobs (--Link1--) lists the atoms' masses once for each job: the last job's are the structure's.
    for sym, mass in zip(symbols, masses[-n:], strict=True):
        number = round(mass) if math.isfinite(mass) else 0
        common = float(elements.COMMON_ISOTOPE_MASSES[elements.charge(sym)])
        known = number > 0 and abs(isotope_mass(sym, number) - mass) < 1e-3
        labels.append(number if known and abs(mass - common) > 1e-3 else None)
    return labels if any(labels) else None


# Programs whose cclib reader records whether the calculation ended normally (FChk and Molcas never do, so a file of
# theirs is never called unfinished).
_REPORTS_SUCCESS = ("ADF", "DALTON", "GAMESS", "GAMESSUK", "Jaguar", "Molpro", "MOPAC", "NWChem", "ORCA", "Psi4",
                    "QChem", "Turbomole", "XTB")
# Charge schemes as cclib names them, and as results carry them. Other keys (cclib's "mulliken_sum", with the
# hydrogens' charges summed into their heavy atoms) are no per-atom charges and are left out.
_CHARGE_SCHEMES = {"mulliken": "mulliken", "lowdin": "lowdin", "natural": "npa", "chelpg": "chelpg",
                   "merz-kollman": "mk", "hirshfeld": "hirshfeld", "cm5": "cm5"}
# A Gaussian energy's name as people write it (archive keys, and the step reader's own).
_ENERGY_NAMES = {"MP4D": "MP4(D)", "MP4DQ": "MP4(DQ)", "MP4SDQ": "MP4(SDQ)", "MP4SDTQ": "MP4(SDTQ)", "CORR": "CCSD"}
# Without an archive entry (a job that failed or still runs), the highest level a geometry step printed.
_LEVELS = ("DH", "CCSD(T)", "CORR", "MP5", "MP4SDTQ", "MP4SDQ", "MP4DQ", "MP3", "MP2", "SCF")
_SCAN_COORDINATE = re.compile(r"^([RBAD])\((\d+(?:,\d+){1,3})\)$")
_SCAN_TYPES = {"R": ("distance", 2), "B": ("distance", 2), "A": ("angle", 3), "D": ("dihedral", 4)}
_HARTREE_J_MOL = 4.35974434e-18 * 6.02214129e23  # J/mol per hartree (CODATA 2010, Gaussian 16's)
_EXCITED_FCHK = ("CIS", "TD", "EOM")  # a formatted checkpoint's excited-state energies


def _cclib_level(meta: dict[str, Any]) -> str:
    """The level of theory cclib reads: the last method it met, or a DFT calculation's functional, with the basis.
    (cclib gives the functional as a string: joined character by character it read "B/3/L/Y/P".)"""
    methods = [str(m) for m in (meta.get("methods") or []) if m]
    method = methods[-1] if methods else ""
    functional = meta.get("functional")
    name = functional if isinstance(functional, str) and functional and method in ("", "DFT", "HF") else method
    name = {"CCSD-T": "CCSD(T)"}.get(name, name)
    basis = meta.get("basis_set")
    basis = basis if isinstance(basis, str) else ""
    return f"{name}/{basis}" if name and basis else name or basis


def _level(meta: dict[str, Any], log: gaussian_log.Log | None, fchk: gaussian_log.Fchk | None) -> str:
    """The level of theory as the file names it: a Gaussian job's archive entry ("RCCSD(T)-FC/STO-3G", "RB3LYP
    TD-FC/6-31G(d)"), a composite method's name, a formatted checkpoint's header, else what cclib read."""
    if log is not None:
        step = log.result
        if step.composite is not None:
            return step.composite[0]
        if step.archive is not None:
            a = step.archive
            return f"{a.method}/{a.basis}" if a.basis else a.method
    if fchk is not None:
        return fchk.level
    return _cclib_level(meta)


def _final(step: gaussian_log.Step) -> tuple[gaussian_log.Point, str, float, str] | None:
    """The energy a Gaussian job step computed for its result: the point it was computed at, the key the point
    carries it under ("" when it carries none, as for QCISD(T), whose energy only the archive entry lists), its value
    and its name.

    The archive entry names the job's energy, rounded to 7 decimals; the body printed the same energy with more, and
    that value is the one taken. The point is the one whose energy that is: the optimisation's last structure or the
    step's last SCF (the stable solution, after Stable=Opt), else an earlier SCF (a numerical frequency or gradient
    computes the energy again at displaced structures after the structure's own). A double hybrid's total is the one
    its E2 line prints."""
    if not step.points:
        return None
    last = step.points[step.trajectory[-1]] if step.trajectory else step.points[-1]
    if step.double_hybrid:
        point = last if "DH" in last.energies else next((p for p in reversed(step.points) if "DH" in p.energies), None)
        if point is not None:
            return point, "DH", point.energies["DH"], step.double_hybrid
    if step.archive is not None and step.archive.energies:
        key, value = step.archive.energies[-1]
        name = _ENERGY_NAMES.get(key, key)
        for point in (last, *reversed(step.points)):
            near = min(point.energies, key=lambda k: abs(point.energies[k] - value))
            if abs(point.energies[near] - value) <= 1e-6:
                return point, near, point.energies[near], name
        return last, "", value, name
    key = next(k for k in _LEVELS if k in last.energies)
    return last, key, last.energies[key], _ENERGY_NAMES.get(key, key)


def _gaussian_energy(log: gaussian_log.Log) -> dict[str, float] | None:
    step = log.result
    final = _final(step)
    if final is None:
        return None
    point, _, value, _ = final
    # A composite method's energy is its 0 K energy (zero-point energy included), as Gaussian reports it.
    total = step.composite[1] if step.composite is not None else value
    return {"total": total, "scf": point.energies["SCF"]}


def _fchk_energy(fchk: gaussian_log.Fchk, excited: bool) -> dict[str, float] | None:
    """A formatted checkpoint's total ("Total Energy") and SCF energy. An excited-state job's Total Energy is the
    excited state it followed (listed before it as "CIS Energy", TD-DFT's too, or CIS(D)'s "CIS-MP2 Energy"); its
    ground state's energy is the last other one listed before it (SCF, or MP2 for CIS(D))."""
    values = dict(fchk.energies)
    scf = values.get("SCF Energy")
    total = values.get("Total Energy", scf)
    if excited and "Total Energy" in values:
        names = [n for n, _ in fchk.energies]
        before = [v for n, v in fchk.energies[: names.index("Total Energy")] if not n.startswith(_EXCITED_FCHK)]
        total = before[-1] if before else scf
    if total is None:
        return None
    return {"total": total, **({"scf": scf} if scf is not None else {})}


def _cclib_energy(data: Any) -> tuple[dict[str, float] | None, str]:
    """The total cclib reads, and where from ("cc", "mp" or "scf"). A coupled-cluster run prints MP2 (MP3, MP4) on
    its way, so its coupled-cluster energy is the result, never the last MP energy."""
    scf_raw = getattr(data, "scfenergies", None)
    if scf_raw is None or not len(scf_raw):
        return None, "scf"
    scf = _hartree(scf_raw[-1])
    cc, mp = getattr(data, "ccenergies", None), getattr(data, "mpenergies", None)
    if cc is not None and len(cc):
        return {"total": _hartree(cc[-1]), "scf": scf}, "cc"
    if mp is not None and len(mp):
        last = mp[-1]
        return {"total": _hartree(last[-1] if hasattr(last, "__len__") else last), "scf": scf}, "mp"
    return {"total": scf, "scf": scf}, "scf"


def _scan(data: Any, points: list[gaussian_log.Point], converged: list[bool], series: list[float],
          natom: int) -> dict[str, Any] | None:
    """A Gaussian scan of one internal coordinate as a scan result: the coordinate from cclib (its definition, as
    D(3,4,9,10), and the value at each point), each point's structure and energy from the step reader."""
    names = list(getattr(data, "scannames", None) or [])
    parm = getattr(data, "scanparm", None)
    if len(names) != 1 or parm is None or len(parm) != 1:
        return None
    m = _SCAN_COORDINATE.match(str(names[0]))
    if not m:
        return None
    kind, count = _SCAN_TYPES[m.group(1)]
    atoms = [int(a) for a in m.group(2).split(",")]
    values = [float(v) for v in parm[0]]
    if (len(atoms) != count or not all(1 <= a <= natom for a in atoms) or len(values) != len(points)
            or not all(math.isfinite(v) for v in values) or any(p.geometry is None for p in points)):
        return None
    return {"coordinate": {"type": kind, "atoms": atoms},
            "points": [{"value": v, "energy": e, "converged": ok, "coordinates": p.geometry}
                       for v, e, ok, p in zip(values, series, converged, points, strict=True)]}


def _gaussian_path(log: gaussian_log.Log, data: Any, natom: int, out: dict[str, Any], notes: Notes) -> None:
    """The optimisation or scan in a Gaussian file, at the level its steps were computed at: a profile pairs each
    structure with its own energy, so both come from the same step of the same job."""
    step = log.path
    if step is not None:
        chosen = [step.points[k] for k in step.trajectory]
    else:
        # A rigid scan takes no optimisation steps: each SCF is a point.
        step = next((s for s in reversed(log.steps) if s.scan and len(s.points) > 1), None)
        if step is None:
            return
        chosen = list(step.points)
    final = _final(step)
    kind, name = (final[1], final[3]) if final else ("SCF", "")
    if any(p.geometry is None for p in chosen):
        return
    stepwise = bool(kind) and all(kind in p.energies for p in chosen)
    series = [p.energies[kind if stepwise else "SCF"] for p in chosen]
    if not stepwise and kind != "SCF":
        notes.add("importStepEnergiesScf", method=name)
    if step.scan:
        if step.trajectory:
            ends = step.ends
            picked = [chosen[t] for t, _ in ends]
            scan = _scan(data, picked, [ok for _, ok in ends], [series[t] for t, _ in ends], natom)
        else:
            scan = _scan(data, chosen, [True] * len(chosen), series, natom)
        if scan is not None:
            out["scan"] = scan
            if not all(p["converged"] for p in scan["points"]):
                notes.add("importNotConverged")
        return
    ended = bool(step.ends) and step.ends[-1][0] == len(step.trajectory) - 1
    converged = ended and step.ends[-1][1]
    ts = step.archive is not None and step.archive.job.endswith("TS")
    out["optimization"] = {"kind": "ts" if ts else "minimum", "converged": converged, "steps": len(chosen),
                           "coordinates": [p.geometry for p in chosen], "energies": series}
    if not converged:
        notes.add("importNotConverged")


def _cclib_path(data: Any, kind: str, level: str, out: dict[str, Any], notes: Notes) -> None:
    """The optimisation in another program's file: each structure cclib read, with the energy of the method the
    result is at when cclib read one per structure."""
    frames = getattr(data, "atomcoords", None)
    if frames is None or len(frames) < 2:
        return
    n = len(frames)
    scf = [_hartree(e) for e in getattr(data, "scfenergies", [])]
    series: list[float] | None = None
    if kind == "cc" and len(getattr(data, "ccenergies", [])) == n:
        series = [_hartree(e) for e in data.ccenergies]
    elif kind == "mp" and len(getattr(data, "mpenergies", [])) == n:
        series = [_hartree(row[-1] if hasattr(row, "__len__") else row) for row in data.mpenergies]
    elif kind == "scf" and len(scf) == n:
        series = scf
    if series is None and len(scf) == n:
        series = scf
        notes.add("importStepEnergiesScf", method=level.split("/")[0] or level)
    opt: dict[str, Any] = {"kind": "minimum", "converged": bool(getattr(data, "optdone", False)), "steps": n,
                           "coordinates": [[[float(v) for v in xyz] for xyz in frame] for frame in frames]}
    if series is not None:
        opt["energies"] = series
    out["optimization"] = opt
    if hasattr(data, "optdone") and not data.optdone:
        notes.add("importNotConverged")


def _thermochemistry(data: Any, log: gaussian_log.Log | None) -> dict[str, Any] | None:
    """Gaussian's thermochemistry section as it prints it (the E, Cv and S table in kJ/mol and J/(mol K), as the
    workspace's own), else what cclib reads (hartree; its entropy in hartree/K per molecule)."""
    th: dict[str, Any] = dict(log.thermo) if log is not None and log.thermo else {}
    for attr, key in (("zpve", "zeroPointCorrection"), ("enthalpy", "sumEnthalpy"), ("freeenergy", "sumGibbs"),
                      ("temperature", "temperature"), ("pressure", "pressure")):
        if key not in th and hasattr(data, attr):
            value = float(getattr(data, attr))
            if math.isfinite(value):
                th[key] = value
    if "entropy" not in th and hasattr(data, "entropy"):
        value = float(data.entropy) * _HARTREE_J_MOL
        if math.isfinite(value):
            th["entropy"] = {"total": value}
    return th or None


def _charges(data: Any, log: gaussian_log.Log | None, natom: int) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, raw in (getattr(data, "atomcharges", None) or {}).items():
        scheme = _CHARGE_SCHEMES.get(str(key).lower())
        if scheme is None:
            continue
        values = [float(v) for v in raw]
        if len(values) != natom or not all(math.isfinite(v) for v in values):
            continue
        out[scheme] = {"charges": values} if scheme in ("chelpg", "mk") else values
    if log is not None:
        out.update(log.esp)  # Gaussian's own fit, with its RMS, RRMS and number of points
    return out


def _nmr(data: Any, log: gaussian_log.Log | None, symbols: list[str]) -> dict[str, Any] | None:
    """Shielding tensors' isotropic values (and Gaussian's anisotropies and eigenvalues) as the file prints them.
    No reference compound was computed with them, so no shifts are given."""
    atoms: list[dict[str, Any]] = []
    if log is not None and log.shieldings:
        seen: set[int] = set()
        for a in log.shieldings:
            index = int(a["atom"])  # type: ignore[call-overload]
            if index not in seen:
                seen.add(index)
                atoms.append({**a, "symbol": symbols[index]})
    else:
        tensors_by_atom = getattr(data, "nmrtensors", None) or {}
        for i, tensors in sorted(tensors_by_atom.items()):
            tensor: Any = tensors.get("total") if isinstance(tensors, dict) else None
            if tensor is None or not 0 <= int(i) < len(symbols):
                continue
            iso = float(sum(float(tensor[k][k]) for k in range(3)) / 3)
            if math.isfinite(iso):
                atoms.append({"atom": int(i), "symbol": symbols[int(i)], "isotropic": iso, "shift": None})
    return {"atoms": atoms, "reference": None, "method": "imported"} if atoms else None


def read_output(text: str, name: str = "output.log") -> dict[str, Any]:
    """Results from the output of Gaussian, ORCA, Q-Chem, NWChem, Psi4, Turbomole, GAMESS, Molpro, ...
    in the shape of a MoleculeForge result (energies in hartree, lengths in Å)."""
    import logging

    import cclib

    text = text.replace("\r\n", "\n").replace("\r", "\n")  # as in a file opened for reading: cclib ends ORCA's tables at a line of one character
    stream = io.StringIO(text)
    stream.name = name  # cclib names the file in its messages
    try:
        parser = cclib.io.ccopen(stream, loglevel=logging.ERROR)
    except Exception as exc:
        raise QcError("QC_IMPORT_UNREADABLE", reason=str(exc)) from None
    if parser is None:
        raise QcError("QC_IMPORT_UNKNOWN")
    if not _readable(parser):
        raise QcError("QC_IMPORT_PROGRAM", program=type(parser).__name__)
    try:
        data = parser.parse()
    except Exception as exc:
        raise QcError("QC_IMPORT_UNREADABLE", reason=str(exc)) from None
    if not hasattr(data, "atomnos") or not hasattr(data, "atomcoords"):
        raise QcError("QC_IMPORT_NO_STRUCTURE")
    from pyscf.data import elements

    numbers = [int(z) for z in data.atomnos]
    if any(not 1 <= z < len(elements.ELEMENTS) for z in numbers):
        raise QcError("QC_IMPORT_GHOST_ATOMS")
    symbols = [elements.ELEMENTS[z] for z in numbers]
    coords = [[float(v) for v in xyz] for xyz in data.atomcoords[-1]]
    import numpy as np

    if not np.isfinite(np.asarray(data.atomcoords, dtype=float)).all():
        raise QcError("QC_IMPORT_BAD_COORDINATES")
    isotopes = _imported_isotopes(data, symbols)
    meta = getattr(data, "metadata", {}) or {}
    program = type(parser).__name__
    log = gaussian_log.read(text, len(symbols)) if program == "Gaussian" else None
    fchk = gaussian_log.read_fchk(text) if program == "FChk" else None
    out: dict[str, Any] = {
        "program": f"{meta.get('package', 'unknown')} {meta.get('package_version', '')}".strip(),
        "level": _level(meta, log, fchk),
        "symbols": symbols, "coordinates": coords, "imported": True,
        "charge": int(getattr(data, "charge", 0)), "multiplicity": int(getattr(data, "mult", 1)),
        **({"isotopes": isotopes} if isotopes else {}),
    }
    notes = Notes()
    excited = getattr(data, "etenergies", None) is not None and len(data.etenergies) > 0
    if log is not None:
        energy = _gaussian_energy(log) or _cclib_energy(data)[0]
        _gaussian_path(log, data, len(symbols), out, notes)
    elif fchk is not None:
        energy = _fchk_energy(fchk, excited)
    else:
        energy, kind = _cclib_energy(data)
        _cclib_path(data, kind, out["level"], out, notes)
    if energy:
        out["energy"] = energy
    if hasattr(data, "moenergies"):
        homos = list(getattr(data, "homos", []))
        sets = []
        for s, energies in enumerate(data.moenergies):
            e = [_hartree(v) for v in energies]
            homo = int(homos[s]) if s < len(homos) else None
            occ = [1.0 if homo is not None and i <= homo else 0.0 for i in range(len(e))]
            entry: dict[str, Any] = {"energies": e, "occupations": occ, "homo": homo,
                                     "lumo": homo + 1 if homo is not None and homo + 1 < len(e) else None}
            if entry["lumo"] is not None and homo is not None:
                entry["gapEv"] = (e[entry["lumo"]] - e[homo]) * HARTREE_EV
            sets.append(entry)
        if len(sets) == 2:
            out["orbitals"] = {"unrestricted": True, "alpha": sets[0], "beta": sets[1]}
        elif sets:  # an open shell in one set of orbitals (ROHF) has its unpaired electrons in the highest ones
            paired = (-1 if sets[0]["homo"] is None else sets[0]["homo"]) - (out["multiplicity"] - 1)
            sets[0]["occupations"] = [o * (2.0 if i <= paired else 1.0) for i, o in enumerate(sets[0]["occupations"])]
            out["orbitals"] = {"unrestricted": False, **sets[0]}
    if hasattr(data, "vibfreqs"):
        n = len(data.vibfreqs)
        vib: dict[str, Any] = {"frequencies": [float(f) for f in data.vibfreqs],
                               "imaginary": int(sum(1 for f in data.vibfreqs if f < 0))}
        if hasattr(data, "vibirs"):
            vib["ir"] = [float(v) for v in data.vibirs]
        if hasattr(data, "vibramans"):
            vib["raman"] = [float(v) for v in data.vibramans]
        if hasattr(data, "vibdisps"):
            vib["displacements"] = [[[float(v) for v in atom] for atom in mode] for mode in data.vibdisps]
        if hasattr(data, "vibrmasses"):
            vib["reducedMasses"] = [float(v) for v in data.vibrmasses]
        if hasattr(data, "vibfconsts"):
            vib["forceConstants"] = [float(v) for v in data.vibfconsts]
        if n:
            out["vibrations"] = vib
    thermo = _thermochemistry(data, log)
    if thermo:
        out["thermochemistry"] = thermo
    if hasattr(data, "etenergies"):
        # cclib scales CI coefficients so their squares sum to 1 (Gaussian's closed-shell ones by √2);
        # they are shown as Gaussian prints them, summing to ½ for a closed shell (as in qc/excited.py).
        scale = 1 / math.sqrt(2) if len(getattr(data, "homos", [])) == 1 else 1.0
        states = []
        sym = list(getattr(data, "etsyms", []))
        oscs = list(getattr(data, "etoscs", []))
        for i, wavenumber in enumerate(data.etenergies):
            ev = _ev(wavenumber)
            st: dict[str, Any] = {"energyEv": ev, "wavelengthNm": 1e7 / float(wavenumber) if wavenumber else None,
                                  "oscillator": float(oscs[i]) if i < len(oscs) else 0.0,
                                  "label": str(sym[i]) if i < len(sym) else ""}
            secs = getattr(data, "etsecs", None)
            if secs is not None and i < len(secs):
                st["transitions"] = [{"from": int(a[0]) + 1, "to": int(b[0]) + 1, "spin": "B" if a[1] else "",
                                      "coefficient": float(c) * scale, "deexcitation": False} for a, b, c in secs[i]]
            states.append(st)
        out["excitedStates"] = states
        method = meta.get("excited_states_method")
        if isinstance(method, str) and method:
            out["excitedStatesMethod"] = method
    out_charges = _charges(data, log, len(symbols))
    if out_charges:
        out["charges"] = out_charges
    moments = getattr(data, "moments", None)
    if moments is not None and len(moments) > 1:
        dip = [float(v) for v in moments[1]]
        out["multipoles"] = {"dipole": dip, "dipoleTotal": math.sqrt(sum(v * v for v in dip))}
    polar = getattr(data, "polarizabilities", None)
    if polar is not None and len(polar):
        alpha = np.asarray(polar[-1], dtype=float)
        if alpha.shape == (3, 3) and np.isfinite(alpha).all():
            out["polarizability"] = analysis.polarizability_summary(alpha, "read from the output file")
    nmr = _nmr(data, log, symbols)
    if nmr:
        out["nmr"] = nmr
    # A file that stops before the program's normal end (a failed or unfinished job) holds the last values it printed.
    if (not log.normal) if log is not None else (program in _REPORTS_SUCCESS and not meta.get("success", False)):
        notes.add("importIncomplete")
    out.update(notes.as_result())
    return out


def _z(symbol: str) -> int:
    from pyscf.data import elements

    return int(elements.charge(symbol))
