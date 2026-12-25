"""Audit loop 57: molecules that only UFF covers, or no force field at all (``chem/uff.py``).

UFF has the bonds of boron, phosphorus and the heavier elements 0.07 Å off on average (B–F 1.44 for 1.31), so that is how
such molecules opened and what Minimise made of them; it turned the O–H of a boronic acid at right angles to the plane it
lies in, puckered borazine, and knows neither a carboxylic acid's right form nor a hydrogen bond.
"""

from __future__ import annotations

import itertools
import json
from pathlib import Path

import numpy as np
import pytest
from rdkit import Chem
from test_conformers import energy, turn
from test_shapes import angles, job, neighbours, places, read

from mfcompute.chem import conformers, convert, geometry, reference, shapes, uff, validate
from mfcompute.chem.symmetry import point_group
from mfcompute.models import MdParams, MinimizeParams, Molecule
from mfcompute.sim import forcefield, md, minimize

#: The molecule, the elements and the order of one of its bonds, and that bond's length in Å.
MEASURED: list[tuple[str, str, str, str, float]] = [
    tuple(row) for row in json.loads((Path(__file__).parents[2] / "fixtures" / "measured-bonds.json").read_text(encoding="utf-8"))["bonds"]]


def lengths(molecule: Molecule, a: str, b: str) -> list[float]:
    p = places(molecule)
    return [float(np.linalg.norm(p[x.a] - p[x.b])) for x in molecule.bonds if {molecule.atoms[x.a].el, molecule.atoms[x.b].el} == {a, b}]


def by_uff(smiles: str) -> Molecule:
    result = minimize.run(MinimizeParams(molecule=read(smiles), method="UFF"), job())
    assert result["converged"] and result["forceField"] == "UFF"
    return result["geometry"] if isinstance(result["geometry"], Molecule) else Molecule.model_validate(result["geometry"])


@pytest.mark.parametrize(("smiles", "a", "b", "order", "length"), MEASURED)
def test_bonds_open_at_the_measured_length(smiles: str, a: str, b: str, order: str, length: float) -> None:
    molecule = read(smiles)
    p = places(molecule)
    found = [float(np.linalg.norm(p[x.a] - p[x.b])) for x in molecule.bonds if {molecule.atoms[x.a].el, molecule.atoms[x.b].el} == {a, b} and x.order == order]
    assert found
    assert np.mean(found) == pytest.approx(length, abs=0.045)


@pytest.mark.parametrize(("smiles", "a", "b", "length"), [
    ("I[I-]I", "I", "I", 2.92), ("Cl[I-](Cl)(Cl)Cl", "I", "Cl", 2.51), ("Br[I-]Br", "I", "Br", 2.71), ("c1ccccc1[I-]c1ccccc1", "I", "C", 2.39)])
def test_ligands_opposite_each_other_stay_apart(smiles: str, a: str, b: str, length: float) -> None:
    """Minimise drew them in to UFF's own length: triiodide's from 2.92 to 2.76 Å."""
    found = lengths(by_uff(smiles), a, b)
    assert len(found) > 1 and found == pytest.approx([length] * len(found), abs=0.03)


def test_they_are_near_it_on_average() -> None:
    off = []
    for smiles, a, b, order, length in MEASURED:
        rd = Chem.AddHs(Chem.MolFromSmiles(smiles))
        off += [abs(reference.bond_type(x)[2].typical - length) for x in rd.GetBonds()
                if {x.GetBeginAtom().GetSymbol(), x.GetEndAtom().GetSymbol()} == {a, b} and (x.GetBondTypeAsDouble() == 2) == (order == "double")][:1]
    assert len(off) == len(MEASURED)
    assert np.mean(off) < 0.012  # UFF's own: 0.07


# ---------------------------------------------------------------------------
# UFF with its lengths put right
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("smiles", "a", "b", "length"), [
    ("FB(F)F", "B", "F", 1.32), ("FP(F)F", "P", "F", 1.57), ("[AsH3]", "As", "H", 1.51), ("F[Ge](F)(F)F", "Ge", "F", 1.69), ("OO", "O", "O", 1.47),
    ("CS(C)(=O)=O", "S", "O", 1.44), ("[NH3+][BH3-]", "B", "N", 1.60),
])
def test_minimise_with_uff_gives_the_right_length(smiles: str, a: str, b: str, length: float) -> None:
    """B–F ended at 1.44 Å, P–F at 1.72, O–O at 1.32."""
    assert lengths(by_uff(smiles), a, b) == pytest.approx([length] * len(lengths(read(smiles), a, b)), abs=0.025)


def test_ordinary_bonds_are_left_to_uff() -> None:
    """The C–N of an amide is shorter than an amine's: UFF knows that and the table does not."""
    rd = convert.to_rdkit(read("CC(=O)NC"))
    plain = Chem.Mol(rd)
    forcefield.descend(rd, "UFF", steps=2000)
    ff = uff.rdForceFieldHelpers.UFFGetMoleculeForceField(plain)
    ff.Initialize()
    ff.Minimize(maxIts=2000)
    for bond in rd.GetBonds():
        i, j = bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()
        if {rd.GetAtomWithIdx(k).GetAtomicNum() for k in (i, j)} == {6, 7}:
            now, was = (float(np.linalg.norm(np.subtract(*m.GetConformer().GetPositions()[[i, j]]))) for m in (rd, plain))
            assert now == pytest.approx(was, abs=0.003)


@pytest.mark.parametrize("smiles", ["FB(F)F", "FP(F)F", "[AsH3]", "Cl[Sn]Cl", "O=[Te]=O", "Cl[Bi](Cl)Cl"])
def test_the_correction_adds_no_energy(smiles: str) -> None:
    """At rest a molecule with nothing but such bonds and angles has hardly any strain."""
    rd = convert.to_rdkit(read(smiles))
    assert abs(forcefield.descend(rd, "UFF", steps=2000)) < 1.1


#: Atoms under a lone pair, and the mean angle between their neighbours, measured in the gas (degrees).
BESIDE_A_LONE_PAIR = [
    ("C[Se]C", "Se", 96.3), ("C[Te]C", "Te", 94.0), ("C[SeH]", "Se", 95.5), ("C[Se][Se]C", "Se", 98.9), ("Cl[Se]Cl", "Se", 99.6), ("Cl[Te]Cl", "Te", 97.0), ("C[As](C)C", "As", 96.0),
    ("C[Sb](C)C", "Sb", 94.1), ("C[Bi](C)C", "Bi", 97.1), ("F[As](F)F", "As", 95.8), ("Cl[As](Cl)Cl", "As", 98.7), ("I[As](I)I", "As", 100.2), ("Cl[Sb](Cl)Cl", "Sb", 97.2),
    ("Cl[Bi](Cl)Cl", "Bi", 97.3), ("[AsH3]", "As", 91.8), ("[SeH2]", "Se", 90.6), ("Cl[Sn]Cl", "Sn", 99.0), ("Br[Sn]Br", "Sn", 100.0), ("F[Ge]F", "Ge", 97.2), ("Cl[Ge]Cl", "Ge", 100.3),
]


def test_angles_beside_a_lone_pair() -> None:
    """UFF has 90.6° at selenium whatever is bonded to it, 90° at bismuth, 92° at arsenic, and 109.5° at divalent tin and
    germanium: 5.8° off on average."""
    off = {smiles: float(np.mean(angles(by_uff(smiles), element))) - measured for smiles, element, measured in BESIDE_A_LONE_PAIR}
    assert {smiles: round(d, 1) for smiles, d in off.items() if abs(d) > 3.0} == {}
    assert np.mean(np.abs(list(off.values()))) < 1.5


def test_a_ring_sets_its_own_angle() -> None:
    """Selenium in a ring of five has 89° (tetrahydroselenophene, by microwave spectroscopy)."""
    assert angles(by_uff("C1CC[Se]C1"), "Se") == pytest.approx([89.1], abs=1.5)


@pytest.mark.parametrize("smiles", ["OB(O)c1ccccc1", "C[As](C)CC", "C[Se]C(=O)O", "O=[Te]=O", "F[Se](F)=O"])
def test_the_forces_belong_to_the_energy(smiles: str) -> None:
    rd = convert.to_rdkit(read(smiles))
    forcefield.nudge(rd, 0.05)
    ff = forcefield.build_force_field(rd, "UFF")
    at = rd.GetConformer().GetPositions().ravel()
    gradient = np.array(ff.CalcGrad(at.tolist()))
    for k in range(0, len(at), 5):
        up, down = at.copy(), at.copy()
        up[k] += 1e-4
        down[k] -= 1e-4
        assert (ff.CalcEnergy(up.tolist()) - ff.CalcEnergy(down.tolist())) / 2e-4 == pytest.approx(gradient[k], abs=0.02 + abs(gradient[k]) * 1e-3)


def test_the_mean_length_in_dynamics() -> None:
    result = md.run(MdParams(molecule=read("FB(F)F"), steps=5000, reportEvery=10, frictionPerPs=5.0, seed=4), job())
    frames = np.array(result["data"]["trajectory"])
    assert np.linalg.norm(frames[:, [0, 2, 3]] - frames[:, [1]], axis=2).mean() == pytest.approx(1.325, abs=0.01)


# ---------------------------------------------------------------------------
# Boron and its neighbours' lone pairs
# ---------------------------------------------------------------------------

FLAT = {
    "boric acid": "OB(O)O", "trimethyl borate": "COB(OC)OC", "phenylboronic acid": "OB(O)c1ccccc1", "vinylboronic acid": "C=CB(O)O", "aminoborane": "NB", "triaminoborane": "NB(N)N",
    "borazine": "B1NBNBN1", "boroxine": "CB1OB(C)OB(C)O1", "methylthioborane": "CSB(C)C", "dimethylaminodichloroborane": "CN(C)B(Cl)Cl", "aluminium alkoxide": "CO[Al](C)C",
}


def out_of_plane(molecule: Molecule) -> float:
    """The largest turn, from flat, of what sits on an oxygen, nitrogen or sulfur beside a boron."""
    p, worst = places(molecule), 0.0
    for i, atom in enumerate(molecule.atoms):
        if atom.el in ("B", "Al") and len(neighbours(molecule, i)) == 3:
            for x in neighbours(molecule, i):
                if molecule.atoms[x].el in ("O", "N", "S"):
                    for end, near in itertools.product([n for n in neighbours(molecule, x) if n != i], [n for n in neighbours(molecule, i) if n != x]):
                        t = abs(turn(p, end, x, i, near))
                        worst = max(worst, min(t, 180 - t))
    return worst


@pytest.mark.parametrize("name", FLAT)
def test_lone_pairs_beside_boron_lie_flat(name: str) -> None:
    """They fill its empty orbital. UFF had them at right angles, at the top of the barrier."""
    molecule = read(FLAT[name])
    assert out_of_plane(molecule) < 12
    assert not [i.code for i in validate.geometry_issues(molecule)]
    assert out_of_plane(by_uff(FLAT[name])) < 12


def test_a_flat_sketch_of_a_boronic_acid() -> None:
    sketch = convert.parse("smiles", "OB(O)c1ccccc1", embed3d=False)[0]
    assert out_of_plane(geometry.quick_relax(sketch, job(), add_hydrogens=True)) < 12


def test_the_molecule_is_as_it_was_afterwards() -> None:
    """To UFF the oxygens of boric acid are flat ones, for as long as it looks at them."""
    rd = convert.to_rdkit(read("OB(O)O"))
    before = [a.GetHybridization() for a in rd.GetAtoms()]
    assert conformers.flat_lone_pairs(rd) == [0, 2, 3] and uff.has_types(rd)
    assert [a.GetHybridization() for a in rd.GetAtoms()] == before and conformers.flat_lone_pairs(rd) == [0, 2, 3]


def test_a_boron_with_four_neighbours_is_another_matter() -> None:
    """It has no empty orbital: its bonds are longer, and an oxygen on it is like that of an ether."""
    for smiles, a, b, length in (("F[B-](F)(F)F", "B", "F", 1.39), ("O[B-](O)(O)O", "B", "O", 1.47), ("[BH3-][NH3+]", "B", "N", 1.60), ("C[B-](C)(C)C", "B", "C", 1.62)):
        assert lengths(read(smiles), a, b) == pytest.approx([length] * len(lengths(read(smiles), a, b)), abs=0.03), smiles
    tables = [geometry.geometry_tables(convert.to_rdkit(read(s)))["bondTable"][0] for s in ("FB(F)F", "F[B-](F)(F)F")]
    assert [row["reference"]["typical"] if "reference" in row else row["typical"] for row in tables] == [1.32, 1.39]


def test_boric_acid_is_a_propeller() -> None:
    """C3h, each O–H pointing at the next oxygen: with two of them face to face it is 5 kcal/mol higher."""
    molecule = read("OB(O)O")
    assert point_group([a.el for a in molecule.atoms], places(molecule), 0.1) == "C3h"


@pytest.mark.parametrize("smiles", ["OB(O)c1ccccc1", "CB(O)O", "C=CB(O)O"])
def test_a_boronic_acid_has_one_hydrogen_in_and_one_out(smiles: str) -> None:
    molecule = read(smiles)
    p = places(molecule)
    boron = next(i for i, a in enumerate(molecule.atoms) if a.el == "B")
    oxygens = [n for n in neighbours(molecule, boron) if molecule.atoms[n].el == "O"]
    turns = [abs(turn(p, next(h for h in neighbours(molecule, o) if h != boron), o, boron, next(x for x in oxygens if x != o))) for o in oxygens]
    assert sorted(turns) == pytest.approx([0, 180], abs=12)


# ---------------------------------------------------------------------------
# Forms that charges decide
# ---------------------------------------------------------------------------


def acid_turns(molecule: Molecule) -> list[float]:
    """O=C–O–H of each carboxylic acid: 0 where the hydrogen is on the side of the C=O."""
    p, rd = places(molecule), convert.to_rdkit(molecule)
    return [abs(turn(p, *match)) for match in rd.GetSubstructMatches(Chem.MolFromSmarts("O=C[OX2][#1]"))]


@pytest.mark.parametrize("smiles", ["OB(O)c1ccc(cc1)C(=O)O", "C[Se]CC(=O)O", "C[Ge](C)(C)CCC(=O)O", "C[As](C)CCC(=O)O", "C[Te]c1ccccc1C(=O)O", "C[Sn](C)(C)CCC(=O)O"])
def test_a_carboxylic_acid_beside_an_element_mmff94_does_not_know(smiles: str) -> None:
    """Its hydrogen is on the side of the C=O; turned away it is 6 kcal/mol higher, which UFF does not see."""
    for seed in (convert.EMBED_SEED, 5, 6):
        opened = convert.from_rdkit(convert.embed_3d(Chem.MolFromSmiles(smiles), seed=seed))
        assert acid_turns(opened) == pytest.approx([0.0], abs=20), seed


def test_a_hydrogen_bond_to_boronic_acid() -> None:
    """2-Methoxyphenylboronic acid holds one of its hydrogens to the methoxy oxygen."""
    molecule = read("COc1ccccc1B(O)O")
    p, methoxy = places(molecule), 1
    assert min(float(np.linalg.norm(p[i] - p[methoxy])) for i, a in enumerate(molecule.atoms) if a.el == "H" and molecule.atoms[neighbours(molecule, i)[0]].el == "O") < 2.6


@pytest.mark.parametrize(("heavy", "light"), [
    ("C[Se][Se]C", "CSSC"), ("C[Se]CCO", "CSCCO"), ("N[C@@H](C[SeH])C(=O)O", "N[C@@H](CS)C(=O)O"), ("OCC[Sn](C)(C)C", "OCC[Si](C)(C)C"), ("NCC[Se]CCN", "NCCSCCN"), ("OCC[Ge](C)(C)C", "OCC[Si](C)(C)C"), ("C[As](C)CC(=O)O", "CP(C)CC(=O)O"),
])
def test_a_heavier_relative_opens_in_as_low_a_form(heavy: str, light: str) -> None:
    """Selenium compounds opened up to 6 kcal/mol above their lowest form, those of sulfur did not."""
    lighter = Chem.Mol(convert.to_rdkit(read(heavy)))
    for atom in lighter.GetAtoms():
        atom.SetAtomicNum({"Se": 16, "Ge": 14, "Sn": 14, "As": 15}.get(atom.GetSymbol(), atom.GetAtomicNum()))
    assert energy(convert.from_rdkit(lighter)) == pytest.approx(energy(read(light)), abs=0.6)


@pytest.mark.parametrize("smiles", ["O=[Te]=O", "C[Te](C)=O", "O=[Se]=O", "C[Te][Te]C", "C[Sb](C)C", "C[Sn](C)(C)C", "Cc1ccc([Bi](C)C)cc1"])
def test_its_bonds_are_its_own(smiles: str) -> None:
    """Those of the lighter relative drew them their way: Te=O opened at 1.79 Å, on its way from 1.83 to the 1.44 of S=O."""
    molecule = read(smiles)
    rd, p = convert.to_rdkit(molecule), places(molecule)
    heavy = [(x, end) for x in rd.GetBonds() for end in (x.GetBeginAtom(), x.GetEndAtom()) if end.GetAtomicNum() in uff.LIGHTER]
    assert heavy
    for bond, atom in heavy:
        other = bond.GetOtherAtomIdx(atom.GetIdx())
        assert np.linalg.norm(p[atom.GetIdx()] - p[other]) == pytest.approx(shapes.bond_length(atom, other), abs=0.003)


def test_its_angles_are_its_own() -> None:
    """96° at selenium and 94° at tellurium, where a sulfide has 99°."""
    assert angles(read("C[Se]C"), "Se")[0] == pytest.approx(96, abs=3)
    assert angles(read("C[Te]C"), "Te")[0] == pytest.approx(94, abs=3)


@pytest.mark.parametrize(("smiles", "a", "b", "length"), [("c1ccc[se]1", "C", "Se", 1.855), ("NC(N)=[Se]", "C", "Se", 1.77), ("O=C1N(c2ccccc2)[Se]c2ccccc12", "N", "Se", 1.85)])
def test_molecules_no_force_field_covers(smiles: str, a: str, b: str, length: float) -> None:
    molecule = read(smiles)
    assert not any(forcefield.covers(convert.to_rdkit(molecule), method) for method in ("MMFF94s", "UFF"))
    assert np.mean(lengths(molecule, a, b)) == pytest.approx(length, abs=0.04)
    assert not [i.code for i in validate.geometry_issues(molecule)]


def test_charges() -> None:
    """Like ones repel; Gasteiger's method has none for zinc."""
    rd = convert.to_rdkit(read("C[Zn]C"))
    assert uff.coulomb(rd)(rd.GetConformer().GetPositions()) == 0.0
    acid = convert.to_rdkit(read("CC(=O)O"))
    energy, at = uff.coulomb(acid), acid.GetConformer().GetPositions()
    hydrogen = next(a.GetIdx() for a in acid.GetAtoms() if a.GetAtomicNum() == 1 and a.GetNeighbors()[0].GetAtomicNum() == 8)
    away = Chem.Mol(acid)
    uff_turn = away.GetConformer()
    Chem.rdMolTransforms.SetDihedralDeg(uff_turn, 2, 1, 3, hydrogen, 180.0)
    assert energy(uff_turn.GetPositions()) - energy(at) > 2.0


def test_the_lighter_relative() -> None:
    assert Chem.MolToSmiles(uff.lighter_relative(Chem.MolFromSmiles("C[Se]C[Ge](C)(C)[As](C)C"))) == "CSC[Si](C)(C)P(C)C"
    assert shapes.bond_length(Chem.MolFromSmiles("C[Se]C").GetAtomWithIdx(1), 0) == 1.94
