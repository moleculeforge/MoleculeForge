"""Audit loop 60: a calculation that turns the molecule into another one says so, or is done where the molecule exists.

GFN2-xTB has nothing around the molecule. A proton of every amino acid's zwitterion, of taurine and of ammonium salts then goes
over to the anion: Repair gave back glycine with an N–H bond of 1.9 Å, and Properties the values of another molecule (a
dipole of 6 D instead of 13), without a word. In water those structures hold.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import pytest
from rdkit import Chem
from test_shapes import job, places, read

from mfcompute.chem import convert, geometry, shapes
from mfcompute.models import MinimizeParams, PropertiesParams, QcSettings, QcTask
from mfcompute.rpc import ENGINE_UNAVAILABLE, JOB_CANCELLED, RpcError
from mfcompute.sim import forcefield, minimize, mopac, properties, xtb

GLYCINE = "[NH3+]CC(=O)[O-]"
NEEDS_XTB = pytest.mark.skipif(not xtb.available(), reason="xtb is not on this platform")


def stretch(mol: Chem.Mol, a: int, b: int, times: float) -> None:
    """Put atom b this many covalent radii from atom a, on the line they are on."""
    table, conf = Chem.GetPeriodicTable(), mol.GetConformer()
    p, q = np.array(conf.GetAtomPosition(a)), np.array(conf.GetAtomPosition(b))
    far = times * (table.GetRcovalent(mol.GetAtomWithIdx(a).GetAtomicNum()) + table.GetRcovalent(mol.GetAtomWithIdx(b).GetAtomicNum()))
    conf.SetAtomPosition(b, (p + (q - p) / np.linalg.norm(q - p) * far).tolist())


def length(mol: Chem.Mol, a: int, b: int) -> float:
    at = mol.GetConformer().GetPositions()
    return float(np.linalg.norm(at[a] - at[b]))


# ---------------------------------------------------------------------------
# Which bonds have come apart
# ---------------------------------------------------------------------------


def test_the_bonds_that_came_apart_are_named() -> None:
    """The hydrogen last, the furthest first; a bond that is only long is none of them (Fe–N in [Fe(EDTA)]⁻: 1.29 times)."""
    rd = convert.to_rdkit(read(GLYCINE))
    assert shapes.parted(rd) == []
    nitrogen, hydrogens = 0, [a.GetIdx() for a in rd.GetAtomWithIdx(0).GetNeighbors() if a.GetAtomicNum() == 1]
    stretch(rd, nitrogen, hydrogens[0], 1.35)
    assert shapes.parted(rd) == []
    stretch(rd, nitrogen, hydrogens[0], 1.45)
    assert shapes.parted(rd) == [f"N1–H{hydrogens[0] + 1}"]
    stretch(rd, nitrogen, hydrogens[1], 1.9)
    assert shapes.parted(rd) == [f"N1–H{hydrogens[1] + 1}", f"N1–H{hydrogens[0] + 1}"]
    assert forcefield.torn(rd)  # further than the 1.5 a force field may leave

    backwards = convert.to_rdkit(read("[H]O"))
    stretch(backwards, 1, 0, 1.6)
    assert shapes.parted(backwards) == ["O2–H1"]


# ---------------------------------------------------------------------------
# GFN2-xTB with a stand-in: what it does without a solvent, and in water
# ---------------------------------------------------------------------------


class Solvents:
    """Instead of xtb: leaves the atoms where they are, but for a bond that breaks without a solvent, or in water as well."""

    def __init__(self, bond: tuple[int, int] = (0, 5), *, dry: bool = True, wet: bool = False, fails: RpcError | None = None) -> None:
        self.bond, self.breaks, self.fails = bond, {None: dry, "water": wet}, fails
        self.asked: list[tuple[str | None, str]] = []
        self.starts: list[np.ndarray] = []

    def run(self, mol: Chem.Mol, *_: Any, solvent: str | None = None, task: str = "sp", gfn: str = "2", **__: Any) -> xtb.XtbResult:
        self.asked.append((solvent, task))
        self.starts.append(mol.GetConformer().GetPositions())
        if solvent and self.fails:
            raise self.fails
        there = Chem.Mol(mol)
        if self.breaks[solvent] and task != "sp":
            stretch(there, *self.bond, 1.8)
        energy = {None: -20.0, "water": -20.1}[solvent]
        result = xtb.XtbResult(method=xtb.method_name(gfn) + ("/ALPB(water)" if solvent else ""), version="6.8.0", converged=True, cycles=4,
                               energy_hartree=energy, solvent=solvent)
        result.coordinates = there.GetConformer().GetPositions().tolist()
        return result


@pytest.fixture
def glycine() -> Chem.Mol:
    return convert.to_rdkit(read(GLYCINE))


def test_a_molecule_that_only_a_solvent_holds_is_computed_in_water(monkeypatch: pytest.MonkeyPatch, glycine: Chem.Mol) -> None:
    surface, before = Solvents(), glycine.GetConformer().GetPositions()
    monkeypatch.setattr(xtb, "run", surface.run)
    result = xtb.optimize(glycine, job())
    assert [solvent for solvent, _ in surface.asked] == [None, "water"]
    assert surface.starts[1] == pytest.approx(before)  # from the structure that came in, not from what had become of it
    assert (result.solvent, result.parted, result.method) == ("water", ["N1–H6"], "GFN2-xTB/ALPB(water)")
    assert result.energy_hartree == -20.1 and shapes.parted(glycine) == []


def test_a_molecule_that_holds_is_computed_once(monkeypatch: pytest.MonkeyPatch, glycine: Chem.Mol) -> None:
    surface = Solvents(dry=False)
    monkeypatch.setattr(xtb, "run", surface.run)
    result = xtb.optimize(glycine, job())
    assert [solvent for solvent, _ in surface.asked] == [None] and (result.solvent, result.parted) == (None, [])


@pytest.mark.parametrize("fails", [None, RpcError(ENGINE_UNAVAILABLE, "no", {"code": "ENGINE_FAILED"})], ids=["breaks in water too", "fails in water"])
def test_what_water_does_not_hold_either_is_named(monkeypatch: pytest.MonkeyPatch, glycine: Chem.Mol, fails: RpcError | None) -> None:
    """The 1-propyl cation becomes the 2-propyl one wherever it is: the first result stands, with the bond that broke."""
    surface = Solvents(wet=True, fails=fails)
    monkeypatch.setattr(xtb, "run", surface.run)
    result = xtb.optimize(glycine, job())
    assert (result.solvent, result.parted, result.method, result.energy_hartree) == (None, ["N1–H6"], "GFN2-xTB", -20.0)
    assert glycine.GetConformer().GetPositions() == pytest.approx(np.array(result.coordinates)) and shapes.parted(glycine) == ["N1–H6"]


def test_a_job_cancelled_in_water_is_cancelled(monkeypatch: pytest.MonkeyPatch, glycine: Chem.Mol) -> None:
    monkeypatch.setattr(xtb, "run", Solvents(fails=RpcError(JOB_CANCELLED, "cancelled")).run)
    with pytest.raises(RpcError) as stopped:
        xtb.optimize(glycine, job())
    assert stopped.value.code == JOB_CANCELLED


def test_gfn_ff_is_not_done_again(monkeypatch: pytest.MonkeyPatch, glycine: Chem.Mol) -> None:
    surface = Solvents()
    monkeypatch.setattr(xtb, "run", surface.run)
    result = xtb.optimize(glycine, job(), gfn="ff")
    assert len(surface.asked) == 1 and (result.solvent, result.parted) == (None, ["N1–H6"])


def test_xtb_is_told_the_solvent_and_names_it(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    asked: list[list[str]] = []

    def program(ctx: Any, args: list[str], *, cwd: str, **_: Any) -> tuple[int, str]:
        asked.append(args)
        (Path(cwd) / "xtbout.json").write_text('{"total energy": -5.0}', encoding="utf-8")
        return 0, "normal termination"

    monkeypatch.setattr(xtb, "run_process", program)
    monkeypatch.setattr(xtb.paths, "executable", lambda *_: tmp_path / "xtb")
    water = convert.to_rdkit(read("O"))
    wet, dry = xtb.run(water, job(), solvent="water"), xtb.run(water, job())
    assert asked[0][asked[0].index("--alpb") + 1] == "water" and "--alpb" not in asked[1]
    assert (wet.method, wet.solvent, dry.method, dry.solvent) == ("GFN2-xTB/ALPB(water)", "water", "GFN2-xTB", None)


# -- who uses it -------------------------------------------------------------------------------------------


def codes(result: dict[str, Any]) -> list[str]:
    return [note["code"] for note in result["warningCodes"]]


def standing_in(monkeypatch: pytest.MonkeyPatch, surface: Solvents) -> Solvents:
    monkeypatch.setattr(xtb, "available", lambda: True)
    monkeypatch.setattr(xtb, "run", surface.run)
    monkeypatch.setattr(mopac, "available", lambda: False)
    return surface


def test_repair_takes_the_structure_in_water(monkeypatch: pytest.MonkeyPatch) -> None:
    standing_in(monkeypatch, Solvents())
    result = geometry.repair(read(GLYCINE), refine="gfn2-xtb", force_field="auto", ctx=job())
    entry = result["methods"][-1]
    assert (entry["detailsKey"], entry["detailsParams"]) == ("inWater", {"count": 4, "converged": True, "bond": "N1–H6"})
    assert entry["details"] == "4 cycles, converged; in water (ALPB model), because without a solvent the bond N1–H6 breaks"
    assert (result["residualEnergy"]["model"], result["residualEnergy"]["value"]) == ("GFN2-xTB/ALPB(water)", -20.1)
    assert result["residualEnergy"]["method"] == "GFN2-xTB/ALPB(water) total energy" and result["convergence"]["xtb"]["method"] == "GFN2-xTB/ALPB(water)"
    assert shapes.parted(convert.to_rdkit(result["molecule"])) == []


def test_repair_compares_the_energies_in_the_same_solvent(monkeypatch: pytest.MonkeyPatch) -> None:
    """A structure is "already optimal" where it hardly moves or gains next to nothing: from the gas phase to water it gains 63 kcal/mol."""

    class Drifting(Solvents):
        def run(self, mol: Chem.Mol, *args: Any, task: str = "sp", **rest: Any) -> xtb.XtbResult:
            result = super().run(mol, *args, task=task, **rest)
            if rest.get("solvent") and task != "sp":  # a methyl group that turns freely
                result.coordinates = (np.array(result.coordinates) + np.linspace(-0.4, 0.4, len(result.coordinates))[:, None] ** 2).tolist()
            return result

    relaxed = convert.to_rdkit(read(GLYCINE))
    forcefield.minimize(relaxed, "MMFF94", job(), stream=False)
    surface = standing_in(monkeypatch, Drifting())
    result = geometry.repair(convert.from_rdkit(relaxed), refine="gfn2-xtb", force_field="auto", ctx=job())
    assert surface.asked[-1] == ("water", "sp") and surface.starts[-1] == pytest.approx(relaxed.GetConformer().GetPositions(), abs=1e-3)
    assert result["status"] == "already-optimal"


def test_repair_does_not_take_a_molecule_that_broke(monkeypatch: pytest.MonkeyPatch) -> None:
    standing_in(monkeypatch, Solvents(wet=True))
    result = geometry.repair(read(GLYCINE), refine="gfn2-xtb", force_field="auto", ctx=job())
    entry = next(m for m in result["methods"] if m.get("detailsKey") == "parted")
    assert (entry["details"], entry["detailsParams"]) == ("not used: it breaks the bond N1–H6", {"bond": "N1–H6"})
    assert result["convergence"]["xtb"] is None and result["residualEnergy"]["model"] == "MMFF94"
    assert shapes.parted(convert.to_rdkit(result["molecule"])) == []


@pytest.mark.parametrize(("wet", "code", "used"), [(False, "inWater", "GFN2-xTB/ALPB(water)"), (True, "parted", "GFN2-xTB")])
def test_minimise_and_properties_say_what_became_of_it(monkeypatch: pytest.MonkeyPatch, wet: bool, code: str, used: str) -> None:
    standing_in(monkeypatch, Solvents(wet=wet))
    minimised = minimize.run(MinimizeParams(molecule=read(GLYCINE), method="GFN2-xTB"), job())
    battery = properties.run(PropertiesParams(molecule=read(GLYCINE), level="fast", include=["nocache"]), job())
    for result in (minimised, battery):
        note = next(n for n in result["warningCodes"] if n["code"] in ("inWater", "parted"))
        assert note["code"] == code and note["params"]["bond"] == "N1–H6"
    assert {minimised["properties"][k]["method"] for k in ("potentialEnergy",)} == {used} and minimised["hamiltonian"] == "GFN2-xTB"
    assert battery["properties"]["totalEnergy"]["method"] == used and battery["data"]["geometryMethod"] == used
    assert next(w for w in minimised["warnings"]).startswith("Without a solvent" if code == "inWater" else "GFN2-xTB breaks the bond N1–H6")


def test_gfn_ff_names_the_bond_it_breaks(monkeypatch: pytest.MonkeyPatch) -> None:
    standing_in(monkeypatch, Solvents())
    result = minimize.run(MinimizeParams(molecule=read(GLYCINE), method="GFN-FF"), job())
    assert codes(result) == ["parted"] and result["warnings"][0].startswith("GFN-FF breaks the bond N1–H6")


# -- the electrons have no solution at some geometries -----------------------------------------------------


class NoSolution(Solvents):
    """Fails from the geometry a force field gives (KOH with its atoms in a line), or from any."""

    def __init__(self, everywhere: bool = False, code: int = ENGINE_UNAVAILABLE) -> None:
        super().__init__(dry=False)
        self.everywhere, self.code = everywhere, code

    def run(self, mol: Chem.Mol, *args: Any, **rest: Any) -> xtb.XtbResult:
        result = super().run(mol, *args, **rest)
        if len(self.asked) == 1 or self.everywhere:
            raise RpcError(self.code, "scf: did not converge", {"code": "ENGINE_FAILED"} if self.code == ENGINE_UNAVAILABLE else None)
        return result


def test_the_property_battery_tries_from_the_structure_that_came_in(monkeypatch: pytest.MonkeyPatch) -> None:
    """MMFF94 puts K⁺, O and H in a line, where GFN2-xTB finds no solution: all of its values were missing."""
    surface, koh = standing_in(monkeypatch, NoSolution()), read("[K+].[OH-]")
    result = properties.run(PropertiesParams(molecule=koh, level="fast", include=["nocache"]), job())
    assert "xtbFailed" not in codes(result) and result["data"]["geometryMethod"] == "GFN2-xTB"
    assert len(surface.starts) == 2 and surface.starts[1] == pytest.approx(places(koh), abs=1e-6) and np.abs(surface.starts[0] - surface.starts[1]).max() > 0.1


def test_the_property_battery_keeps_the_force_fields_geometry_where_nothing_works(monkeypatch: pytest.MonkeyPatch) -> None:
    surface = standing_in(monkeypatch, NoSolution(everywhere=True))
    result = properties.run(PropertiesParams(molecule=read("[K+].[OH-]"), level="fast", include=["nocache"]), job())
    assert "xtbFailed" in codes(result) and len(surface.starts) == 2
    assert places(result["geometry"]) == pytest.approx(surface.starts[0], abs=1e-3)


def test_a_cancelled_property_battery_is_not_tried_again(monkeypatch: pytest.MonkeyPatch) -> None:
    surface = standing_in(monkeypatch, NoSolution(code=JOB_CANCELLED))
    with pytest.raises(RpcError) as stopped:
        properties.run(PropertiesParams(molecule=read("[K+].[OH-]"), level="fast", include=["nocache"]), job())
    assert stopped.value.code == JOB_CANCELLED and len(surface.starts) == 1


# ---------------------------------------------------------------------------
# PM7
# ---------------------------------------------------------------------------

ARCHIVE = """          EMPIRICAL FORMULA: H2 O  =     3 atoms
          TOTAL ENERGY            =       -322.67 EV

          FINAL GEOMETRY OBTAINED
 PM7 CHARGE=0 SINGLET PRECISE
 MoleculeForge

  O    0.00000000 +1  -0.01000000 +1   0.12000000 +1
  H    0.75000000 +1   0.00000000 +1  -0.47000000 +1
  H   -0.75000000 +0   0.00000000 +1  -2.47000000 +1
"""


def test_mopacs_final_geometry_is_read(tmp_path: Path) -> None:
    water = convert.to_rdkit(read("O"))
    (tmp_path / "job.arc").write_text(ARCHIVE, encoding="utf-8")
    moved = mopac._optimised(water, tmp_path / "job.arc")
    assert moved.GetConformer().GetPositions() == pytest.approx(np.array([[0, -0.01, 0.12], [0.75, 0, -0.47], [-0.75, 0, -2.47]]))
    assert shapes.parted(moved) == ["O1–H3"] and shapes.parted(water) == []
    for other in (ARCHIVE.replace("  O  ", "  S  "), "nothing"):  # another molecule's: the geometry stays as it is
        (tmp_path / "job.arc").write_text(other, encoding="utf-8")
        assert mopac._optimised(water, tmp_path / "job.arc").GetConformer().GetPositions() == pytest.approx(water.GetConformer().GetPositions())
    assert mopac._optimised(water, tmp_path / "none.arc").GetConformer().GetPositions() == pytest.approx(water.GetConformer().GetPositions())


@pytest.mark.skipif(not mopac.available(), reason="MOPAC is not on this platform")
def test_pm7_gives_no_heat_of_formation_of_another_molecule(glycine: Chem.Mol) -> None:
    """−87.7 kcal/mol, the neutral amino acid's (measured: −93.7), was given for the zwitterion."""
    with pytest.raises(mopac.Parted) as other:
        mopac.heat_of_formation(glycine, job())
    assert other.value.bond.startswith("N1–H")
    neutral = mopac.heat_of_formation(convert.to_rdkit(read("NCC(=O)O")), job())
    assert neutral["heatOfFormationKcal"]["value"] == pytest.approx(-93.7, abs=8)


def test_the_property_battery_leaves_out_pm7s_value_of_another_molecule(monkeypatch: pytest.MonkeyPatch) -> None:
    def broken(*_: Any, **__: Any) -> dict[str, Any]:
        raise mopac.Parted("N1–H8")

    standing_in(monkeypatch, Solvents(dry=False))
    monkeypatch.setattr(mopac, "available", lambda: True)
    monkeypatch.setattr(mopac, "heat_of_formation", broken)
    monkeypatch.setitem(properties.LIMITS, "standard", {**properties.LIMITS["standard"], "dft": 0})
    result = properties.run(PropertiesParams(molecule=read(GLYCINE), level="standard", include=["nocache"]), job())
    assert "pm7Parted" in codes(result) and "pm7Failed" not in codes(result) and "heatOfFormation" not in result["properties"]
    assert next(n["params"] for n in result["warningCodes"] if n["code"] == "pm7Parted") == {"bond": "N1–H8"}


# ---------------------------------------------------------------------------
# A gap needs two orbitals
# ---------------------------------------------------------------------------


@NEEDS_XTB
@pytest.mark.parametrize(("smiles", "given"), [("[H]", {"homo"}), ("[Na+]", {"lumo"}), ("[He]", {"homo", "lumo", "homoLumoGap"})])
def test_an_atom_with_one_orbital_has_no_gap(smiles: str, given: set[str]) -> None:
    """xtb writes a gap of 0 for the hydrogen atom, which has no empty orbital in its basis, and for Na⁺, which has no filled one."""
    result = minimize.run(MinimizeParams(molecule=read(smiles), method="GFN2-xTB"), job())
    assert given == {"homo", "lumo", "homoLumoGap"} & set(result["properties"])


# ---------------------------------------------------------------------------
# The Quantum workspace
# ---------------------------------------------------------------------------


def optimised(symbols: list[str], coordinates: list[list[float]], kind: str = "opt") -> dict[str, Any]:
    from mfcompute.qc import worker

    class Channel:
        def put(self, item: Any) -> None:
            pass

    task = {"type": kind, "population": [], "optimization": {"maxSteps": 60}} if kind == "opt" else {"type": kind, "population": []}
    payload = {"symbols": symbols, "coordinates": coordinates, "settings": QcSettings(method="HF", basis="3-21G", stable=False).model_dump(),
               "task": QcTask(**task).model_dump(exclude_none=True)}
    return worker.Job(payload, worker.Reporter(Channel())).run()


def test_an_optimisation_that_breaks_a_bond_says_so() -> None:
    """NH₄⁺·F⁻ becomes NH₃ and HF without a solvent; NH₄⁺·Cl⁻ stays a pair of ions at this level, its N–H bond only longer."""
    pytest.importorskip("pyscf")
    a = 1.02 / 3**0.5
    ammonium = [[0, 0, 0], [a, a, a], [-a, -a, a], [-a, a, -a], [a, -a, -a]]
    for element, far, broken in (("F", 2.5, True), ("Cl", 3.1, False)):
        side = far / 3**0.5
        result = optimised(["N", "H", "H", "H", "H", element], [*ammonium, [side, side, side]])
        notes = {n["code"]: n["params"] for n in result["warningCodes"]}
        assert (notes.get("bondBroken") == {"bond": "N1–H2"}) is broken, notes


def test_which_bond_broke_in_an_optimisation() -> None:
    pytest.importorskip("pyscf")
    from mfcompute.qc import optimize

    symbols = ["H", "O", "H", "Na"]
    before = np.array([[1.8, 0, 0], [0, 0, 0], [-0.5, 1.7, 0], [0, 0, 9.0]])
    after = before.copy()
    assert optimize.parted(symbols, before, after) is None
    after[0, 0] = 2.5
    assert optimize.parted(symbols, before, after) is None  # long, but a bond
    after[0, 0] = 3.4
    assert optimize.parted(symbols, before, after) == "O2–H1"
    after[2] *= 3
    assert optimize.parted(symbols, before, after) == "O2–H3"
    after = before.copy()
    after[3, 2] = 20.0  # what was no bond breaks none
    assert optimize.parted(symbols, before, after) is None


# ---------------------------------------------------------------------------
# With the real program
# ---------------------------------------------------------------------------


@NEEDS_XTB
@pytest.mark.parametrize(("smiles", "solvent", "broken"), [
    (GLYCINE, "water", "N1–H"), ("[NH4+].[Cl-]", "water", "N1–H"), ("CC[CH2+]", None, "C2–H"), ("CC(=O)[O-].[Na+]", None, ""),
])
def test_what_xtb_makes_of_ions(smiles: str, solvent: str | None, broken: str) -> None:
    mol = convert.to_rdkit(read(smiles))
    result = xtb.optimize(mol, job())
    assert result.solvent == solvent and (result.parted[0].startswith(broken) if broken else result.parted == [])
    assert bool(shapes.parted(mol)) is (bool(broken) and solvent is None)
    if smiles == GLYCINE:  # in the crystal, by neutron diffraction: 1.250 and 1.251 Å (C–O), 1.476 (C–N), 1.03 on average (N–H)
        hydrogens = [a.GetIdx() for a in mol.GetAtomWithIdx(0).GetNeighbors() if a.GetAtomicNum() == 1]
        assert [length(mol, 2, 3), length(mol, 2, 4)] == pytest.approx([1.25, 1.25], abs=0.025) and length(mol, 0, 1) == pytest.approx(1.476, abs=0.02)
        lengths = [length(mol, 0, h) for h in hydrogens]  # one of them points at the carboxylate
        assert np.mean(lengths) == pytest.approx(1.03, abs=0.02) and max(lengths) < 1.1
