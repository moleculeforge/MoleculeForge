"""Audit loop 57: MMFF94 as the app uses it (``sim/mmff.py``).

RDKit wrote MMFF94's own idea of the bonds into the molecule, so that caffeine came back from every relaxation with single and
double bonds in its rings. It took the seven-membered rings of tropone and colchicine and the outer ring of a porphyrin for
aromatic, and rings that go through a sulfone too, and gave their bonds lengths up to 0.15 Å off. And a single bond that
MMFF94's table lacks got the sum of two radii: 1.54 Å for the 1.38 Å in the middle of a diyne.

Audit loop 59: nothing held the ends of an allene, a carbodiimide or a butatriene (``chem/torsions.py``). 1,3-Dichloroallene
came out flat, 2,3-pentadiene twisted by 21° instead of 90°. And MMFF94 turned conjugated groups out of the plane they share
where it has no parameters for the bond between them but a rule: azobenzene's rings by 60° (``sim/mmff_torsions.py``).

Audit loop 60: rings of three with silicon, phosphorus or sulfur atoms that have four neighbours were torn: the P–C bonds of a
phosphirane oxide 2.27 and 1.73 Å, the Si–Si bond of disiloxirane 2.82 Å.
"""

from __future__ import annotations

import itertools
import json
import math
from typing import Any

import numpy as np
import pytest
from rdkit import Chem
from rdkit.Chem import AllChem, rdForceFieldHelpers, rdMolTransforms
from test_conformers import sketch, turn
from test_shapes import ROOT, job, places, read

from mfcompute.chem import convert, geometry, torsions
from mfcompute.models import MdParams, MinimizeParams, Molecule
from mfcompute.sim import dock, forcefield, md, minimize, mmff, openmm_mmff
from mfcompute.sim.mmff_bonds import BONDS
from mfcompute.sim.mmff_torsions import ANGLES, TORSIONS

TABLES: dict[str, dict[str, list[list[Any]]]] = json.loads((ROOT / "tests" / "fixtures" / "mmff.json").read_text(encoding="utf-8"))
AZULENE, TROPYLIUM, PORPHIN = "c1ccc2cccc2cc1", "C1=CC=C[CH+]C=C1", "c1cc2cc3ccc([nH]3)cc3ccc(n3)cc3ccc(cc1n2)[nH]3"
PHTHALOCYANINE = "c1ccc2c(c1)c1nc2nc2[nH]c(nc3nc(nc4[nH]c(n1)c1ccccc41)-c1ccccc1-3)c1ccccc21"


def minimised(molecule: Molecule, method: str = "MMFF94") -> Molecule:
    result = minimize.run(MinimizeParams(molecule=molecule, method=method), job())
    assert result["converged"]
    return result["geometry"] if isinstance(result["geometry"], Molecule) else Molecule.model_validate(result["geometry"])


def length(molecule: Molecule, i: int, j: int) -> float:
    at = places(molecule)
    return float(np.linalg.norm(at[i] - at[j]))


def orders(molecule: Molecule) -> dict[tuple[int, int], str]:
    """The bonds between heavy atoms and their orders."""
    return {(min(b.a, b.b), max(b.a, b.b)): b.order for b in molecule.bonds if "H" not in (molecule.atoms[b.a].el, molecule.atoms[b.b].el)}


# ---------------------------------------------------------------------------
# The bonds of the molecule
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("name", "smiles"), TABLES["kept"]["rows"])
def test_bonds_stay_as_the_app_draws_them(name: str, smiles: str) -> None:
    """Opened, relaxed, minimised, moved about and repaired."""
    drawn = orders(sketch(smiles))
    assert "aromatic" in drawn.values()
    opened = read(smiles)
    assert orders(opened) == drawn
    assert orders(geometry.quick_relax(sketch(smiles), job(), add_hydrogens=True)) == drawn
    assert orders(minimised(opened)) == drawn
    report = geometry.repair(opened, refine="none", force_field="auto", ctx=job())
    assert orders(report["molecule"]) == drawn
    moved = md.run(MdParams(molecule=opened, steps=100, timestepFs=1.0, temperatureK=300, reportEvery=50, seed=1), job())
    assert moved["data"]["trajectory"]
    assert orders(opened) == drawn


def test_a_molecule_is_not_changed_by_typing_it() -> None:
    mol = convert.to_rdkit(read("Cn1cnc2c1c(=O)n(C)c(=O)n2C"))
    before = [(b.GetBondType(), b.GetIsAromatic()) for b in mol.GetBonds()]
    seen, properties = mmff.typed(mol)
    assert properties is not None and seen is not mol
    for use in (lambda: mmff.Field(mol).Minimize(), lambda: openmm_mmff.build_system(mol), lambda: forcefield.covers(mol, "MMFF94")):
        use()
        assert [(b.GetBondType(), b.GetIsAromatic()) for b in mol.GetBonds()] == before
    assert [(b.GetBondType(), b.GetIsAromatic()) for b in seen.GetBonds()] != before


# ---------------------------------------------------------------------------
# Rings
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("name", "smiles", "expected"), TABLES["rings"]["rows"])
def test_bonds_in_rings_mmff94_does_not_call_aromatic(name: str, smiles: str, expected: list[list[float]]) -> None:
    for molecule in (read(smiles), minimised(read(smiles))):
        for i, j, measured in expected:
            assert length(molecule, int(i), int(j)) == pytest.approx(measured, abs=0.045), (i, j)


@pytest.mark.parametrize(("name", "smiles", "ring", "across"), [
    ("azulene", AZULENE, 1.395, [(3, 7, 1.50)]),  # the bond between its two rings is a single one
    ("tropylium", TROPYLIUM, 1.392, []),
    ("cyclopentadienide", "[CH-]1C=CC=C1", 1.410, []),
    ("cyclooctatetraene dianion", "[CH-]1C=CC=C[CH-]C=C1", 1.407, []),
    ("cyclopropenylium", "[CH+]1C=C1", 1.374, []),
])
def test_rings_whose_bonds_are_all_alike(name: str, smiles: str, ring: float, across: list[tuple[int, int, float]]) -> None:
    """MMFF94 itself has single and double bonds alternate in them, 0.05 Å off on average."""
    molecule = read(smiles)
    others = {(i, j) for i, j, _ in across}
    for i, j in orders(molecule):
        if (i, j) not in others:
            assert length(molecule, i, j) == pytest.approx(ring, abs=0.03), (i, j)
    for i, j, measured in across:
        assert length(molecule, i, j) == pytest.approx(measured, abs=0.045)


@pytest.mark.parametrize(("smiles", "expected"), [
    ("c1ccc2ccccc3ccccn(cc1)c23", [(3, 4, 1.457), (5, 6, 1.426), (3, 16, 1.485)]),
    ("C1=Cc2ccccc2-[c+]2cccccc2C=C1", [(1, 2, 1.457), (7, 8, 1.488), (0, 16, 1.440)]),
    ("c1ccc2cc3cccc4cc5cccc(c1)c2c5c34", [(0, 1, 1.426), (2, 3, 1.452), (15, 16, 1.453)]),
])
def test_a_large_ring_beside_a_hidden_one_is_not_aromatic_either(smiles: str, expected: list[tuple[int, int, float]]) -> None:
    """With only the large rings hidden that RDKit had taken for aromatic, it took the next ones for that: 0.1 Å off. (Lengths by
    GFN2-xTB.)"""
    molecule = read(smiles)
    for i, j, right in expected:
        assert length(molecule, i, j) == pytest.approx(right, abs=0.045), (i, j)


@pytest.mark.parametrize("smiles", [AZULENE, TROPYLIUM, PORPHIN, PHTHALOCYANINE, "[CH-]1C=CC=C1"])
def test_such_rings_are_flat(smiles: str) -> None:
    """Without a barrier to turning the bonds they share, a porphyrin ruffles by 1 Å and phthalocyanine folds by 3 Å."""
    at = places(read(smiles))
    at = at - at.mean(axis=0)
    assert np.abs(at @ np.linalg.svd(at)[2][2]).max() < 0.05


def test_a_porphyrins_bridges_are_no_single_bonds() -> None:
    molecule = read(PORPHIN)
    outer = convert.to_rdkit(molecule).GetSubstructMatches(Chem.MolFromSmarts("[cH](c[n,nH])c[n,nH]"))
    bridges = {(m[0], m[1]) for m in outer}
    assert len(bridges) >= 4
    for i, j in bridges:
        assert length(molecule, i, j) == pytest.approx(1.387, abs=0.02)  # measured; RDKit's typing gave up to 1.54


def shares(smiles: str) -> list[float]:
    seen, _ = mmff.typed(Chem.AddHs(Chem.MolFromSmiles(smiles)))
    return sorted(b.GetDoubleProp(mmff.SHARE) for b in seen.GetBonds() if b.HasProp(mmff.SHARE))


@pytest.mark.parametrize(("smiles", "expected"), [
    (TROPYLIUM, [3 / 7] * 7), (AZULENE, [1 / 2] * 10), ("[CH-]1C=CC=C1", [2 / 5] * 5), ("[CH+]1C=C1", [1 / 3] * 3),
    ("[CH+]1C=CC=Cc2ccccc21", [5 / 14] * 2 + [3 / 7] * 2 + [1 / 2] * 2), ("[CH-]1C=Cc2ccccc21", [4 / 11] * 2 + [5 / 11] * 2),
    ("[CH+]1C=CC=CN=C1", [1 / 3] * 3 + [1 / 2] * 4), ("[CH+]1C=CN=CN=C1", [1 / 5] * 2 + [2 / 5] * 2 + [3 / 5] * 3),
    ("c1ccccc1", []), ("c1ccc2[nH]ccc2c1", []), ("O=C1C=CC=CC=C1", []), ("O=c1cccc[nH]1", []), ("C1=CC=CC=CC=C1", []), ("c1ccc2ccccc2c1", []),
])
def test_how_often_a_shared_bond_is_double(smiles: str, expected: list[float]) -> None:
    """Counted over the Kekulé structures, with the charge on carbon atoms only; nothing where MMFF94 knows the ring, as the
    benzene ring of benzotropylium, or where the bonds alternate in truth."""
    assert shares(smiles) == pytest.approx(expected)


# ---------------------------------------------------------------------------
# Rings of three with a double bond
# ---------------------------------------------------------------------------


def folded(molecule: Molecule) -> float:
    """How far (°) what is bound to the double bonds between carbon atoms lies out of their planes, at the worst of them."""
    at = places(molecule)
    near = [[b.b if b.a == i else b.a for b in molecule.bonds if i in (b.a, b.b)] for i in range(len(molecule.atoms))]
    worst = 0.0
    for bond in molecule.bonds:
        if bond.order != "double" or {molecule.atoms[bond.a].el, molecule.atoms[bond.b].el} != {"C"}:
            continue
        for x, y in itertools.product(near[bond.a], near[bond.b]):
            if x != bond.b and y != bond.a and x != y:
                angle = abs(turn(at, x, bond.a, bond.b, y))
                worst = max(worst, min(angle, 180 - angle))
    return worst


@pytest.mark.parametrize(("name", "smiles"), TABLES["threes"]["rows"])
def test_what_is_bound_to_an_unsaturated_ring_of_three_lies_in_its_plane(name: str, smiles: str) -> None:
    """MMFF94 has the angles of a chain there, 120°, and folded fluorine and carbon atoms out by 60° to get them."""
    molecule = read(smiles)
    assert folded(molecule) < 6
    assert folded(minimised(molecule)) < 6


@pytest.mark.parametrize("smiles", ["FC1=CC1", "FC1=C(F)C1(F)F", "COC1=CC1", "CCCCC1=C(CCCC)C1"])
def test_a_folded_one_is_flattened(smiles: str) -> None:
    """The form earlier versions made, and saved: RDKit's own MMFF94 keeps it, the app's does not."""
    mol = Chem.AddHs(Chem.MolFromSmiles(smiles))
    AllChem.EmbedMultipleConfs(mol, 30, randomSeed=7)
    AllChem.MMFFOptimizeMoleculeConfs(mol, maxIters=2000)
    forms = [Chem.Mol(mol, confId=c.GetId()) for c in mol.GetConformers()]
    worst = max(forms, key=lambda form: folded(convert.from_rdkit(form)))
    before = convert.from_rdkit(worst)
    assert folded(before) > 40
    assert folded(minimised(before)) < 6


@pytest.mark.parametrize(("name", "smiles", "expected"), TABLES["threeRings"]["rows"])
def test_the_bonds_of_an_unsaturated_ring_of_three(name: str, smiles: str, expected: list[list[float]]) -> None:
    for molecule in (read(smiles), minimised(read(smiles))):
        for i, j, measured in expected:
            assert length(molecule, int(i), int(j)) == pytest.approx(measured, abs=0.015), (i, j)


def opened_by_rdkit(smiles: str) -> Molecule:
    """The form RDKit's own MMFF94 gives, which earlier versions opened such a molecule with, and saved."""
    mol = Chem.AddHs(Chem.MolFromSmiles(smiles))
    AllChem.EmbedMolecule(mol, randomSeed=7)
    AllChem.MMFFOptimizeMolecule(mol, maxIters=5000)
    return convert.from_rdkit(mol)


@pytest.mark.parametrize(("name", "smiles", "expected"), TABLES["heavyThrees"]["rows"])
def test_a_ring_of_three_with_a_crowded_heavy_atom_stays_whole(name: str, smiles: str, expected: list[list[float]]) -> None:
    """Opened, minimised, and minimised from the torn form: MMFF94 had P–C bonds of 2.27 and 1.73 Å, and Si–Si 2.82 Å."""
    before = opened_by_rdkit(smiles)
    assert max(abs(length(before, int(i), int(j)) - wanted) for i, j, wanted in expected) > 0.085
    for molecule in (read(smiles), minimised(read(smiles)), minimised(before), minimised(before, "MMFF94s")):
        found = [length(molecule, int(i), int(j)) for i, j, _ in expected]
        for bond, wanted in zip(found, expected, strict=True):
            assert bond == pytest.approx(wanted[2], abs=0.085)
        for (one, first), (two, second) in itertools.combinations(zip(found, expected, strict=True), 2):
            assert first[2] != second[2] or one == pytest.approx(two, abs=0.01)  # alike in truth


@pytest.mark.parametrize(("smiles", "coupled"), [
    ("CP1(=O)CC1", False), ("C[Si]1(C)CC1", False), ("O=S1(=O)CC1", False), ("CP1CC1", True), ("C1CS1", True), ("O=S1CC1", True), ("CP1(=O)CCC1", True), ("C[Si](C)(C)C1CC1", True), ("CC1CC1", True),
])  # fmt: skip
def test_where_angles_are_not_coupled_to_bonds(smiles: str, coupled: bool) -> None:
    seen, properties = mmff.typed(Chem.AddHs(Chem.MolFromSmiles(smiles)))
    assert mmff.couples(seen) is coupled
    beside = {mmff.bend(seen, properties, i, atom.GetIdx(), k)[2] for atom in seen.GetAtoms() if atom.GetAtomicNum() > 13
              for i, k in itertools.combinations([n.GetIdx() for n in atom.GetNeighbors()], 2)}
    assert (mmff.BESIDE_HEAVY_THREE in beside) is not coupled


def test_such_a_ring_leaves_the_energy_between_molecules_alone() -> None:
    """Docking takes the energies of both molecules from that of the pair. The coupling is left out of all three or of none: the
    receptor's own, some kcal/mol, would count as attraction otherwise."""
    ring, receptor = (convert.embed_3d(Chem.MolFromSmiles(s), most=1) for s in ("CP1(=O)CC1", "CC(C)Cc1ccc(cc1)C(C)C(=O)O"))
    ring.GetConformer().SetPositions(ring.GetConformer().GetPositions() + 500.0)
    found = dock._interaction_energy(receptor, ring)
    assert found is not None
    assert found["value"] == pytest.approx(0, abs=0.01)


@pytest.mark.parametrize("smiles", ["C1CC1", "C=C1CC1", "O=C1CC1", "C1CO1", "C1CN1", "C1=CCC1", "O=C1C=C1", "C1=CO1", "C=CC", "C1CS1", "CP1(=O)CC1"])
def test_other_rings_of_three_keep_mmff94s_lengths(smiles: str) -> None:
    seen, properties = mmff.typed(Chem.AddHs(Chem.MolFromSmiles(smiles)))
    for bond in seen.GetBonds():
        i, j = bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()
        assert mmff.stretch(seen, properties, i, j) == properties.GetMMFFBondStretchParams(seen, i, j)


# ---------------------------------------------------------------------------
# Bonds MMFF94 lacks
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("smiles", "a", "b", "measured"), TABLES["single"]["rows"])
def test_single_bonds_mmff94_lacks(smiles: str, a: str, b: str, measured: float) -> None:
    molecule = minimised(read(smiles))
    found = [length(molecule, x.a, x.b) for x in molecule.bonds if x.order == "single" and sorted((molecule.atoms[x.a].el, molecule.atoms[x.b].el)) == sorted((a, b))]
    assert found
    assert np.mean(found) == pytest.approx(measured, abs=0.03)


def test_the_rows_make_sense() -> None:
    for (kind, low, high), (force, rest) in BONDS.items():
        assert kind in (0, 1) and 1 <= low <= high <= 82, (kind, low, high)
        assert 0.7 < force < 20 and 1.05 < rest < 2.4, (kind, low, high)


# ---------------------------------------------------------------------------
# Bonds that MMFF94 has the types of others for
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("name", "smiles", "expected", "within"), TABLES["kinds"]["rows"])
def test_bonds_whose_order_their_types_do_not_tell(name: str, smiles: str, expected: list[list[float]], within: float) -> None:
    molecule = minimised(read(smiles))
    for i, j, measured in expected:
        assert length(molecule, int(i), int(j)) == pytest.approx(measured, abs=within), (i, j)


@pytest.mark.parametrize(("smiles", "i", "j"), [
    ("C#CC", 0, 1), ("C1CCC#CCCC1", 3, 4), ("CSC#N", 1, 2), ("C=C=C", 0, 1), ("CN=C=S", 2, 3),
    ("CP(C)C", 0, 1), ("CP(C)(C)=O", 0, 1), ("C[P+](C)(C)C", 0, 1), ("C=CP(C)(C)=O", 1, 2), ("C[S+](C)C", 0, 1), ("CS(C)=O", 0, 1), ("CS(C)(=O)=O", 0, 1),
    ("C1CC=C=C=C1", 0, 1), ("C1=CC=CC=C1", 0, 1),
])
def test_other_bonds_of_these_elements_are_mmff94s(smiles: str, i: int, j: int) -> None:
    seen, properties = mmff.typed(Chem.AddHs(Chem.MolFromSmiles(smiles)))
    given = properties.GetMMFFBondStretchParams(seen, i, j)
    kind = (given[0], *sorted((properties.GetMMFFAtomType(i), properties.GetMMFFAtomType(j))))
    assert mmff.stretch(seen, properties, i, j) == (given if kind not in BONDS else (given[0], *BONDS[kind]))


def test_such_a_bond_is_as_much_stiffer_as_it_is_shorter() -> None:
    seen, properties = mmff.typed(Chem.AddHs(Chem.MolFromSmiles("C=P(C)(C)C")))
    found, given = mmff.stretch(seen, properties, 0, 1), properties.GetMMFFBondStretchParams(seen, 0, 1)
    assert found is not None
    assert found[1] == pytest.approx(given[1] * (given[2] / found[2]) ** 6)
    assert 4.5 < found[1] < 5.5  # 5.1 mdyn/Å go with some 1000 cm⁻¹


@pytest.mark.parametrize(("smiles", "i", "j"), [("CP=PC", 1, 2), ("IC1COC1", 1, 0), ("S=C=S", 1, 2), ("C#CC#C", 1, 2), ("[O-]S(=O)S(=O)[O-]", 1, 3)])
def test_such_a_bond_has_one_place_to_rest(smiles: str, i: int, j: int) -> None:
    """What takes off RDKit's force where the bond should rest pulls it further apart where it is longer: diphosphenes had a second
    place to rest at 2.80 Å, and 3-iodooxetane one at 3.20 Å, lower than the first."""
    mol = convert.to_rdkit(read(smiles))
    field = mmff.Field(mol)
    field.Minimize(maxIts=5000)
    conformer = mol.GetConformer()
    rest, energy = rdMolTransforms.GetBondLength(conformer, i, j), field.CalcEnergy()
    for longer in (0.6, 0.8, 1.0):
        rdMolTransforms.SetBondLength(conformer, i, j, rest + longer)
        assert field.CalcEnergy() > energy + 1
        field.Minimize(maxIts=5000)
        assert rdMolTransforms.GetBondLength(conformer, i, j) == pytest.approx(rest, abs=0.005)


def test_charges_do_not_tear_dithionate_apart() -> None:
    """2.14 Å in crystals; it came out at 2.50."""
    assert length(minimised(read("[O-]S(=O)(=O)S(=O)(=O)[O-]")), 1, 4) == pytest.approx(2.19, abs=0.06)


@pytest.mark.parametrize("smiles", ["CCO", "c1ccccc1", "CC(=O)NC", "C#C", "C[N+](=O)[O-]", "CS(C)(=O)=O", "c1ccc2[nH]ccc2c1"])
def test_ordinary_bonds_are_rdkits(smiles: str) -> None:
    mol = convert.embed_3d(Chem.MolFromSmiles(smiles), most=1)
    own = rdForceFieldHelpers.MMFFGetMoleculeProperties(Chem.Mol(mol))
    seen, properties = mmff.typed(mol)
    for bond in mol.GetBonds():
        i, j = bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()
        assert mmff.stretch(seen, properties, i, j) == own.GetMMFFBondStretchParams(seen, i, j)
    assert mmff.Field(mol).CalcEnergy() == rdForceFieldHelpers.MMFFGetMoleculeForceField(mol, own).CalcEnergy()


# ---------------------------------------------------------------------------
# Double bonds one after the other
# ---------------------------------------------------------------------------


def ends(molecule: Molecule) -> list[tuple[int, int, int, int]]:
    """The groups at the two ends of each chain of double bonds, with the ends between them."""
    return [atoms for atoms, _ in torsions.across(convert.to_rdkit(molecule))]


def between_ends(molecule: Molecule) -> list[float]:
    """The turns between them, folded to 0 (in one plane) … 90° (at right angles)."""
    at = places(molecule)
    turns = [abs(turn(at, *atoms)) for atoms in ends(molecule)]
    assert turns
    return [min(t, 180 - t) for t in turns]


@pytest.mark.parametrize(("name", "smiles", "expected"), TABLES["chains"]["rows"])
def test_the_ends_of_a_chain_of_double_bonds(name: str, smiles: str, expected: float) -> None:
    """Opened, minimised with either force field, and relaxed from a drawing, in which they lie flat."""
    opened = read(smiles)
    flat = geometry.quick_relax(sketch(smiles), job(), add_hydrogens=True)
    for molecule in (opened, minimised(opened), minimised(opened, "UFF"), flat, minimised(flat)):
        assert between_ends(molecule) == pytest.approx([expected] * len(ends(molecule)), abs=4)


@pytest.mark.parametrize(("name", "smiles", "expected"), TABLES["chainsBesideOthers"]["rows"])
def test_the_ends_of_a_chain_beside_an_element_mmff94_lacks(name: str, smiles: str, expected: float) -> None:
    opened = read(smiles)
    for molecule in (opened, minimised(opened, "UFF"), geometry.quick_relax(sketch(smiles), job(), add_hydrogens=True)):
        assert between_ends(molecule) == pytest.approx([expected] * len(ends(molecule)), abs=4)


@pytest.mark.parametrize("smiles", ["CC=C=CC", "ClC=C=CCl", "CC=C=C=C=CC"])
@pytest.mark.parametrize("method", ["MMFF94", "UFF"])
def test_an_allene_keeps_its_hand(smiles: str, method: str) -> None:
    """Its two mirror images are two molecules. Neither SMILES nor InChI as RDKit writes them tells them apart: the structure does."""
    opened = read(smiles)
    mirrored = opened.model_copy(deep=True)
    for atom in mirrored.atoms:
        atom.x = -atom.x
    pair = ends(opened)[0]
    first, second = (turn(places(m), *pair) for m in (opened, mirrored))
    assert first == pytest.approx(-second)
    for start, kept in ((opened, first), (mirrored, second)):
        assert turn(places(minimised(start, method)), *pair) == pytest.approx(kept, abs=4)
        assert turn(places(geometry.quick_relax(start, job())), *pair) == pytest.approx(kept, abs=4)


@pytest.mark.parametrize(("name", "smiles", "expected"), TABLES["chainsInRings"]["rows"])
def test_an_allene_in_a_ring(name: str, smiles: str, expected: list[float]) -> None:
    """The ring draws its two groups together, and the hydrogens stay where the double bonds have them."""
    for molecule in (read(smiles), minimised(read(smiles))):
        assert sorted(between_ends(molecule)) == pytest.approx(expected, abs=12)


@pytest.mark.parametrize(("smiles", "expected"), [
    ("C=C=C", [2]), ("CC=C=C=CC", [3]), ("CN=C=NC", [2]), ("C=C=C=C=C", [4]), ("O=C=O", [2]), ("C=[N+]=[N-]", [2]), ("CN=[N+]=[N-]", [2]),
    ("C=[B-]=C", [2]), ("O=S=O", []), ("CN=S=NC", []), ("C=S(=C)", []), ("C=CC=C", []), ("C#CC", []), ("C=C", []), ("C=C=CC=C=C", [2, 2]), ("Cl[Ru](Cl)=C=C(C)C", []), ("CC(C)=C=[Ru](Cl)Cl", []),
])
def test_which_double_bonds_are_a_chain(smiles: str, expected: list[int]) -> None:
    mol = Chem.MolFromSmiles(smiles, sanitize=False)
    mol.UpdatePropertyCache(strict=False)
    Chem.FastFindRings(mol)
    assert sorted(bonds for _, _, bonds in torsions.cumulated(mol)) == expected


@pytest.mark.parametrize("v2", [7.0, -7.0, 5.6])
def test_the_wave_is_that_of_mmff94(v2: float) -> None:
    """RDKit takes parabolas from a bound on: their sum against V₂/2 · (1 − cos 2φ)."""
    parts = torsions.wave(v2)
    for degrees in range(-180, 181, 1):
        found = sum(force * max(0.0, abs(degrees) - bound) ** 2 for bound, force in parts)
        assert found == pytest.approx(v2 / 2 * (1 - math.cos(2 * math.radians(degrees))), abs=0.02 * abs(v2))


def test_an_allene_in_motion() -> None:
    """Molecular dynamics has the term as well: at 300 K the ends of 2,3-pentadiene swing by about 10° around the right angle."""
    opened = read("CC=C=CC")
    pair = ends(opened)[0]
    result = md.run(MdParams(molecule=opened, steps=4000, timestepFs=0.5, temperatureK=300, reportEvery=20, seed=5), job())
    turns = [turn(np.array(frame), *pair) for frame in result["data"]["trajectory"][20:]]
    side = 1 if turns[0] > 0 else -1
    assert np.mean(turns) == pytest.approx(90 * side, abs=6)
    assert all(40 < side * t < 140 for t in turns)


# ---------------------------------------------------------------------------
# Conjugated bonds MMFF94 has only a rule for
# ---------------------------------------------------------------------------


def turned(molecule: Molecule, i: int, j: int) -> float:
    """How far the groups on both sides of a bond are turned out of one plane: 0 (in it) … 90°."""
    at = places(molecule)
    ends = [[b.b if b.a == k else b.a for b in molecule.bonds if k in (b.a, b.b) and other not in (b.a, b.b)] for k, other in ((i, j), (j, i))]
    turns = [abs(turn(at, h, i, j, k)) for h, k in itertools.product(*ends)]
    return float(np.mean([min(t, 180 - t) for t in turns]))


@pytest.mark.parametrize(("name", "smiles", "i", "j", "expected"), TABLES["turned"]["rows"])
def test_conjugated_groups_share_a_plane(name: str, smiles: str, i: int, j: int, expected: float) -> None:
    opened = read(smiles)
    flat = geometry.quick_relax(sketch(smiles), job(), add_hydrogens=True)
    for molecule in (opened, minimised(opened), minimised(opened, "MMFF94s"), flat, minimised(flat)):
        assert turned(molecule, i, j) == pytest.approx(expected, abs=12)


def test_a_vinyl_sulfide_has_its_double_bond_beside_the_methyl_group() -> None:
    """Methyl vinyl sulfide is lowest with C=C–S–C at 0° (microwave spectroscopy, M06-2X); the rule had it at 180°."""
    for smiles in ("C=CSC", "C=CSCC"):
        for molecule in (read(smiles), minimised(read(smiles)), minimised(read(smiles), "MMFF94s")):
            assert abs(turn(places(molecule), 0, 1, 2, 3)) < 12


@pytest.mark.parametrize(("name", "smiles", "torsions"), TABLES["flat"]["rows"])
def test_of_two_flat_forms_the_lower_one_is_built(name: str, smiles: str, torsions: list[list[int]]) -> None:
    for molecule in (read(smiles), minimised(read(smiles)), minimised(read(smiles), "MMFF94s")):
        found = sorted(abs(turn(places(molecule), *atoms)) for *atoms, _ in torsions)
        assert found == pytest.approx(sorted(angle for *_, angle in torsions), abs=12)


def test_cis_azobenzene_stays_itself() -> None:
    """MMFF94 holds N=N with one torsion where it has four about C=C, too weak against rings that would lie in one plane."""
    for molecule in (read("c1ccccc1/N=N\\c1ccccc1"), minimised(read("c1ccccc1/N=N\\c1ccccc1"))):
        assert abs(turn(places(molecule), 5, 6, 7, 8)) < 15


@pytest.mark.parametrize(("name", "smiles", "energies", "within"), TABLES["curves"]["rows"])
@pytest.mark.parametrize("variant", ["MMFF94", "MMFF94s"])
def test_what_turning_costs(variant: str, name: str, smiles: str, energies: list[float | None], within: float) -> None:
    drawn = Chem.MolFromSmiles(smiles)
    marked = {a.GetAtomMapNum(): a.GetIdx() for a in drawn.GetAtoms()}
    atoms = [marked[k] for k in (1, 2, 3, 4)]
    starts = [convert.embed_3d(drawn, most=1)]
    # What lies beside the bond is turned as well, a methyl group among it: the lowest form counts, as in the DFT energies.
    for bond in starts[0].GetBonds():
        i, j = bond.GetBeginAtom(), bond.GetEndAtom()
        apart = bond.GetBondTypeAsDouble() == 2 and {i.GetSymbol(), j.GetSymbol()} <= {"C", "N"}  # two isomers, which nothing turns
        if bond.IsInRing() or apart or {i.GetIdx(), j.GetIdx()} == set(atoms[1:3]) or 1 in (i.GetDegree(), j.GetDegree()):
            continue
        ends = [next(n.GetIdx() for n in a.GetNeighbors() if n.GetIdx() != b.GetIdx()) for a, b in ((i, j), (j, i))]
        for mol in list(starts):
            other = Chem.Mol(mol)
            four = (ends[0], i.GetIdx(), j.GetIdx(), ends[1])
            rdMolTransforms.SetDihedralDeg(other.GetConformer(), *four, rdMolTransforms.GetDihedralDeg(mol.GetConformer(), *four) + 180)
            starts.append(other)
    found = []
    for step in range(len(energies)):
        angle, lowest = 30.0 * step, math.inf
        for mol in starts:
            rdMolTransforms.SetDihedralDeg(mol.GetConformer(), *atoms, angle)
            field = mmff.Field(mol, variant)
            field.MMFFAddTorsionConstraint(*atoms, False, angle, angle, 10.0)
            field.Minimize(maxIts=5000)
            lowest = min(lowest, mmff.Field(mol, variant).CalcEnergy())
        found.append(lowest)
    off = np.array([here - there for here, there in zip(found, energies, strict=True) if there is not None])
    assert math.sqrt(np.mean((off - off.mean()) ** 2)) < within


def test_the_rows_stand_in_for_a_rule_only() -> None:
    """MMFF94's fitted values stay: those of the bonds to benzene in styrene and thioanisole, of an amide's and a nitroalkene's."""
    for smiles, (i, j) in {"C=Cc1ccccc1": (1, 2), "CSc1ccccc1": (1, 2), "CC(=O)N": (1, 3), "C=C[N+](=O)[O-]": (1, 2), "C=CC=C": (1, 2)}.items():
        mol = convert.embed_3d(Chem.MolFromSmiles(smiles), most=1)
        seen, properties = mmff.typed(mol)
        for h, k in itertools.product(mol.GetAtomWithIdx(i).GetNeighbors(), mol.GetAtomWithIdx(j).GetNeighbors()):
            if h.GetIdx() != j and k.GetIdx() != i:
                atoms = h.GetIdx(), i, j, k.GetIdx()
                assert mmff.torsion(seen, properties, *atoms) == properties.GetMMFFTorsionParams(seen, *atoms)[1:]
    assert all(kind in (0, 1) and j <= k for kind, _, j, k, _ in TORSIONS)
    assert all(i <= k for _, i, _, k in ANGLES)


@pytest.mark.parametrize("folds", [1, 2, 3])
@pytest.mark.parametrize("height", [5.0, -2.4])
def test_a_wave_of_any_folds(folds: int, height: float) -> None:
    parts = torsions.wave(height, folds)
    for degrees in range(-180, 181, 5):
        found = sum(force * max(0.0, abs(degrees) - bound) ** 2 for bound, force in parts)
        assert found == pytest.approx(height / 2 * (1 - math.cos(folds * math.radians(degrees))), abs=0.003 * abs(height))


# ---------------------------------------------------------------------------
# The corrected field
# ---------------------------------------------------------------------------

CORRECTED = ["CP1(=O)CC1", "[SiH2]1[SiH2]O1", "CC=C=CC", "CN=C=NC", "CC=C=C=CC", "C1=C=CCCCCCC1", "O=C=O", "C#CC#C", "CN(N=O)C(N)=O", "CC=NNS(C)(=O)=O", "CS(=O)(=O)Nc1nccs1", "CS(C)(=O)=NC#N", "c1cc[o+]cc1", AZULENE, TROPYLIUM, PORPHIN, "FC1=C(F)C1(F)F", "CC1=CC1", "O=C1C=C1", "C=C1CC1",
             "c1ccccc1/N=N/c1ccccc1", "CN(C)N=O", "CN(C)[N+](=O)[O-]", "C=CSC", "C/C=N/N(C)C", "Cc1ccccc1[N+](=O)[O-]", "[N-]=[N+]=Nc1ccccc1", "O=C=Nc1ccccc1"]


@pytest.mark.parametrize("smiles", CORRECTED)
def test_it_is_mmff94_with_those_bonds(smiles: str) -> None:
    """RDKit's field with springs on top against OpenMM's with the parameters themselves: the same energy and minimum."""
    mol = convert.embed_3d(Chem.MolFromSmiles(smiles), most=1)
    field = mmff.Field(mol)
    assert field.Minimize(maxIts=5000) == 0
    assert field.CalcEnergy() == pytest.approx(openmm_mmff.energy_kcal(mol), abs=0.02)
    assert np.abs(np.array(field.CalcGrad())).max() < 0.02
    at = mol.GetConformer().GetPositions()
    mol.GetConformer().SetPositions(at + np.random.default_rng(1).normal(scale=0.01, size=at.shape))
    assert field.CalcEnergy() == pytest.approx(openmm_mmff.energy_kcal(mol), abs=0.05)
    assert field.Minimize(maxIts=5000) == 0
    assert mol.GetConformer().GetPositions() - at == pytest.approx(0, abs=0.05)


@pytest.mark.parametrize("smiles", ["C#CC#C", "CN(N=O)C(N)=O", AZULENE, "COC1=CC1", "CP1(=O)CC1", "CC=C=CC", "CC=C=C=CC", "C=CSC", "CN(C)N=O", "C/C=N/N(C)C"])
def test_its_gradient_is_that_of_its_energy(smiles: str) -> None:
    mol = convert.embed_3d(Chem.MolFromSmiles(smiles), most=1)
    at = mol.GetConformer().GetPositions() + np.random.default_rng(2).normal(scale=0.03, size=(mol.GetNumAtoms(), 3))
    field = mmff.Field(mol)

    def energy(places: np.ndarray) -> float:
        mol.GetConformer().SetPositions(places)
        return field.CalcEnergy()

    for i, k in itertools.product(range(mol.GetNumAtoms()), range(3)):
        step = np.zeros_like(at)
        step[i, k] = 1e-4
        slope = (energy(at + step) - energy(at - step)) / 2e-4
        energy(at)
        assert field.CalcGrad()[3 * i + k] == pytest.approx(slope, abs=0.02 + 1e-4 * abs(slope))


def test_the_molecule_moves_with_the_field() -> None:
    mol = convert.embed_3d(Chem.MolFromSmiles("C#CC#C"), most=1)
    at = mol.GetConformer().GetPositions()
    mol.GetConformer().SetPositions(at * 1.05)
    field = mmff.Field(mol)
    stretched = field.CalcEnergy()
    assert field.Minimize(maxIts=2000) == 0
    assert field.CalcEnergy() < stretched - 5
    assert np.linalg.norm(np.diff(mol.GetConformer().GetPositions()[1:3], axis=0)) == pytest.approx(1.377, abs=0.01)
