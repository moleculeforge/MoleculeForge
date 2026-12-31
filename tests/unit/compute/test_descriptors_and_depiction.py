"""§9.1 descriptor math, 2D depiction (finite layouts, stereo wedges) and report rendering."""

from __future__ import annotations

import base64
import json
import re
from pathlib import Path

import pytest
from rdkit import Chem

from mfcompute.chem import convert, descriptors, report
from mfcompute.models import LibrarySaveParams, Molecule, WedgesParams

ROOT = Path(__file__).resolve().parents[3]
LIBRARY = json.loads((ROOT / "data" / "molecules" / "library.json").read_text(encoding="utf-8"))["molecules"]
ELEMENTS = {e["symbol"]: e["atomicMass"]["value"] for e in json.loads((ROOT / "data" / "elements.json").read_text())["elements"]}


@pytest.mark.parametrize("smiles", ["O", "CCO", "c1ccccc1", "Cn1cnc2c1c(=O)n(C)c(=O)n2C", "OC(=O)CC(O)(CC(=O)O)C(=O)O"])
def test_molecular_weight_is_the_sum_of_standard_atomic_weights(smiles: str) -> None:
    mol = Chem.AddHs(Chem.MolFromSmiles(smiles))
    expected = sum(ELEMENTS[a.GetSymbol()] for a in mol.GetAtoms())
    props = descriptors.compute_rdkit(mol)
    assert props["molecularWeight"]["value"] == pytest.approx(expected, abs=0.01)
    assert props["molecularWeight"]["unit"] == "g/mol"


@pytest.mark.parametrize(("smiles", "mass"), json.loads((ROOT / "tests" / "fixtures" / "weights.json").read_text(encoding="utf-8")))
def test_molar_masses_are_what_the_present_atomic_weights_add_up_to(smiles: str, mass: float) -> None:
    """RDKit's are older: selenium 78.96 for 78.971, germanium 72.61 for 72.630, sulfur 32.067 for 32.06, vanadium 50.944 for 50.9415. The web
    edition is held to the same list (tests/unit/lite/weights.test.ts). A labelled atom weighs what its isotope does."""
    molecule = convert.parse("smiles", smiles, embed3d=False)[0]
    assert descriptors.compute(molecule)["molecularWeight"]["value"] == pytest.approx(mass, abs=1e-4)


def test_every_descriptor_has_unit_key_and_method() -> None:
    props = descriptors.compute_rdkit(Chem.AddHs(Chem.MolFromSmiles("CC(=O)Oc1ccccc1C(=O)O")))
    for name, pv in props.items():
        assert "value" in pv and "unit" in pv and pv["method"], name


def test_formula_and_counts() -> None:
    props = descriptors.compute_rdkit(Chem.AddHs(Chem.MolFromSmiles("CC(=O)Oc1ccccc1C(=O)O")))
    assert props["formula"]["value"] == "C9H8O4"
    assert props["hBondDonors"]["value"] == 1 and props["hBondAcceptors"]["value"] == 4  # PubChem: 1 donor, 4 acceptors
    assert props["aromaticRingCount"]["value"] == 1


def test_library_layouts_are_finite_and_complete() -> None:
    for entry in LIBRARY:
        layout = entry["layout2d"]
        assert len(layout) == len(entry["molecule"]["atoms"]), entry["molecule"]["name"]
        assert all(abs(v) < 1e4 for xy in layout for v in xy), entry["molecule"]["name"]


def test_library_wedges_reproduce_every_stereocentre() -> None:
    """Reading the stored 2D layout + wedges with implicit hydrogens gives back the 3D CIP labels."""
    checked = 0
    for entry in LIBRARY:
        if not entry.get("wedges"):
            continue
        rd = convert.to_rdkit(Molecule.model_validate(entry["molecule"]))
        reference = Chem.Mol(rd)
        Chem.AssignStereochemistryFrom3D(reference)
        cip3d = {a.GetIdx(): a.GetProp("_CIPCode") for a in reference.GetAtoms() if a.HasProp("_CIPCode")}
        rw = Chem.RWMol()
        for atom in rd.GetAtoms():
            new = Chem.Atom(atom.GetAtomicNum())
            new.SetFormalCharge(atom.GetFormalCharge())
            new.SetNoImplicit(True)
            rw.AddAtom(new)
        wedges = {w["bond"]: w for w in entry["wedges"]}
        for bond in rd.GetBonds():
            i, j = bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()
            if bond.GetIdx() in wedges and wedges[bond.GetIdx()]["from"] == j:
                i, j = j, i
            rw.AddBond(i, j, bond.GetBondType())
            if bond.GetIdx() in wedges:
                rw.GetBondBetweenAtoms(i, j).SetBondDir(
                    Chem.BondDir.BEGINWEDGE if wedges[bond.GetIdx()]["kind"] == "wedge" else Chem.BondDir.BEGINDASH)
        conf = Chem.Conformer(rd.GetNumAtoms())
        for i, (x, y) in enumerate(entry["layout2d"]):
            conf.SetAtomPosition(i, (x, y, 0.0))
        conf.Set3D(False)
        rw.AddConformer(conf)
        flat = rw.GetMol()
        Chem.SanitizeMol(flat, catchErrors=True)
        heavy = [a.GetIdx() for a in flat.GetAtoms() if a.GetAtomicNum() != 1]
        skeletal = Chem.RemoveHs(flat)
        Chem.AssignChiralTypesFromBondDirs(skeletal)
        Chem.AssignStereochemistry(skeletal, cleanIt=True, force=True)
        cip2d = {heavy[a.GetIdx()]: a.GetProp("_CIPCode") for a in skeletal.GetAtoms() if a.HasProp("_CIPCode")}
        assert cip2d == cip3d, entry["molecule"]["name"]
        checked += 1
    assert checked >= 25


def test_achiral_cage_gets_no_wedges() -> None:
    adamantane = next(e for e in LIBRARY if e["molecule"]["name"] == "Adamantane")
    assert not adamantane.get("wedges")


def test_stereo_origin_classification() -> None:
    assert convert.parse("smiles", "C[C@H](N)C(=O)O")[0].meta.stereo == "defined"
    assert convert.parse("smiles", "CC(N)C(=O)O")[0].meta.stereo == "partial"
    assert convert.parse("smiles", "CCO")[0].meta.stereo == "none"


def test_wedge_params_are_validated() -> None:
    mol = convert.parse("smiles", "CCO")[0]
    with pytest.raises(ValueError):
        WedgesParams(molecule=mol, layout2d=[(0.0, 0.0)])
    with pytest.raises(ValueError):
        LibrarySaveParams(molecule=mol, wedges=[{"bond": 99, "kind": "wedge", "from": 0}])


def test_report_exports_markdown_and_pdf() -> None:
    from mfcompute.chem import geometry
    from mfcompute.jobs import JobContext

    rep = geometry.repair(convert.parse("smiles", "CC(=O)O", name="acetic acid")[0], refine="auto", force_field="auto", ctx=JobContext("r"))
    data = json.loads(json.dumps(rep, default=lambda o: o.model_dump(mode="json")))
    md = report.export(data, "markdown")
    assert md["filename"] == "acetic-acid-repair-report.md" and "# Repair report: acetic acid" in md["data"]
    pdf = report.export(data, "pdf", "th", {"title": "รายงานการซ่อมแซม"})
    raw = base64.b64decode(pdf["data"])
    assert raw.startswith(b"%PDF") and pdf["bytes"] == len(raw)


def test_report_file_name_keeps_non_latin_names() -> None:
    """A Thai molecule name keeps its vowel marks in the report's file name."""
    from mfcompute.chem.report import _slug

    assert _slug("กรดแอซีติก") == "กรดแอซีติก"
    assert _slug("Acetic acid / glacial") == "acetic-acid-glacial"
    assert _slug("") == "molecule"


def test_repair_methods_name_their_translations() -> None:
    """The engine's English is the English catalogue's, and every methods entry carries its keys."""
    from mfcompute.chem import geometry
    from mfcompute.jobs import JobContext

    en = json.loads((ROOT / "ui/src/locales/en/common.json").read_text(encoding="utf-8"))["repair"]
    assert {k: en["methodName"][k] for k in geometry.METHOD_NAMES} == geometry.METHOD_NAMES
    assert {k: en["reason"][k] for k in geometry.REASONS} == geometry.REASONS
    assert set(geometry.DETAILS) <= set(en["details"])
    # The same words as the catalogue's ICU messages formatted with these values.
    assert geometry.DETAILS["steps"]({"count": 1, "converged": True}) == "converged within 1 step"
    assert geometry.DETAILS["steps"]({"count": 5000, "converged": False}) == "not converged after 5000 steps"
    assert geometry.DETAILS["cycles"]({"count": 12, "converged": False}) == "12 cycles, not converged"
    assert geometry.DETAILS["corrections"]({"count": 0}) == "0 automatic corrections"
    assert geometry.DETAILS["skippedDft"]({"forceField": "MMFF94s"}) == en["details"]["skippedDft"].replace("{forceField}", "MMFF94s")
    for key in ("skippedXtb", "skippedForceField"):
        assert geometry.DETAILS[key]({}) == en["details"][key]

    rep = geometry.repair(convert.parse("smiles", "CC(=O)O", name="acetic acid")[0], refine="auto", force_field="auto", ctx=JobContext("r"))
    assert json.loads(json.dumps(rep["methods"])) == rep["methods"], "plain JSON values (no numpy booleans)"
    for m in rep["methods"]:
        assert m.get("methodKey") in geometry.METHOD_NAMES or m["method"] in ("GFN2-xTB", "MMFF94", "MMFF94s", "UFF"), m
        if m["details"]:
            assert m["details"] == geometry.DETAILS[m["detailsKey"]](m["detailsParams"]), m
    energy = rep["residualEnergy"]
    assert energy["kind"] in en["energy"] and energy["method"].startswith(energy["model"])


def test_report_prints_the_interface_wording_of_methods() -> None:
    """Translated method names, details and the energy note replace the engine's English, line for line."""
    data = {
        "status": "repaired", "molecule": {"name": "x"},
        "methods": [{"stage": "sanitize", "method": "M1", "details": "D1"}, {"stage": "perceive", "method": "M2", "details": ""}],
        "residualEnergy": {"value": -1.0, "unit": "Eh", "method": "GFN2-xTB total energy", "kind": "total", "model": "GFN2-xTB"},
    }
    strings = {"stageNames": {"sanitize": "Chemie wird geprüft"}, "methodNames": ["RDKit-Bereinigung", "RDKit-Hybridisierung"],
               "methodDetails": ["2 automatische Korrekturen", ""], "energyMethod": "Gesamtenergie mit GFN2-xTB"}
    md = report.export(data, "markdown", "de", strings)["data"]
    assert "1. **Chemie wird geprüft** — RDKit-Bereinigung (2 automatische Korrekturen)\n" in md
    assert "2. **perceive** — RDKit-Hybridisierung\n" in md
    assert "-1.000000 Eh (Gesamtenergie mit GFN2-xTB)" in md
    pdf = report.export(data, "pdf", "de", strings)
    assert base64.b64decode(pdf["data"]).startswith(b"%PDF")
    # Lists that do not line up with the report's methods are ignored: the engine's English stays.
    md = report.export(data, "markdown", "de", {"methodNames": ["only one"], "methodDetails": ["x"], "energyMethod": " "})["data"]
    assert "— M1 (D1)" in md and "— M2\n" in md and "only one" not in md and "(GFN2-xTB total energy)" in md


def test_report_writes_numbers_with_the_readers_decimal_mark() -> None:
    """Every number in the report takes the decimal mark the interface sends (its labels are in the reader's language
    too): 1,5400 Å in German, 1.5400 Å in English; never grouped, and "." for anything but "," or "."."""
    data = {
        "status": "repaired", "molecule": {"name": "x"}, "durationMs": 1234,
        "residualEnergy": {"value": -1.5, "unit": "Eh", "method": "GFN2-xTB total energy"},
        "rmsd": {"value": 0.0123},
        "changes": {
            "bonds": [{"atoms": [0, 1], "elements": ["C", "C"], "old": 1.6, "new": 1.54, "delta": -0.06, "unit": "Å", "rule": "r"}],
            "angles": [{"atoms": [0, 1, 2], "elements": ["H", "C", "C"], "old": 100.0, "new": 109.47, "delta": 9.47, "unit": "°", "rule": "r"}],
        },
        "geometryCheck": {
            "bondTable": [
                {"type": "C–C", "count": 1, "mean": 1.54, "min": 1.539, "max": 1.541, "reference": {"low": 1.39, "high": 1.69}, "withinRange": True},
                {"type": "C–N", "aromatic": True, "count": 2, "mean": 1.4, "min": 1.31, "max": 1.52, "reference": {"low": 1.27, "high": 1.41}, "withinRange": False},
            ],
            "angleTable": [{"element": "C", "class": "sp3", "count": 2, "mean": 125.25, "min": 120.5, "max": 130, "range": [97.4, 121.6], "withinRange": False}],
            "minNonBondedDistance": {"value": 2.512, "atoms": [0, 3]},
        },
    }
    md = report.export(data, "markdown", "de", {"decimal": ","})["data"]
    for text in ("-1,500000 Eh", "0,0123 Å", "1,6000 Å", "1,5400 Å", "-0,0600 Å", "100,00°", "109,47°", "+9,47°", "2,512 Å", "1234 ms",
                 # what is as expected by its mean alone, what is not with the smallest and the largest of its kind
                 "| C–C | 1 | 1,5400 Å | 1,39–1,69 Å | OK |", "| C–N (aromatic) | 2 | 1,4000 Å (1,3100–1,5200) | 1,27–1,41 Å | Check |",
                 "| ∠ C sp3 | 2 | 125,25° (120,50–130,00) | 97–122° | Check |"):
        assert text in md, text
    body = md.split("Computed offline")[0]  # the footer names the version, 2.0.0
    assert not re.search(r"\d\.\d", body), re.findall(r".{12}\d\.\d.{12}", body)
    english = report.export(data, "markdown", "en", {})["data"]
    assert "-1.500000 Eh" in english and "1.39–1.69 Å" in english and "+9.47°" in english
    assert report.export(data, "markdown", "en", {"decimal": "·"})["data"] == english
    assert base64.b64decode(report.export(data, "pdf", "de", {"decimal": ","})["data"]).startswith(b"%PDF")


def _poppler() -> str | None:
    """Poppler's pdftotext, if installed. Other builds (xpdf's, on GitHub's Windows machines) cannot read a PDF
    from standard input, write Latin-1 by default and extract CJK text their own way."""
    import shutil
    import subprocess

    tool = shutil.which("pdftotext")
    if tool is None:
        return None
    version = subprocess.run([tool, "-v"], capture_output=True, text=True, errors="replace")
    return tool if "poppler" in (version.stdout + version.stderr).lower() else None


def _pdftotext(tool: str, raw: bytes, *options: str) -> str:
    """The text pdftotext reads from a PDF, in UTF-8."""
    import subprocess
    import tempfile

    with tempfile.TemporaryDirectory() as tmp:
        pdf = Path(tmp) / "report.pdf"
        pdf.write_bytes(raw)
        done = subprocess.run([tool, "-enc", "UTF-8", *options, str(pdf), "-"], capture_output=True)
    assert done.returncode == 0, done.stderr.decode("utf-8", errors="replace")
    return done.stdout.decode("utf-8")


def _report_texts(lang: str) -> tuple[dict[str, str], str]:
    """A locale's report labels (as the UI sends them) and every text the PDF can show in it."""
    locales = ROOT / "ui" / "src" / "locales" / lang
    common = json.loads((locales / "common.json").read_text(encoding="utf-8"))
    labels = common["report"]
    issues = json.loads((locales / "issues.json").read_text(encoding="utf-8"))
    repair = common["repair"]
    texts = list(labels.values()) + list(issues["code"].values()) + list(issues["fix"].values())
    texts += [v for group in ("stage", "status", "methodName", "details", "energy") for v in repair[group].values()]
    return labels, "".join(texts)


def test_report_pdf_prints_every_interface_language() -> None:
    """Each character of each locale's report labels and messages goes to an embedded face that has it,
    and the PDF's text layer gives the words back.

    Latin (Vietnamese included) and Cyrillic come from IBM Plex Sans, Thai from IBM Plex Sans Thai, and
    Chinese, Japanese and Korean from IBM Plex Sans SC, JP and KR, Han characters in the report's own forms.
    """
    from mfcompute.chem import geometry
    from mfcompute.jobs import JobContext

    fonts = report._register_fonts()
    assert fonts.faces["sans"] != fonts.faces["thai"], "IBM Plex Sans is installed (scripts/fetch_engines.py --only fonts)"
    poppler = _poppler()
    rep = geometry.repair(convert.parse("smiles", "CC(=O)O", name="acetic acid")[0], refine="auto", force_field="auto", ctx=JobContext("r"))
    data = json.loads(json.dumps(rep, default=lambda o: o.model_dump(mode="json")))
    languages = sorted(p.name for p in (ROOT / "ui" / "src" / "locales").iterdir() if (p / "common.json").exists())
    assert len(languages) >= 12
    readers = [name.encode() for name in report._READER_CJK.values()]
    for lang in languages:
        labels, text = _report_texts(lang)
        language = lang.split("-")[0]
        primary, cjk = ("thai" if language == "th" else "sans"), (language if language in report._HAN_ORDER else "zh")
        for ch in sorted(set(text) - set(" \n{}#")):
            family = fonts.family(ch, primary, cjk)
            assert family in report._EMBEDDED, f"{lang}: {ch!r} (U+{ord(ch):04X}) needs a font the PDF reader supplies"
            assert ord(ch) in fonts.cmaps[family], f"{lang}: {ch!r} (U+{ord(ch):04X}) is not in {family}"
            order = report._cjk_order(ord(ch), cjk)
            if order and language in report._HAN_ORDER:
                assert family == order[0], f"{lang}: {ch!r} is printed in the {family} forms, not the {order[0]} ones"
        pdf = report.export(data, "pdf", lang, labels)
        raw = base64.b64decode(pdf["data"])
        assert raw.startswith(b"%PDF"), lang
        assert not [name for name in readers if name in raw], f"{lang}: the report uses a font the PDF reader supplies"
        if poppler:
            out = "".join(_pdftotext(poppler, raw).split())
            assert "\ufffd" not in out, f"{lang}: a character has no glyph in the face it was given"
            if language != "th":  # shaped Thai does not extract back to plain text
                assert "∠" in out, f"{lang}: the structure checks' angle sign"
                for key in ("title", "remainingIssues"):
                    assert "".join(labels[key].split()) in out, (lang, key)


def test_report_fonts_split_mixed_scripts() -> None:
    """A run of text in another script is wrapped in that script's face; the paragraph's own stays bare."""
    fonts = report._register_fonts()
    sans, thai = fonts.faces["sans"][0], fonts.faces["thai"][0]
    assert fonts.markup("Углерод <C>", primary="sans", cjk="zh", bold=False) == "Углерод &lt;C&gt;"
    assert fonts.markup("กรด acetic", primary="sans", cjk="zh", bold=False) == f'<font name="{thai}">กรด</font> acetic'
    assert fonts.markup("acetic กรด", primary="thai", cjk="zh", bold=False) == "acetic กรด"
    assert fonts.markup("酢酸 1", primary="sans", cjk="ja", bold=True) == '<font name="PlexSansJP-SemiBold">酢酸</font> 1'
    assert fonts.markup("아세트산", primary="sans", cjk="zh", bold=False) == '<font name="PlexSansKR">아세트산</font>'
    assert fonts.markup("Углерод", primary="thai", cjk="zh", bold=True) == f'<font name="{fonts.faces["sans"][1]}">Углерод</font>'
    assert fonts.family("한", "sans", "ja") == "ko" and fonts.family("か", "sans", "zh") == "ja"
    assert sans != thai


def test_report_han_characters_take_the_report_languages_forms_then_fall_back() -> None:
    """A Han character comes from the report language's face, else from the next embedded face that has it; only one
    that no embedded face has comes from the reader's font (within the BMP) or is kept as text in the report's face."""
    fonts = report._register_fonts()
    assert [fonts.family("酸", "sans", lang) for lang in ("zh", "ja")] == ["zh", "ja"]
    assert fonts.family("酸", "thai", "zh") == "zh"  # reports in other languages use the Chinese forms
    assert fonts.family("酸", "sans", "ko") == "ja"  # Plex Sans KR has no Hanja; the Japanese forms are closer to Korean ones
    assert fonts.family("这", "sans", "ja") == "zh" and fonts.family("这", "sans", "ko") == "zh"  # simplified Chinese only
    assert fonts.family("𠮷", "sans", "zh") == "ja"  # beyond the BMP, in Plex Sans JP only
    assert fonts.family("\uffe9", "sans", "ko") == "ko-reader"  # a halfwidth arrow: in no embedded face
    assert fonts.family("𫟷", "sans", "zh") == "zh"  # livermorium's Chinese name: in no face, and no reader's font reaches it


def test_report_reads_a_cjk_face_only_when_a_report_needs_it() -> None:
    """The CJK faces are 2.5-8.5 MB each: a report without Chinese, Japanese or Korean text reads none of them."""
    fonts = report._Fonts()
    fonts.markup("Acetic acid, C2H4O2 กรดอะซิติก", primary="sans", cjk="zh", bold=True)
    assert set(fonts.faces) == {"sans", "thai", "ja-reader", "ko-reader", "zh-reader"}
    assert fonts.family("乙", "sans", "zh") == "zh" and "zh" in fonts.faces and "ja" not in fonts.faces and "ko" not in fonts.faces


def test_report_prints_every_character_of_its_own_wording() -> None:
    """The report's own strings (the structure checks' ∠, units, arrows) print from an embedded face: a symbol that
    neither Plex Sans face has comes from a CJK face, an English report reading only the smallest of them."""
    import io
    import tokenize

    source = Path(report.__file__).read_text(encoding="utf-8")
    literals = "".join(tok.string for tok in tokenize.generate_tokens(io.StringIO(source).readline) if tok.type == tokenize.STRING)
    fonts = report._Fonts()
    for ch in sorted({c for c in literals if ord(c) > 127}):
        family = fonts.family(ch, "sans", "zh")
        assert family in report._EMBEDDED and ord(ch) in fonts.cmaps[family], f"{ch!r} (U+{ord(ch):04X}) has no glyph in {family}"
    fresh = report._Fonts()
    assert fresh.family("∠", "sans", "zh") == "ko" and "zh" not in fresh.faces and "ja" not in fresh.faces
    assert fresh.family("∠", "sans", "ja") == "ko"  # KR is loaded now: no other face is read for a symbol


def test_report_shapes_thai_and_leaves_cjk_unshaped() -> None:
    """Shaping places Thai marks; shaped CJK text would copy back wrong (子 as the Kangxi radical ⼦)."""
    fonts = report._register_fonts()
    assert fonts.shaped("acetic acid", "sans", "zh") and fonts.shaped("กรดอะซิติก", "thai", "zh")
    assert not fonts.shaped("乙酸分子", "sans", "zh")
    assert not fonts.shaped("酢酸 acetic", "thai", "ja")  # Latin in a Thai report's face is not Thai
    assert fonts.shaped("กรด 乙酸", "thai", "zh")  # misplaced Thai marks would show; the Chinese copies back nearly whole
    assert not fonts.shaped("กรด \uffe9", "thai", "zh")  # a reader's font cannot be shaped


def _report_text(lang: str, name: str, *, layout: bool = False) -> tuple[bytes, str]:
    """A PDF report for a molecule called ``name`` and what pdftotext reads from it."""
    poppler = _poppler()
    if poppler is None:
        pytest.skip("Poppler's pdftotext is not installed")
    data = {"status": "repaired", "molecule": {"name": name}, "methods": [{"stage": "sanitize", "method": "M1", "details": ""}],
            "residualEnergy": {"value": -1.0, "unit": "Eh", "method": "GFN2-xTB total energy", "kind": "total", "model": "GFN2-xTB"}}
    raw = base64.b64decode(report.export(data, "pdf", lang, {})["data"])
    return raw, _pdftotext(poppler, raw, *(["-layout"] if layout else []))


def test_report_pdf_gives_cjk_text_back_as_written() -> None:
    """The text layer holds the characters a CJK name was written with; decomposed Hangul is composed first, and
    a CJK compatibility ideograph becomes its unified twin, so both print from the embedded faces."""
    import unicodedata

    _, out = _report_text("zh-Hans", "乙酸分子")
    assert "乙酸分子" in "".join(out.split())  # 子 is U+5B50, not the Kangxi radical U+2F26
    raw, out = _report_text("ko", unicodedata.normalize("NFD", "아세트산") + " \uf900")
    flat = "".join(out.split())
    assert "아세트산" in flat and "\u8c48" in flat and "\uf900" not in flat
    assert not [name for name in report._READER_CJK.values() if name.encode() in raw]


@pytest.mark.parametrize(("lang", "name"), [("ja", "あ。" * 60), ("zh-Hans", "乙、" * 60)])
def test_report_pdf_breaks_chinese_and_japanese_lines_before_no_closing_punctuation(lang: str, name: str) -> None:
    """Every other character of the name (120, the most a report prints) is a mark that must not start a line;
    the title's lines hold 29 characters, so breaking between any two would start every other line with one."""
    _, out = _report_text(lang, name, layout=True)
    lines = [line.strip() for line in out.splitlines() if name[0] in line]
    assert len(lines) >= 4, "the name takes several lines"
    assert not [line for line in lines if line[0] in "。、"], lang
    assert "".join(out.split()).count(name[1]) == 60, "every mark is printed"


def test_report_without_the_cjk_faces_uses_the_readers_fonts(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Fonts fetched before 2.0 have no CJK faces: CJK text then comes from the reader's fonts, unshaped, as it did."""
    import shutil

    from mfcompute import paths

    (tmp_path / "fonts").mkdir()
    for family in ("sans", "thai"):
        for file in report._EMBEDDED[family][2:]:
            shutil.copyfile(paths.data_dir() / "fonts" / file, tmp_path / "fonts" / file)
    monkeypatch.setattr(paths, "data_dir", lambda: tmp_path)
    fonts = report._Fonts()
    assert fonts.family("酸", "sans", "ja") == "ja-reader" and fonts.family("한", "sans", "zh") == "ko-reader"
    assert fonts.family("𫟷", "sans", "zh") == "zh-reader"
    assert fonts.markup("酢酸", primary="sans", cjk="ja", bold=True) == f'<font name="{report._READER_CJK["ja"]}">酢酸</font>'
    assert not fonts.shaped("กรด 乙酸", "thai", "zh")
