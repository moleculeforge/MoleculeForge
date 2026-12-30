#!/usr/bin/env python3
"""Build the game's molecule catalogue from shared/data/molecules.psv.

RDKit turns every SMILES into an explicit-hydrogen structure with a 2D layout and computes formula,
weight and InChIKey. A molecule that the workbench's library has takes its 3D shape from there; any
other gets the one that GFN2-xTB finds. The shape has to have the stereochemistry the SMILES names
and to pass the workbench's own checks (``faults``). scripts/index_game_catalog.ts then adds what the
game itself computes (canonical hashes, functional groups, scores), so client and server share one
precomputed index.

Outputs shared/data/structures.json and shared/data/catalog.json. A molecule whose drawing has not
changed keeps its shape, so new texts and scores need no engine and take seconds.
Run from compute/:  uv run python ../scripts/build_game_catalog.py [--reshape]
"""

from __future__ import annotations

import functools
import json
import os
import subprocess
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from typing import TypedDict

import numpy as np
from rdkit import Chem, RDLogger
from rdkit.Chem import AllChem, Descriptors, rdCIPLabeler, rdDepictor, rdMolDescriptors, rdMolTransforms
from rdkit.Geometry import Point3D

from mfcompute import capabilities
from mfcompute.chem import convert, geometry, validate
from mfcompute.jobs import JobContext
from mfcompute.models import Molecule
from mfcompute.sim import xtb

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "shared" / "data"
SOURCE = DATA / "molecules.psv"
EFFECTS = {"AQUA_RIPPLE", "ENERGETIC_SPARK", "FROST_BLOOM", "AROMA_PASTEL_PLUME", "EFFERVESCENT_FIZZ",
           "BIOLUMINESCENT_GLOW", "MEDICINAL_SHIELD", "IONIC_CRYSTAL_LATTICE"}
FIELDS = ("key", "score", "effect", "smiles", "en", "th", "iupac", "factEn", "factTh", "aliases")
CORRIN = "C1CC2=CC3=NC(=CC4=NC(=CC5=NC(C1N2)CC5)CC4)CC3"
SEED = 20261224
METALS = (12, 26, 27, 78)
#: How far (degrees) from flat a double bond may be. At the head of a bridge it cannot be flat: a taxane's is 34° off.
TWISTED, AT_BRIDGE = 20.0, 40.0
#: How many forms of a free porphyrin are built, at most, to find a flat one: one in three to eight is.
FLAT_TRIES = 50


class Exported(TypedDict):
    """A structure as shared/data/structures.json holds it: flat lists, read by shared/src/structure.ts."""

    z: list[int]
    q: dict[str, int]
    b: list[int]
    p: list[float]
    f: list[float]


def read_source() -> list[dict[str, str]]:
    rows = []
    for line in SOURCE.read_text(encoding="utf-8").splitlines():
        if line and not line.startswith("#"):
            parts = [p.strip() for p in line.split("|")]
            rows.append(dict(zip(FIELDS, [*parts, ""][: len(FIELDS)], strict=False)) | {"aliases": parts[9] if len(parts) > 9 else ""})
    return rows


def zwitterion(mol: Chem.Mol) -> Chem.Mol:
    """Move the acid proton of an α-amino acid to its amine."""
    match = mol.GetSubstructMatch(Chem.MolFromSmarts("[NX3;H1,H2;!$(NC=O)][CX4][CX3](=O)[OX2H1]"))
    if not match:
        raise ValueError("no α-amino acid pattern")
    rw = Chem.RWMol(mol)
    amine, acid = rw.GetAtomWithIdx(match[0]), rw.GetAtomWithIdx(match[4])
    amine.SetNumExplicitHs(amine.GetTotalNumHs() + 1)
    amine.SetNoImplicit(True)
    amine.SetFormalCharge(1)
    acid.SetFormalCharge(-1)
    acid.SetNumExplicitHs(0)
    acid.SetNoImplicit(True)
    out = rw.GetMol()
    Chem.SanitizeMol(out)
    return out


def embed(mol: Chem.Mol, seed: int = SEED) -> Chem.Mol:
    """Explicit hydrogens and a force-field geometry with exactly the named stereochemistry."""
    mol = Chem.AddHs(mol)
    if mol.GetNumAtoms() == 1:
        mol.AddConformer(Chem.Conformer(1), assignId=True)
        return mol
    params = AllChem.ETKDGv3()
    params.randomSeed = seed
    params.useSmallRingTorsions = True
    params.maxIterations = 200
    if AllChem.EmbedMolecule(mol, params) != 0:
        params.useRandomCoords = True
        if AllChem.EmbedMolecule(mol, params) != 0:
            raise ValueError("3D embedding failed")
    if AllChem.MMFFHasAllMoleculeParams(mol):
        AllChem.MMFFOptimizeMolecule(mol, maxIters=4000)
    else:
        AllChem.UFFOptimizeMolecule(mol, maxIters=4000)
    return mol


def coordinates(mol: Chem.Mol) -> np.ndarray:
    return np.array(mol.GetConformer().GetPositions(), dtype=float)


def layout(mol: Chem.Mol) -> np.ndarray:
    flat = Chem.Mol(mol)
    rdDepictor.SetPreferCoordGen(False)
    rdDepictor.Compute2DCoords(flat)
    return np.array(flat.GetConformer().GetPositions(), dtype=float)[:, :2]


class Structure:
    """Plain arrays: atomic numbers, charges, Kekulé bonds, 3D and 2D coordinates."""

    def __init__(self) -> None:
        self.z: list[int] = []
        self.charge: list[int] = []
        self.bonds: list[tuple[int, int, int]] = []
        self.pos = np.zeros((0, 3))
        self.flat = np.zeros((0, 2))

    def append(self, z: list[int], charge: list[int], bonds: list[tuple[int, int, int]], pos: np.ndarray, flat: np.ndarray) -> int:
        start = len(self.z)
        self.z += z
        self.charge += charge
        self.bonds += [(a + start, b + start, o) for a, b, o in bonds]
        self.pos = np.vstack([self.pos, pos])
        self.flat = np.vstack([self.flat, flat])
        return start

    def add(self, mol: Chem.Mol, shift: np.ndarray, flat_shift: np.ndarray) -> int:
        kekule = Chem.Mol(mol)
        Chem.Kekulize(kekule, clearAromaticFlags=True)
        return self.append(
            [a.GetAtomicNum() for a in kekule.GetAtoms()],
            [a.GetFormalCharge() for a in kekule.GetAtoms()],
            [(b.GetBeginAtomIdx(), b.GetEndAtomIdx(), int(b.GetBondTypeAsDouble())) for b in kekule.GetBonds()],
            coordinates(mol) + shift, layout(mol) + flat_shift,
        )

    def export(self) -> Exported:
        pos = self.pos - self.pos.mean(axis=0)
        flat = self.flat - self.flat.mean(axis=0)
        return {
            "z": self.z,
            "q": {str(i): c for i, c in enumerate(self.charge) if c},
            "b": [v for bond in self.bonds for v in bond],
            "p": [round(float(v), 3) + 0.0 for v in pos.reshape(-1)],
            "f": [round(float(v), 2) + 0.0 for v in flat.reshape(-1)],
        }


def contact_site(mol: Chem.Mol, xyz: np.ndarray, taken: list[np.ndarray]) -> np.ndarray:
    """Where a cation of contact distance ~2.5 Å sits on an anion: between two charged oxygens, or beyond one atom."""
    charged = [a for a in mol.GetAtoms() if a.GetFormalCharge() < 0]
    first = charged[0]
    centre = first.GetNeighbors()[0] if first.GetNeighbors() else None
    if centre is None:
        return np.array([2.6 if not taken else -2.6, 0.0, 0.0])
    ends = sorted((n for n in centre.GetNeighbors() if n.GetAtomicNum() == 8 and n.GetDegree() == 1), key=lambda n: n.GetFormalCharge())
    if len(ends) >= 2:
        middle = (xyz[ends[0].GetIdx()] + xyz[ends[1].GetIdx()]) / 2
        out = middle - xyz[centre.GetIdx()]
        return middle + out / np.linalg.norm(out) * 2.1
    out = xyz[first.GetIdx()] - xyz[centre.GetIdx()]
    return xyz[first.GetIdx()] + out / np.linalg.norm(out) * 2.4


def salt(mol: Chem.Mol) -> Structure:
    fragments = sorted(Chem.GetMolFrags(mol, asMols=True), key=lambda m: Chem.GetFormalCharge(m))
    structure = Structure()
    anions = [embed(m) for m in fragments if Chem.GetFormalCharge(m) < 0]
    cations = [m for m in fragments if Chem.GetFormalCharge(m) > 0]
    if len(cations) != 1 or cations[0].GetNumAtoms() != 1:
        raise ValueError("salts need one monatomic cation")
    metal = cations[0].GetAtomWithIdx(0)
    if len(anions) == 1:
        structure.add(anions[0], np.zeros(3), np.zeros(2))
        site = contact_site(anions[0], coordinates(anions[0]), [])
        flat = np.array([structure.flat[:, 0].max() + 2.6, structure.flat[:, 1].mean()])
    else:  # MX2 with monatomic anions: linear X–M–X
        for k, anion in enumerate(anions):
            side = 1 if k == 0 else -1
            structure.add(anion, np.array([2.5 * side, 0, 0]), np.array([2.2 * side, 0]))
        site, flat = np.zeros(3), np.zeros(2)
    structure.append([metal.GetAtomicNum()], [metal.GetFormalCharge()], [], site.reshape(1, 3), flat.reshape(1, 2))
    return structure


def macrocycle(symbol: str, smiles: str, axial: bool = False) -> Structure:
    """Replace the two inner hydrogens of a porphyrin-like ligand by a metal bound to all four nitrogens."""
    for seed in range(SEED, SEED + FLAT_TRIES):  # most forms of such a ring are crumpled, and GFN2-xTB would leave them so
        ligand = embed(Chem.MolFromSmiles(smiles), seed)
        if all(twist(ligand, bond) < TWISTED for bond in ligand.GetBonds()):
            break
    else:
        raise ValueError("the ring does not get flat")
    nitrogens = [a.GetIdx() for a in ligand.GetAtoms() if a.GetAtomicNum() == 7]
    if len(nitrogens) != 4:
        raise ValueError("expected four nitrogen donors")
    inner = {n.GetIdx() for i in nitrogens for n in ligand.GetAtomWithIdx(i).GetNeighbors() if n.GetAtomicNum() == 1}
    whole = Structure()
    whole.add(ligand, np.zeros(3), np.zeros(2))
    keep = [i for i in range(len(whole.z)) if i not in inner]
    index = {old: new for new, old in enumerate(keep)}
    out = Structure()
    out.append([whole.z[i] for i in keep], [0] * len(keep), [(index[a], index[b], o) for a, b, o in whole.bonds if a in index and b in index],
               whole.pos[keep], whole.flat[keep])
    donors = [index[i] for i in nitrogens]
    centre = out.pos[donors].mean(axis=0)
    metal = out.append([Chem.GetPeriodicTable().GetAtomicNumber(symbol)], [0], [], centre.reshape(1, 3), out.flat[donors].mean(axis=0).reshape(1, 2))
    out.bonds += [(d, metal, 1) for d in donors]
    if axial:
        a, b, c = (out.pos[d] - centre for d in donors[:3])
        normal = np.cross(a - c, b - c)
        normal /= np.linalg.norm(normal)
        for side in (1, -1):
            start = out.append([6, 7], [0, 0], [(0, 1, 3)], np.array([centre + normal * 1.9 * side, centre + normal * 3.06 * side]),
                               out.flat[metal] + np.array([[0.7 * side, 0.7 * side], [1.5 * side, 1.5 * side]]))
            out.bonds.append((start, metal, 1))
    return out


def cisplatin() -> Structure:
    s = Structure()
    pt = s.append([78], [0], [], np.zeros((1, 3)), np.zeros((1, 2)))
    for x, y in ((1, 1), (1, -1)):
        direction = np.array([x, y, 0]) / 2**0.5
        cl = s.append([17], [0], [], (direction * 2.33).reshape(1, 3), direction[:2].reshape(1, 2) * 1.6)
        s.bonds.append((cl, pt, 1))
    for x, y in ((-1, 1), (-1, -1)):
        direction = np.array([x, y, 0]) / 2**0.5
        side = np.array([-direction[1], direction[0], 0])
        up = np.array([0, 0, 1])
        base = direction * 2.05
        hydrogens = [base + direction * 0.34 + (side * np.cos(t) + up * np.sin(t)) * 0.95 for t in (0.4, 0.4 + 2 * np.pi / 3, 0.4 + 4 * np.pi / 3)]
        flat = direction[:2] * 1.6
        n = s.append([7, 1, 1, 1], [0, 0, 0, 0], [(0, 1, 1), (0, 2, 1), (0, 3, 1)], np.array([base, *hydrogens]),
                     np.array([flat, flat + direction[:2], flat + side[:2], flat - side[:2]]))
        s.bonds.append((n, pt, 1))
    return s


def octahedron(centre: str, ligand: str, length: float) -> Structure:
    """MX6: distance geometry has no parameters for six-coordinate sulfur."""
    table = Chem.GetPeriodicTable()
    axes = [np.eye(3)[k] * s for k in range(3) for s in (1, -1)]
    flat = [(np.cos(t), np.sin(t)) for t in np.arange(6) * np.pi / 3]
    s = Structure()
    s.append([table.GetAtomicNumber(centre), *[table.GetAtomicNumber(ligand)] * 6], [0] * 7, [(0, k + 1, 1) for k in range(6)],
             np.array([np.zeros(3), *[a * length for a in axes]]), np.array([(0.0, 0.0), *flat]) * 1.5)
    return s


def structure_of(smiles: str) -> Structure:
    if smiles == "FS(F)(F)(F)(F)F":
        return octahedron("S", "F", 1.561)
    if smiles == "@cisplatin":
        return cisplatin()
    if smiles == "@corrin":
        return macrocycle("Co", CORRIN, axial=True)
    if smiles.startswith("@metal:"):
        _tag, symbol, ligand = smiles.split(":", 2)
        return macrocycle(symbol, ligand)
    mol = Chem.MolFromSmiles(smiles)
    if mol is None:
        raise ValueError("unparseable SMILES")
    if len(Chem.GetMolFrags(mol)) > 1:
        return salt(mol)
    out = Structure()
    out.add(embed(mol), np.zeros(3), np.zeros(2))
    return out


def metal_rings(mol: Chem.Mol) -> list[set[int]]:
    """The rings that a metal closes, which RDKit leaves out unless asked."""
    metals = {a.GetIdx() for a in mol.GetAtoms() if a.GetAtomicNum() in METALS}
    return [{*ring} for ring in Chem.GetSymmSSSR(mol, includeDativeBonds=True) if metals.intersection(ring)] if metals else []


def to_rdkit(data: Exported) -> Chem.Mol:
    """Rebuild an RDKit molecule from an exported structure (used to check it, here and in the verifier)."""
    rw = Chem.RWMol()
    charge = {int(i): c for i, c in data["q"].items()}
    pos = data["p"]
    n = len(data["z"])
    conformer = Chem.Conformer(n)
    for i, z in enumerate(data["z"]):
        atom = Chem.Atom(z)
        atom.SetFormalCharge(charge.get(i, 0))
        atom.SetNoImplicit(True)
        rw.AddAtom(atom)
        conformer.SetAtomPosition(i, Point3D(*pos[3 * i : 3 * i + 3]))
    types = {1: Chem.BondType.SINGLE, 2: Chem.BondType.DOUBLE, 3: Chem.BondType.TRIPLE}
    b = data["b"]
    metals = {i for i, z in enumerate(data["z"]) if z in METALS and any(i in b[k : k + 2] for k in range(0, len(b), 3))}
    for k in range(0, len(b), 3):
        a, c, order = b[k : k + 3]
        rw.AddBond(a, c, Chem.BondType.DATIVE if c in metals else types[order])
    # Donors that gave up a proton (porphyrin nitrogens, chloride, cyanide) are anions to RDKit.
    for i in metals:
        for nb in rw.GetAtomWithIdx(i).GetNeighbors():
            covalent = sum(x.GetBondTypeAsDouble() for x in nb.GetBonds() if x.GetBondType() != Chem.BondType.DATIVE)
            nb.SetFormalCharge(int(covalent) - {6: 4, 7: 3, 17: 1}[nb.GetAtomicNum()])
        rw.GetAtomWithIdx(i).SetFormalCharge(-sum(nb.GetFormalCharge() for nb in rw.GetAtomWithIdx(i).GetNeighbors()))
    mol = rw.GetMol()
    mol.AddConformer(conformer, assignId=True)
    Chem.SanitizeMol(mol)
    Chem.AssignStereochemistryFrom3D(mol)
    # Proton exchange makes P(=O)(OH) and C=NH orientations meaningless; only the drawing has them. A ring decides by itself
    # how its nitrogens stand around the metal within.
    around = metal_rings(mol)
    for atom in mol.GetAtoms():
        if atom.GetAtomicNum() == 15 or atom.GetDegree() > 4 or (atom.GetAtomicNum() in METALS and any(atom.GetIdx() in ring for ring in around)):
            atom.SetChiralTag(Chem.ChiralType.CHI_UNSPECIFIED)
    for bond in mol.GetBonds():
        ends = (bond.GetBeginAtom(), bond.GetEndAtom())
        if bond.GetStereo() != Chem.BondStereo.STEREONONE and any(a.GetAtomicNum() == 7 and a.GetTotalNumHs(includeNeighbors=True) for a in ends):
            bond.SetStereo(Chem.BondStereo.STEREONONE)
            for a in ends:
                for nb in a.GetBonds():
                    nb.SetBondDir(Chem.BondDir.NONE)
    return mol


def inchikey(mol: Chem.Mol) -> str:
    """Standard InChIKey; coordination bonds are cut first, as standard InChI itself defines."""
    rw = Chem.RWMol(mol)
    for a, b in [(x.GetBeginAtomIdx(), x.GetEndAtomIdx()) for x in mol.GetBonds() if x.GetBondType() == Chem.BondType.DATIVE]:
        rw.RemoveBond(a, b)
    key = Chem.MolToInchiKey(rw.GetMol())
    if not key:
        raise ValueError("no InChIKey")
    return str(key)


def cip(mol: Chem.Mol) -> tuple[list[str], list[str]]:
    rdCIPLabeler.AssignCIPLabels(mol)
    centres = [f"{a.GetIdx()}{a.GetProp('_CIPCode')}" for a in mol.GetAtoms() if a.HasProp("_CIPCode")]
    doubles = [b.GetProp("_CIPCode") for b in mol.GetBonds() if b.HasProp("_CIPCode")]
    return centres, sorted(doubles)


def identity(mol: Chem.Mol) -> str:
    return str(Chem.MolToSmiles(Chem.RemoveHs(mol)))


@functools.cache
def library() -> dict[str, Chem.Mol]:
    """The workbench's own molecules, whose shapes scripts/build_library.py has worked out."""
    entries = json.loads((ROOT / "data" / "molecules" / "library.json").read_text(encoding="utf-8"))["molecules"]
    known = [convert.to_rdkit(Molecule.model_validate(e["molecule"])) for e in entries]
    return {identity(mol): mol for mol in known}


def laid_on(mol: Chem.Mol, known: Chem.Mol) -> np.ndarray:
    """The coordinates of a molecule in the order of another copy of it. Its hydrogens follow the atoms they are on: as atoms
    like any other there are too many ways to match them."""
    bare = []
    for whole in (mol, known):
        for atom in whole.GetAtoms():
            atom.SetIntProp("place", atom.GetIdx())
        bare.append(Chem.RemoveHs(whole))
    held = [[a.GetTotalNumHs() for a in one.GetAtoms()] for one in bare]
    match = next(m for m in bare[1].GetSubstructMatches(bare[0], uniquify=False, useChirality=True) if [held[1][i] for i in m] == held[0])
    source = [-1] * mol.GetNumAtoms()
    for atom, there in zip(bare[0].GetAtoms(), match, strict=True):
        a, b = mol.GetAtomWithIdx(atom.GetIntProp("place")), known.GetAtomWithIdx(bare[1].GetAtomWithIdx(there).GetIntProp("place"))
        source[a.GetIdx()] = b.GetIdx()
        if a.GetAtomicNum() > 1:
            hydrogens = ([n.GetIdx() for n in end.GetNeighbors() if n.GetAtomicNum() == 1] for end in (a, b))
            for mine, theirs in zip(*hydrogens, strict=True):
                source[mine] = theirs
    return coordinates(known)[source]


def positions(mol: Chem.Mol) -> np.ndarray:
    """Where the atoms of a molecule are, of which only the drawing and the stereochemistry are sure."""
    if mol.GetNumAtoms() == 1 or any(a.GetAtomicNum() == 78 for a in mol.GetAtoms()):
        return coordinates(mol)  # cisplatin() has the measured lengths
    known = library().get(identity(mol))
    if known is not None:
        return laid_on(mol, known)
    result = xtb.run(mol, JobContext("game-catalogue"), task="opt")
    if not result.converged or result.coordinates is None:
        raise ValueError("GFN2-xTB found no minimum")
    return np.array(result.coordinates)


def shaped(data: Exported) -> Exported:
    pos = positions(to_rdkit(data))
    return {**data, "p": [round(float(v), 3) + 0.0 for v in (pos - pos.mean(axis=0)).reshape(-1)]}


def twist(mol: Chem.Mol, bond: Chem.Bond) -> float:
    """How far (degrees) a double or an aromatic bond is from flat."""
    a, b = bond.GetBeginAtom(), bond.GetEndAtom()
    if bond.GetBondTypeAsDouble() not in (1.5, 2) or any(end.GetHybridization() != Chem.HybridizationType.SP2 for end in (a, b)):
        return 0.0
    before, after = ([n.GetIdx() for n in end.GetNeighbors() if n.GetIdx() != other.GetIdx() and n.GetAtomicNum() not in METALS] for end, other in ((a, b), (b, a)))
    turns = [abs(rdMolTransforms.GetDihedralDeg(mol.GetConformer(), x, a.GetIdx(), b.GetIdx(), y)) for x in before for y in after if x != y]
    return max((min(turn, 180 - turn) for turn in turns), default=0.0)


def faults(mol: Chem.Mol) -> list[str]:
    """What is wrong with the shape of a molecule: a bond or an angle that is unusual for its kind, atoms in each other's way,
    a twisted double bond."""
    found = [f"{issue.code} {issue.atoms}" for issue in validate.geometry_issues(convert.from_rdkit(mol))]
    if mol.GetNumAtoms() > 1:
        rings, around, shared = mol.GetRingInfo().AtomRings(), metal_rings(mol), Chem.Mol(mol)
        for bond in shared.GetBonds():  # around a metal the bonds of a ring are all of one kind, however they are drawn
            if bond.GetIsConjugated() and any({bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()} <= ring for ring in around):
                bond.SetBondType(Chem.BondType.AROMATIC)
                bond.SetIsAromatic(True)
        tables = geometry.geometry_tables(shared)
        found += [f"{row['type']} {row['min']:.2f} to {row['max']:.2f} Å" for row in tables["bondTable"] if not row["withinRange"]]
        # Two rings of five leave 360 − 2 × 108° for the third angle at an atom that is in both.
        both = any(sum(len(ring) == 5 and atom.GetIdx() in ring for ring in rings) > 1 for atom in mol.GetAtoms())
        found += [f"angles at {row['element']} {row['min']:.0f} to {row['max']:.0f}°" for row in tables["angleTable"]
                  if not row["withinRange"] and not (both and row["min"] >= row["range"][0] and row["max"] <= 146)]
    heads: list[int] = []
    rdMolDescriptors.CalcNumBridgeheadAtoms(mol, heads)
    for bond in mol.GetBonds():
        a, b = bond.GetBeginAtom(), bond.GetEndAtom()
        if (turned := twist(mol, bond)) > (AT_BRIDGE if a.GetIdx() in heads or b.GetIdx() in heads else TWISTED):
            found.append(f"{a.GetSymbol()}{a.GetIdx()}={b.GetSymbol()}{b.GetIdx()} twisted by {turned:.0f}°")
    return found


def build(row: dict[str, str], former: Exported | None) -> tuple[str, Exported | None, dict[str, object] | None, str]:
    """One catalogue row: (key, structure, record, error)."""
    RDLogger.DisableLog("rdApp.*")
    capabilities.recommended_threads = lambda: 1  # every process has one processor
    key, smiles = row["key"], row["smiles"]
    try:
        if row["effect"] not in EFFECTS:
            raise ValueError(f"unknown effect {row['effect']}")
        data = structure_of(smiles).export()
        drawn = identity(to_rdkit(data))
        # A mirror image has the same flat drawing: which one it is, only the shape says.
        if former is not None and all(data[part] == former[part] for part in ("z", "q", "b", "f")) and identity(to_rdkit(former)) == drawn:
            data = former
        else:
            data = shaped(data)
        mol = to_rdkit(data)
        got = identity(mol)
        if got != drawn:
            raise ValueError(f"the shape is that of {got}, not {drawn}")
        if wrong := faults(mol):
            raise ValueError("; ".join(wrong))
        if not smiles.startswith("@") and "." not in smiles and "[H]" not in smiles:
            expected = Chem.MolToSmiles(Chem.MolFromSmiles(smiles))
            if len(data["z"]) > 1 and Chem.CanonSmiles(got) != expected:
                raise ValueError(f"3D structure is {got}, not {expected}")
        aliases = []
        for alias in row["aliases"].split():
            source = Chem.MolToSmiles(zwitterion(Chem.MolFromSmiles(smiles))) if alias == "zw" else alias
            aliases.append(structure_of(source).export())
        record = {
            "key": key, "score": None if row["score"] == "-" else int(row["score"]), "effect": row["effect"],
            "en": row["en"], "th": row["th"], "iupac": row["iupac"], "factEn": row["factEn"], "factTh": row["factTh"],
            "smiles": Chem.CanonSmiles(got), "formula": rdMolDescriptors.CalcMolFormula(mol), "mw": round(Descriptors.MolWt(mol), 3),
            "inchikey": inchikey(mol), "aliases": aliases,
        }
        return key, data, record, ""
    except Exception as error:  # every failure is reported together at the end
        return key, None, None, str(error)


def main(reshape: bool) -> int:
    rows = read_source()
    if len({r["key"] for r in rows}) != len(rows):
        print("duplicate keys")
        return 1
    # The big molecules first, so the last worker is not left with paclitaxel.
    order = sorted(rows, key=lambda r: -len(r["smiles"]))
    stored = DATA / "structures.json"
    former: dict[str, Exported] = {} if reshape or not stored.exists() else json.loads(stored.read_text(encoding="utf-8"))
    with ProcessPoolExecutor(max_workers=min(4, os.cpu_count() or 1)) as pool:
        built = {key: (data, record, error) for key, data, record, error in pool.map(build, order, [former.get(r["key"]) for r in order])}
    failures = [f"{key}: {error}" for key, (_d, _r, error) in built.items() if error]
    for failure in failures:
        print("FAIL", failure)
    if failures:
        return 1
    records = [built[r["key"]][1] for r in rows]
    keys = [r["inchikey"] for r in records if r]
    duplicates = sorted({str(k) for k in keys if keys.count(k) > 1})
    if duplicates:
        print("duplicate InChIKeys:", duplicates)
        return 1
    structures = {r["key"]: built[r["key"]][0] for r in rows}
    stored.write_text(json.dumps(structures, separators=(",", ":")) + "\n", encoding="utf-8")
    done = subprocess.run(["node", "--no-warnings", str(ROOT / "scripts" / "index_game_catalog.ts")], input=json.dumps(records), text=True, check=False)
    return done.returncode


if __name__ == "__main__":
    sys.exit(main("--reshape" in sys.argv[1:]))
