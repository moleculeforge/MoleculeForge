"""Results that leave the app, read back as they were written (audit loop 56).

A library exported as JSON and imported again lost the 2D drawing and tags the export wrote for each molecule (the
import drew the molecules again and dropped the tags), and favourites were not exported at all; exported as SDF it
lost the category the export wrote (">  <CATEGORY>"), which the import guessed again from the structure. And the
repair's tables of changed dihedrals (and bonds RDKit stores from the higher atom number) named atoms by the wrong
element: rows read in reverse kept their elements in the original order, so ethanol's O3–C2–C1–H6 read H3–C2–C1–O6,
in the repair dialog and in the exported report alike.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from rdkit import Chem
from rdkit.Chem import AllChem, rdMolTransforms

from mfcompute import paths
from mfcompute.chem import convert, geometry
from mfcompute.data import library
from mfcompute.models import LibraryExportParams, LibraryImportParams, LibrarySaveParams, Molecule


class _Ctx:
    def check(self) -> None:
        pass

    def progress(self, *args: Any, **kwargs: Any) -> None:
        pass


@pytest.fixture
def stores(tmp_path: Path) -> Iterator[tuple[library.LibraryStore, library.LibraryStore]]:
    bundle = paths.data_dir() / "molecules" / "library.json"
    source, target = library.open_store(tmp_path / "a.sqlite", bundle), library.open_store(tmp_path / "b.sqlite", bundle)
    yield source, target
    source.close()
    target.close()


def _molecule(smiles: str, name: str, category: str = "") -> Molecule:
    molecule = convert.parse("smiles", smiles, name=name)[0]
    return molecule.model_copy(update={"id": f"user-{name}", "meta": molecule.meta.model_copy(update={"category": category})})


# Neither is a built-in molecule, so an import is no duplicate. "solvents" is not what the structure would be filed under.
ESTER = _molecule("CC(=O)OCC(C)(C)C", "neopentyl acetate", "solvents")
PHENOL = _molecule("Oc1ccc(Cl)cc1C", "chlorocresol")
DRAWING = [[float(i), float(i % 3)] for i in range(len(ESTER.atoms))]


def _saved(store: library.LibraryStore) -> list[str]:
    first = store.save(LibrarySaveParams(molecule=ESTER, layout2d=DRAWING, tags=["mine", "solvent"], favorite=True))
    second = store.save(LibrarySaveParams(molecule=PHENOL))
    return [first["id"], second["id"]]


def _records(store: library.LibraryStore, ids: list[str]) -> dict[str, dict[str, Any]]:
    return {r["molecule"]["name"]: r for r in (store.load(i) for i in ids)}


def test_a_json_export_brings_back_drawings_tags_favourites_and_categories(stores: Any) -> None:
    source, target = stores
    data = source.export_data(LibraryExportParams(format="json", ids=_saved(source)))["data"]
    entries = json.loads(data)["molecules"]
    # Favourites are exported now.
    assert {e["molecule"]["name"]: e["favorite"] for e in entries} == {"neopentyl acetate": True, "chlorocresol": False}
    result = target.import_data(LibraryImportParams(format="json", data=data), _Ctx())
    records = _records(target, result["ids"])
    ester = records["neopentyl acetate"]
    assert (ester["layout2d"], ester["tags"], ester["favorite"]) == (DRAWING, ["mine", "solvent"], True)
    assert ester["molecule"]["meta"]["category"] == "solvents"
    phenol = records["chlorocresol"]
    assert (phenol["tags"], phenol["favorite"], phenol["molecule"]["meta"]["category"]) == ([], False, "halogenated")
    assert phenol["layout2d"] and len(phenol["layout2d"]) == len(PHENOL.atoms)  # drawn, as the export had one


def test_an_sdf_export_brings_back_categories(stores: Any) -> None:
    source, target = stores
    data = source.export_data(LibraryExportParams(format="sdf", ids=_saved(source)))["data"]
    assert ">  <CATEGORY>\nsolvents\n" in data
    result = target.import_data(LibraryImportParams(format="sdf", data=data), _Ctx())
    records = _records(target, result["ids"])
    assert records["neopentyl acetate"]["molecule"]["meta"]["category"] == "solvents"
    # SDF has no place for tags, favourites or a drawing: those come with JSON.
    assert (records["neopentyl acetate"]["tags"], records["neopentyl acetate"]["favorite"]) == ([], False)


@pytest.mark.parametrize(("layout", "tags", "favorite"), [
    ([[0.0, 0.0]], ["ok"], "yes"),  # a drawing for the wrong number of atoms; a favourite that is no boolean
    ([[float("nan"), 0.0]] * len(ESTER.atoms), "not a list", 1),
    ([[1e9, 0.0]] * len(ESTER.atoms), [3, "", "a\nb", "x" * 100, "dup", "dup"], None),
    ([[True, 0.0]] * len(ESTER.atoms), [f"t{i}" for i in range(40)], False),
])
def test_imported_extras_not_as_an_export_writes_them_are_left_out(layout: Any, tags: Any, favorite: Any) -> None:
    data = json.dumps({"molecules": [{"molecule": ESTER.model_dump(mode="json"), "layout2d": layout, "tags": tags,
                                      "favorite": favorite}]})
    [entry] = library.imported_entries(data)
    assert entry.molecule.name == "neopentyl acetate"
    assert entry.layout2d is None and entry.favorite is False
    assert all("\n" not in t and 0 < len(t) <= 64 for t in entry.tags) and len(entry.tags) <= 32
    assert len(entry.tags) == len(set(entry.tags))
    if isinstance(tags, list) and "dup" in tags:
        assert entry.tags == ["a b", "x" * 64, "dup"]


def test_a_list_of_bare_molecules_imports_with_nothing_extra() -> None:
    [entry] = library.imported_entries(json.dumps([ESTER.model_dump(mode="json")]))
    assert (entry.layout2d, entry.tags, entry.favorite) == (None, [], False)


def test_an_sdf_category_is_read_as_one_line_of_at_most_64_characters() -> None:
    record = convert.write("sdf", [ESTER]).replace("solvents", "solvents\nand more")
    assert convert.parse("sdf", record)[0].meta.category == "solvents and more"
    long = convert.write("sdf", [ESTER]).replace(">  <CATEGORY>\nsolvents", ">  <CATEGORY>\n" + "c" * 200)
    assert convert.parse("sdf", long)[0].meta.category == "c" * 64
    assert convert.parse("sdf", convert.write("sdf", [PHENOL]))[0].meta.category == ""  # none written, none read


def test_changes_read_in_reverse_keep_each_atoms_element() -> None:
    before = {"bonds": [{"atoms": [3, 1], "elements": ["O", "C"], "value": 2.2, "order": "single"}], "angles": [],
              "dihedrals": [{"atoms": [6, 1, 2, 3], "elements": ["H", "C", "C", "O"], "value": 10.0}]}
    after = {"bonds": [{"atoms": [3, 1], "elements": ["O", "C"], "value": 1.4, "order": "single"}], "angles": [],
             "dihedrals": [{"atoms": [6, 1, 2, 3], "elements": ["H", "C", "C", "O"], "value": 40.0}]}
    changes = geometry._diff(before, after, {i: i for i in range(10)}, "test")
    assert (changes["bonds"][0]["atoms"], changes["bonds"][0]["elements"]) == ([1, 3], ["C", "O"])
    assert (changes["dihedrals"][0]["atoms"], changes["dihedrals"][0]["elements"]) == ([3, 2, 1, 6], ["O", "C", "C", "H"])


def test_a_repairs_changes_name_every_atom_by_its_own_element() -> None:
    from mfcompute.jobs import JobContext

    ethanol = convert.parse("smiles", "CCO", name="ethanol")[0]
    data = ethanol.model_dump()
    data["atoms"][1]["x"] += 1.0  # the C–C bond stretched by about 1 Å
    report = geometry.repair(Molecule.model_validate(data), refine="none", force_field="auto", ctx=JobContext("r"))
    symbols = [a.el for a in report["molecule"].atoms]
    rows = [c for kind in ("bonds", "angles", "dihedrals") for c in report["changes"][kind]]
    assert rows and all([symbols[a] for a in c["atoms"]] == c["elements"] for c in rows)
    assert any(c["elements"][0] == "O" and len(c["atoms"]) == 4 for c in report["changes"]["dihedrals"])


# ---------------------------------------------------------------------------
# What a library has already (audit loop 58)
# ---------------------------------------------------------------------------


def _turned(molecule: Molecule, name: str) -> Molecule:
    """Another shape of the same molecule: 3-methylheptane with its chain bent at C4-C5."""
    rd = convert.to_rdkit(molecule)
    rdMolTransforms.SetDihedralDeg(rd.GetConformer(), 3, 4, 5, 6, 65.0)
    return convert.from_rdkit(rd, name=name)


def _alike() -> list[Molecule]:
    """Structures with one InChIKey between each two or three of them, none in the library's own collection."""
    chain = convert.parse("smiles", "CCC(C)CCCC", name="stretched")[0]
    rows = [("OC1=CC=CC=N1", "hydroxypyridine"), ("O=C1C=CC=CN1", "pyridone"), ("NCCCCCC(=O)O", "acid"), ("[NH3+]CCCCCC(=O)[O-]", "zwitterion"),
            ("[NH3+][Pt@SP1-2](Br)(Br)[NH3+]", "one isomer"), ("[NH3+][Pt@SP2-2](Br)(Br)[NH3+]", "the other")]
    return [chain, _turned(chain, "bent"), *(convert.parse("smiles", s, name=n)[0] for s, n in rows)]


def test_what_was_saved_on_purpose_survives_a_move_to_another_computer(stores: Any) -> None:
    """The import took everything with the InChIKey of another entry for a duplicate: of a molecule saved in two shapes, of an amino acid
    and its zwitterion, of cisplatin and transplatin, only the first came back. Of two saved within one second only the second was kept."""
    source, target = stores
    molecules = _alike()
    assert len({convert.annotate(m).meta.inchikey for m in molecules}) == 4
    ids = [source.save(LibrarySaveParams(molecule=m, overwrite=True))["id"] for m in molecules]
    assert len(set(ids)) == len(molecules)
    exported = source.export_data(LibraryExportParams(format="json"))
    assert exported["count"] == len(molecules)
    first = target.import_data(LibraryImportParams(format="json", data=exported["data"]), _Ctx())
    assert (first["imported"], first["duplicates"]) == (len(molecules), [])
    assert sorted(_records(target, first["ids"])) == sorted(m.name for m in molecules)
    again = target.import_data(LibraryImportParams(format="json", data=exported["data"]), _Ctx())
    assert again["imported"] == 0 and sorted(d["name"] for d in again["duplicates"]) == sorted(m.name for m in molecules)
    # An SDF file holds the same shapes, rounded.
    sdf = source.export_data(LibraryExportParams(format="sdf"))["data"]
    assert target.import_data(LibraryImportParams(format="sdf", data=sdf), _Ctx())["imported"] == 0


def test_a_file_with_one_entry_twice_brings_it_once(stores: Any) -> None:
    source, _ = stores
    data = json.dumps([ESTER.model_dump(mode="json")] * 3)
    result = source.import_data(LibraryImportParams(format="json", data=data), _Ctx())
    assert (result["imported"], [d["name"] for d in result["duplicates"]]) == (1, ["neopentyl acetate"] * 2)


def test_saving_warns_of_the_same_structure_only(stores: Any) -> None:
    source, _ = stores
    stretched, bent, hydroxypyridine, pyridone, acid, zwitterion, one, other = _alike()
    moved = [a.model_copy(update={"x": a.x + 0.02 * a.i}) for a in other.atoms]
    # A metal's isomers differ in the ligands that stand opposite each other, wherever exactly the atoms are.
    for molecule, warned in ((stretched, None), (bent, "stretched"), (hydroxypyridine, None), (pyridone, None), (acid, None), (zwitterion, None),
                             (one, None), (other, None), (one.model_copy(update={"id": "again"}), "one isomer"),
                             (other.model_copy(update={"id": "again", "atoms": moved}), "the other"),
                             (convert.parse("smiles", "Cl[Ti](Cl)(Cl)Cl", name="typed again")[0], "Titanium tetrachloride")):
        result = source.save(LibrarySaveParams(molecule=molecule))
        assert (result.get("duplicateOf") or {}).get("name") == warned, molecule.name


def test_a_drawing_of_a_molecule_the_library_has_is_a_duplicate(stores: Any) -> None:
    """Its shape is made here, so it is nothing the file would lose."""
    source, _ = stores
    aspirin = Chem.MolFromSmiles("CC(=O)Oc1ccccc1C(=O)O")
    AllChem.Compute2DCoords(aspirin)
    drawn = Chem.MolToMolBlock(aspirin) + "$$$$\n"
    result = source.import_data(LibraryImportParams(format="sdf", data=drawn), _Ctx())
    assert (result["imported"], [d["name"] for d in result["duplicates"]]) == (0, ["Aspirin"])
    AllChem.EmbedMolecule(aspirin := Chem.AddHs(aspirin), randomSeed=3)
    shaped = Chem.MolToMolBlock(aspirin) + "$$$$\n"
    assert source.import_data(LibraryImportParams(format="sdf", data=shaped), _Ctx())["imported"] == 1


TITLES = json.loads((Path(__file__).parents[2] / "fixtures" / "xyz-titles.json").read_text(encoding="utf-8"))["rows"]


@pytest.mark.parametrize(("smiles", "name", "title"), TITLES)
def test_an_xyz_file_states_the_charge_where_positions_leave_it_open(smiles: str, name: str, title: str) -> None:
    """reading.test.ts has the same table for the web edition, which writes such files and cannot read them."""
    molecule = convert.parse("smiles", smiles, name=name)[0]
    text = convert.write("xyz", [molecule])
    assert text.splitlines()[1] == title
    back = convert.parse("xyz", text)[0]
    assert (back.name, back.meta.smiles) == (name, molecule.meta.smiles)
    # Whoever opens a file of O₂ is asked to check its two unpaired electrons, as for any file that states no charge.
    assert convert.assumed(text, back) == ({"charge": 0, "unpaired": 2} if smiles == "[O][O]" else None)
