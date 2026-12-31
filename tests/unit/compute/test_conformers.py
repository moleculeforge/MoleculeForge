"""Audit loop 57: which 3D form a molecule gets (``chem/conformers.py``).

Half of the saturated six-membered rings opened as twist-boats, 6 kcal/mol above the chair, and kept that form in every
calculation; a flexible molecule got a form by chance; the flat sketch of a fused ring system was joined by chance, or ended
in a tangle; and helicenes, cyclophanes and C₆₀ took a minute or more to open.
"""

from __future__ import annotations

import itertools
import json
import math
import time
from typing import Any

import numpy as np
import pytest
from rdkit import Chem
from rdkit.Chem import AllChem, rdMolTransforms
from test_shapes import OCTAHEDRON, ROOT, TETRAHEDRON, angle, angles, job, neighbours, places, read

from mfcompute.chem import conformers, convert, geometry, shapes, validate
from mfcompute.models import MinimizeParams, Molecule
from mfcompute.sim import forcefield, minimize, mmff

#: Molecules and the form they must have, read by the web edition's tests too (tests/unit/lite/rings.test.ts).
FORMS: dict[str, dict[str, list[list[Any]]]] = json.loads((ROOT / "tests" / "fixtures" / "forms.json").read_text(encoding="utf-8"))


def table(name: str) -> list[list[Any]]:
    return FORMS[name]["rows"]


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


CHAIRS: dict[str, str] = {name: smiles for name, smiles in table("chairs")}
GLUCOSE = CHAIRS["beta-D-glucose"]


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


@pytest.mark.parametrize(("name", "smiles", "expected"), table("sites"))
def test_where_the_groups_on_a_ring_sit(name: str, smiles: str, expected: dict[str, str]) -> None:
    molecule = read(smiles)
    ring = rings(molecule)[0]
    assert {a: sits(molecule, int(a), ring) for a in expected} == expected


@pytest.mark.parametrize(("smiles", "four", "expected"), table("turns"))
def test_the_best_known_forms_of_chains(smiles: str, four: list[int], expected: float) -> None:
    """Butane is anti, esters and amides have their alkyl group on the side of the C=O."""
    assert abs(turn(places(read(smiles)), *four)) == pytest.approx(expected, abs=20)


def energy(molecule: Molecule) -> float:
    rd = convert.to_rdkit(molecule)
    mmff.Field(rd, "MMFF94s").Minimize(maxIts=5000)
    return float(mmff.Field(rd, "MMFF94s").CalcEnergy())


@pytest.mark.parametrize(("name", "smiles", "lowest"), table("lowest"))
def test_it_opens_in_its_lowest_form(name: str, smiles: str, lowest: float) -> None:
    assert energy(read(smiles)) < lowest + 0.4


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


def test_a_form_that_the_forces_made_another_isomer_of_does_not_count() -> None:
    """The first form was kept whatever became of it, so a text whose centres contradict each other gave another molecule."""
    mol, built = Chem.AddHs(Chem.MolFromSmiles("C1CC1")), []

    def build(n: int) -> bool:
        AllChem.EmbedMolecule(mol, randomSeed=n + 1)
        built.append(mol.GetConformer().GetPositions())
        return True

    energies = iter([math.inf, 3.0])
    assert conformers.lowest(mol, build, lambda _: next(energies), 1)
    assert len(built) == 2 and np.array_equal(mol.GetConformer().GetPositions(), built[1])
    assert not conformers.lowest(mol, build, lambda _: math.inf, 1)
    assert len(built) == 2 + conformers.ENOUGH


def test_a_rigid_molecule_is_not_built_twenty_times() -> None:
    rd = Chem.AddHs(Chem.MolFromSmiles("c1ccccc1"))
    made = []
    assert conformers.lowest(rd, lambda n: made.append(n) or AllChem.EmbedMolecule(rd, randomSeed=n + 1) == 0, forcefield.shaper(rd, []), 20)
    assert len(made) == conformers.ENOUGH


def test_the_bonds_of_the_best_form_are_turned() -> None:
    """Every form that is built of this butane is gauche, and its energy is that of the torsion alone."""
    rd, four = Chem.AddHs(Chem.MolFromSmiles("CCCC")), (0, 1, 2, 3)

    def build(n: int) -> bool:
        rd.RemoveAllConformers()
        AllChem.EmbedMolecule(rd, randomSeed=1)
        rdMolTransforms.SetDihedralDeg(rd.GetConformer(), *four, 60.0 if n % 2 else -60.0)
        return True

    def settle(turns: object) -> float:
        return 5 * (1 + math.cos(math.radians(rdMolTransforms.GetDihedralDeg(rd.GetConformer(), *four))))

    assert conformers.lowest(rd, build, settle, 20)
    assert abs(rdMolTransforms.GetDihedralDeg(rd.GetConformer(), *four)) == pytest.approx(180, abs=0.1)


@pytest.mark.parametrize(("smiles", "expected"), [
    ("CN=S=NC", ["NS 180", "NS 180"]), ("CC=S=O", ["CS 180"]), ("CN=S(C)(C)=O", ["NS 120,240"]), ("CC=P(C)(C)CC", ["CP 120,240", "CP 120,240"]),
    # Two isomers each, or nothing to turn.
    ("C/C=C/C", []), ("C/C=N/C", []), ("C/N=N/C", []), ("C/P=N/C", []), ("C/P=P/C", []), ("CC(C)=S", []), ("CS(C)(=O)=O", []), ("O=S=O", []),
])
def test_double_bonds_that_no_text_has_a_label_for_are_turned(smiles: str, expected: list[str]) -> None:
    mol = Chem.AddHs(Chem.MolFromSmiles(smiles))
    found = [("".join(sorted(mol.GetAtomWithIdx(i).GetSymbol() for i in four[1:3])), ",".join(f"{by:.0f}" for by in turns)) for four, turns in conformers.rotors(mol)]
    assert sorted(f"{ends} {turns}" for ends, turns in found) == expected


def between_lone_pairs(molecule: Molecule, one: int, other: int) -> float:
    """The angle between the lone pairs of two bonded atoms as seen along their bond (degrees). Each points away from its atom's bonds."""
    p = places(molecule)
    axis = (p[other] - p[one]) / np.linalg.norm(p[other] - p[one])
    across = []
    for i in (one, other):
        away = -sum((p[n] - p[i]) / np.linalg.norm(p[n] - p[i]) for n in neighbours(molecule, i))
        across.append(away - away.dot(axis) * axis)
    return angle(across[0], across[1])


@pytest.mark.parametrize("smiles", ["NN", "CNN", "CNNC", "CN(C)N", "CCNNCC", "C1CCNNC1"])
def test_the_lone_pairs_of_a_hydrazine_are_crossed(smiles: str) -> None:
    """MMFF94 likes them opposite each other best, which is the top of the barrier (hydrazine: 91° by electron diffraction)."""
    molecule = read(smiles)
    one, other = (i for i, a in enumerate(molecule.atoms) if a.el == "N")
    assert 60 < between_lone_pairs(molecule, one, other) < 110


# ---------------------------------------------------------------------------
# Sketches of fused rings
# ---------------------------------------------------------------------------

FUSED: dict[str, str] = {name: smiles for name, smiles in table("fused")}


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


@pytest.mark.parametrize("smiles", [smiles for _, smiles in table("strained")], ids=[name for name, _ in table("strained")])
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
