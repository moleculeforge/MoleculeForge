"""What a Gaussian output says that cclib 1.8.1 does not read, or reads without the context that gives it meaning.

qc/gaussian_io.read_output reads output files with cclib. Checked against real Gaussian 16 outputs (cclib's own
regression files, audit loop 55), cclib gives the energy of a CCSD(T) job as MP4(SDQ), a formatted checkpoint's as
its Hartree–Fock energy, a double hybrid's as its SCF part and a CISD job's as MP2, and reads no ESP-fitted charges
and no NMR shieldings. These readers take what the file itself states:

* the job steps of a file written by an input of several (--Link1--), as every input MoleculeForge exports is: the
  energies, the level of theory and the geometry steps belong to the step that computed them, not to a population
  step after it that re-reads the checkpoint;
* the archive entry Gaussian writes at the end of each step (its own summary of the job: "RCCSD(T)-FC" with
  "STO-3G", "CCSD(T)=-75.0177604"), for the level of theory and the final energy, taken to the precision the
  body of the output printed it with;
* each geometry step's energies at every level the step printed (SCF, MP2 to MP5, coupled-cluster iterations,
  CCSD(T), double hybrids), so an optimisation's profile is at the method's own level;
* composite methods' energies ("CBS-QB3 (0 K)=", "G4(0 K)="), a formatted checkpoint's level and energies, ESP
  charges with their fit's RMS, RRMS and number of points, NMR shielding tensors, the thermochemistry section and
  whether the file ends normally.

The text is anyone's file. Every reader makes one pass over it, matches short single lines only, keeps a number
only when it parses and is finite, and returns what it found or None.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field

STEP_MARK = " Link1:  Proceeding to internal job step number"
# Energies an archive entry lists for a method (in the order Gaussian computes them, the last being the job's).
ARCHIVE_ENERGIES = ("HF", "MP2", "MP3", "MP4D", "MP4DQ", "MP4SDQ", "MP4SDTQ", "MP5", "CISD", "QCISD", "QCISD(T)",
                    "QCISD(TQ)", "CCD", "CCSD", "CCSD(T)", "BD", "BD(T)", "BD(TQ)")
# Lines longer than any Gaussian prints are not matched against (a crafted file cannot make a pattern slow).
_LONGEST = 512
_EUMP2 = re.compile(r"EUMP2\s*=\s*(\S+)")
_EUMP3 = re.compile(r"EUMP3\s*=\s*(\S+)")
_UMP4 = re.compile(r"UMP4\((DQ|SDQ|SDTQ)\)\s*=\s*(\S+)")
_MP5 = re.compile(r"(?<![A-Z])MP5 =\s*(\S+)")
_CORR = re.compile(r"E\(CORR\)\s*=\s*(\S+)")
_DOUBLE_HYBRID = re.compile(r"^\s*E2\(([^()\s]+)\)\s*=\s*(\S+)\s+E\(([^()\s]+)\)\s*=\s*(\S+)")
_COMPOSITE = re.compile(r"^\s*(\S+?) ?\(0 K\)=\s*(\S+)\s+(\S+) Energy=\s*(\S+)")
_SCF_DONE = re.compile(r"SCF Done:\s+E\(([^)\s]*)\)\s*=\s*(\S+)")
_ESP_FIT = re.compile(r"Charges from ESP fit, RMS=\s*(\S+)\s+RRMS=\s*([^:\s]+)")
_ESP_POINTS = re.compile(r"^\s*(\d+) points will be used for fitting atomic charges")
_CHARGE_ROW = re.compile(r"^\s*(\d+)\s+([A-Z][a-z]?|X|Bq)\s+(-?\d+\.\d+)\s*$")
_SHIELDING = re.compile(r"^\s*(\d+)\s+([A-Z][a-z]?|Bq)\s+Isotropic\s*=\s*(\S+)\s+Anisotropy\s*=\s*(\S+)")
_TEMPERATURE = re.compile(r"^\s*Temperature\s+(\S+) Kelvin\.\s+Pressure\s+(\S+) Atm\.")
_POINT_GROUP = re.compile(r"^\s*Full point group\s+(\S+)")
_SYMMETRY_NUMBER = re.compile(r"^\s*Rotational symmetry number\s+(\d+)")
_THERMO_LINES = {
    "Zero-point correction=": "zeroPointCorrection",
    "Thermal correction to Energy=": "thermalEnergyCorrection",
    "Thermal correction to Enthalpy=": "thermalEnthalpyCorrection",
    "Thermal correction to Gibbs Free Energy=": "thermalGibbsCorrection",
    "Sum of electronic and zero-point Energies=": "sumZeroPoint",
    "Sum of electronic and thermal Energies=": "sumThermalEnergy",
    "Sum of electronic and thermal Enthalpies=": "sumEnthalpy",
    "Sum of electronic and thermal Free Energies=": "sumGibbs",
}
_THERMO_PARTS = {"Total": "total", "Electronic": "electronic", "Translational": "translational",
                 "Rotational": "rotational", "Vibrational": "vibrational"}
CAL = 4.184  # J per thermochemical calorie, the calorie Gaussian prints in


def number(text: str) -> float | None:
    """A number as Gaussian prints it (Fortran's D exponents too), or None when it is no finite number."""
    try:
        value = float(text.strip().replace("D", "E").replace("d", "e"))
    except ValueError:
        return None
    return value if math.isfinite(value) else None


def point_group(text: str) -> str:
    """Gaussian's point group (C2H, CS, C*V, TD) as chemists write it (C2h, Cs, C∞v, Td)."""
    return text[:1].upper() + "".join("∞" if c == "*" else c.lower() for c in text[1:])


@dataclass
class Point:
    """One SCF of a step: the structure it was computed at (the orientation printed last before it, in Å, with
    atomic numbers), and every energy the step printed for it, by level: "SCF", "MP2" ... "MP5", "MP4DQ", "MP4SDQ",
    "MP4SDTQ", "CORR" (the last coupled-cluster or QCI iteration's total), "CCSD(T)" and "DH" (a double hybrid's)."""

    numbers: list[int] | None
    geometry: list[list[float]] | None
    energies: dict[str, float] = field(default_factory=dict)


@dataclass
class Archive:
    """A step's archive entry: job type (SP, FOpt, FTS, Freq, Scan, IRC ...), method as Gaussian names it
    (RB3LYP, UMP5-FC, RCCSD(T)-FC, RB3LYP TD-FC), basis, and the method energies it lists, in its order."""

    job: str
    method: str
    basis: str
    energies: list[tuple[str, float]]


@dataclass
class Step:
    """What one job step printed."""

    points: list[Point] = field(default_factory=list)
    # The point each optimisation step ("Step number N") was computed at, and for each optimisation that ended
    # (relaxed scans run one per point) the index in `trajectory` of its last step and whether it converged.
    trajectory: list[int] = field(default_factory=list)
    ends: list[tuple[int, bool]] = field(default_factory=list)
    archive: Archive | None = None
    composite: tuple[str, float] | None = None  # name and 0 K energy
    double_hybrid: str | None = None  # the functional a double-hybrid total was printed for
    irc: bool = False

    @property
    def scf(self) -> bool:
        return bool(self.points)

    @property
    def scan(self) -> bool:
        return self.archive is not None and self.archive.job == "Scan"

    @property
    def optimised(self) -> bool:
        """Whether the step optimised a structure (Opt, Opt=TS, a relaxed scan). A frequency job prints one
        "Step number" too (its check that the structure is stationary), so the archive's job type decides; a file
        that ends before the archive (the job failed or still runs) is taken as an optimisation if it took steps."""
        if self.irc:
            return False
        if self.archive is not None:
            job = self.archive.job
            return job.endswith(("Opt", "TS")) or "Saddle" in job or job == "Scan"
        return len(self.trajectory) > 1


@dataclass
class Log:
    """A Gaussian output as read here."""

    steps: list[Step]
    normal: bool  # the file ends with Gaussian's "Normal termination"
    esp: dict[str, dict[str, object]]  # "chelpg" / "mk": {"charges", "rms", "rrms", "points"}
    shieldings: list[dict[str, object]] | None
    thermo: dict[str, object] | None

    @property
    def result(self) -> Step:
        """The step that computed the result: the last with an SCF (a population step re-reading the checkpoint
        computes none), else the last."""
        return next((s for s in reversed(self.steps) if s.scf), self.steps[-1])

    @property
    def path(self) -> Step | None:
        """The last step that optimised a structure (Opt, Opt=TS, a relaxed scan), if any."""
        return next((s for s in reversed(self.steps) if s.optimised and s.trajectory), None)


def read(text: str, natom: int) -> Log:
    """Read a Gaussian log for a structure of `natom` atoms."""
    steps: list[Step] = [Step()]
    normal = False
    esp: dict[str, dict[str, object]] = {}
    scheme: str | None = None
    esp_points: int | None = None
    shieldings: list[dict[str, object]] | None = None
    block: list[dict[str, object]] | None = None
    nmr_line = -10  # the line of the last shielding header or row: each atom's lines follow within five
    thermo: dict[str, object] | None = None
    group: str | None = None
    lines = text.splitlines()
    numbers: list[int] | None = None
    geometry: list[list[float]] | None = None
    segment: int | None = None  # the first point after the last "Step number"
    i = 0
    while i < len(lines):
        line = lines[i]
        i += 1
        if line.startswith(STEP_MARK):
            steps.append(Step())
            numbers = geometry = None
            segment = None
            continue
        step = steps[-1]
        if line.startswith(" 1\\1\\"):
            entry, i = _archive_text(lines, i - 1)
            parsed = _archive(entry)
            if parsed is not None:
                step.archive = parsed
            continue
        if len(line) > _LONGEST:
            continue
        stripped = line.strip()
        if stripped in ("Standard orientation:", "Input orientation:", "Z-Matrix orientation:"):
            parsed_block, i = _orientation(lines, i)
            if parsed_block is not None and len(parsed_block[0]) == natom:
                # Gaussian prints the input orientation, then the standard one: the last printed is the one used.
                numbers, geometry = parsed_block
            continue
        if "SCF Done:" in line:
            m = _SCF_DONE.search(line)
            value = number(m.group(2)) if m else None
            if value is not None:
                step.points.append(Point(numbers, geometry, {"SCF": value}))
                if segment is None:
                    segment = len(step.points) - 1
            continue
        if line.startswith(" Step number") or " Step number " in line[:20]:
            if segment is not None:
                step.trajectory.append(segment)
            segment = None
            continue
        if stripped.startswith("Optimization completed") or stripped.startswith("Optimization stopped"):
            if step.trajectory:
                step.ends.append((len(step.trajectory) - 1, stripped.startswith("Optimization completed")))
            continue
        if "IRC-IRC-IRC" in line:
            step.irc = True
            continue
        if "Normal termination of Gaussian" in line:
            normal = True
            continue
        if "Error termination" in line:
            normal = False
            continue
        point = step.points[-1] if step.points else None
        if point is not None and _correlated(line, stripped, point, step):
            continue
        if "(0 K)=" in line:
            m = _COMPOSITE.match(line)
            if m and m.group(1) == m.group(3):
                value = number(m.group(2))
                if value is not None:
                    step.composite = (m.group(1), value)
            continue
        # -- ESP-fitted charges: the radii say which scheme, then the number of points, the fit and the table
        if "radii used" in line:
            scheme = "mk" if "Merz-Kollman" in line else "chelpg" if "CHELPG" in line else None
            esp_points = None
            continue
        if "Hu-Lu-Yang" in line:
            scheme = None
            continue
        m = _ESP_POINTS.match(line)
        if m:
            esp_points = int(m.group(1))
            continue
        if "Charges from ESP fit" in line:
            m = _ESP_FIT.search(line)
            charges, i = _charge_table(lines, i, natom)
            if m and scheme and charges is not None:
                fit: dict[str, object] = {"charges": charges}
                rms, rrms = number(m.group(1)), number(m.group(2))
                if rms is not None:
                    fit["rms"] = rms
                if rrms is not None:
                    fit["rrms"] = rrms
                if esp_points is not None:
                    fit["points"] = esp_points
                esp[scheme] = fit
            continue
        # -- NMR: a block per "... Magnetic shielding tensor (ppm):" (SCF first, then MP2); the last block is kept
        if "Magnetic shielding" in line and "(ppm)" in line:
            block = []
            shieldings = block
            nmr_line = i
            continue
        if block is not None and i - nmr_line <= 6 and "Isotropic" in line:
            m = _SHIELDING.match(line)
            if m:
                iso, aniso = number(m.group(3)), number(m.group(4))
                atom = int(m.group(1)) - 1
                if iso is not None and 0 <= atom < natom:
                    entry_: dict[str, object] = {"atom": atom, "symbol": m.group(2), "isotropic": iso, "shift": None}
                    if aniso is not None:
                        entry_["anisotropy"] = aniso
                    block.append(entry_)
                nmr_line = i
            continue
        if block and i - nmr_line <= 5 and stripped.startswith("Eigenvalues:"):
            values = [number(v) for v in stripped.split()[1:]]
            if len(values) == 3 and all(v is not None for v in values):
                block[-1]["eigenvalues"] = values
            continue
        # -- thermochemistry: a section starts at its temperature line; the last section is kept
        m = _POINT_GROUP.match(line)
        if m:
            group = point_group(m.group(1))
            continue
        m = _TEMPERATURE.match(line)
        if m:
            t, p = number(m.group(1)), number(m.group(2))
            thermo = {}
            if t is not None:
                thermo["temperature"] = t
            if p is not None:
                thermo["pressure"] = p
            if group:
                thermo["pointGroup"] = group
            continue
        if thermo is not None:
            m = _SYMMETRY_NUMBER.match(line)
            if m:
                thermo["symmetryNumber"] = int(m.group(1))
                continue
            key = next((k for k in _THERMO_LINES if stripped.startswith(k)), None)
            if key is not None:
                value = number(stripped[len(key):].split()[0]) if stripped[len(key):].split() else None
                if value is not None:
                    thermo[_THERMO_LINES[key]] = value
                continue
            if stripped.startswith("E (Thermal)"):
                table, i = _thermo_table(lines, i)
                thermo.update(table)
                continue
    return Log(steps=steps, normal=normal, esp=esp, shieldings=shieldings or None, thermo=thermo or None)


def _correlated(line: str, stripped: str, point: Point, step: Step) -> bool:
    """Record a correlated energy the line prints for the point; whether it printed one."""
    found: tuple[str, str] | None = None
    if "EUMP2" in line:
        m = _EUMP2.search(line)
        found = ("MP2", m.group(1)) if m else None
    elif "EUMP3" in line:
        m = _EUMP3.search(line)
        found = ("MP3", m.group(1)) if m else None
    elif "UMP4(" in line:
        m = _UMP4.search(line)
        found = ("MP4" + m.group(1), m.group(2)) if m else None
    elif "MP5 =" in line:
        m = _MP5.search(line)
        found = ("MP5", m.group(1)) if m else None
    elif "DE(Corr)=" in line and "E(CORR)=" in line:
        m = _CORR.search(line)
        found = ("CORR", m.group(1)) if m else None
    elif stripped.startswith("CCSD(T)="):
        found = ("CCSD(T)", stripped[len("CCSD(T)="):].split()[0]) if stripped[len("CCSD(T)="):].split() else None
    elif stripped.startswith("E2("):
        m = _DOUBLE_HYBRID.match(line)
        if m and m.group(1) == m.group(3):
            found = ("DH", m.group(4))
            step.double_hybrid = m.group(3)
    else:
        return False
    if found is not None:
        value = number(found[1])
        if value is not None:
            point.energies[found[0]] = value
    return True


def _archive_text(lines: list[str], start: int) -> tuple[str, int]:
    """The archive entry starting at lines[start], joined (Gaussian wraps it at 70 characters, each line after a
    space, anywhere: inside a number or between the two backslashes that end it), and the line after it."""
    parts: list[str] = []
    j = start
    while j < len(lines) and j - start < 20_000 and lines[j].strip():
        piece = lines[j][1:] if lines[j].startswith(" ") else lines[j]
        parts.append(piece)
        j += 1
        tail = "".join(parts[-2:])
        if "\\\\@" in tail:
            break
    return "".join(parts), j


def _archive(entry: str) -> Archive | None:
    sections = entry.split("\\\\")
    head = sections[0].split("\\")
    if len(head) < 6:
        return None
    job, method, basis = (" ".join(head[k].split()) for k in (3, 4, 5))
    if not method or len(method) > 80 or len(basis) > 80 or len(job) > 20:
        return None
    energies: list[tuple[str, float]] = []
    for section in sections[1:]:
        if not section.startswith("Version="):
            continue
        for item in section.split("\\"):
            key, sep, value = item.partition("=")
            if sep and key in ARCHIVE_ENERGIES:
                v = number(value.split(",")[-1])  # a scan or IRC lists one value per point
                if v is not None:
                    energies.append((key, v))
    return Archive(job=job, method=method, basis=basis, energies=energies)


def _orientation(lines: list[str], i: int) -> tuple[tuple[list[int], list[list[float]]] | None, int]:
    """An orientation table (four lines of header, then one row per atom until a line of dashes)."""
    i = min(i + 4, len(lines))
    numbers: list[int] = []
    coords: list[list[float]] = []
    while i < len(lines) and len(numbers) <= 10_000:
        row = lines[i]
        if not row.strip() or set(row.strip()) == {"-"}:
            return ((numbers, coords) if numbers else None), i + 1
        parts = row.split()
        if len(parts) not in (5, 6) or not parts[1].lstrip("-").isdigit():
            return None, i  # not a row: left to the caller
        xyz = [number(v) for v in parts[-3:]]
        if any(v is None for v in xyz):
            return None, i
        numbers.append(int(parts[1]))
        coords.append([float(v) for v in xyz if v is not None])
        i += 1
    return None, i


def _charge_table(lines: list[str], i: int, natom: int) -> tuple[list[float] | None, int]:
    """The per-atom charges after "Charges from ESP fit": a few header lines (Charge= ... Dipole=, "ESP charges:",
    the column number), then "  n  El   charge" rows."""
    start = i
    while i < len(lines) and i - start < 8 and not _CHARGE_ROW.match(lines[i]):
        i += 1
    if i >= len(lines) or not _CHARGE_ROW.match(lines[i]):
        return None, start  # no table: nothing is taken
    charges: list[float] = []
    while i < len(lines) and len(charges) < natom:
        m = _CHARGE_ROW.match(lines[i])
        if not m or int(m.group(1)) != len(charges) + 1:
            break
        value = number(m.group(3))
        if value is None:
            break
        charges.append(value)
        i += 1
    return (charges if len(charges) == natom else None), i


def _thermo_table(lines: list[str], i: int) -> tuple[dict[str, object], int]:
    """Gaussian's E (thermal) / CV / S table (kcal/mol, cal/mol-K), in kJ/mol and J/(mol K) as the workspace's own
    thermochemistry gives it."""
    energy: dict[str, float] = {}
    cv: dict[str, float] = {}
    entropy: dict[str, float] = {}
    if i < len(lines) and "KCal/Mol" in lines[i]:
        i += 1
    # Only the table's own rows are taken: the line after them is left to the caller (it may start an archive).
    while i < len(lines):
        parts = lines[i].split()
        if len(parts) != 4 or parts[0] not in _THERMO_PARTS:
            break
        i += 1
        values = [number(v) for v in parts[1:]]
        if all(v is not None for v in values):
            key = _THERMO_PARTS[parts[0]]
            e, c, s = (float(v) * CAL for v in values if v is not None)
            energy[key], cv[key], entropy[key] = e, c, s
    out: dict[str, object] = {}
    if "total" in energy:
        out.update(thermalEnergy=energy, heatCapacityCv=cv, entropy=entropy)
    return out, i


# -- formatted checkpoints ------------------------------------------------------------------------------------


@dataclass
class Fchk:
    """A formatted checkpoint's header (job type, method, basis) and its energies in file order."""

    job: str
    method: str
    basis: str
    energies: list[tuple[str, float]]

    @property
    def level(self) -> str:
        return f"{self.method}/{self.basis}" if self.basis else self.method


_FCHK_SCALAR = re.compile(r"^([A-Za-z][A-Za-z0-9 ()+\-/]{0,40}?)\s+R\s+(\S+)$")


def read_fchk(text: str) -> Fchk | None:
    lines = text.splitlines()
    if len(lines) < 2:
        return None
    head = lines[1]
    job, method, basis = head[:10].strip(), " ".join(head[10:70].split()), head[70:].strip()
    if not method or len(method) > 80 or len(basis) > 80:
        return None
    energies: list[tuple[str, float]] = []
    for line in lines[2:]:
        if len(line) > 120 or "Energy" not in line or "N=" in line:
            continue
        m = _FCHK_SCALAR.match(line)
        if m and m.group(1).endswith("Energy") and m.group(1) != "Grdnt Energy":
            value = number(m.group(2))
            if value is not None:
                energies.append((m.group(1), value))
    return Fchk(job=job, method=method, basis=basis, energies=energies)
