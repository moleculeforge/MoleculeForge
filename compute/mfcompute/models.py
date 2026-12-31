"""Typed data models (spec section 6) shared by every RPC method.

The canonical molecule schema (6.1) is mirrored one-to-one by the TypeScript Zod
schema in ``ui/src/ipc/schema.ts``; both ends validate every message.
"""

from __future__ import annotations

import math
import re
from datetime import UTC, datetime
from typing import Any, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

MAX_ATOMS = 20_000

# Control characters, including line breaks and the Unicode line and paragraph separators.
_CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]")
NO_CONTROL_CHARACTERS = r"^[^\x00-\x1f\x7f-\x9f\u2028\u2029]+$"


def single_line(text: str) -> str:
    """A label that stays a single line in every file format (security review F-26).

    Molecule names and metadata are written into SDF/MOL title lines and data fields, SMILES and
    XYZ lines and PDB headers. A line break in a name could otherwise add records, atoms or data
    fields to an exported file. Control characters become spaces, whitespace runs collapse, and a
    leading "$$$$" (the SDF record separator) is escaped."""
    text = " ".join(_CONTROL.sub(" ", text).split())
    return "_" + text if text.startswith("$$$$") else text


MAX_NAME = 256


def molecule_name(text: str) -> str:
    """A molecule's name as kept: one line (single_line) of at most MAX_NAME characters, a longer one
    cut short with "…". A file's title line can be longer (extended XYZ puts its metadata there; a
    docked complex is named after both molecules), and refusing it would refuse the whole file."""
    text = single_line(text)
    return text if len(text) <= MAX_NAME else text[: MAX_NAME - 1].rstrip() + "…"


BondOrder = Literal["single", "double", "triple", "aromatic"]
BondStereo = Literal["none", "wedge", "hash", "cis", "trans"]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


#: The most an atom has of a charge, of either sign, of a mass number, and of hydrogens that are no atoms of their own.
MAX_CHARGE, MAX_ISOTOPE, MAX_HYDROGENS = 8, 350, 12


class Atom(Strict):
    i: int = Field(ge=0)
    el: str = Field(min_length=1, max_length=3)
    x: float
    y: float
    z: float
    charge: int = Field(default=0, ge=-MAX_CHARGE, le=MAX_CHARGE)
    isotope: int | None = Field(default=None, ge=1, le=MAX_ISOTOPE)
    hCount: int | None = Field(default=None, ge=0, le=MAX_HYDROGENS)

    @field_validator("el")
    @classmethod
    def _element_symbol(cls, value: str) -> str:
        symbol = value.strip()
        if not symbol.isalpha():
            raise ValueError(f"invalid element symbol {value!r}")
        return symbol[0].upper() + symbol[1:].lower()


class Bond(Strict):
    a: int = Field(ge=0)
    b: int = Field(ge=0)
    order: BondOrder = "single"
    stereo: BondStereo = "none"


class MoleculeMeta(Strict):
    smiles: str = ""
    inchi: str = ""
    inchikey: str = ""
    category: str = ""
    source: Literal["prebuilt", "user"] = "user"
    created: str = Field(default_factory=lambda: datetime.now(UTC).isoformat(timespec="seconds"))
    #: Where the 3D structure's stereo came from, so the editor only shows stereo the source stated:
    #: "coordinates" (a real 3D source), "defined" (2D/SMILES/InChI with every stereocentre given),
    #: "partial" (some centres left open; embedding chose them arbitrarily), "none" (no stereocentres),
    #: "" (unknown, e.g. drawn or edited in the app).
    stereo: Literal["coordinates", "defined", "partial", "none", ""] = ""

    @field_validator("smiles", "inchi", "inchikey", "category", "created")
    @classmethod
    def _single_line(cls, value: str) -> str:
        return single_line(value)


class Molecule(Strict):
    id: str = Field(min_length=1, max_length=128, pattern=NO_CONTROL_CHARACTERS)
    name: str = Field(default="", max_length=MAX_NAME)
    formula: str = Field(default="", max_length=256)
    atoms: list[Atom] = Field(default_factory=list, max_length=MAX_ATOMS)
    bonds: list[Bond] = Field(default_factory=list, max_length=MAX_ATOMS * 4)
    props: dict[str, Any] = Field(default_factory=dict)
    meta: MoleculeMeta = Field(default_factory=MoleculeMeta)

    @field_validator("name", mode="before")
    @classmethod
    def _name(cls, value: object) -> object:
        return molecule_name(value) if isinstance(value, str) else value

    @field_validator("formula")
    @classmethod
    def _single_line(cls, value: str) -> str:
        return single_line(value)

    @model_validator(mode="after")
    def _indices_consistent(self) -> Molecule:
        for position, atom in enumerate(self.atoms):
            if atom.i != position:
                raise ValueError(f"atom index {atom.i} at position {position}: indices must be 0..n-1 in order")
        n = len(self.atoms)
        for bond in self.bonds:
            if bond.a >= n or bond.b >= n:
                raise ValueError(f"bond {bond.a}-{bond.b} references a missing atom (n={n})")
        return self


class PropertyValue(Strict):
    value: Any
    unit: str
    method: str
    uncertainty: float | None = None


class Issue(Strict):
    code: str
    severity: Literal["error", "warning", "info"]
    message: str
    atoms: list[int] = Field(default_factory=list)
    bonds: list[int] = Field(default_factory=list)
    params: dict[str, Any] = Field(default_factory=dict)


class SimulationResult(Strict):
    jobId: str
    method: str
    engine: str
    forceField: str | None = None
    hamiltonian: str | None = None
    converged: bool
    durationMs: int
    geometry: Molecule
    properties: dict[str, PropertyValue]
    warnings: list[str] = Field(default_factory=list)
    warningCodes: list[dict[str, Any]] = Field(default_factory=list)
    data: dict[str, Any] = Field(default_factory=dict)


# ---------------------------------------------------------------------------
# RPC parameter models
# ---------------------------------------------------------------------------


class MoleculeParams(Strict):
    molecule: Molecule
    jobId: str | None = None


class ValidateParams(Strict):
    molecule: Molecule
    focusAtoms: list[int] = Field(default_factory=list)
    focusBonds: list[int] = Field(default_factory=list)
    autoFix: bool = True
    jobId: str | None = None


class RepairParams(Strict):
    molecule: Molecule
    refine: Literal["auto", "none", "gfn2-xtb"] = "auto"
    forceField: Literal["auto", "MMFF94", "MMFF94s", "UFF"] = "auto"
    jobId: str | None = None


class WedgesParams(Strict):
    molecule: Molecule
    layout2d: list[tuple[float, float]] = Field(max_length=100_000)
    explicitH: bool = False
    jobId: str | None = None

    @model_validator(mode="after")
    def _one_point_per_atom(self) -> WedgesParams:
        if len(self.layout2d) != len(self.molecule.atoms):
            raise ValueError("layout2d must have one (x, y) pair per atom")
        if not all(math.isfinite(x) and math.isfinite(y) for x, y in self.layout2d):
            raise ValueError("layout2d contains non-finite coordinates")
        return self


class SymmetrizeParams(Strict):
    molecule: Molecule
    #: The furthest (Å) an atom may be from where the symmetry puts it.
    tolerance: float = Field(default=0.05, gt=0, le=0.3)
    jobId: str | None = None


class ConvertParams(Strict):
    source: Literal["molecule", "sdf", "mol", "smiles", "inchi", "xyz", "pdb"]
    target: Literal["molecule", "sdf", "mol", "smiles", "inchi", "xyz", "pdb"]
    data: str | None = None
    molecule: Molecule | None = None
    molecules: list[Molecule] | None = None
    charge: int = 0
    embed3d: bool = True
    name: str = ""
    jobId: str | None = None


class MinimizeParams(Strict):
    molecule: Molecule
    method: Literal["auto", "MMFF94", "MMFF94s", "UFF", "GFN-FF", "GFN2-xTB"] = "auto"
    maxSteps: int = Field(default=2000, ge=1, le=100_000)
    streamFrames: bool = True
    jobId: str | None = None


class RelaxParams(Strict):
    molecule: Molecule
    maxSteps: int = Field(default=300, ge=1, le=5000)
    addHydrogens: bool = False
    jobId: str | None = None


class MdParams(Strict):
    molecule: Molecule
    temperatureK: float = Field(default=300.0, gt=0, le=5000)
    timestepFs: float = Field(default=1.0, gt=0, le=4)
    steps: int = Field(default=10_000, ge=100, le=5_000_000)
    reportEvery: int = Field(default=100, ge=1)
    frictionPerPs: float = Field(default=1.0, gt=0, le=100)
    seed: int = 20240601
    jobId: str | None = None


class PropertiesParams(Strict):
    molecule: Molecule
    level: Literal["fast", "standard", "thorough"] = "standard"
    include: list[str] = Field(default_factory=list)
    md: bool = False
    jobId: str | None = None


class DockParams(Strict):
    receptor: Molecule
    ligand: Molecule
    exhaustiveness: int = Field(default=8, ge=1, le=64)
    numModes: int = Field(default=9, ge=1, le=20)
    boxPadding: float = Field(default=6.0, ge=2.0, le=30.0)
    seed: int = 42
    jobId: str | None = None


class JobRef(Strict):
    jobId: str


class ElementParams(Strict):
    z: int | None = Field(default=None, ge=1, le=118)
    symbol: str | None = None


class LibraryListParams(Strict):
    query: str = ""
    category: str | None = None
    source: Literal["prebuilt", "user", "all"] = "all"
    favoritesOnly: bool = False
    #: "default": built-in molecules first, then by name; "recent": last saved first.
    sort: Literal["default", "name", "recent", "weight"] = "default"
    limit: int = Field(default=500, ge=1, le=5000)
    offset: int = Field(default=0, ge=0)


class LibrarySaveParams(Strict):
    molecule: Molecule
    layout2d: list[list[float]] | None = None
    #: Stereo wedges as displayed ({"bond", "kind": "wedge"|"hash", "from"}); only sent when the stereo is known.
    wedges: list[dict[str, int | str]] = Field(default_factory=list, max_length=2000)
    tags: list[str] = Field(default_factory=list)
    favorite: bool = False
    overwrite: bool = False

    @model_validator(mode="after")
    def _valid_wedges(self) -> LibrarySaveParams:
        n_bonds, n_atoms = len(self.molecule.bonds), len(self.molecule.atoms)
        for w in self.wedges:
            bond, kind, start = w.get("bond"), w.get("kind"), w.get("from")
            if not (isinstance(bond, int) and 0 <= bond < n_bonds and kind in ("wedge", "hash")
                    and isinstance(start, int) and 0 <= start < n_atoms):
                raise ValueError("invalid wedge entry")
        return self


class LibraryIdParams(Strict):
    id: str


class LibraryFavoriteParams(Strict):
    id: str
    favorite: bool


class LibraryImportParams(Strict):
    format: Literal["sdf", "json"]
    data: str


class LibraryExportParams(Strict):
    format: Literal["sdf", "json"]
    ids: list[str] = Field(default_factory=list)


class ReportExportParams(Strict):
    report: dict[str, Any]
    format: Literal["markdown", "pdf"]
    locale: str = Field(default="en", max_length=16)
    #: Localised labels from the UI: "<label>": text, plus "fixLines"/"issueLines" (lists) and "stageNames" (map).
    strings: dict[str, str | list[str] | dict[str, str]] = Field(default_factory=dict, max_length=80)

    @field_validator("strings")
    @classmethod
    def _bounded_strings(cls, value: dict[str, Any]) -> dict[str, Any]:
        for key, item in value.items():
            size = len(item) if isinstance(item, (list, dict)) else 1
            if len(key) > 64 or size > 2000:
                raise ValueError(f"strings[{key[:64]}] is too large")
        return value


class AiQueryParams(Strict):
    prompt: str = Field(min_length=1, max_length=8000)
    history: list[dict[str, str]] = Field(default_factory=list, max_length=40)
    molecule: Molecule | None = None
    context: dict[str, Any] = Field(default_factory=dict)
    locale: str = "en"
    jobId: str | None = None


class AiConfigParams(Strict):
    modelPath: str | None = Field(default=None, max_length=4096)
    useDefault: bool = False
    contextSize: int = Field(default=8192, ge=2048, le=131072)
    gpuLayers: int | None = None


# ---------------------------------------------------------------------------
# Quantum workspace (qc.*)
# ---------------------------------------------------------------------------

QC_MAX_ATOMS = 500


class QcSettings(Strict):
    """Level of theory, with Gaussian's keywords (see mfcompute/qc/catalog.py)."""

    method: str = Field(default="B3LYP", min_length=1, max_length=32)
    basis: str = Field(default="6-31G(d)", min_length=1, max_length=48)
    charge: int = Field(default=0, ge=-20, le=20)
    multiplicity: int = Field(default=1, ge=1, le=11)
    reference: Literal["auto", "restricted", "unrestricted", "restricted-open"] = "auto"
    grid: Literal["fine", "ultrafine", "superfine"] = "ultrafine"
    scf: Literal["tight", "verytight"] = "tight"
    dispersion: Literal["none", "gd3", "gd3bj"] = "none"
    solventModel: Literal["none", "pcm", "cpcm", "smd"] = "none"
    solvent: str = Field(default="water", min_length=1, max_length=64)
    frozenCore: bool = True
    stable: bool = True
    maxMemoryMb: int = Field(default=4000, ge=256, le=2_000_000)

    @model_validator(mode="after")
    def _known(self) -> QcSettings:
        from .qc import catalog

        catalog.method(self.method)
        catalog.basis(self.basis)
        if self.solventModel != "none":
            catalog.solvent(self.solvent)
        return self


class QcCoordinate(Strict):
    """A distance, angle or dihedral (or an atom's position, "xyz") by 1-based atom numbers."""

    type: Literal["distance", "angle", "dihedral", "xyz"]
    atoms: list[int] = Field(min_length=1, max_length=4)

    @model_validator(mode="after")
    def _count(self) -> QcCoordinate:
        need = {"distance": 2, "angle": 3, "dihedral": 4, "xyz": 1}[self.type]
        if len(self.atoms) != need or len(set(self.atoms)) != need or min(self.atoms) < 1:
            raise ValueError(f"a {self.type} needs {need} different atoms (numbered from 1)")
        return self


class QcOptimization(Strict):
    convergence: Literal["loose", "normal", "tight", "verytight"] = "normal"
    maxSteps: int = Field(default=100, ge=1, le=2000)
    calcfc: bool = False
    frozen: list[QcCoordinate] = Field(default_factory=list, max_length=200)


class QcIrc(Strict):
    direction: Literal["both", "forward", "backward"] = "both"
    maxPoints: int = Field(default=30, ge=1, le=500)
    stepSize: float = Field(default=0.1, gt=0, le=1.0)


class QcScan(Strict):
    coordinate: QcCoordinate
    start: float = Field(ge=-360, le=360)
    stop: float = Field(ge=-360, le=360)
    steps: int = Field(default=10, ge=1, le=200)

    @model_validator(mode="after")
    def _scannable(self) -> QcScan:
        if self.coordinate.type == "xyz":
            raise ValueError("a scan needs a distance, angle or dihedral")
        if self.coordinate.type == "distance" and (self.start <= 0 or self.stop <= 0):
            raise ValueError("distances must be positive")
        return self


class QcExcitedStates(Strict):
    states: int = Field(default=10, ge=1, le=100)
    triplets: bool = False
    tda: bool = False


class QcThermo(Strict):
    temperature: float = Field(default=298.15, gt=0, le=10_000)
    pressure: float = Field(default=1.0, gt=0, le=10_000)
    scale: float = Field(default=1.0, gt=0, le=2)


QcPopulation = Literal["mulliken", "lowdin", "npa", "chelpg", "mk"]


def _default_population() -> list[QcPopulation]:
    return ["mulliken", "npa"]


class QcTask(Strict):
    type: Literal["energy", "opt", "ts", "irc", "scan"] = "energy"
    frequencies: bool = False
    raman: bool = False
    nmr: bool = False
    excitedStates: QcExcitedStates | None = None
    population: list[QcPopulation] = Field(default_factory=_default_population, max_length=5)
    polarizability: bool = False
    optimization: QcOptimization = Field(default_factory=QcOptimization)
    irc: QcIrc = Field(default_factory=QcIrc)
    scan: QcScan | None = None
    thermo: QcThermo = Field(default_factory=QcThermo)

    @model_validator(mode="after")
    def _consistent(self) -> QcTask:
        if self.type == "scan" and self.scan is None:
            raise ValueError("a scan needs a coordinate, a start, an end and a number of steps")
        if self.raman and not self.frequencies:
            raise ValueError("Raman activities come with a frequency calculation")
        return self


class QcCalculation(Strict):
    """A structure, a level of theory and a task: what qc.run runs and qc.exportInput writes for Gaussian.
    Both refuse the same structures, so an export never holds a calculation a run would refuse."""

    molecule: Molecule
    settings: QcSettings = Field(default_factory=QcSettings)
    task: QcTask = Field(default_factory=QcTask)

    @model_validator(mode="after")
    def _size(self) -> Self:
        # More than QC_MAX_ATOMS atoms is refused by the handlers with a code the interface translates
        # (handlers._qc_structure); a Molecule holds at most MAX_ATOMS.
        if not self.molecule.atoms:
            raise ValueError("the molecule has no atoms")
        for coord in [*self.task.optimization.frozen, *([self.task.scan.coordinate] if self.task.scan else [])]:
            if max(coord.atoms) > len(self.molecule.atoms):
                raise ValueError(f"atom {max(coord.atoms)} does not exist (the molecule has {len(self.molecule.atoms)})")
        return self


class QcRunParams(QcCalculation):
    threads: int | None = Field(default=None, ge=1, le=1024)
    keepWavefunction: bool = True
    jobId: str | None = None


class QcExportParams(QcCalculation):
    title: str = Field(default="", max_length=200)
    processors: int | None = Field(default=None, ge=1, le=1024)
    memoryMb: int | None = Field(default=None, ge=64, le=10_000_000)

    @field_validator("title")
    @classmethod
    def _single_line(cls, value: str) -> str:
        return single_line(value)


class QcImportParams(Strict):
    text: str = Field(min_length=1, max_length=200_000_000)
    name: str = Field(default="output.log", max_length=256)


class QcVolumeParams(Strict):
    checkpoint: str = Field(pattern=r"^[0-9a-f]{32}$")
    kind: Literal["orbital", "density", "potential"]
    orbital: int | None = Field(default=None, ge=0, le=100_000)
    spin: Literal["alpha", "beta"] = "alpha"
    spacing: float = Field(default=0.2, ge=0.05, le=1.0)
    jobId: str | None = None
