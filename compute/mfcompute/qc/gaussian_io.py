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
from typing import Any

from . import catalog
from .errors import QcError
from .notes import Notes
from .scf import HARTREE_EV, Settings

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


def method_keyword(s: Settings) -> str:
    """The method as the route names it: the reference's prefix (U, RO) and, for correlated methods with every
    electron correlated, Full."""
    m = s.method
    keyword = m.keyword
    if m.family == "wavefunction" and keyword != "HF":
        if not s.frozen_core:
            keyword = _with_option(keyword, "Full")
        if s.unrestricted:
            keyword = "U" + keyword
        elif s.reference == "restricted-open":
            keyword = "RO" + keyword
    elif s.reference == "restricted-open":
        keyword = "RO" + keyword
    elif s.unrestricted and not s.open_shell:
        keyword = "U" + keyword  # Gaussian uses U automatically for open shells
    if m.mp2_fraction and not s.frozen_core:
        keyword = _with_option(keyword, "Full")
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


def stability_route(s: Settings) -> str:
    """The stability step, as the workspace's test: a lower solution of the same kind (Int: RHF among RHF, UHF among
    UHF) is sought and followed (Opt)."""
    return " ".join([f"#P {scf_keyword(s)}/{gaussian_basis_keyword(s.basis)}", "Stable=(Opt,Int)", *_tail(s)])


def route(s: Settings, task: dict[str, Any], *, guess_read: bool = False) -> str:
    keyword = method_keyword(s)
    parts = [f"#P {keyword}/{gaussian_basis_keyword(s.basis)}"]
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


# Gaussian's own names where they differ from the usual spelling; the diffuse def2 sets are not built
# into Gaussian 16 and are written out in full (Gen).
_GAUSSIAN_BASIS = {"def2-SVP": "Def2SVP", "def2-TZVP": "Def2TZVP", "def2-TZVPP": "Def2TZVPP", "def2-QZVP": "Def2QZVP",
                   "def2-QZVPP": "Def2QZVPP", "def2-SVPD": "Gen", "def2-TZVPD": "Gen"}


def gaussian_basis_keyword(basis: catalog.Basis) -> str:
    return _GAUSSIAN_BASIS.get(basis.keyword, basis.keyword)


def _gen_basis(symbols: list[str], basis: catalog.Basis) -> str:
    """The basis set in Gaussian's format for the elements present (PySCF's copy of the published set)."""
    from pyscf import gto

    out = io.StringIO()
    for sym in dict.fromkeys(symbols):
        out.write(f"{sym} 0\n")
        for shell in gto.basis.load(basis.pyscf, sym):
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
    if gaussian_basis_keyword(s.basis) == "Gen":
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
        if gaussian_basis_keyword(s.basis) == "Gen":
            out.write(_gen_basis(symbols, s.basis) + "\n")
        if s.solvent_model != "none" and not catalog.solvent(s.solvent).gaussian:
            out.write(_generic_solvent(catalog.solvent(s.solvent), s.solvent_model) + "\n")

    out = io.StringIO()
    if stable:
        step(out, stability_route(s), "")
        out.write("--Link1--\n")
    step(out, route(s, task, guess_read=stable), _modredundant(task))
    for scheme in pops[1:]:
        out.write("--Link1--\n")
        link0(out)
        out.write(f"#P {method_keyword(s)}/ChkBasis Geom=AllCheck Guess=Only Density=Check Pop={scheme}\n\n")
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


def read_output(text: str, name: str = "output.log") -> dict[str, Any]:
    """Results from the output of Gaussian, ORCA, Q-Chem, NWChem, Psi4, Turbomole, GAMESS, Molpro, ...
    in the shape of a MoleculeForge result (energies in hartree, lengths in Å)."""
    import logging

    import cclib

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
    out: dict[str, Any] = {
        "program": f"{meta.get('package', 'unknown')} {meta.get('package_version', '')}".strip(),
        "level": "/".join(str(v) for v in (meta.get("functional") or meta.get("methods", [""])[-1:] or [""]) if v)
                 + (f"/{meta['basis_set']}" if meta.get("basis_set") else ""),
        "symbols": symbols, "coordinates": coords, "imported": True,
        "charge": int(getattr(data, "charge", 0)), "multiplicity": int(getattr(data, "mult", 1)),
        **({"isotopes": isotopes} if isotopes else {}),
    }
    notes = Notes()
    if hasattr(data, "scfenergies") and len(data.scfenergies):
        total = _hartree(data.scfenergies[-1])
        for attr in ("ccenergies", "mpenergies"):
            values = getattr(data, attr, None)
            if values is not None and len(values):
                last = values[-1]
                total = _hartree(last[-1] if hasattr(last, "__len__") else last)
        out["energy"] = {"total": total, "scf": _hartree(data.scfenergies[-1])}
    if hasattr(data, "atomcoords") and len(data.atomcoords) > 1:
        energies = [_hartree(e) for e in getattr(data, "scfenergies", [])]
        out["optimization"] = {"kind": "minimum", "converged": bool(getattr(data, "optdone", False)),
                               "steps": len(data.atomcoords),
                               "coordinates": [[[float(v) for v in xyz] for xyz in frame] for frame in data.atomcoords],
                               "energies": energies}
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
        elif sets:
            sets[0]["occupations"] = [2.0 * o for o in sets[0]["occupations"]]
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
    thermo = {}
    for attr, key in (("zpve", "zeroPointCorrection"), ("enthalpy", "sumEnthalpy"), ("freeenergy", "sumGibbs"),
                      ("temperature", "temperature"), ("pressure", "pressure")):
        if hasattr(data, attr):
            thermo[key] = float(getattr(data, attr))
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
    charges = getattr(data, "atomcharges", None) or {}
    names = {"mulliken": "mulliken", "lowdin": "lowdin", "natural": "npa", "chelpg": "chelpg", "merz-kollman": "mk",
             "hirshfeld": "hirshfeld", "cm5": "cm5"}
    out_charges: dict[str, Any] = {}
    for key, raw in charges.items():
        k = names.get(str(key).lower(), str(key).lower())
        values = [float(v) for v in raw]
        out_charges[k] = {"charges": values} if k in ("chelpg", "mk") else values
    if out_charges:
        out["charges"] = out_charges
    moments = getattr(data, "moments", None)
    if moments is not None and len(moments) > 1:
        dip = [float(v) for v in moments[1]]
        out["multipoles"] = {"dipole": dip, "dipoleTotal": math.sqrt(sum(v * v for v in dip))}
    nmr = getattr(data, "nmrtensors", None)
    if nmr:
        atoms = []
        for i, tensors in sorted(nmr.items()):
            tensor: Any = tensors.get("total") if isinstance(tensors, dict) else None
            if tensor is None:
                continue
            iso = float(sum(float(tensor[k][k]) for k in range(3)) / 3)
            atoms.append({"atom": int(i), "symbol": symbols[int(i)], "isotropic": iso, "shift": None})
        if atoms:
            out["nmr"] = {"atoms": atoms, "reference": None, "method": "imported"}
    if hasattr(data, "optdone") and hasattr(data, "atomcoords") and len(data.atomcoords) > 1 and not data.optdone:
        notes.add("importNotConverged")
    out.update(notes.as_result())
    return out


def _z(symbol: str) -> int:
    from pyscf.data import elements

    return int(elements.charge(symbol))
