"""Audit loop 57: coordinates that are no structure, with atoms in one place or in one line, as in a file that has lost a column.

Minimise, Properties and dynamics of such a file ended in RDKit's or OpenMM's own English messages, or gave an energy that is
not a number and called it converged. A phosphine with an atom in the place of another could not even be checked or saved.
And hydrogens put where others already were, those of a file that has lost its bonds to hydrogen, tore the molecule apart.
"""

from __future__ import annotations

import itertools
import math

import numpy as np
import pytest
from rdkit import Chem
from test_conformers import sketch
from test_shapes import COMPLEXES, job, places, read

from mfcompute.chem import convert, depict, geometry, shapes, validate
from mfcompute.models import MdParams, MinimizeParams, Molecule, PropertiesParams
from mfcompute.sim import forcefield, md, minimize, properties

MOLECULES = {"isobutane": "CC(C)C", "acetic acid": "CC(=O)O", "cyclohexane": "C1CCCCC1", "trimethylphosphine": "CP(C)C", "ethyl methyl sulfoxide": "CCS(C)=O"}
WAYS = ("three atoms in one place", "every atom in one place", "one line")


def put(molecule: Molecule, at: np.ndarray) -> Molecule:
    return molecule.model_copy(update={"atoms": [a.model_copy(update={"x": float(x), "y": float(y), "z": float(z)})
                                                 for a, (x, y, z) in zip(molecule.atoms, at, strict=True)]})


def jumble(molecule: Molecule, way: str) -> Molecule:
    at = places(molecule) + 1
    if way == "three atoms in one place":
        at[[1, -1]] = at[0]
    elif way == "every atom in one place":
        at[:] = 0.5
    else:
        at = np.array([[1.2 * k, 0, 0.7] for k in range(len(at))])
    return put(molecule, at)


def angle_at(first: tuple[float, float, float], second: tuple[float, float, float]) -> Chem.Mol:
    """Dimethyl ether without its hydrogens, the oxygen in the middle."""
    return convert.to_rdkit(put(sketch("COC"), np.array([first, (0.0, 0.0, 0.0), second])))


def test_which_coordinates_are_no_structure() -> None:
    away = math.radians(11)
    assert not shapes.jumbled(angle_at((1.4, 0, 0), (1.6 * math.cos(away), 1.6 * math.sin(away), 0)))
    assert shapes.jumbled(angle_at((1.4, 0, 0), (1.9, 0, 0)))  # one behind the other
    assert not shapes.jumbled(angle_at((1.4, 0, 0), (-1.4, 0, 0)))  # opposite each other
    assert shapes.jumbled(angle_at((0.1, 0, 0), (-1.4, 0, 0)))  # in one place


def test_two_molecules_in_one_place_are_no_structure() -> None:
    water = places(read("O"))
    assert shapes.jumbled(convert.to_rdkit(put(read("O.O"), np.array([water[k // 2 if k < 2 else (k - 2) % 2 + 1] if k > 1 else water[0] for k in range(6)]))))
    assert not shapes.jumbled(convert.to_rdkit(read("O.O")))


@pytest.mark.parametrize("way", WAYS)
@pytest.mark.parametrize("name", MOLECULES)
def test_no_structure_has_the_shape_it_should(name: str, way: str) -> None:
    for molecule in (read(MOLECULES[name]), sketch(MOLECULES[name])):
        assert shapes.misshapen(convert.to_rdkit(jumble(molecule, way)))
        assert not shapes.misshapen(convert.to_rdkit(read(MOLECULES[name])))


@pytest.mark.parametrize("smiles", ["C1CC1", "P12P3P1P23", "C1=CC1", "[Ni]1C=C1", "O=C=O", "[Na+].[Cl-]", "[He]", *COMPLEXES.values()])
def test_real_structures_are_not_called_jumbled(smiles: str) -> None:
    assert not shapes.jumbled(convert.to_rdkit(read(smiles)))


@pytest.mark.parametrize("way", WAYS)
@pytest.mark.parametrize("name", MOLECULES)
@pytest.mark.parametrize("hydrogens", [True, False], ids=["whole", "without hydrogens"])
def test_a_calculation_starts_from_a_new_structure(name: str, way: str, hydrogens: bool) -> None:
    whole = read(MOLECULES[name])
    molecule = jumble(whole if hydrogens else sketch(MOLECULES[name]), way)
    proper = minimize.run(MinimizeParams(molecule=whole), job())["properties"]["potentialEnergy"]["value"]
    minimised = minimize.run(MinimizeParams(molecule=molecule), job())
    assert minimised["converged"]
    assert minimised["properties"]["potentialEnergy"]["value"] == pytest.approx(proper, abs=1.5)  # another rotamer may be found
    assert not validate.geometry_issues(minimised["geometry"])
    found = properties.run(PropertiesParams(molecule=molecule, level="fast", include=["nocache"]), job())
    assert all(math.isfinite(p["value"]) for p in found["properties"].values() if isinstance(p["value"], float))
    moved = md.run(MdParams(molecule=molecule, steps=200, reportEvery=50), job())["data"]
    assert np.isfinite(moved["trajectory"]).all() and np.isfinite(moved["timeSeries"]["potential"]).all()


@pytest.mark.parametrize("way", WAYS)
@pytest.mark.parametrize("name", MOLECULES)
def test_it_can_be_checked_relaxed_repaired_and_saved(name: str, way: str) -> None:
    molecule = jumble(read(MOLECULES[name]), way)
    found = {i.code for i in validate.validate(molecule, [], [], True)["issues"]}
    # A file with every atom in one place has no coordinates, which is no fault.
    assert ("ATOMS_OVERLAP" in found) == (way == "three atoms in one place")
    assert not validate.geometry_issues(geometry.quick_relax(molecule, job(), add_hydrogens=True))
    repaired = geometry.repair(molecule, refine="none", force_field="auto", ctx=job())
    assert repaired["status"] == "repaired"
    assert not validate.geometry_issues(repaired["molecule"])
    assert len(depict.layout_2d(convert.to_rdkit(molecule))) == len(molecule.atoms)
    assert all(convert.write(fmt, [molecule]) for fmt in ("smiles", "inchi", "mol", "sdf", "xyz", "pdb"))


def test_what_a_phosphorus_looks_like_with_an_atom_in_its_place() -> None:
    """RDKit cannot say how its ligands are arranged; a phosphine is one all the same, and carries no label of a square."""
    phosphine = read("CC[P@](C)c1ccccc1")
    i = next(a.i for a in phosphine.atoms if a.el == "P")
    at = places(phosphine)
    at[next(b.a + b.b - i for b in phosphine.bonds if i in (b.a, b.b))] = at[i]
    assert convert.annotate(put(phosphine, at)).meta.smiles in {"CCP(C)c1ccccc1", "CC[P@](C)c1ccccc1", "CC[P@@](C)c1ccccc1"}
    platinum = read("Cl[Pt-2](Cl)([NH3+])[NH3+]")
    centre = next(a.i for a in platinum.atoms if a.el == "Pt")
    at = places(platinum)
    at[next(b.a + b.b - centre for b in platinum.bonds if centre in (b.a, b.b))] = at[centre]
    assert "@" not in convert.annotate(put(platinum, at)).meta.smiles


# ---------------------------------------------------------------------------
# Hydrogens beside neighbours in one direction
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("smiles", "heavy"), [
    ("CCC", [(1.5, 0, 0), (0, 0, 0), (1.9, 0, 0)]),
    ("CNC", [(1.5, 0, 0), (0, 0, 0), (1.5, 0, 0)]),
    ("C1CC1", [(0, 0, 0), (1.5, 0, 0), (0.75, 0, 0)]),
], ids=["drawn back over itself", "two in one place", "a ring seen edge on"])
def test_hydrogens_are_placed_where_two_neighbours_are_in_one_direction(smiles: str, heavy: list[tuple[float, float, float]]) -> None:
    flat = convert.to_rdkit(put(sketch(smiles), np.array(heavy) + np.array([0, 0, 0.5])))
    before = flat.GetConformer().GetPositions()
    with pytest.raises(RuntimeError):
        Chem.AddHs(flat, addCoords=True)  # should RDKit learn to do this, the way round it can go
    full = convert.place_hydrogens(flat)
    after = full.GetConformer().GetPositions()
    assert full.GetNumAtoms() == Chem.AddHs(flat).GetNumAtoms()
    assert np.array_equal(after[: len(before)], before)
    lengths = [float(np.linalg.norm(after[b.GetBeginAtomIdx()] - after[b.GetEndAtomIdx()])) for b in full.GetBonds() if b.GetEndAtomIdx() >= len(before)]
    assert all(0.9 < length < 1.2 for length in lengths)
    # Two on the same atom are apart; those of two atoms in one place may not be.
    beside = {i: [n.GetIdx() for n in full.GetAtomWithIdx(i).GetNeighbors() if n.GetIdx() >= len(before)] for i in range(len(before))}
    assert all(math.dist(after[p], after[q]) > 1.4 for own in beside.values() for p, q in itertools.combinations(own, 2))


# ---------------------------------------------------------------------------
# Hydrogens that have lost their bonds
# ---------------------------------------------------------------------------

LOOSE = {"ethanol": "CCO", "caffeine": "Cn1c(=O)c2c(ncn2C)n(C)c1=O", "aspirin": "CC(=O)Oc1ccccc1C(=O)O", "cyclohexane": "C1CCCCC1", "hexane": "CCCCCC"}


def with_loose_hydrogens(smiles: str) -> Molecule:
    whole = read(smiles)
    return whole.model_copy(update={"bonds": [b for b in whole.bonds if "H" not in (whole.atoms[b.a].el, whole.atoms[b.b].el)]})


def longest_bond(molecule: Molecule) -> float:
    at = places(molecule)
    return max(math.dist(at[b.a], at[b.b]) for b in molecule.bonds)


@pytest.mark.parametrize("name", LOOSE)
def test_loose_hydrogens_do_not_tear_a_molecule_apart(name: str) -> None:
    """Each loose hydrogen becomes H₂ and the atom it was on gets another in its place. Caffeine's N–C ended 4.4 Å long,
    aspirin's atoms 22 Å apart, and both were called converged and repaired."""
    molecule = with_loose_hydrogens(LOOSE[name])
    relaxed = geometry.quick_relax(molecule, job(), add_hydrogens=True)
    minimised = minimize.run(MinimizeParams(molecule=molecule), job())  # may not converge: H₂ rolls about on the molecule
    repaired = geometry.repair(molecule, refine="none", force_field="auto", ctx=job())
    assert repaired["status"] == "repaired"
    for result in (relaxed, minimised["geometry"], repaired["molecule"]):
        assert longest_bond(result) < 1.6
        assert not [i for i in validate.geometry_issues(result) if i.severity == "error"]


def test_only_what_is_in_the_way_is_moved() -> None:
    rd = convert.to_rdkit(with_loose_hydrogens(LOOSE["caffeine"]))
    full = convert.place_hydrogens(rd)
    before, after = rd.GetConformer().GetPositions(), full.GetConformer().GetPositions()
    parts = Chem.GetMolFrags(full)
    assert len(parts) == 11  # the molecule and ten of H₂
    own = [i for i in max(parts, key=len) if i < len(before)]
    assert np.abs(after[own] - before[own]).max() < 0.001
    assert not shapes.jumbled(full)
    apart = np.linalg.norm(after[:, None] - after[None], axis=2)
    assert min(apart[i, j] for p, q in itertools.combinations(parts, 2) for i in p for j in q) > 1.8


@pytest.mark.parametrize("smiles", ["CC(=O)O.CCN", "O.O.O", "CC(=O)[O-].[Na+]"])
def test_molecules_that_are_apart_stay_where_they_are(smiles: str) -> None:
    rd = Chem.RemoveHs(convert.to_rdkit(read(smiles)))
    before = rd.GetConformer().GetPositions()
    assert np.array_equal(convert.place_hydrogens(rd).GetConformer().GetPositions()[: len(before)], before)


def test_a_torn_molecule_is_told_from_a_strained_one() -> None:
    for smiles in ("CCO", "C1CC1", "O=[N+]([O-])[N+](=O)[O-]", "C[Si](C)(C)[Si](C)(C)C", "F[P-](F)(F)(F)(F)F", *COMPLEXES.values()):
        assert not forcefield.torn(convert.to_rdkit(read(smiles)))
    ethane = read("CC")
    at = places(ethane)
    at[1] += 1.2 * (at[1] - at[0])
    assert forcefield.torn(convert.to_rdkit(put(ethane, at)))


def test_a_minimisation_that_tears_the_molecule_starts_over(monkeypatch: pytest.MonkeyPatch) -> None:
    """RDKit's minimiser can shoot atoms that lie in one another so far apart that nothing pulls them back."""
    molecule = read("CCO")
    real, calls = forcefield.torn, []

    def first_torn(mol: Chem.Mol) -> bool:
        calls.append(mol)
        return len(calls) == 1 or real(mol)

    monkeypatch.setattr(forcefield, "torn", first_torn)
    result = minimize.run(MinimizeParams(molecule=molecule), job())
    assert result["converged"] and len(calls) == 2
    monkeypatch.setattr(forcefield, "torn", lambda mol: True)
    result = minimize.run(MinimizeParams(molecule=molecule), job())
    assert result["converged"] is False and places(result["geometry"]) == pytest.approx(places(molecule), abs=1e-6)  # not its pieces
