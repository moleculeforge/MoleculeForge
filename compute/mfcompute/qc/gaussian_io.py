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


def route(s: Settings, task: dict[str, Any]) -> str:
    m = s.method
    keyword = m.keyword
    if m.family == "wavefunction" and keyword != "HF":
        if not s.frozen_core:
            keyword += "(Full)"
        if s.unrestricted:
            keyword = "U" + keyword
        elif s.reference == "restricted-open":
            keyword = "RO" + keyword
    elif s.reference == "restricted-open":
        keyword = "RO" + keyword
    elif s.unrestricted and not s.open_shell:
        keyword = "U" + keyword  # Gaussian uses U automatically for open shells
    if m.mp2_fraction and not s.frozen_core:
        keyword += "(Full)"
    parts = [f"#P {keyword}/{gaussian_basis_keyword(s.basis)}"]
    kind = task.get("type", "energy")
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
    if task.get("frequencies"):
        parts.append("Freq=Raman" if task.get("raman") else "Freq")
    if task.get("nmr"):
        parts.append("NMR=GIAO")
    td = task.get("excitedStates")
    if td:
        options = [f"NStates={int(td.get('states', 10))}"]
        if td.get("triplets"):
            options.append("Triplets")
        parts.append(("TDA" if td.get("tda") else "TD") + f"=({','.join(options)})")
    pops = [p for p in task.get("population", []) if p in ("npa", "chelpg", "mk")]
    if pops:
        names = {"npa": "NPA", "chelpg": "CHelpG", "mk": "MK"}
        parts.append(f"Pop=({','.join(names[p] for p in pops)})" if len(pops) > 1 else f"Pop={names[pops[0]]}")
    if task.get("polarizability"):
        parts.append("Polar")
    if s.dispersion == "gd3":
        parts.append("EmpiricalDispersion=GD3")
    elif s.dispersion == "gd3bj":
        parts.append("EmpiricalDispersion=GD3BJ")
    if s.solvent_model != "none":
        solvent = catalog.solvent(s.solvent)
        model = {"pcm": "PCM", "cpcm": "CPCM", "smd": "SMD"}[s.solvent_model]
        name = solvent.gaussian or "Generic,Read"
        parts.append(f"SCRF=({model},Solvent={name})")
    parts += [_GRID[s.grid], _SCF[s.scf], "6D 10F" if s.basis.cartesian else "5D 7F"]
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


def write_input(symbols: list[str], coords_angstrom: list[list[float]], s: Settings, task: dict[str, Any], *,
                title: str = "", processors: int | None = None, memory_mb: int | None = None,
                checkpoint: str | None = None, isotopes: list[int | None] | None = None) -> str:
    """A Gaussian 16 input for this calculation. An atom labelled with an isotope is written as ``H(Iso=2)``,
    so Gaussian weights it with that isotope's mass, as the Quantum workspace does."""
    out = io.StringIO()
    if checkpoint:
        out.write(f"%chk={checkpoint}\n")
    if processors:
        out.write(f"%nprocshared={int(processors)}\n")
    if memory_mb:
        out.write(f"%mem={int(memory_mb)}MB\n")
    out.write(route(s, task) + "\n\n")
    out.write(f"{title_line(title)}\n\n")
    out.write(f"{s.charge} {s.multiplicity}\n")
    for i, (sym, (x, y, z)) in enumerate(zip(symbols, coords_angstrom, strict=True)):
        iso = isotopes[i] if isotopes else None
        label = f"{sym}(Iso={int(iso)})" if iso else sym
        out.write(f" {label:<2} {x:16.8f} {y:16.8f} {z:16.8f}\n")
    out.write("\n")
    modredundant = _modredundant(task)
    if modredundant:
        out.write(modredundant + "\n")
    if gaussian_basis_keyword(s.basis) == "Gen":
        heavy = sorted({sym for sym in symbols if _z(sym) >= 37})
        if heavy:
            raise QcError("QC_EXPORT_ECP", basis=s.basis.keyword, elements=", ".join(heavy))
        out.write(_gen_basis(symbols, s.basis) + "\n")
    if s.solvent_model != "none" and not catalog.solvent(s.solvent).gaussian:
        solvent = catalog.solvent(s.solvent)
        out.write(f"stoichiometry=Generic\neps={solvent.epsilon:.4f}\n")
        if s.solvent_model == "smd" and len(solvent.descriptors) >= 7:
            n, alpha, beta, gamma, _eps, phi, psi = solvent.descriptors[:7]
            out.write(f"epsinf={n * n:.4f}\nHbondAcidity={alpha:.4f}\nHbondBasicity={beta:.4f}\n"
                      f"SurfaceTensionAtInterface={gamma:.4f}\nCarbonAromaticity={phi:.4f}\n"
                      f"ElectronegativeHalogenicity={psi:.4f}\n")
        out.write("\n")
    return out.getvalue()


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
