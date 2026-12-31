"""Audit loop 57: which atoms are stereocentres, and whether a molecule says which isomer it is.

The bridgeheads of adamantane counted as four centres left open, so that saxagliptin and rimantadine showed none of their wedges;
so did the phosphorus atoms of ATP. The web edition found none in the decalins or in inositol, stated or not.
"""

from __future__ import annotations

import json
import random
import time
from pathlib import Path

import pytest
from rdkit import Chem

from mfcompute.chem import convert, descriptors, stereocentres
from mfcompute.rpc import RpcError

DRAWINGS = json.loads((Path(__file__).resolve().parents[2] / "fixtures" / "drawings.json").read_text(encoding="utf-8"))


def shuffled(mol: Chem.Mol, seed: int) -> Chem.Mol:
    order = list(range(mol.GetNumAtoms()))
    random.Random(seed).shuffle(order)
    return Chem.RenumberAtoms(mol, order)


@pytest.mark.parametrize(("smiles", "state", "count"), [row[1:] for row in DRAWINGS["stated"]], ids=[row[0] for row in DRAWINGS["stated"]])
def test_the_state_and_the_number(smiles: str, state: str, count: int) -> None:
    """Whatever the order of the atoms, and whether or not the hydrogens are some of them."""
    skeleton = Chem.MolFromSmiles(smiles)
    whole = Chem.AddHs(skeleton)
    for mol in (skeleton, whole, shuffled(skeleton, 1), shuffled(whole, 2), shuffled(whole, 3)):
        assert (stereocentres.stated(mol), stereocentres.count(mol)) == (state, count)
    assert descriptors.compute_rdkit(whole)["stereocenters"]["value"] == count


DECALIN, ADAMANTANE = "C1CC[C@H]2CCCC[C@H]2C1", "C1C2CC3CC1CC(C2)C3"


@pytest.mark.parametrize(("smiles", "state", "count", "wedged"), [
    (".".join([DECALIN] * 300 + [ADAMANTANE] * 300 + ["O"] * 300), "defined", 600, 600),
    (".".join([DECALIN] * 300 + [DECALIN.replace("@", "")]), "partial", 602, 600),
    ("C" + "C1CCC(CC1)" * 60 + "C", "partial", 120, 0),
    ("C" + "CC(C(=O)OC12CC3CC(C1)CC(C3)C2)" * 40 + "C", "partial", 40, 0),
    ("C" + "CC(C(=O)O[C@H]1C[C@H]2CC[C@]1(C)C2(C)C)" * 30 + "C", "partial", 120, 90),
    ("C" + "[SiH2]" * 80 + "C", "none", 0, 0),
], ids=["many molecules", "one of them not stated", "a chain of rings", "a chain with cages", "a chain with cages that are left- or right-handed", "a chain of silicon"])
def test_of_a_large_structure(smiles: str, state: str, count: int, wedged: int) -> None:
    """A hundred molecules of decalin took 90 s, each centre being compared with every other: they are looked at one by one. In a
    chain too long for that, bridgeheads with four different neighbours still count (bornyl), those with three alike do not."""
    mol = Chem.MolFromSmiles(smiles)
    start = time.perf_counter()
    assert (stereocentres.stated(mol), stereocentres.count(mol), len(stereocentres.defining(mol))) == (state, count, wedged)
    assert time.perf_counter() - start < 5  # 0.5 s


def test_the_cages_of_a_long_chain_keep_what_they_state() -> None:
    """The two isomers of a 5-hydroxy-2-adamantyl ester, in a chain with too many of them to try each."""
    names = {convert.canonical_smiles(Chem.MolFromSmiles("C" + f"CC(C(=O)O{ester}[C@@H]2C[C@@H]3C[C@H]1C[C@@](O)(C3)C2)" * 40 + "C")) for ester in ("[C@H]1", "[C@@H]1")}
    assert len(names) == 2


def test_a_centre_has_its_number_in_the_whole() -> None:
    """Whichever molecule of a structure it is in, and wherever the hydrogens are among the atoms."""
    whole = Chem.AddHs(Chem.MolFromSmiles("O.C1C2CC3CC1CC(C2)C3.C[C@H](N)C(=O)O.C[C@@H](O)CC.C[C@H](N)C(=O)O"))
    for mol in (whole, shuffled(whole, 1), shuffled(whole, 2)):
        centres = {i for i, _ in Chem.FindMolChiralCenters(mol, includeCIP=False, useLegacyImplementation=True)}
        assert len(centres) == 3 and stereocentres.defining(mol) == centres


def can_be_drawn(smiles: str) -> bool:
    """A drawing has every double bond cis or trans: it cannot say that it is not stated."""
    return not any(site.type == Chem.StereoType.Bond_Double and site.specified == Chem.StereoSpecified.Unspecified
                   for site in Chem.FindPotentialStereo(Chem.MolFromSmiles(smiles)))


DRAWN = [row for row in DRAWINGS["stated"] if can_be_drawn(row[1])]


@pytest.mark.parametrize("smiles", [row[1] for row in DRAWN], ids=[row[0] for row in DRAWN])
def test_a_molecule_opened_flat_keeps_what_it_states(smiles: str) -> None:
    """It had no wedges of its own: saved as a file, it was any isomer. And the wedge of a bond beside a double bond took the
    place of what said on which side its group lies."""
    flat = convert.parse("smiles", smiles, embed3d=False)[0]
    again = convert.parse("mol", convert.write("mol", [flat]), embed3d=False)[0]
    assert again.meta.smiles == flat.meta.smiles == convert.canonical_smiles(Chem.MolFromSmiles(smiles))
    if "@" in smiles:
        assert again.meta.stereo == flat.meta.stereo != "none"


@pytest.mark.parametrize("texts", [row[1:] for row in DRAWINGS["one name"]], ids=[row[0] for row in DRAWINGS["one name"]])
def test_a_molecule_has_one_name(texts: list[str]) -> None:
    """Saved and opened again, amantadine and tropane had another SMILES, with a label on every bridgehead that said nothing, and
    camphor or quinine typed with a label on one of its two had two."""
    for text in texts:
        built = convert.parse("smiles", text)[0]
        flat = convert.parse("smiles", text, embed3d=False)[0]
        again = [convert.parse("mol", convert.write("mol", [molecule]))[0] for molecule in (built, flat)]
        names = [molecule.meta.smiles for molecule in (built, flat, *again)] + convert.write("smiles", [built, flat]).split()
        assert set(names) == {Chem.CanonSmiles(texts[0])}


@pytest.mark.parametrize(("smiles", "key"), [row[1:] for row in DRAWINGS["keys"]], ids=[row[0] for row in DRAWINGS["keys"]])
def test_a_molecule_has_the_inchikey_of_pubchem(smiles: str, key: str) -> None:
    """InChI reads labels from the coordinates, also at the bridgeheads of adamantane, which can only be one way, and at the double
    bonds of a porphyrin's rings, which have no other way. PubChem did not know the keys that this gave."""
    built, flat = convert.parse("smiles", smiles)[0], convert.parse("smiles", smiles, embed3d=False)[0]
    again = [convert.parse("mol", convert.write("mol", [molecule]))[0] for molecule in (built, flat)]
    for molecule in (built, flat, *again, convert.annotate(built)):
        assert (molecule.meta.inchikey, Chem.InchiToInchiKey(molecule.meta.inchi)) == (key, key)
    assert [Chem.InchiToInchiKey(line) for line in convert.write("inchi", [built, flat]).splitlines()] == [key, key]


OPEN = ["CCC(C)O", "CC=CC", "CC1CN1C", "C1CCC2CCCCC2C1", "C1=CC=CC=CC=C1"]


@pytest.mark.parametrize("smiles", [*OPEN, "CC=C=CC", "CC=C=C=CC", "CP(C)(=O)c1ccccc1", "[2H][13CH2]O", "[Na+].[Cl-]", "O=C=O"])
@pytest.mark.parametrize("embed3d", [True, False])
def test_the_smiles_and_the_inchi_state_the_same(smiles: str, embed3d: bool) -> None:
    """The InChI came from the coordinates: that of a flat drawing named an isomer which its SMILES and its text left open, and one of
    an allene told its two hands apart, for which a SMILES of RDKit has no label."""
    molecule = convert.parse("smiles", smiles, embed3d=embed3d)[0]
    stated = Chem.MolToInchi(Chem.MolFromSmiles(molecule.meta.smiles))
    assert (molecule.meta.inchi, molecule.meta.inchikey) == (stated, Chem.InchiToInchiKey(stated))
    if embed3d or smiles not in OPEN or "=" not in smiles:  # a drawing has every double bond cis or trans
        assert convert.write("inchi", [molecule]) == stated + "\n"
    assert (molecule.meta.smiles == Chem.CanonSmiles(smiles)) is not (embed3d and smiles in OPEN)


@pytest.mark.parametrize("smiles", OPEN)
def test_a_molecule_is_described_as_it_was_built(smiles: str) -> None:
    """Typed without its isomer, it had the open SMILES beside the InChIKey of the isomer that was built."""
    built = convert.parse("smiles", smiles)[0]
    assert built.meta.smiles != Chem.CanonSmiles(smiles)
    assert built.meta.model_dump(exclude={"stereo", "created"}) == convert.annotate(built).meta.model_dump(exclude={"stereo", "created"})
    assert built.meta.stereo != "defined"


def test_labels_that_no_cage_can_have_together_stay() -> None:
    """Such a camphor, with its bridge across the outside of the cage, is refused in 3D: it must not become one that can be."""
    impossible = "CC1(C)[C@@H]2CC[C@]1(C)C(=O)C2"
    assert convert.parse("smiles", impossible, embed3d=False)[0].meta.smiles == Chem.CanonSmiles(impossible)
    with pytest.raises(RpcError) as error:
        convert.parse("smiles", impossible)
    assert error.value.data == {"code": "EMBED_STEREO_FAILED"}


@pytest.mark.parametrize(("labelled", "plain"), [
    ("CCO[P@](=O)(O)OC", "CCOP(=O)(O)OC"),
    ("CCO[P@@](=O)([O-])OC", "CCOP(=O)([O-])OC"),
    ("C[P@](=O)(O)c1ccccc1", "CP(=O)(O)c1ccccc1"),
    ("O=[S@](O)c1ccccc1", "O=S(O)c1ccccc1"),
])
@pytest.mark.parametrize("embed3d", [True, False])
def test_a_label_says_nothing_where_a_proton_moves(labelled: str, plain: str, embed3d: bool) -> None:
    molecule = convert.parse("smiles", labelled, embed3d=embed3d)[0]
    assert (molecule.meta.smiles, molecule.meta.stereo) == (Chem.CanonSmiles(plain), "none")


def test_a_label_stays_where_the_two_differ() -> None:
    """In a phosphorothioate, or where an oxygen is another isotope, as chemists use to follow an enzyme."""
    for smiles in ("CCO[P@](=S)(O)OC", "CCO[P@](=[18O])(O)OC", "CC[S@](C)=O"):
        molecule = convert.parse("smiles", smiles)[0]
        assert (molecule.meta.smiles, molecule.meta.stereo) == (Chem.CanonSmiles(smiles), "defined")


@pytest.mark.parametrize("fmt", ["xyz", "pdb"])
def test_a_structure_read_from_coordinates_has_its_stereochemistry(fmt: str) -> None:
    """The interface draws wedges only where it knows where they come from; for these it did not."""
    alanine = convert.parse("smiles", "C[C@H](N)C(=O)O")[0]
    again = convert.parse(fmt, convert.write(fmt, [alanine]))[0]
    assert (again.meta.smiles, again.meta.stereo) == (alanine.meta.smiles, "coordinates")


def test_the_result_of_a_calculation_has_its_stereochemistry() -> None:
    alanine = convert.parse("smiles", "C[C@H](N)C(=O)O")[0]
    again = convert.from_coordinates([a.el for a in alanine.atoms], [(a.x, a.y, a.z) for a in alanine.atoms], 0)
    assert (again.meta.smiles, again.meta.stereo) == (alanine.meta.smiles, "coordinates")
