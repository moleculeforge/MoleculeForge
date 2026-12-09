"""§9.1 descriptor math, 2D depiction (finite layouts, stereo wedges) and report rendering."""

from __future__ import annotations

import base64
import json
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
    """Each character of each locale's report labels and messages goes to a face that has it.

    Latin (Vietnamese included) and Cyrillic come from IBM Plex Sans, Thai from IBM Plex Sans Thai,
    Chinese, Japanese and Korean from the readers' standard CJK fonts in the report's own forms.
    """
    import shutil
    import subprocess

    from mfcompute.chem import geometry
    from mfcompute.jobs import JobContext

    fonts = report._register_fonts()
    assert fonts.faces["sans"] != fonts.faces["thai"], "IBM Plex Sans is installed (scripts/fetch_engines.py --only fonts)"
    rep = geometry.repair(convert.parse("smiles", "CC(=O)O", name="acetic acid")[0], refine="auto", force_field="auto", ctx=JobContext("r"))
    data = json.loads(json.dumps(rep, default=lambda o: o.model_dump(mode="json")))
    languages = sorted(p.name for p in (ROOT / "ui" / "src" / "locales").iterdir() if (p / "common.json").exists())
    assert len(languages) >= 12
    for lang in languages:
        labels, text = _report_texts(lang)
        language = lang.split("-")[0]
        primary, cjk = ("thai" if language == "th" else "sans"), (language if language in report._CJK else "zh")
        for ch in sorted(set(text) - set(" \n{}#")):
            family = fonts.family(ch, primary, cjk)
            if family in report._CJK:
                assert family == cjk or family in ("ja", "ko"), (lang, ch)
            else:
                assert ord(ch) in fonts.cmaps[family], f"{lang}: {ch!r} (U+{ord(ch):04X}) is not in {family}"
        pdf = report.export(data, "pdf", lang, labels)
        raw = base64.b64decode(pdf["data"])
        assert raw.startswith(b"%PDF"), lang
        if language in report._CJK:
            assert report._CJK[language].encode() in raw, f"{lang}: the report uses the {language} CJK font"
        elif language != "th" and shutil.which("pdftotext"):  # shaped Thai does not extract back to plain text
            out = subprocess.run(["pdftotext", "-", "-"], input=raw, capture_output=True, check=True).stdout.decode("utf-8")
            assert labels["title"] in out and labels["remainingIssues"] in out, lang


def test_report_fonts_split_mixed_scripts() -> None:
    """A run of text in another script is wrapped in that script's face; the paragraph's own stays bare."""
    fonts = report._register_fonts()
    sans, thai, ja = fonts.faces["sans"][0], fonts.faces["thai"][0], report._CJK["ja"]
    assert fonts.markup("Углерод <C>", primary="sans", cjk="zh", bold=False) == "Углерод &lt;C&gt;"
    assert fonts.markup("กรด acetic", primary="sans", cjk="zh", bold=False) == f'<font name="{thai}">กรด</font> acetic'
    assert fonts.markup("acetic กรด", primary="thai", cjk="zh", bold=False) == "acetic กรด"
    assert fonts.markup("酢酸 1", primary="sans", cjk="ja", bold=True) == f'<font name="{ja}">酢酸</font> 1'
    assert fonts.markup("Углерод", primary="thai", cjk="zh", bold=True) == f'<font name="{fonts.faces["sans"][1]}">Углерод</font>'
    assert fonts.family("漢", "sans", "ko") == "ko" and fonts.family("한", "sans", "ja") == "ko" and fonts.family("か", "sans", "zh") == "ja"
    assert sans != thai
