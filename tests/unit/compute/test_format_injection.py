"""Security review F-26: a molecule name (or ID, or metadata) cannot add records, atoms or data
fields to an exported file. A crafted library file could otherwise give names with line breaks
that turn into fake SDF records or data fields for the next system that reads the export."""

from __future__ import annotations

import io
import re

import pytest
from pydantic import ValidationError
from rdkit import Chem

from mfcompute.chem import convert
from mfcompute.models import MAX_NAME, Molecule, molecule_name, single_line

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


@pytest.mark.parametrize(
    ("raw", "title"),
    [
        ("@/home/user/.ssh/id_rsa/N", "/home/user/.ssh/id_rsa/N"),  # "@file" would include the file
        ("aspirin ! draft", "aspirin draft"),  # "!" would comment out the rest
        ("#P HF/STO-3G", "P HF/STO-3G"),
        ("--Link1--", "Link1--"),
        ("a\\b\x07c", "a b c"),
        ("2-propanol_opt", "2-propanol_opt"),
        ("น้ำ (water)", "น้ำ (water)"),
        ("@ # !", "MoleculeForge calculation"),
        ("", "MoleculeForge calculation"),
    ],
)
def test_gaussian_title_line(raw: str, title: str) -> None:
    from mfcompute.qc.gaussian_io import title_line

    assert title_line(raw) == title


def test_gaussian_input_title_is_plain_text() -> None:
    """Gaussian's input reference asks titles to avoid @ # ! - _ \\ and control characters: at the start
    of a line "@" includes a file, "!" starts a comment, "#" a route. A molecule's name reaches the
    title section as one line of plain text, and the input keeps its sections."""
    from mfcompute.qc import gaussian_io
    from mfcompute.qc.scf import Settings

    settings = Settings.from_payload({"method": "HF", "basis": "STO-3G", "stable": False})  # one job step
    water = [[0.0, 0.0, 0.1173], [0.0, 0.7572, -0.4692], [0.0, -0.7572, -0.4692]]
    text = gaussian_io.write_input(["O", "H", "H"], water, settings, {"type": "energy"},
                                   title="@/etc/passwd\n#P MP2 ! --Link1--")
    route, title, molecule, *_ = text.split("\n\n")
    assert route.startswith("#P HF/STO-3G") and "\n" not in route
    assert title == "/etc/passwd P MP2 --Link1--"
    assert molecule.splitlines()[0] == "0 1" and len(molecule.splitlines()) == 4
    assert not any(line.lstrip().startswith(("@", "!", "--")) for line in text.splitlines())


# A file's title line can be longer than a name may be: extended XYZ puts its metadata there.
LONG_TITLE = ('Lattice="10.0 0.0 0.0 0.0 10.0 0.0 0.0 0.0 10.0" Properties=species:S:1:pos:R:3:forces:R:3 '
              + "energy=-76.4 " * 20 + 'pbc="F F F"')


def test_long_titles_are_cut_short_not_refused() -> None:
    assert len(LONG_TITLE) > MAX_NAME
    xyz = f"3\n{LONG_TITLE}\nO 0 0 0.117\nH 0 0.757 -0.467\nH 0 -0.757 -0.467\n"
    atom = "    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0"
    sdf = f"{LONG_TITLE}\n  test\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n{atom}\nM  END\n$$$$\n"
    for fmt, data in (("xyz", xyz), ("sdf", sdf), ("smiles", f"CCO {LONG_TITLE}")):
        (molecule,) = convert.parse(fmt, data, embed3d=False)
        assert len(molecule.name) == MAX_NAME and molecule.name.endswith("…"), fmt
        assert LONG_TITLE.startswith(molecule.name[:-1]), fmt


@pytest.mark.parametrize(
    ("raw", "kept"),
    [
        ("x" * MAX_NAME, "x" * MAX_NAME),
        ("x" * (MAX_NAME + 1), "x" * (MAX_NAME - 1) + "…"),
        ("word " * 100, ("word " * 51).strip() + "…"),  # no space left before the "…"
        ("ก" * 300, "ก" * (MAX_NAME - 1) + "…"),  # characters, not bytes
        ("", ""),
    ],
)
def test_molecule_name(raw: str, kept: str) -> None:
    assert molecule_name(raw) == kept
    assert Molecule.model_validate({"id": "m", "name": raw}).name == kept


def test_a_built_molecule_takes_any_name() -> None:
    # A docked complex is named after both molecules, each of which may be MAX_NAME long.
    mol = Chem.MolFromSmiles("C")
    name = f"{'r' * MAX_NAME} + {'l' * MAX_NAME}"
    assert len(convert.from_rdkit(mol, name=name).name) == MAX_NAME
    with pytest.raises(ValidationError):
        Molecule.model_validate({"id": "m", "name": 42})


CRAFTED_NAME = "![x](https://tracker.example/p.png) <img src=x onerror=alert(1)> [click](javascript:alert(1)) `c` *b* a|b"
CRAFTED_ESCAPED = ("!\\[x\\](https://tracker.example/p.png) \\<img src=x onerror=alert(1)\\> "
                   "\\[click\\](javascript:alert(1)) \\`c\\` \\*b\\* a\\|b")


def test_report_markdown_keeps_a_crafted_name_literal() -> None:
    """A name read from a file cannot add an image (loaded from elsewhere wherever the report is
    previewed), a link, raw HTML, code or a table cell to the Markdown report: CommonMark reads a
    backslash-escaped character literally. The web edition escapes the same (server.test.ts)."""
    from mfcompute.chem import report

    md = report.export({"molecule": {"name": CRAFTED_NAME}, "changes": {"addedAtoms": [{"atom": 0, "element": "<b>"}]}},
                       "markdown")["data"]
    assert md.splitlines()[0] == f"# Repair report: {CRAFTED_ESCAPED}"
    assert f"| Molecule | {CRAFTED_ESCAPED} |" in md.splitlines()
    for active in ("![", r"(?<!\\)<img", r"(?<!\\)\[click", r"(?<!\\)<b>"):
        assert re.search(re.escape(active) if active == "![" else active, md) is None, active
