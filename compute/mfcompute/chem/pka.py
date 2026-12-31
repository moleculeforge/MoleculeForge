"""Rule-based pKa estimates for ionisable functional groups.

Each SMARTS pattern maps to the experimental aqueous pKa (25 °C) of a parent compound
(CRC Handbook of Chemistry and Physics, "Dissociation constants of organic acids and
bases"). Substituent effects are not modelled, so estimates carry ±1.5 units.
"""

from __future__ import annotations

from typing import Any

from rdkit import Chem

from . import valence

METHOD = "Functional-group lookup of parent-compound aqueous pKa (CRC Handbook); ±1.5 units"

# (name, kind, SMARTS, pKa, parent compound). "kind": acid = pKa of the neutral/acidic form;
# base = pKa of the conjugate acid.
RULES: list[tuple[str, str, str, float, str]] = [
    ("sulfonic acid", "acid", "[SX4](=O)(=O)[OX2H1]", -1.9, "methanesulfonic acid"),
    ("phosphate/phosphonic acid", "acid", "[PX4](=O)[OX2H1]", 2.1, "phosphoric acid (first)"),
    ("aromatic carboxylic acid", "acid", "a[CX3](=O)[OX2H1]", 4.2, "benzoic acid"),
    ("carboxylic acid", "acid", "[CX3;!$(Ca)](=O)[OX2H1]", 4.76, "acetic acid"),
    ("tetrazole", "acid", "[nH]1nnnc1", 4.9, "5-methyltetrazole"),
    ("thiophenol", "acid", "c[SX2H1]", 6.6, "thiophenol"),
    ("1,3-dicarbonyl C–H", "acid", "[CX3](=O)[CH2][CX3](=O)", 8.9, "acetylacetone"),
    ("imide", "acid", "[CX3](=O)[NX3H1][CX3](=O)", 9.6, "succinimide"),
    ("phenol", "acid", "c[OX2H1]", 9.95, "phenol"),
    ("sulfonamide", "acid", "[SX4](=O)(=O)[NX3H2,NX3H1]", 10.1, "benzenesulfonamide"),
    ("aliphatic thiol", "acid", "[CX4][SX2H1]", 10.5, "ethanethiol"),
    ("aliphatic alcohol", "acid", "[CX4][OX2H1]", 15.9, "ethanol"),
    ("water", "acid", "[OX2H2]", 15.7, "water"),
    ("guanidine", "base", "[NX3][CX3](=[NX2;!$(N-a)])[NX3]", 13.6, "guanidine"),
    ("amidine", "base", "[CX3;!$(C(N)(N)=N)](=[NX2;!$(N-a)])[NX3;H1,H2]", 12.4, "acetamidine"),
    ("secondary aliphatic amine", "base", "[NX3;H1;!$(N-[!#6;!#1]);!$(N-C=[O,N,S]);!$(N-a)]([CX4])[CX4]", 11.0, "diethylamine"),
    ("primary aliphatic amine", "base", "[NX3;H2;!$(N-[!#6;!#1]);!$(N-C=[O,N,S]);!$(N-a)][CX4]", 10.6, "ethylamine"),
    ("tertiary aliphatic amine", "base", "[NX3;H0;!$(N-[!#6]);!$(N-C=[O,N,S]);!$(N-a)]([CX4])([CX4])[CX4]", 9.8, "trimethylamine"),
    ("ammonia", "base", "[NX3H3]", 9.25, "ammonia"),
    ("imidazole", "base", "[nX2;r5]:c:[nX3H1;r5]", 6.95, "imidazole"),
    ("pyridine", "base", "[nX2;r6]", 5.23, "pyridine"),
    ("aniline", "base", "c[NX3;H2,H1;!$(N-C=[O,N,S])]", 4.6, "aniline"),
]

# Stable identifiers for localisation (ui/src/locales/<lang>/common.json "pka.<id>").
GROUP_IDS: dict[str, str] = {
    "sulfonic acid": "sulfonicAcid",
    "phosphate/phosphonic acid": "phosphateAcid",
    "aromatic carboxylic acid": "aromaticCarboxylicAcid",
    "carboxylic acid": "carboxylicAcid",
    "tetrazole": "tetrazole",
    "thiophenol": "thiophenol",
    "1,3-dicarbonyl C–H": "dicarbonylCH",
    "imide": "imide",
    "phenol": "phenol",
    "sulfonamide": "sulfonamide",
    "aliphatic thiol": "aliphaticThiol",
    "aliphatic alcohol": "aliphaticAlcohol",
    "water": "water",
    "guanidine": "guanidine",
    "amidine": "amidine",
    "secondary aliphatic amine": "secondaryAmine",
    "primary aliphatic amine": "primaryAmine",
    "tertiary aliphatic amine": "tertiaryAmine",
    "ammonia": "ammonia",
    "imidazole": "imidazole",
    "pyridine": "pyridine",
    "aniline": "aniline",
}

_COMPILED = [(name, kind, Chem.MolFromSmarts(smarts), value, parent) for name, kind, smarts, value, parent in RULES]


def estimate(mol: Chem.Mol) -> list[dict[str, Any]]:
    """Return one record per matched ionisable site (heavy-atom anchored, no double counting)."""
    claimed: set[int] = set()
    sites = []
    for name, kind, pattern, value, parent in _COMPILED:
        if pattern is None:
            continue
        for match in mol.GetSubstructMatches(pattern):
            heavy = tuple(i for i in match if mol.GetAtomWithIdx(i).GetAtomicNum() != 1)
            anchor = _anchor(mol, heavy, kind)
            if anchor in claimed:
                continue
            claimed.add(anchor)
            sites.append({
                "group": name, "groupId": GROUP_IDS[name], "kind": kind, "pKa": value, "uncertainty": 1.5,
                "atoms": list(heavy), "site": anchor,
                "parentCompound": parent,
            })
    return sorted(sites, key=lambda s: s["pKa"])


def _anchor(mol: Chem.Mol, atoms: tuple[int, ...], kind: str) -> int:
    """The ionisable atom: the acidic heteroatom bearing H, or the basic nitrogen."""
    hetero = [i for i in atoms if mol.GetAtomWithIdx(i).GetSymbol() in ("O", "S", "N")]
    if kind == "acid":
        with_h = [i for i in hetero if mol.GetAtomWithIdx(i).GetTotalNumHs() > 0]
        if with_h:
            return with_h[-1]
        carbons = [i for i in atoms if mol.GetAtomWithIdx(i).GetSymbol() == "C" and mol.GetAtomWithIdx(i).GetTotalNumHs() > 0]
        return carbons[0] if carbons else atoms[0]
    nitrogens = [i for i in atoms if mol.GetAtomWithIdx(i).GetSymbol() == "N"]
    return nitrogens[0] if nitrogens else atoms[0]


def ionised(mol: Chem.Mol, charge: int) -> Chem.Mol:
    """A molecule with the total charge its file states, where the file leaves the hydrogens out: its strongest acids have lost a
    proton each, or its strongest bases have taken one up. One with all its hydrogens, or without such groups, stays as it is."""
    while (missing := charge - Chem.GetFormalCharge(mol)) and any(a.GetNumImplicitHs() for a in mol.GetAtoms()):
        if (at := _next(mol, 1 if missing > 0 else -1)) is None:
            return mol
        mol = Chem.RWMol(mol)
        Chem.Kekulize(mol, clearAromaticFlags=True)
        atom = mol.GetAtomWithIdx(at)
        atom.SetFormalCharge(atom.GetFormalCharge() + (1 if missing > 0 else -1))
        valence.perceive(mol)
        mol = mol.GetMol()
    return mol


def _next(mol: Chem.Mol, sign: int) -> int | None:
    """The atom that takes up a proton first (``sign`` 1), an anion's before a base's, or loses one first (-1)."""
    atoms = list(mol.GetAtoms())
    for atom in atoms if sign > 0 else ():  # not tetrafluoroborate's boron, a nitro group's oxygen or chloride
        if atom.GetFormalCharge() < 0 and atom.GetAtomicNum() in {6, 7, 8, 16} and not any(n.GetFormalCharge() > 0 for n in atom.GetNeighbors()):
            return int(atom.GetIdx())

    def strength(site: dict[str, Any]) -> float:  # a phosphate's second proton leaves after the other phosphates' first
        beside: int = sum(o.GetFormalCharge() < 0 for n in atoms[site["site"]].GetNeighbors() for o in n.GetNeighbors())
        return -sign * float(site["pKa"]) + 5 * beside

    sites = [site for site in estimate(mol) if site["kind"] == ("base" if sign > 0 else "acid")]
    if not sites:
        return None
    best = min(sites, key=strength)
    imines = [i for i in best["atoms"] if atoms[i].GetAtomicNum() == 7 and atoms[i].GetTotalDegree() == 2]  # a guanidine's basic one
    return int(imines[0] if sign > 0 and imines else best["site"])
