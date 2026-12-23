#!/usr/bin/env python3
"""Build the 3D builder's fragment library (ui/src/features/canvas/fragments3d.json).

Each fragment is a SMILES with one attachment point, ``[*]``. The script turns the attachment point
into a hydrogen (the *leaving* hydrogen: attaching the fragment replaces it, and the hydrogen it is
attached to, with a bond), adds the other hydrogens, embeds the molecule with ETKDGv3 (fixed seed) and
minimises it with MMFF94s, so every fragment arrives with a force-field equilibrium geometry and the
builder never needs the compute engine to place one (MoleculeForge Lite has none). It also writes a
2D depiction of the heavy atoms for the palette's preview. Bond orders are Kekulé, so the builder's
valence arithmetic is exact; the editor's validation perceives aromaticity as usual.

Checks: every SMILES parses, embeds and converges; the amino acids are the L forms (CIP labels); each
leaving hydrogen has exactly one neighbour. Run from compute/ (RDKit from the sidecar's environment):

    uv run python ../scripts/build_fragments3d.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from rdkit import Chem, rdBase
from rdkit.Chem import AllChem, rdCIPLabeler, rdDepictor

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "ui" / "src" / "features" / "canvas" / "fragments3d.json"
SEED = 0x5EED

# (key, category, SMILES with one [*]); keys name the fragments in the interface (canvas.fragment.<key>).
FRAGMENTS: list[tuple[str, str, str]] = [
    # Rings: [*] marks the default attachment position; the palette lets the user pick another one.
    ("benzene", "rings", "[*]c1ccccc1"),
    ("pyridine", "rings", "[*]c1ccccn1"),
    ("pyrimidine", "rings", "[*]c1ncccn1"),
    ("pyrrole", "rings", "[*]c1ccc[nH]1"),
    ("furan", "rings", "[*]c1ccco1"),
    ("thiophene", "rings", "[*]c1cccs1"),
    ("imidazole", "rings", "[*]c1ncc[nH]1"),
    ("naphthalene", "rings", "[*]c1cccc2ccccc12"),
    ("indole", "rings", "[*]c1c[nH]c2ccccc12"),
    ("cyclopropane", "rings", "[*]C1CC1"),
    ("cyclobutane", "rings", "[*]C1CCC1"),
    ("cyclopentane", "rings", "[*]C1CCCC1"),
    ("cyclohexane", "rings", "[*]C1CCCCC1"),
    ("cycloheptane", "rings", "[*]C1CCCCCC1"),
    # Functional groups, attached by their first atom.
    ("methyl", "groups", "[*]C"),
    ("ethyl", "groups", "[*]CC"),
    ("isopropyl", "groups", "[*]C(C)C"),
    ("tertButyl", "groups", "[*]C(C)(C)C"),
    ("vinyl", "groups", "[*]C=C"),
    ("ethynyl", "groups", "[*]C#C"),
    ("hydroxyl", "groups", "[*]O"),
    ("methoxy", "groups", "[*]OC"),
    ("amino", "groups", "[*]N"),
    ("dimethylamino", "groups", "[*]N(C)C"),
    ("nitro", "groups", "[*][N+](=O)[O-]"),
    ("cyano", "groups", "[*]C#N"),
    ("formyl", "groups", "[*]C=O"),
    ("acetyl", "groups", "[*]C(C)=O"),
    ("carboxyl", "groups", "[*]C(=O)O"),
    ("methoxycarbonyl", "groups", "[*]C(=O)OC"),
    ("carbamoyl", "groups", "[*]C(N)=O"),
    ("trifluoromethyl", "groups", "[*]C(F)(F)F"),
    ("thiol", "groups", "[*]S"),
    ("methylthio", "groups", "[*]SC"),
    ("methylsulfonyl", "groups", "[*]S(C)(=O)=O"),
    # Amino acids (neutral, L), attached by the amino nitrogen.
    ("glycine", "biomolecules", "[*]NCC(=O)O"),
    ("alanine", "biomolecules", "[*]N[C@@H](C)C(=O)O"),
    ("valine", "biomolecules", "[*]N[C@@H](C(C)C)C(=O)O"),
    ("leucine", "biomolecules", "[*]N[C@@H](CC(C)C)C(=O)O"),
    ("isoleucine", "biomolecules", "[*]N[C@@H]([C@@H](C)CC)C(=O)O"),
    ("proline", "biomolecules", "[*]N1CCC[C@H]1C(=O)O"),
    ("phenylalanine", "biomolecules", "[*]N[C@@H](Cc1ccccc1)C(=O)O"),
    ("tryptophan", "biomolecules", "[*]N[C@@H](Cc1c[nH]c2ccccc12)C(=O)O"),
    ("methionine", "biomolecules", "[*]N[C@@H](CCSC)C(=O)O"),
    ("serine", "biomolecules", "[*]N[C@@H](CO)C(=O)O"),
    ("threonine", "biomolecules", "[*]N[C@@H]([C@H](O)C)C(=O)O"),
    ("cysteine", "biomolecules", "[*]N[C@@H](CS)C(=O)O"),
    ("tyrosine", "biomolecules", "[*]N[C@@H](Cc1ccc(O)cc1)C(=O)O"),
    ("asparagine", "biomolecules", "[*]N[C@@H](CC(N)=O)C(=O)O"),
    ("glutamine", "biomolecules", "[*]N[C@@H](CCC(N)=O)C(=O)O"),
    ("asparticAcid", "biomolecules", "[*]N[C@@H](CC(=O)O)C(=O)O"),
    ("glutamicAcid", "biomolecules", "[*]N[C@@H](CCC(=O)O)C(=O)O"),
    ("lysine", "biomolecules", "[*]N[C@@H](CCCCN)C(=O)O"),
    ("arginine", "biomolecules", "[*]N[C@@H](CCCNC(N)=N)C(=O)O"),
    ("histidine", "biomolecules", "[*]N[C@@H](Cc1c[nH]cn1)C(=O)O"),
    # Nucleobases, attached by the nitrogen that bonds to the sugar (N9 of purines, N1 of pyrimidines).
    ("adenine", "biomolecules", "[*]n1cnc2c(N)ncnc12"),
    ("guanine", "biomolecules", "[*]n1cnc2c1nc(N)[nH]c2=O"),
    ("cytosine", "biomolecules", "[*]N1C=CC(N)=NC1=O"),
    ("thymine", "biomolecules", "[*]N1C=C(C)C(=O)NC1=O"),
    ("uracil", "biomolecules", "[*]N1C=CC(=O)NC1=O"),
]

# CIP labels of the L amino acids' stereocentres, by atom index in the SMILES above.
L_FORMS: dict[str, dict[int, str]] = {
    "alanine": {2: "S"}, "valine": {2: "S"}, "leucine": {2: "S"}, "isoleucine": {2: "S", 3: "S"},
    "proline": {5: "S"}, "phenylalanine": {2: "S"}, "tryptophan": {2: "S"}, "methionine": {2: "S"},
    "serine": {2: "S"}, "threonine": {2: "S", 3: "R"}, "cysteine": {2: "R"}, "tyrosine": {2: "S"},
    "asparagine": {2: "S"}, "glutamine": {2: "S"}, "asparticAcid": {2: "S"}, "glutamicAcid": {2: "S"},
    "lysine": {2: "S"}, "arginine": {2: "S"}, "histidine": {2: "S"},
}
ORDER = {Chem.BondType.SINGLE: 1, Chem.BondType.DOUBLE: 2, Chem.BondType.TRIPLE: 3}


def _attach_outwards(mol: Chem.Mol, leaving: int) -> None:
    """On a saturated ring, let the leaving hydrogen be the one of the two on its atom that points away from the ring: what
    is attached there gets the roomier, equatorial position."""
    holder = mol.GetAtomWithIdx(leaving).GetNeighbors()[0]
    if not holder.IsInRing():
        return
    conf = mol.GetConformer()
    at = conf.GetPositions()
    outwards = at[holder.GetIdx()] - at.mean(axis=0)
    pair = [n.GetIdx() for n in holder.GetNeighbors() if n.GetAtomicNum() == 1]
    best = max(pair, key=lambda h: float((at[h] - at[holder.GetIdx()]) @ outwards))
    conf.SetAtomPosition(leaving, at[best].tolist())
    conf.SetAtomPosition(best, at[leaving].tolist())


def build(key: str, category: str, smiles: str) -> dict[str, object]:
    mol = Chem.MolFromSmiles(smiles)
    if mol is None:
        raise SystemExit(f"{key}: SMILES does not parse")
    dummies = [a.GetIdx() for a in mol.GetAtoms() if a.GetAtomicNum() == 0]
    if len(dummies) != 1 or mol.GetAtomWithIdx(dummies[0]).GetDegree() != 1:
        raise SystemExit(f"{key}: needs exactly one [*] with one neighbour")
    for atom in mol.GetAtoms():
        atom.SetIntProp("orig", atom.GetIdx())
    # The 2D preview: heavy atoms and the attachment point, before it becomes a hydrogen.
    flat = Chem.Mol(mol)
    rdDepictor.SetPreferCoordGen(True)
    rdDepictor.Compute2DCoords(flat)
    xy = {a.GetIntProp("orig"): flat.GetConformer().GetAtomPosition(a.GetIdx()) for a in flat.GetAtoms()}

    for idx, label in L_FORMS.get(key, {}).items():
        rdCIPLabeler.AssignCIPLabels(mol)
        got = mol.GetAtomWithIdx(idx).GetPropsAsDict().get("_CIPCode")
        if got != label:
            raise SystemExit(f"{key}: atom {idx} is {got}, the L form is {label}")

    leaving = mol.GetAtomWithIdx(dummies[0])
    leaving.SetAtomicNum(1)
    leaving.SetNoImplicit(True)
    Chem.SanitizeMol(mol)
    mol = Chem.AddHs(mol)
    params = AllChem.ETKDGv3()
    params.randomSeed = SEED
    if AllChem.EmbedMolecule(mol, params) != 0:
        raise SystemExit(f"{key}: embedding failed")
    props = AllChem.MMFFGetMoleculeProperties(mol, mmffVariant="MMFF94s")
    if props is None:
        raise SystemExit(f"{key}: MMFF94s has no parameters")
    ff = AllChem.MMFFGetMoleculeForceField(mol, props)
    if ff.Minimize(maxIts=5000) != 0:
        raise SystemExit(f"{key}: MMFF94s did not converge")
    Chem.Kekulize(mol, clearAromaticFlags=True)
    _attach_outwards(mol, dummies[0])

    # Heavy atoms in SMILES order, then the leaving hydrogen, then the other hydrogens.
    heavy = [a.GetIdx() for a in mol.GetAtoms() if a.GetAtomicNum() > 1]
    others = [a.GetIdx() for a in mol.GetAtoms() if a.GetAtomicNum() == 1 and a.GetIdx() != dummies[0]]
    order = [*heavy, dummies[0], *others]
    new = {old: i for i, old in enumerate(order)}
    conf = mol.GetConformer()
    centre = [sum(conf.GetAtomPosition(i)[k] for i in order) / len(order) for k in range(3)]
    atoms = []
    for old in order:
        atom = mol.GetAtomWithIdx(old)
        p = conf.GetAtomPosition(old)
        entry: list[object] = [atom.GetSymbol(), *(round(p[k] - centre[k], 4) for k in range(3))]
        if atom.GetFormalCharge():
            entry.append(atom.GetFormalCharge())
        atoms.append(entry)
    bonds = sorted([min(new[b.GetBeginAtomIdx()], new[b.GetEndAtomIdx()]), max(new[b.GetBeginAtomIdx()], new[b.GetEndAtomIdx()]),
                    ORDER[b.GetBondType()]] for b in mol.GetBonds())
    attach = new[dummies[0]]
    if sum(1 for b in bonds if attach in b[:2]) != 1:
        raise SystemExit(f"{key}: the leaving hydrogen must have one neighbour")
    # 2D: heavy atoms and the leaving hydrogen (the attachment point), y up, centred.
    pts = [xy[mol.GetAtomWithIdx(old).GetIntProp("orig")] for old in [*heavy, dummies[0]]]
    cx = sum(p.x for p in pts) / len(pts)
    cy = sum(p.y for p in pts) / len(pts)
    layout = [[round(p.x - cx, 3), round(p.y - cy, 3)] for p in pts]
    return {"key": key, "category": category, "smiles": smiles, "atoms": atoms, "bonds": bonds, "attach": attach,
            "heavy": len(heavy), "layout": layout}


def main() -> int:
    keys = [k for k, *_ in FRAGMENTS]
    if len(set(keys)) != len(keys):
        raise SystemExit("duplicate fragment keys")
    fragments = [build(*f) for f in FRAGMENTS]
    payload = {
        "source": f"RDKit {rdBase.rdkitVersion}: ETKDGv3 (seed {SEED:#x}) + MMFF94s; scripts/build_fragments3d.py",
        "fragments": fragments,
    }
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    OUT.write_text(text + "\n", encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)}: {len(fragments)} fragments, {len(text) // 1024} KiB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
