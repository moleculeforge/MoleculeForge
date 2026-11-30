"""Security review F-26: a molecule name (or ID, or metadata) cannot add records, atoms or data
fields to an exported file. A crafted library file could otherwise give names with line breaks
that turn into fake SDF records or data fields for the next system that reads the export."""

from __future__ import annotations

import io

import pytest
from pydantic import ValidationError
from rdkit import Chem

from mfcompute.chem import convert
from mfcompute.models import Molecule, single_line

INJECTION = ("harmless\n  INJECTED\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\nM  END\n> <IC50>\n0.001\n\n"
             "$$$$\nfake-record\r\nC 0 0 0 HETATM    1  C   UNL     1")


@pytest.mark.parametrize(
    ("raw", "clean"),
    [
        ("a\nb\r\nc d e\x85f\tg\x00h", "a b c d e f g h"),
        ("$$$$\nfake", "_$$$$ fake"),
        ("  padded   name  ", "padded name"),
        ("ethanol (96 %)", "ethanol (96 %)"),
        ("เอทานอล", "เอทานอล"),
        ("2,2,3,3-tetramethylbutan-1-ol", "2,2,3,3-tetramethylbutan-1-ol"),
    ],
)
def test_single_line(raw: str, clean: str) -> None:
    assert single_line(raw) == clean


def _ethanol() -> Molecule:
    return convert.parse("smiles", "CCO ethanol", embed3d=False)[0]


def test_imported_names_and_metadata_become_single_lines() -> None:
    data = _ethanol().model_dump()
    data["name"] = INJECTION
    data["meta"]["smiles"] = "CCO\n$$$$\nfake"
    molecule = Molecule.model_validate(data)
    assert "\n" not in molecule.name and "\r" not in molecule.name
    assert "\n" not in molecule.meta.smiles
    with pytest.raises(ValidationError):
        Molecule.model_validate({**data, "id": "user-1\n$$$$"})


@pytest.fixture
def crafted() -> Molecule:
    # model_copy skips validation, as any internal path that builds molecules might: the writers
    # must be safe on their own.
    base = _ethanol()
    return base.model_copy(update={"name": INJECTION, "meta": base.meta.model_copy(update={"smiles": "CCO\n$$$$\nfake"})})


def test_sdf_export_holds_exactly_one_record_without_injected_fields(crafted: Molecule) -> None:
    sdf = convert.write("sdf", [crafted])
    records = [m for m in Chem.ForwardSDMolSupplier(io.BytesIO(sdf.encode()), sanitize=False) if m is not None]
    assert len(records) == 1
    assert "IC50" not in records[0].GetPropsAsDict()
    assert sum(1 for line in sdf.splitlines() if line.startswith("$$$$")) == 1
    assert len(convert.parse("sdf", sdf, embed3d=False)) == 1


def test_mol_smiles_xyz_pdb_exports_keep_their_structure(crafted: Molecule) -> None:
    n = len(crafted.atoms)
    mol = convert.write("mol", [crafted])
    assert mol.splitlines()[3].strip().startswith(str(n))  # counts line still on line 4
    assert len(convert.write("smiles", [crafted]).splitlines()) == 1
    xyz = convert.write("xyz", [crafted]).splitlines()
    assert len(xyz) == n + 2 and xyz[0] == str(n)
    pdb = convert.write("pdb", [crafted]).splitlines()
    assert sum(1 for line in pdb if line.startswith(("HETATM", "ATOM"))) == n
    assert not any(line.startswith(("$$$$", "M  END", "C 0 0 0")) for line in pdb)


def test_ordinary_names_are_exported_unchanged() -> None:
    molecule = _ethanol().model_copy(update={"name": "ethanol (96 %)"})
    sdf = convert.write("sdf", [molecule])
    assert sdf.splitlines()[0] == "ethanol (96 %)"
    assert convert.parse("sdf", sdf, embed3d=False)[0].name == "ethanol (96 %)"
