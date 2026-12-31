"""Structures of many hundred to many thousand atoms: refused at once with the reason where there are too many, else drawn,
named, counted and written in a time that grows with their number, with the same results as RDKit's own ways."""

from __future__ import annotations

import time

import numpy as np
import pytest
from rdkit import Chem
from rdkit.Geometry import Point3D

from mfcompute.chem import convert, depict, descriptors, geometry, large
from mfcompute.jobs import JobContext
from mfcompute.models import MAX_ATOMS, Molecule
from mfcompute.rpc import RpcError


def refused(fmt: str, text: str, **options: bool) -> tuple[dict[str, object], float]:
    started = time.monotonic()
    with pytest.raises(RpcError) as err:
        convert.parse(fmt, text, **options)
    return err.value.data, time.monotonic() - started


def helix(carbons: int, *, hydrogens: bool = False) -> Molecule:
    """A chain of carbon atoms wound around the y axis, in 3D coordinates."""
    rd = Chem.MolFromSmiles("C" * carbons)
    conformer = Chem.Conformer(carbons)
    conformer.Set3D(True)
    for i in range(carbons):
        conformer.SetAtomPosition(i, Point3D(2.0 * np.cos(0.8 * i), 0.3 * i, 1.5 * np.sin(0.8 * i)))
    rd.AddConformer(conformer)
    return convert.from_rdkit(Chem.AddHs(rd, addCoords=True) if hydrogens else rd)


def atom_line(serial: int, name: str, residue: str, number: int, at: tuple[float, float, float], element: str) -> str:
    return (f"{'ATOM':<6}{serial % 100_000:>5} {name:<4} {residue:>3} A{number % 10_000:>4}    "
            f"{at[0]:8.3f}{at[1]:8.3f}{at[2]:8.3f}  1.00  0.00          {element:>2}")


@pytest.mark.parametrize(("fmt", "text"), [
    ("smiles", ".".join(["[Ar]"] * (MAX_ATOMS + 1))),
    ("xyz", f"{MAX_ATOMS + 1}\nargon\n" + "".join(f"Ar {4.0 * i} 0 0\n" for i in range(MAX_ATOMS + 1))),
    ("pdb", "\n".join(atom_line(i, " AR", "AR", i, (4.0 * (i % 50), 4.0 * (i // 50 % 50), 4.0 * (i // 2500)), "AR") for i in range(MAX_ATOMS + 1))),
])
def test_more_atoms_than_the_app_holds_are_refused_at_once(fmt: str, text: str) -> None:
    data, seconds = refused(fmt, text)
    assert data == {"code": "TOO_MANY_ATOMS", "limit": MAX_ATOMS, "atomCount": MAX_ATOMS + 1}
    assert seconds < 5, "refused before the work that so many atoms take"


def test_only_molecules_of_a_size_that_can_be_built_get_a_3d_structure() -> None:
    chain = "C" * 400
    data, seconds = refused("smiles", chain)
    assert data == {"code": "TOO_LARGE_TO_BUILD", "limit": convert.LARGEST_BUILT}
    assert seconds < 5
    flat = convert.parse("smiles", chain, embed3d=False)[0]
    assert len(flat.atoms) == 400 and all(a.z == 0 for a in flat.atoms)


@pytest.mark.parametrize(("limit", "rebuilt"), [(11, True), (10, False)])
def test_a_structure_too_large_to_be_built_stays_as_it_is(monkeypatch: pytest.MonkeyPatch, limit: int, rebuilt: bool) -> None:
    """Live physics gives cisplatin, which no force field covers, its shape by building it anew: a large structure is left alone."""
    square = convert.parse("smiles", "[NH3+][Pt-2]([NH3+])(Cl)Cl")[0]
    bent = square.model_copy(update={"atoms": [a.model_copy(update={"z": a.z + 1.6 * (a.el == "Cl")}) for a in square.atoms]})
    monkeypatch.setattr(convert, "LARGEST_BUILT", limit)
    assert len(bent.atoms) == 11
    relaxed = geometry.quick_relax(bent, JobContext("x", lambda *a: None))
    assert (max(abs(a.z - b.z) for a, b in zip(relaxed.atoms, bent.atoms, strict=True)) > 0.1) == rebuilt


@pytest.mark.parametrize("smiles", ["C" * 1200, "C1CCCCC1" * 200, ".".join(["CCO"] * 400)])
def test_bonds_are_listed_in_rdkits_order(smiles: str) -> None:
    rd = Chem.MolFromSmiles(smiles)
    assert [b.GetIdx() for b in large.bonds(rd)] == list(range(rd.GetNumBonds()))
    assert [(b.GetBeginAtomIdx(), b.GetEndAtomIdx()) for b in large.bonds(rd)] == [(b.GetBeginAtomIdx(), b.GetEndAtomIdx()) for b in rd.GetBonds()]


PIECES = ["O", "[Na+]", "[Cl-]", "C[C@H](N)C(=O)O", "C[C@@H](N)C(=O)O", "F/C=C/F", "F/C=C\\F", "c1ccncc1", "C/C=C/[C@H](O)c1ccccc1", "[2H]C([2H])([2H])O", "[NH4+]", "O=[N+]([O-])c1ccccc1"]


@pytest.mark.parametrize("hydrogens", [False, True])
def test_a_smiles_put_together_from_its_pieces_is_rdkits_own(hydrogens: bool) -> None:
    rd = Chem.MolFromSmiles(".".join(PIECES * 20))
    if hydrogens:
        rd = Chem.AddHs(rd)
    assert rd.GetNumAtoms() > large.MANY
    assert large.smiles(rd) == Chem.MolToSmiles(rd)


def test_a_smiles_of_a_structure_read_with_3d_coordinates_keeps_every_isomer() -> None:
    one = convert.parse("smiles", "C/C=C\\[C@H](O)C(=O)O")[0]
    rd = convert.to_rdkit(one)
    many = rd
    for _ in range(69):
        many = Chem.CombineMols(many, rd)
    Chem.SanitizeMol(many)
    convert.assign_stereo(many)
    assert many.GetNumAtoms() > large.MANY
    assert large.smiles(many) == ".".join([Chem.MolToSmiles(rd)] * 70)


def test_an_inchi_names_at_most_so_many_atoms() -> None:
    carbons = 350
    rd = Chem.MolFromSmiles("C" * carbons)
    whole = Chem.AddHs(rd)
    assert whole.GetNumAtoms() > large.INCHI_LIMIT, "its hydrogens are not counted, as they say nothing InChI does not know"
    assert large.inchi(whole) == Chem.MolToInchi(rd) and large.inchi(whole).startswith("InChI=1S/C350H702/")
    assert large.inchi(Chem.MolFromSmiles("C" * (large.INCHI_LIMIT + 1))) == ""
    longest = convert.parse("smiles", "C" * (large.INCHI_LIMIT + 1), embed3d=False)
    assert longest[0].meta.inchi in ("", None) and longest[0].meta.smiles
    with pytest.raises(RpcError) as err:
        convert.write("inchi", longest)
    assert err.value.data == {"code": "INCHI_TOO_LARGE", "limit": large.INCHI_LIMIT}


def test_a_large_structure_is_drawn_as_it_looks_from_its_widest_side() -> None:
    chain = helix(501)
    layout = np.array(depict.layout_2d(convert.to_rdkit(chain)))
    assert layout.shape == (501, 2) and np.allclose(layout.mean(axis=0), 0, atol=1e-3)
    assert np.ptp(layout[:, 0]) == pytest.approx(0.3 * 500, abs=0.5), "its length, across"
    assert np.ptp(layout[:, 1]) == pytest.approx(4.0, abs=0.1), "the wider of the other two, upwards"
    assert depict.wedges(convert.to_rdkit(chain), layout.tolist()) == []


@pytest.mark.parametrize("molecule", [
    helix(500),
    convert.parse("smiles", "C" * 501, embed3d=False)[0],  # there is nothing to look at
])
def test_any_other_is_drawn_as_a_chemist_would(molecule: Molecule) -> None:
    layout = np.array(depict.layout_2d(convert.to_rdkit(molecule)))
    lengths = [np.linalg.norm(layout[b.a] - layout[b.b]) for b in molecule.bonds]
    assert min(lengths) == pytest.approx(1.0, abs=0.05) and max(lengths) == pytest.approx(1.0, abs=0.05)


def test_many_small_molecules_are_not_a_large_one() -> None:
    assert not depict.too_large(Chem.AddHs(Chem.MolFromSmiles(".".join(["O"] * 1000))))
    assert not depict.too_large(Chem.AddHs(Chem.MolFromSmiles("C" * 500)))
    assert depict.too_large(Chem.MolFromSmiles("C" * 501))
    assert depict.too_large(Chem.MolFromSmiles(".".join(["C" * 60] * 9)))


@pytest.mark.parametrize(("smiles", "centres"), [("C[C@H](N)C(=O)O", 1), ("CC(N)C(=O)O", 1), ("OC[C@H]1O[C@@H](O)[C@H](O)[C@@H](O)[C@@H]1O", 5), ("CCO", 0)])
def test_stereocentres_are_counted_stated_or_not(smiles: str, centres: int) -> None:
    """Without their R and S, which RDKit gives up on in some proteins."""
    assert descriptors.compute_rdkit(Chem.AddHs(Chem.MolFromSmiles(smiles)))["stereocenters"]["value"] == centres


def residues(names: list[tuple[str, str]], count: int, residue: str = "ALA") -> str:
    """A chain of residues, each with these atoms (name and element)."""
    lines = [atom_line(1 + i * len(names) + k, f" {name}", residue, i + 1, (3.8 * i + 0.7 * k, 1.2 * (k % 2), 0.9 * (k % 3)), element)
             for i in range(count) for k, (name, element) in enumerate(names)]
    return "\n".join([*lines, "END"])


@pytest.mark.parametrize("text", [
    residues([("CA", "C")], 30),
    residues([("CA", "C")], 30, "UNK"),
    residues([("P", "P")], 30, "G"),
])
def test_a_file_with_one_atom_of_each_residue_is_refused_with_the_reason(text: str) -> None:
    assert refused("pdb", text)[0]["code"] == "PDB_TRACE"
