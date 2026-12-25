#!/usr/bin/env python3
"""Check the game's chemistry against independent sources.

* the element and bond tables against the locked specification;
* the 100 benchmark formulas and scores against the locked specification;
* every catalogue structure as the shared TypeScript core sees it (formula, mass, rings, aromatic
  rings, R/S, E/Z) against RDKit;
* its 3D shape (bond lengths, angles, flat double bonds, room for every atom) with the workbench's checks;
* its functional groups, all sixteen kinds, against SMARTS patterns;
* its handedness and double bonds against the R, S, E and Z in its IUPAC name;
* identities against the workbench's own InChIKey-checked library where both know a molecule, and
  against the public databases for large molecules that the library does not have;
* one canonical hash per InChIKey.

Run from compute/:  uv run python ../scripts/chem_accuracy_verifier.py
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path

from rdkit import Chem, RDLogger
from rdkit.Chem import Descriptors, rdMolDescriptors

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_game_catalog import cip, faults, inchikey, to_rdkit

ROOT = Path(__file__).resolve().parent.parent
SPEC = ROOT / "docs" / "GAME_UPGRADE_SPEC_LOCKED.md"

# Benchmarks the specification lists without a molecular formula, by position (sources: PubChem records).
UNSTATED_FORMULAS = {
    61: "Cl2H6N2Pt", 93: "C35H34MgN4O5", 94: "C27H33N9O15P2", 96: "C37H67NO13", 97: "C34H36FeN4O4S2",
    98: "C21H21CoN6", 99: "C55H72MgN4O5",
}

# What the databases call the molecules that the workbench's library lacks and whose names do not describe them.
DATABASE_KEYS = {
    "cisplatin": "LXZZYRPGZAFOLE-UHFFFAOYSA-L",  # CHEBI:27899
    "lactose": "GUBGYTABKSRVRQ-DCSYEGIMSA-N",  # CHEBI:36218, the β form
    "heme-b": "KABFMIBPWCXCRK-RGGAHWMASA-L",  # CHEBI:17627
    "nadh": "BOPGDPNILDQYTO-NNYOXOHSSA-N",  # CHEBI:16908
    "chlorophyll-core": "ANWUQYTXRXCEMZ-NYABAGMLSA-L",  # CHEBI:16900, chlorophyllide a
    "fad": "VWWQXMAJTJZDQX-UYBVJOGSSA-N",  # CHEBI:16238
    "erythromycin": "ULGZDMOVFRHVEP-RWJQBGPGSA-N",  # CHEMBL532
    "heme-c": "XSWPXBWSKQRBRZ-CCWHGNGXSA-L",  # PubChem CID 444125
    "chlorophyll-a": "ATNHDLDRLWWWCB-AENOIHSZSA-M",  # CHEBI:18230
    "paclitaxel": "RCINICONZNJXQF-MZXODVADSA-N",  # CHEMBL428647
}

ACYL = "[#6]=[OX1]"
#: The sixteen groups of section 4.1 as patterns, each matching once for every time the group occurs.
GROUPS = {
    "HYDROXYL": [f"[#8X2H1;$([#8][#6]);!$([#8]{ACYL})]"],
    "ETHER": [f"[#8X2;!a;$([#8]([#6])[#6]);!$([#8]{ACYL})]"],
    "ALDEHYDE": ["[#6X3;$([#6](=[OX1])[#6]);H1]", "[#6X3H2]=[OX1]"],
    "KETONE": ["[#6X3;$([#6](=[OX1])([#6])[#6])]"],
    "CARBOXYL": ["[#8X2H1,#8X1-;$([#8][#6;!$([#6](~[#8])(~[#8])~[#8])]=[OX1])]"],
    "ESTER": [f"[#8X2;$([#8]([#6]){ACYL})]"],
    "AMINE": [f"[#7;!a;$([#7][#6]);!$([#7]{ACYL});!$([#7][SX4](=O)=O);!$([#7]=*);!$([#7]#*);!$([#7]->*)]"],
    "AMIDE": ["[#6X3;$([#6](=[OX1])[#7])]"],
    "NITRILE": ["[#7X1;$([#7]#[#6])]"],
    "NITRO": ["[#7+;$([#7](=O)[O-])]"],
    "THIOL": ["[#16X2H1;$([#16][#6])]", "[#16X2]-[#16X2]"],
    "SULFONYL": ["[#16X4;$([#16](=O)(=O)[#7,#8X2,#8-])]"],
    "PHOSPHATE": ["[#15;$([#15](=O)(O)(O)O)]"],
    "ORGANOHALIDE": ["[F,Cl,Br,I;$(*[#6])]"],
    "ALKENE": ["[#6]=,#[#6]"],
    "METAL_CHELATE": ["[Mg,Fe,Co,Pt;!D0;!D1]"],
}


#: "(2R,3S,4R)", "(E)" or "(3aS,4S,6aR)" in a name, but not "(17β)" or "(SP-4-2)".
DESCRIPTORS = re.compile(r"\(((?:\d+[a-z]?'*)?[RSEZ](?:,(?:\d+[a-z]?'*)?[RSEZ])*)\)")


def descriptors(name: str) -> Counter[str]:
    """How many centres and double bonds the name says are R, S, E and Z."""
    return Counter(part[-1] for found in DESCRIPTORS.findall(name) for part in found.split(","))


def groups_of(mol: Chem.Mol) -> dict[str, int]:
    bare = Chem.RemoveHs(mol)
    counts = {group: sum(len(bare.GetSubstructMatches(Chem.MolFromSmarts(p))) for p in patterns) for group, patterns in GROUPS.items()}
    return {group: n for group, n in counts.items() if n}


def spec_benchmarks() -> list[tuple[int, str, str, int]]:
    """(number, name, formula, score) from section 4.2."""
    text = SPEC.read_text(encoding="utf-8").split("### 4.2", 1)[1].split("## Section 5", 1)[0]
    out = []
    for number, body, score in re.findall(r"\((\d{2,3})\) (.+?): (?:Masterpiece: )?\**`([\d,]+)`", text):
        maths = re.findall(r"\$(.+?)\$", body)
        formula = re.sub(r"\\text\{(.*?)\}|[_{}\\]", r"\1", maths[-1]) if maths else ""
        out.append((int(number), re.sub(r"\s*\$.*?\$", "", body).strip(), formula, int(score.replace(",", ""))))
    return out


def hill(formula: str) -> str:
    counts: dict[str, int] = {}
    for symbol, n in re.findall(r"([A-Z][a-z]?)(\d*)", formula):
        counts[symbol] = counts.get(symbol, 0) + int(n or 1)
    order = sorted(counts, key=lambda s: ("0" if s == "C" else "1" if s == "H" else "2" + s) if "C" in counts else s)
    return "".join(s + (str(counts[s]) if counts[s] > 1 else "") for s in order)


def spec_elements() -> dict[str, tuple[int, float, float | None, float, str]]:
    text = SPEC.read_text(encoding="utf-8").split("### 3.1", 1)[1].split("### 3.2", 1)[0]
    out = {}
    for line in text.splitlines():
        cells = [c.strip().strip("`") for c in line.strip().strip("|").split("|")]
        if len(cells) == 8 and cells[0].isdigit():
            out[cells[1]] = (int(cells[0]), float(cells[3]), None if cells[4] == "—" else float(cells[4]), float(cells[5]), cells[7])
    return out


def spec_enthalpies() -> list[int]:
    text = SPEC.read_text(encoding="utf-8").split("### 3.2", 1)[1].split("### 3.3", 1)[0]
    return sorted(int(v) for v in re.findall(r"\| `(\d+)`", text))


def main() -> int:
    RDLogger.DisableLog("rdApp.*")
    problems: list[str] = []
    done = subprocess.run(["node", "--no-warnings", str(ROOT / "scripts" / "chem_facts.ts")], capture_output=True, text=True, check=True)
    facts = json.loads(done.stdout)
    structures = json.loads((ROOT / "shared/data/structures.json").read_text(encoding="utf-8"))
    catalog = {e["key"]: e for e in json.loads((ROOT / "shared/data/catalog.json").read_text(encoding="utf-8"))}

    expected = spec_elements()
    if len(expected) != 28 or len(facts["elements"]) != 28:
        problems.append(f"element table: specification has {len(expected)}, game has {len(facts['elements'])}")
    for e in facts["elements"]:
        if expected.get(e["symbol"]) != (e["z"], e["weight"], e["en"], e["radius"], e["color"]):
            problems.append(f"element {e['symbol']} differs from the specification")
    if sorted(b["kj"] for b in facts["enthalpies"]) != spec_enthalpies():
        problems.append("bond enthalpies differ from the specification")

    benchmarks = [e for e in catalog.values() if e["benchmark"]]
    listed = spec_benchmarks()
    if len(listed) != 100 or len(benchmarks) != 100:
        problems.append(f"benchmarks: specification lists {len(listed)}, catalogue has {len(benchmarks)}")
    for (number, name, formula, score), entry in zip(listed, benchmarks, strict=False):
        want = UNSTATED_FORMULAS.get(number, hill(formula))
        if entry["score"] != score or hill(entry["formula"]) != want:
            problems.append(f"benchmark {number} {name}: {entry['key']} is {entry['formula']} / {entry['score']}, specification says {want} / {score}")

    hashes: dict[str, str] = {}
    for m in facts["molecules"]:
        key = m["key"]
        if not m["ok"]:
            problems.append(f"{key}: invalid {m['issues']}")
            continue
        mol = to_rdkit(structures[key])
        complexed = any(b.GetBondType() == Chem.BondType.DATIVE for b in mol.GetBonds())
        centres, doubles = cip(mol)
        centres = [c for c in centres if mol.GetAtomWithIdx(int(c[:-1])).GetAtomicNum() == 6]
        checks = {
            "formula": (hill(m["formula"]), hill(rdMolDescriptors.CalcMolFormula(mol))),
            "R/S": (sorted(c for c in m["centers"] if c[-1] in "RS" and "cis" not in c and "trans" not in c), sorted(centres)),
            "rings": (m["rings"], sorted(len(r) for r in Chem.GetSSSR(mol))),
        }
        if not complexed:  # delocalisation through a metal is outside RDKit's model
            checks["E/Z"] = (m["doubles"], doubles)
            checks["aromatic rings"] = (m["aromaticRings"], sum(all(mol.GetAtomWithIdx(i).GetIsAromatic() for i in r) for r in mol.GetRingInfo().AtomRings()))
        checks["groups"] = (catalog[key]["groups"], groups_of(mol))
        for what, (ours, theirs) in checks.items():
            if ours != theirs:
                problems.append(f"{key}: {what} {ours}, RDKit {theirs}")
        problems += [f"{key}: {fault}" for fault in faults(mol)]
        # A name may leave some to its parent (cholestane, L-glutamic acid), so it states at most what the structure has.
        stated, drawn = descriptors(catalog[key]["iupac"]), Counter([c[-1] for c in centres] + doubles)
        if stated - drawn:
            problems.append(f"{key}: the name says {dict(stated)}, the structure is {dict(drawn)}")
        if abs(m["mw"] - Descriptors.MolWt(mol)) > 0.02 + 1e-4 * m["mw"]:
            problems.append(f"{key}: molar mass {m['mw']:.3f}, RDKit {Descriptors.MolWt(mol):.3f}")
        if catalog[key]["hash"] != m["hash"]["full"]:
            problems.append(f"{key}: catalog.json is stale; run scripts/build_game_catalog.py")
        if catalog[key]["inchikey"] != inchikey(mol):
            problems.append(f"{key}: InChIKey differs from the catalogue")
        if m["hash"]["full"] in hashes:
            problems.append(f"{key} and {hashes[m['hash']['full']]} share a canonical hash")
        hashes[m["hash"]["full"]] = key

    library = json.loads((ROOT / "data/molecules/library.json").read_text(encoding="utf-8"))["molecules"]
    known = {m["molecule"]["name"].lower(): m["molecule"]["meta"]["inchikey"] for m in library}
    shared = 0
    for key, identity in DATABASE_KEYS.items():
        if catalog[key]["inchikey"] != identity:
            problems.append(f"{key}: InChIKey {catalog[key]['inchikey']}, the databases have {identity}")
    for e in catalog.values():
        names = {e["en"].lower(), re.sub(r"\s*\(.*\)", "", e["en"]).lower(), e["key"].replace("-", " ")}
        for name in names & known.keys():
            shared += 1
            if known[name] != e["inchikey"]:
                problems.append(f"{e['key']}: InChIKey {e['inchikey']}, workbench library has {known[name]} for {name}")

    print(f"{len(facts['molecules'])} structures, {len(listed)} benchmarks, 28 elements, {len(facts['enthalpies'])} bonds, {shared} identities shared with the workbench library")
    for problem in problems:
        print("MISMATCH", problem)
    print("chemistry verified" if not problems else f"{len(problems)} mismatches")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
