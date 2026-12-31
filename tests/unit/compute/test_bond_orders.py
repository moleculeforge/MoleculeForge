"""Bond orders worked out from coordinates alone (mfcompute.chem.lewis, mfcompute.chem.xyz).

Audit loop 57: an XYZ file or a quantum-chemistry output gives elements and positions only, and every bond was read as single,
so TNT and every other nitro compound opened as a polyradical, carbon disulfide carried charges, chlorite lost its own, and a
file without hydrogens (an X-ray structure) made benzene a ring of triple bonds. The orders are now solved for as a Lewis
structure: each atom wants a full shell, the structure as few charges as possible, and the places a further bond can take are
weighed by what the geometry says (short bonds, flat atoms, flat rings, groups that are always charged).
"""

from __future__ import annotations

import itertools
import random

import pytest
from rdkit import Chem

from mfcompute.chem import convert, lewis, xyz
from mfcompute.models import Molecule


def each(text: str) -> list[str]:
    """The SMILES of a block of text, one for each molecule."""
    return text.split()

#: Molecules whose bond orders only the geometry can tell. They come back from their heavy atoms alone as well.
HARD = each("""Cc1c([N+](=O)[O-])cc([N+](=O)[O-])cc1[N+](=O)[O-] Oc1c([N+](=O)[O-])cc([N+](=O)[O-])cc1[N+](=O)[O-]
    [O-][N+](=O)c1ccccc1 C[N+](=O)[O-] [O-][Cl+3]([O-])([O-])[O-] S=C=S O=C=O N#N CN=[N+]=[N-]
    CC(=O)Oc1ccccc1C(=O)O Cn1c(=O)c2c(ncn2C)n(C)c1=O c1ccccc1 c1ccncc1 [O-][n+]1ccccc1 CS(C)=O CS(=O)(=O)O
    [O-]S(=O)(=O)[O-] [O-]P(=O)([O-])[O-] NC(N)=O O=C1C=CC(=O)C=C1 C1=CC=C1
    N#Cc1ccccc1 C=C=C c1ccc2ccccc2c1 O=C(N)c1ccncc1 CC(=O)NC c1cc[nH]c1 c1ccsc1 c1ccoc1
    O=S(=O)(c1ccccc1)N1CCCC1 FC(F)(F)S(=O)(=O)[O-]""")

#: Everyday molecules: the orders must come back for these too, hydrogens or no hydrogens.
PLAIN = each("""CCO CC(C)=O CC#N OCC(O)CO Clc1ccccc1 CCOC(C)=O NCCO C1CCOC1 O=C1CCCN1 CC(N)C(=O)O
    OC(=O)c1ccccc1 CN(C)C=O CCCCCC c1ccc(cc1)c1ccccc1 OC1CCCCC1 C=CC=C C#CC#C CC(C)(C)O O=Cc1ccccc1
    COc1ccc(C=O)cc1 CC1=CC(=O)CC(C)(C)C1 NC(=N)N CSC Cc1ccc(S)cc1 BrCCBr""")

#: Molecules only their hydrogens tell apart: acetic acid from acetate, fluoroform from the CF₃ radical.
ONLY_WITH_HYDROGENS = ["CC(=O)[O-]", "O=[N+]([O-])c1ccc(cc1)C(=O)[O-]", "FC(F)F", "ClC(Cl)Cl"]
#: Acids among them, whose heavy atoms are those of their anion: phosphoric acid and phosphate, a sulfinic acid and its salt.
ACIDS = ["O=P(O)(O)O", "[O-]S(=O)c1ccccc1"]


def block(molecule: Molecule, *, bare: bool = False) -> str:
    """The molecule as an XYZ file, with its hydrogens or without them (as a structure from X-ray data comes)."""
    atoms = [a for a in molecule.atoms if not bare or a.el != "H"]
    return "\n".join([str(len(atoms)), "", *[f"{a.el} {a.x:.6f} {a.y:.6f} {a.z:.6f}" for a in atoms], ""])


def identity(mol: Chem.Mol | None) -> tuple[str, int, int]:
    """What molecule this is: its InChIKey, charge and unpaired electrons. Resonance structures of one molecule are one key."""
    assert mol is not None
    rd = Chem.Mol(mol)
    Chem.SanitizeMol(rd, xyz.CHECKS)
    return (Chem.MolToInchiKey(rd), Chem.GetFormalCharge(rd), sum(a.GetNumRadicalElectrons() for a in rd.GetAtoms()))


def built(smiles: str) -> Molecule:
    return convert.parse("smiles", smiles)[0]


def read_back(smiles: str, *, bare: bool = False, charge: int | None = None) -> tuple[str, int, int]:
    return identity(xyz.perceive(block(built(smiles), bare=bare), charge))


@pytest.mark.parametrize("smiles", HARD + PLAIN + ACIDS + ONLY_WITH_HYDROGENS)
def test_a_molecule_read_from_its_coordinates_is_the_same_molecule(smiles: str) -> None:
    assert read_back(smiles) == identity(convert.to_rdkit(built(smiles)))


@pytest.mark.parametrize("smiles", [s for s in HARD + PLAIN if s not in ACIDS])
def test_a_molecule_comes_back_from_its_heavy_atoms_alone(smiles: str) -> None:
    """A structure from X-ray data has no hydrogens: the lengths and the shapes must carry the orders by themselves."""
    assert read_back(smiles, bare=True) == identity(convert.to_rdkit(built(smiles)))


@pytest.mark.parametrize(("smiles", "charge"), [("[O-]Cl=O", -1), ("[N-]=[N+]=[N-]", -1), ("[O-]S(=O)(=O)[O-]", -2),
                                                ("CC(=O)[O-]", -1), ("C[N+](C)(C)C", 1), ("[O-][n+]1ccccc1", 0)])
def test_a_charge_the_file_states_is_kept(smiles: str, charge: int) -> None:
    """Chlorite and azide are chlorine dioxide and the azide radical by their coordinates alone; the file's charge decides."""
    key, got, unpaired = read_back(smiles, charge=charge)
    assert (got, unpaired) == (charge, 0)
    assert key == identity(convert.to_rdkit(built(smiles)))[0]


@pytest.mark.parametrize(("smiles", "charge"), [("CC(=O)[O-]", -1), ("[O-]S(=O)(=O)[O-]", -2), ("C[N+](C)(C)C", 1),
                                                ("[NH4+]", 1), ("[O-][n+]1ccccc1", 0), ("[O-]P(=O)([O-])[O-]", -3)])
def test_a_group_that_is_always_charged_says_what_the_file_does_not(smiles: str, charge: int) -> None:
    """A carboxylate, a sulfate or an ammonium group is charged whatever the file says; the reader may not leave it neutral."""
    assert read_back(smiles)[1] == charge


@pytest.mark.parametrize("smiles", ["[CH3]", "[O]c1ccccc1", "CC(C)(C)[O]", "[O]N=O", "CC1(C)CCCC(C)(C)N1[O]", "CCO[O]"])
def test_a_radical_is_read_as_a_radical_and_not_as_an_ion(smiles: str) -> None:
    assert read_back(smiles) == identity(convert.to_rdkit(built(smiles)))


def test_a_nitro_group_is_not_a_pair_of_radicals() -> None:
    """TNT came in with six unpaired electrons, which made every calculation on it a different molecule."""
    molecule = convert.parse("xyz", block(built(HARD[0])))[0]
    rd = convert.to_rdkit(molecule)
    assert sum(a.GetNumRadicalElectrons() for a in rd.GetAtoms()) == 0
    assert sum(b.GetBondType() == Chem.BondType.DOUBLE for b in rd.GetBonds()) == 3


@pytest.mark.parametrize("smiles", ["O=[N+]([O-])c1ccc(cc1)C(=O)[O-]", "O=[N+]([O-])CC(=O)[O-]"])
def test_an_anion_beside_a_nitro_group_keeps_its_charge(smiles: str) -> None:
    """4-nitrobenzoate came in as a neutral radical: an oxygen of a nitro group is not nitrogen dioxide's."""
    assert read_back(smiles) == identity(convert.to_rdkit(built(smiles)))


@pytest.mark.parametrize("smiles", ["CC(=O)Oc1ccccc1C(=O)O.O", "c1ccccc1.O=C(N)N", "CO.CO.CO"])
def test_a_file_of_several_molecules_keeps_them_apart(smiles: str) -> None:
    molecule = convert.parse("xyz", block(built(smiles)))[0]
    read = Chem.MolToSmiles(Chem.RemoveHs(convert.to_rdkit(molecule)))
    assert sorted(read.split(".")) == sorted(Chem.CanonSmiles(smiles).split("."))


# --- the matching the solver rests on ------------------------------------------------------------------------------------

def best_by_hand(reach: list[list[int]], weights: list[float]) -> float:
    """The heaviest set of vertices any matching can cover, by trying every matching."""
    edges = [(a, b) for a, near in enumerate(reach) for b in near if a < b]
    best = 0.0
    for size in range(len(reach) // 2 + 1):
        for chosen in itertools.combinations(edges, size):
            used = [v for edge in chosen for v in edge]
            if len(set(used)) == len(used):
                best = max(best, sum(weights[v] for v in used))
    return best


@pytest.mark.parametrize("seed", range(40))
def test_the_matching_covers_the_heaviest_vertices_there_are(seed: int) -> None:
    """Every place a bond or a lone pair can take is a vertex; the orders are the heaviest matching of them."""
    rng = random.Random(seed)
    size = rng.randint(2, 8)
    weights = [float(rng.randint(0, 20)) for _ in range(size)]
    reach: list[list[int]] = [[] for _ in range(size)]
    for a, b in itertools.combinations(range(size), 2):
        if rng.random() < 0.45:
            reach[a].append(b)
            reach[b].append(a)
    mate = lewis.matching(reach, weights)
    for v, m in enumerate(mate):
        assert m is None or (mate[m] == v and m in reach[v])
    assert sum(weights[v] for v, m in enumerate(mate) if m is not None) == best_by_hand(reach, weights)
