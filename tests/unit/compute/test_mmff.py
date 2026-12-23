"""Audit loop 57: MMFF94 as the app uses it (``sim/mmff.py``).

RDKit wrote MMFF94's own idea of the bonds into the molecule, so that caffeine came back from every relaxation with single and
double bonds in its rings. It took the seven-membered rings of tropone and colchicine and the outer ring of a porphyrin for
aromatic, and rings that go through a sulfone too, and gave their bonds lengths up to 0.15 Å off. And a single bond that
MMFF94's table lacks got the sum of two radii: 1.54 Å for the 1.38 Å in the middle of a diyne.
"""

from __future__ import annotations

import itertools
import json
from typing import Any

import numpy as np
import pytest
from rdkit import Chem
from rdkit.Chem import rdForceFieldHelpers
from test_conformers import sketch
from test_shapes import ROOT, job, places, read

from mfcompute.chem import convert, geometry
from mfcompute.models import MdParams, MinimizeParams, Molecule
from mfcompute.sim import forcefield, md, minimize, mmff, openmm_mmff
from mfcompute.sim.mmff_bonds import BONDS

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
    ("c1ccccc1", []), ("c1ccc2[nH]ccc2c1", []), ("O=C1C=CC=CC=C1", []), ("O=c1cccc[nH]1", []), ("C1=CC=CC=CC=C1", []), ("c1ccc2ccccc2c1", []),
])
def test_how_often_a_shared_bond_is_double(smiles: str, expected: list[float]) -> None:
    """Counted over the Kekulé structures; nothing where MMFF94 knows the ring, or where the bonds alternate in truth."""
    assert shares(smiles) == pytest.approx(expected)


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
        assert 0.7 < force < 20 and 1.05 < rest < 2.3, (kind, low, high)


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
# The corrected field
# ---------------------------------------------------------------------------

CORRECTED = ["O=C=O", "C#CC#C", "CN(N=O)C(N)=O", "CC=NNS(C)(=O)=O", "CS(=O)(=O)Nc1nccs1", "CS(C)(=O)=NC#N", "c1cc[o+]cc1", AZULENE, TROPYLIUM, PORPHIN]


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


@pytest.mark.parametrize("smiles", ["C#CC#C", "CN(N=O)C(N)=O", AZULENE])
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
