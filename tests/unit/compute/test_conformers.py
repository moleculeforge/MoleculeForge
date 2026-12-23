"""Audit loop 57: which 3D form a molecule gets (``chem/conformers.py``).

Half of the saturated six-membered rings opened as twist-boats, 6 kcal/mol above the chair, and kept that form in every
calculation; a flexible molecule got a form by chance; the flat sketch of a fused ring system was joined by chance, or ended
in a tangle; and helicenes, cyclophanes and C₆₀ took a minute or more to open.
"""

from __future__ import annotations

import itertools
import math
import time

import numpy as np
import pytest
from rdkit import Chem
from rdkit.Chem import AllChem
from test_shapes import OCTAHEDRON, TETRAHEDRON, angle, angles, job, neighbours, places, read

from mfcompute.chem import conformers, convert, geometry, shapes, validate
from mfcompute.models import MinimizeParams, Molecule
from mfcompute.sim import forcefield, minimize


def sketch(smiles: str) -> Molecule:
    """The molecule as the 2D canvas holds it: every atom at z = 0."""
    return convert.parse("smiles", smiles, embed3d=False)[0]


def relaxed(smiles: str) -> Molecule:
    """What live physics makes of its sketch."""
    return geometry.quick_relax(sketch(smiles), job(), add_hydrogens=True)


def minimised(smiles: str) -> Molecule:
    result = minimize.run(MinimizeParams(molecule=sketch(smiles)), job())
    assert result["converged"]
    return result["geometry"] if isinstance(result["geometry"], Molecule) else Molecule.model_validate(result["geometry"])


def turn(p: np.ndarray, a: int, b: int, c: int, d: int) -> float:
    """The torsion angle, in degrees."""
    u, v, w = p[b] - p[a], p[c] - p[b], p[d] - p[c]
    return math.degrees(math.atan2(float(np.linalg.norm(v) * (u @ np.cross(v, w))), float(np.cross(u, v) @ np.cross(v, w))))


def rings(molecule: Molecule, size: int = 6) -> list[tuple[int, ...]]:
    """The rings of single bonds."""
    rd = convert.to_rdkit(molecule)
    return [ring for ring in rd.GetRingInfo().AtomRings()
            if len(ring) == size and all(rd.GetBondBetweenAtoms(ring[k - 1], ring[k]).GetBondType() == Chem.BondType.SINGLE for k in range(size))]


def ring_turns(molecule: Molecule, ring: tuple[int, ...]) -> list[float]:
    p = places(molecule)
    return [turn(p, ring[k - 3], ring[k - 2], ring[k - 1], ring[k]) for k in range(len(ring))]


def is_chair(molecule: Molecule, ring: tuple[int, ...]) -> bool:
    turns = ring_turns(molecule, ring)
    return all(30 < abs(t) < 80 for t in turns) and all(turns[k - 1] * turns[k] < 0 for k in range(6))


GLUCOSE = "OC[C@H]1O[C@@H](O)[C@H](O)[C@@H](O)[C@@H]1O"  # β-D-glucopyranose
CHAIRS = {
    "cyclohexane": "C1CCCCC1", "piperidine": "C1CCNCC1", "morpholine": "C1COCCN1", "dioxane": "C1COCCO1", "cyclohexanol": "OC1CCCCC1",
    "trans-decalin": "C1CC[C@@H]2CCCC[C@H]2C1", "cis-decalin": "C1CC[C@H]2CCCC[C@H]2C1", "menthol": "C[C@@H]1CC[C@H]([C@@H](C1)O)C(C)C", "beta-D-glucose": GLUCOSE,
    "trehalose": "OC[C@H]1O[C@H](O[C@H]2O[C@H](CO)[C@@H](O)[C@H](O)[C@H]2O)[C@H](O)[C@@H](O)[C@@H]1O", "adamantane": "C1C2CC3CC1CC(C2)C3",
    "tricyclohexylphosphine": "C1CCC(CC1)P(C1CCCCC1)C1CCCCC1", "gold chloride with it": "[Cl][Au-][P+](C1CCCCC1)(C1CCCCC1)C1CCCCC1",
    "testosterone": "C[C@]12CC[C@H]3[C@H]([C@@H]1CC[C@@H]2O)CCC4=CC(=O)CC[C@]34C",
}


@pytest.mark.parametrize("name", CHAIRS)
def test_saturated_rings_are_chairs(name: str) -> None:
    opened = read(CHAIRS[name])
    found = rings(opened)
    assert found and all(is_chair(opened, ring) for ring in found), [[round(t) for t in ring_turns(opened, ring)] for ring in found]


@pytest.mark.parametrize("name", [name for name in CHAIRS if name != "gold chloride with it"])
def test_rings_of_a_flat_sketch_become_chairs(name: str) -> None:
    """In live physics and in Minimise: a flat ring goes to a chair or to a boat by chance."""
    for molecule in (relaxed(CHAIRS[name]), minimised(CHAIRS[name])):
        found = rings(molecule)
        assert found and all(is_chair(molecule, ring) for ring in found), [[round(t) for t in ring_turns(molecule, ring)] for ring in found]


def test_a_flat_sketch_whatever_way_it_leaves_the_plane() -> None:
    """The first push out of the plane decides, and it is made of random numbers: try many."""
    ring = Chem.MolFromSmiles("C1CCCCC1")
    for seed in range(8):
        rd = Chem.AddHs(ring)
        AllChem.Compute2DCoords(rd)
        conf = rd.GetConformer()
        conf.Set3D(True)
        conf.SetPositions(conf.GetPositions() + np.random.default_rng(seed).normal(0, 0.02, (rd.GetNumAtoms(), 3)))
        forcefield.minimize(rd, "MMFF94s", job(), stream=False)
        assert is_chair(convert.from_rdkit(rd), tuple(range(6))), seed


@pytest.mark.parametrize("smiles", ["C1CC2CCC1CC2", "C1CN2CCC1CC2"], ids=["bicyclooctane", "quinuclidine"])
def test_rings_that_a_bridge_holds_as_boats(smiles: str) -> None:
    for molecule in (read(smiles), relaxed(smiles)):
        found = rings(molecule)
        assert len(found) >= 2 and not any(is_chair(molecule, ring) for ring in found)
        assert not [i.code for i in validate.geometry_issues(molecule)]


def boat() -> Molecule:
    """Cyclohexane as a twist-boat, at rest."""
    rd = Chem.AddHs(Chem.MolFromSmiles("C1CCCCC1"))
    AllChem.EmbedMolecule(rd, randomSeed=7)
    field = AllChem.MMFFGetMoleculeForceField(rd, AllChem.MMFFGetMoleculeProperties(rd))
    for k, t in enumerate((30, 30, -63, 30, 30, -63)):
        field.MMFFAddTorsionConstraint((k - 3) % 6, (k - 2) % 6, (k - 1) % 6, k, False, t, t, 200.0)
    field.Minimize(maxIts=2000)
    AllChem.MMFFOptimizeMolecule(rd, maxIters=2000)
    return convert.from_rdkit(rd)


def test_a_boat_that_was_built_is_left_alone() -> None:
    start = boat()
    assert sorted(round(abs(t), -1) for t in ring_turns(start, tuple(range(6)))) == [30, 30, 30, 30, 60, 60]
    after = geometry.quick_relax(start, job())
    assert not is_chair(after, tuple(range(6)))
    result = minimize.run(MinimizeParams(molecule=start), job())["geometry"]
    assert not is_chair(result, tuple(range(6)))


# ---------------------------------------------------------------------------
# The form that textbooks give
# ---------------------------------------------------------------------------


def sits(molecule: Molecule, substituent: int, ring: tuple[int, ...]) -> str:
    p = places(molecule)
    k = next(k for k, a in enumerate(ring) if a in neighbours(molecule, substituent))
    away = [abs(turn(p, substituent, ring[k], ring[(k + step) % 6], ring[(k + 2 * step) % 6])) for step in (1, -1)]
    return "equatorial" if min(away) > 150 else "axial" if max(away) < 100 else f"neither {away}"


@pytest.mark.parametrize(("name", "smiles", "expected"), [
    ("methylcyclohexane", "CC1CCCCC1", {0: "equatorial"}), ("tert-butylcyclohexane", "CC(C)(C)C1CCCCC1", {1: "equatorial"}),
    ("trans-1,2-dimethylcyclohexane", "C[C@@H]1CCCC[C@H]1C", {0: "equatorial", 7: "equatorial"}),
    ("cis-1,3-dimethylcyclohexane", "C[C@H]1CCC[C@@H](C)C1", {0: "equatorial", 6: "equatorial"}),
    ("cis-4-tert-butylcyclohexanol", "CC(C)(C)[C@H]1CC[C@@H](O)CC1", {1: "equatorial", 8: "axial"}),
    ("trans-4-tert-butylcyclohexanol", "CC(C)(C)[C@H]1CC[C@H](O)CC1", {1: "equatorial", 8: "equatorial"}),
    ("beta-D-glucose", GLUCOSE, {1: "equatorial", 5: "equatorial", 7: "equatorial", 9: "equatorial", 11: "equatorial"}),
])
def test_where_the_groups_on_a_ring_sit(name: str, smiles: str, expected: dict[int, str]) -> None:
    molecule = read(smiles)
    ring = rings(molecule)[0]
    assert {a: sits(molecule, a, ring) for a in expected} == expected


@pytest.mark.parametrize(("smiles", "four", "expected"), [
    ("CCCC", (0, 1, 2, 3), 180), ("CCCCCC", (1, 2, 3, 4), 180), ("COC(C)=O", (0, 1, 2, 4), 0), ("CNC(C)=O", (0, 1, 2, 4), 0), ("CC(=O)OC(C)=O", (0, 1, 3, 4), 180),
])
def test_the_best_known_forms_of_chains(smiles: str, four: tuple[int, int, int, int], expected: float) -> None:
    """Butane is anti, esters and amides have their alkyl group on the side of the C=O."""
    assert abs(turn(places(read(smiles)), *four)) == pytest.approx(expected, abs=20)


def energy(molecule: Molecule) -> float:
    rd = convert.to_rdkit(molecule)
    AllChem.MMFFOptimizeMolecule(rd, mmffVariant="MMFF94s", maxIters=5000)
    return float(AllChem.MMFFGetMoleculeForceField(rd, AllChem.MMFFGetMoleculeProperties(rd, mmffVariant="MMFF94s")).CalcEnergy())


def test_flexible_molecules_open_near_their_lowest_form() -> None:
    """One random form was 4 kcal/mol above the lowest of many on average."""
    above = {}
    for smiles in ("N[C@@H](CO)C(=O)O", "OCC(O)CO", "CC(C)Cc1ccc(cc1)C(C)C(=O)O", "NCCc1ccc(O)c(O)c1", "CCOC(=O)CCN", "OC1CCCC(N)C1"):
        rd = Chem.AddHs(Chem.MolFromSmiles(smiles))
        AllChem.EmbedMultipleConfs(rd, 50, randomSeed=11)
        best = min(e for _, e in AllChem.MMFFOptimizeMoleculeConfs(rd, mmffVariant="MMFF94s", maxIters=2000))
        above[smiles] = round(energy(read(smiles)) - best, 2)
    assert np.mean(list(above.values())) < 1 and max(above.values()) < 3, above


def test_the_same_coordinates_every_time() -> None:
    for smiles in ("CC(C)Cc1ccc(cc1)C(C)C(=O)O", GLUCOSE, "[Cl][Pd-2]([Cl])([P+](C)(C)C)[P+](C)(C)C"):
        first, second = read(smiles), read(smiles)
        assert (places(first) == places(second)).all()


def test_how_many_forms_are_built() -> None:
    """By the size of the molecule alone; and one each for the molecules of a large file."""
    assert [conformers.count(n) for n in (1, 9, 35, 50, 111, 112, 500)] == [20, 20, 20, 10, 2, 1, 1]
    assert conformers.count(9, most=1) == 1


def test_a_large_file_gets_one_form_each(monkeypatch: pytest.MonkeyPatch) -> None:
    asked = []
    lowest = conformers.lowest
    monkeypatch.setattr(conformers, "lowest", lambda mol, build, settle, forms: asked.append(forms) or lowest(mol, build, settle, forms))
    rows = [f"{'C' * (1 + k % 3)} name{k}" for k in range(convert.MANY_RECORDS + 1)]
    assert len(convert.parse("smiles", "\n".join(rows))) == len(rows)
    assert set(asked) == {1}
    asked.clear()
    assert len(convert.parse("smiles", "\n".join(rows[1:]))) == convert.MANY_RECORDS
    assert set(asked) == {20}


# ---------------------------------------------------------------------------
# The rules themselves
# ---------------------------------------------------------------------------


def test_a_chair_a_little_higher_is_taken_if_asked_for() -> None:
    """The hydroxyl groups of a sugar drawn flat stay where they fell, and can weigh more than the form of its ring."""
    ring = tuple(range(6))

    def run(chair_costs: float, favour: float) -> bool:
        rd = convert.to_rdkit(boat())

        def settle(turns: object) -> float:
            held = list(turns)  # type: ignore[call-overload]
            forcefield.descend(rd, "MMFF94s", held)
            return chair_costs if conformers.is_chair(rd, ring) else 0.0

        conformers.to_chairs(rd, [ring], settle, 0.0, favour)
        return bool(conformers.is_chair(rd, ring))

    assert [run(-1, 0), run(3, 0), run(3, 5), run(7, 5)] == [True, False, True, False]


def test_a_form_that_cannot_be_built_does_not_end_the_search() -> None:
    """The conformer of an RDKit molecule is gone after a failed attempt; the best so far was gone with it."""
    rd = Chem.AddHs(Chem.MolFromSmiles("CCO"))
    made: list[int] = []
    energies = {0: 5.0, 2: 3.0, 5: 4.0}

    def build(n: int) -> bool:
        made.append(n)
        if n not in energies:
            rd.RemoveAllConformers()
            return False
        return bool(AllChem.EmbedMolecule(rd, randomSeed=n + 1) == 0) and mark(n)

    def mark(n: int) -> bool:
        rd.GetConformer().SetAtomPosition(0, [float(n), 9.0, 9.0])
        return True

    assert conformers.lowest(rd, build, lambda turns: energies.get(made[-1], 9.0), 20)
    assert rd.GetNumConformers() == 1 and rd.GetConformer().GetAtomPosition(0).x == 2.0
    assert made == [0, 1, 2, 3, 4]  # the third that fails ends it
    assert not conformers.lowest(rd, lambda n: False, lambda turns: 0.0, 20)


def test_a_rigid_molecule_is_not_built_twenty_times() -> None:
    rd = Chem.AddHs(Chem.MolFromSmiles("c1ccccc1"))
    made = []
    assert conformers.lowest(rd, lambda n: made.append(n) or AllChem.EmbedMolecule(rd, randomSeed=n + 1) == 0, forcefield.shaper(rd, []), 20)
    assert len(made) == conformers.ENOUGH


# ---------------------------------------------------------------------------
# Sketches of fused rings
# ---------------------------------------------------------------------------

FUSED = {
    "cyclohexene oxide": "C1CCC2OC2C1", "norbornane": "C1CC2CCC1C2", "penicillin core": "CC1(C)SC2CC(=O)N2C1C(=O)O", "alpha-pinene": "CC1=CCC2CC1C2(C)C", "tropane": "CN1C2CCC1CCC2",
    "camphor": "CC1(C)C2CCC1(C)C(=O)C2", "quinuclidine": "C1CN2CCC1CC2", "morphinan": "C1CCC23CCNC(C2C1)CC1=C3C=CC=C1", "bicyclobutane": "C1C2C1C2",
}


@pytest.mark.parametrize("name", FUSED)
def test_a_sketch_of_fused_rings_gives_a_possible_molecule(name: str) -> None:
    """Epoxides joined trans, 38 kcal/mol too high, and cages with atoms in each other: the drawing does not say which side."""
    p = places(molecule := relaxed(FUSED[name]))
    assert not [i.code for i in validate.geometry_issues(molecule)]
    for b in molecule.bonds:
        ends = {molecule.atoms[b.a].el, molecule.atoms[b.b].el}
        assert np.linalg.norm(p[b.a] - p[b.b]) < (1.15 if "H" in ends else 1.92 if "S" in ends else 1.62), ends
    built = read(FUSED[name])
    if name != "morphinan":  # the only one with more than one possible isomer
        assert energy(molecule) == pytest.approx(energy(built), abs=2.5)


def test_a_three_membered_ring_is_joined_cis() -> None:
    molecule = relaxed("C1CCC2OC2C1")
    p = places(molecule)
    a, b = (i for i, atom in enumerate(molecule.atoms) if atom.el == "C" and "O" in {molecule.atoms[n].el for n in neighbours(molecule, i)})
    ha, hb = (next(n for n in neighbours(molecule, i) if molecule.atoms[n].el == "H") for i in (a, b))
    assert abs(turn(p, ha, a, b, hb)) < 15


def test_a_sketch_of_cubane_is_a_cube() -> None:
    molecule = relaxed("C12C3C4C1C5C2C3C45")
    p = places(molecule)
    carbons = [i for i, a in enumerate(molecule.atoms) if a.el == "C"]
    assert len(carbons) == 8
    for i in carbons:
        around = [n for n in neighbours(molecule, i) if n in carbons]
        assert [angle(p[a] - p[i], p[b] - p[i]) for a, b in itertools.combinations(around, 2)] == pytest.approx([90] * 3, abs=3)
        assert [float(np.linalg.norm(p[a] - p[i])) for a in around] == pytest.approx([1.57] * 3, abs=0.04)


def test_a_fused_sketch_stays_where_it_was_drawn() -> None:
    drawn = sketch("C1CCC2OC2C1")
    moved = drawn.model_copy(update={"atoms": [a.model_copy(update={"x": a.x + 20, "y": a.y - 7}) for a in drawn.atoms]})
    after = geometry.quick_relax(moved, job())
    assert np.linalg.norm(places(after).mean(axis=0) - places(moved).mean(axis=0)) < 0.5
    p, q = places(moved)[:, :2], places(after)[:, :2]
    p, q = p - p.mean(axis=0), q - q.mean(axis=0)
    assert float((p * q).sum()) / math.sqrt(float((p * p).sum() * (q * q).sum())) > 0.8  # and turned as it was


# ---------------------------------------------------------------------------
# Molecules that few tries, or none, could build
# ---------------------------------------------------------------------------

HELICENE = "c1ccc2c(c1)ccc1ccc3ccc4ccc5ccccc5c4c3c12"
C60 = "c12c3c4c5c1c1c6c7c2c2c8c3c3c9c4c4c%10c5c5c1c1c6c6c%11c7c2c2c7c8c3c3c8c9c4c4c9c%10c5c5c1c1c6c6c%11c2c2c7c3c3c8c4c4c9c5c1c1c6c2c3c41"


@pytest.mark.parametrize("smiles", [HELICENE, C60, "C1Cc2ccc(CCc3ccc1cc3)cc2", "CC(C)(C#N)/N=N\\C(C)(C)C#N"], ids=["hexahelicene", "C60", "paracyclophane", "cis-AIBN"])
def test_strained_molecules_open_in_seconds(smiles: str) -> None:
    started = time.perf_counter()
    molecule = read(smiles)
    assert time.perf_counter() - started < 30  # it was a minute and more, on the computer that takes 3 s now
    assert not [i.code for i in validate.geometry_issues(molecule)]


@pytest.mark.parametrize(("smiles", "element", "expected"), [
    ("O=C=[W](=C=O)(=C=O)(=C=O)(=C=O)=C=O", "W", OCTAHEDRON), ("O=C=[Cr](=C=O)(=C=O)(=C=O)(=C=O)=C=O", "Cr", OCTAHEDRON), ("O=C=[Ni](=C=O)(=C=O)=C=O", "Ni", TETRAHEDRON),
])
def test_carbonyls_open_whatever_the_seed(smiles: str, element: str, expected: list[float]) -> None:
    """RDKit rejects a metal's double bonds in line with each other: W(CO)₆ opened by luck, once in a hundred tries."""
    for seed in (1, 2, 3, convert.EMBED_SEED):
        rd = convert.embed_3d(Chem.MolFromSmiles(smiles), seed=seed)
        molecule = convert.from_rdkit(rd)
        assert max(abs(a - b) for a, b in zip(angles(molecule, element), expected, strict=True)) < 4
        p = places(molecule)
        for c in (i for i, a in enumerate(molecule.atoms) if a.el == "C"):
            a, b = neighbours(molecule, c)
            assert angle(p[a] - p[c], p[b] - p[c]) > 170


def test_two_metals_with_carbonyls() -> None:
    molecule = read("O=C=[Mn](=C=O)(=C=O)(=C=O)(=C=O)[Mn](=C=O)(=C=O)(=C=O)(=C=O)=C=O")
    assert not [i.code for i in validate.geometry_issues(molecule)]
    assert not shapes.misshapen(convert.to_rdkit(molecule))
    uranyl = read("O=[U]=O")
    assert angles(uranyl, "U") == pytest.approx([180], abs=3)
