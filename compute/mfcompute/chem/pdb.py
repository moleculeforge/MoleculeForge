"""The molecules of a PDB file.

The format names the residue each atom belongs to, and lists only the bonds that do not follow from that: within ligands, between
residues, to metals (``CONECT``). It has no place for bond orders; some programs state a double bond by listing it twice.

* The amino acids and nucleotides have their bonds from the names of their atoms (``RESIDUES``): in old structures many atoms are
  nearer to others than to those they are bonded to. The next residue follows by a peptide or phosphate bond.
* The bonds of every other residue are those the file lists, or, if it lists none for it, those the distances show. Their orders
  are read off as in an XYZ file (see ``xyz``), by the bonds' lengths if the file leaves the hydrogens out, unless the file
  states them.
* An ion has its usual charge. Its bonds to a residue, a ligand or water are coordinate ones (+ on the donor, - on the metal),
  or left out for sodium, calcium and the like. Those of a small molecule on a metal (carbon monoxide or oxygen on a haem's iron)
  are often not listed: they show by their length. So do an ammonia and a water, of which a file has one atom, beside an oxide.
* Where a residue has hydrogens, they tell its charges: an acid without one, an ammonium or a guanidinium group.
"""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from collections.abc import Iterable, Iterator
from itertools import chain

import numpy as np
from rdkit import Chem
from rdkit.Geometry import Point3D
from scipy.spatial import cKDTree

from ..rpc import CHEMISTRY_ERROR, RpcError
from . import large
from .lewis import HALOGENS, Lewis, Pair, pair
from .xyz import BOND_TYPES, CHECKS, METALS, S_BLOCK, Reader, refuse_crowds, single_bond

Residue = tuple[str, int, str, str, int]

BACKBONE = "N-CA CA-C C=O C-OXT"
SUGAR = "P=OP1 P-OP2 P-OP3 P-O5' O5'-C5' C5'-C4' C4'-O4' C4'-C3' C3'-O3' C3'-C2' C2'-O2' C2'-C1' C1'-O4'"
PURINE = f"{SUGAR} C1'-N9 N9-C8 C8=N7 N7-C5 C5=C4 C4-N9 C5-C6 C4-N3 C2=N3 N1-C2"
PYRIMIDINE = f"{SUGAR} C1'-N1 N1-C2 C2=O2 C2-N3 C4-C5 C5=C6 C6-N1"
SIDE_CHAINS = {
    "ALA": "CA-CB", "ARG": "CA-CB CB-CG CG-CD CD-NE NE-CZ CZ-NH1 CZ=NH2", "ASN": "CA-CB CB-CG CG=OD1 CG-ND2", "ASP": "CA-CB CB-CG CG=OD1 CG-OD2",
    "CYS": "CA-CB CB-SG", "GLN": "CA-CB CB-CG CG-CD CD=OE1 CD-NE2", "GLU": "CA-CB CB-CG CG-CD CD=OE1 CD-OE2", "GLY": "",
    "HIS": "CA-CB CB-CG CG-ND1 CG=CD2 ND1=CE1 CD2-NE2 CE1-NE2", "ILE": "CA-CB CB-CG1 CB-CG2 CG1-CD1", "LEU": "CA-CB CB-CG CG-CD1 CG-CD2",
    "LYS": "CA-CB CB-CG CG-CD CD-CE CE-NZ", "MET": "CA-CB CB-CG CG-SD SD-CE", "PHE": "CA-CB CB-CG CG=CD1 CG-CD2 CD1-CE1 CD2=CE2 CE1=CZ CE2-CZ",
    "PRO": "CA-CB CB-CG CG-CD CD-N", "SER": "CA-CB CB-OG", "THR": "CA-CB CB-OG1 CB-CG2",
    "TRP": "CA-CB CB-CG CG=CD1 CG-CD2 CD1-NE1 NE1-CE2 CD2=CE2 CD2-CE3 CE3=CZ3 CZ3-CH2 CH2=CZ2 CZ2-CE2",
    "TYR": "CA-CB CB-CG CG=CD1 CG-CD2 CD1-CE1 CD2=CE2 CE1=CZ CE2-CZ CZ-OH", "VAL": "CA-CB CB-CG1 CB-CG2",
}
NUCLEOTIDES = {
    "A": f"{PURINE} C6=N1 C6-N6", "G": f"{PURINE} C6-N1 C6=O6 C2-N2", "C": f"{PYRIMIDINE} N3=C4 C4-N4", "U": f"{PYRIMIDINE} N3-C4 C4=O4",
    "DT": f"{PYRIMIDINE} N3-C4 C4=O4 C5-C7",
}


def _bonds(text: str) -> dict[frozenset[str], int]:
    return {frozenset(bond.replace("=", "-").split("-")): 2 if "=" in bond else 1 for bond in text.split()}


#: The bonds of the residues every protein and nucleic acid consists of, by the names of their atoms.
RESIDUES = {name: _bonds(f"{BACKBONE} {side}") for name, side in SIDE_CHAINS.items()} | {name: _bonds(text) for name, text in NUCLEOTIDES.items()}
RESIDUES |= {f"D{base}": RESIDUES[base] for base in "ACG"}
NAMES = {name: set().union(*bonds) for name, bonds in RESIDUES.items()}

ATOMS = ("ATOM", "HETATM")
SAME_PLACE = 0.8  # Å; of two atoms a structure can only have one, such as the hydrogen and the deuterium of a neutron structure
ACIDS = {"O", "OXT", "OD1", "OD2", "OE1", "OE2", "OP1", "OP2", "OP3"}

#: What simulation programs call an amino acid by its hydrogens, and what atoms were called before 2007 or are in such programs.
SAME = {**dict.fromkeys(("HID", "HIE", "HIP", "HSD", "HSE", "HSP"), "HIS"), **dict.fromkeys(("CYX", "CYM"), "CYS"), "ASH": "ASP", "GLH": "GLU", "LYN": "LYS"}
SAME_ATOM = {"O1P": "OP1", "O2P": "OP2", "O3P": "OP3", "OT1": "O", "OT2": "OXT", "OT": "OXT", "C5M": "C7"}

LINKS = {("C", "N"): 2.5, ("O3'", "P"): 2.6}  # from one residue to the next: how long the bond may be in a poor structure
DISULFIDE = 2.6
X_H = 1.6
COORDINATE = 1.45  # times a single bond's length: how far a donor can be from a metal
ON_METAL = 1.25  # the same for a small molecule that the file does not say is bound
LENT = {7: 1.0, 8: 1.08}  # the same, from which an atom alone on a metal is ammonia or water, and not a nitride, an oxide or a hydroxide

#: The charge of an ion by its residue's name, else by its element, else 2.
NAMED_IONS = {"FE2": 2, "CU1": 1, "MN3": 3, "3CO": 3, "3NI": 3, "AU3": 3, "PT4": 4, "NCO": 3, "CON": 3, "OHX": 3, "NH4": 1, "OH": -1}
CLUSTERS = {"SF4": 2, "FES": 2, "F3S": 1}  # of iron and sulfur, in their usual state
IONS = {**dict.fromkeys(HALOGENS, -1), **dict.fromkeys((3, 11, 19, 37, 55, 47, 79, 81), 1),
        **dict.fromkeys((13, 21, 24, 26, 31, 39, 44, 45, 49, 77, 83, *range(57, 72)), 3)}


#: Residues whose bond orders their atoms' positions do not tell: haems and chlorophylls in old structures, where bonds are off by
#: 0.2 Å, NADH and NADPH, whose ring is as flat there as that of NAD⁺, and what lies on a haem's iron, O₂ or hydrogen peroxide.
#: Boric acid and borate have their hydrogens in water, where phosphate and sulfate have charges.
COFACTORS = {
    "CMO": "[C-]#[O+]", "CYN": "[C-]#N", "NO": "[N]=O", "OXY": "O=O", "PEO": "OO", "AZI": "[N-]=[N+]=[N-]", "SCN": "[S-]C#N",
    "BO3": "OB(O)O", "BO4": "O[B-](O)(O)O",
    "HEM": "C=CC1=C(C)C2=[N+]3C1=CC1=C(C)C(C=C)=C4C=C5C(C)=C(CCC(=O)O)C6=[N+]5[Fe-2]3(N3C(=C2)C(C)=C(CCC(=O)O)C3=C6)N14",
    "HEC": "CCC1=C(C)C2=[N+]3C1=CC1=C(C)C(CC)=C4C=C5C(C)=C(CCC(=O)O)C6=[N+]5[Fe-2]3(N3C(=C2)C(C)=C(CCC(=O)O)C3=C6)N14",
    "CLA": "C=CC1=C2C=C3C(C)=C(CC)C4=[N+]3[Mg-2]35N2C(=C1C)C=C1C(C)C(CCC(=O)OCC=C(C)CCCC(C)CCCC(C)CCCC(C)C)C(=[N+]13)C1=C2C(=C(C)C(=C4)N25)C(=O)C1C(=O)OC",
    "BCL": "CCC1C2=[N+]3C(=CC4=C(C(C)=O)C(C)=C5C=C6C(C)C(CCC(=O)OCC=C(C)CCCC(C)CCCC(C)CCCC(C)C)C7=[N+]6[Mg-2]3(N54)N3C(=C2)C(C)=C2C(=O)C(C(=O)OC)C7=C23)C1C",
    "NAI": "NC(=O)C1=CN(C=CC1)C1OC(COP(=O)(O)OP(=O)(O)OCC2OC(n3cnc4c(N)ncnc34)C(O)C2O)C(O)C1O",
    "NDP": "NC(=O)C1=CN(C=CC1)C1OC(COP(=O)(O)OP(=O)(O)OCC2OC(n3cnc4c(N)ncnc34)C(OP(=O)(O)O)C2O)C(O)C1O",
}


def one_place(text: str) -> str:
    """The first model of a PDB file with every atom in one place, though the molecules of a crystal differ. (Of an atom in several
    places RDKit reads the one called A and no other.)"""
    first, *others = text.split("\nENDMDL")
    lines = (first + others[-1] if others else text).split("\n")
    try:
        left_out = _less_occupied(lines)
    except ValueError:  # no numbers where they belong: RDKit says what is wrong
        return text
    return "\n".join(f"{line[:16]} {line[17:]}" if line.startswith(ATOMS) else line for i, line in enumerate(lines) if i not in left_out)


def _less_occupied(lines: list[str]) -> set[int]:
    """The atoms (as lines) that most of the molecules have elsewhere, or not at all: of a residue's alternatives those that are
    occupied less than another one, and of two residues in one place that which is there less often."""
    rows = [i for i, line in enumerate(lines) if line.startswith(ATOMS)]
    at = {i: np.array([float(lines[i][k:k + 8]) for k in (30, 38, 46)]) for i in rows}
    share = {i: float(lines[i][54:60].strip() or 1) for i in rows}
    residues: dict[str, list[int]] = defaultdict(list)
    for i in rows:
        residues[lines[i][21:27]].append(i)

    def occupied(atoms: Iterable[int]) -> float:
        of = list(atoms)
        return sum(share[i] for i in of) / len(of)

    def another(i: int, k: int) -> bool:
        return lines[i][12:16] != lines[k][12:16] and bool(np.linalg.norm(at[i] - at[k]) > SAME_PLACE)

    left_out: set[int] = set()
    for atoms in residues.values():
        alternatives: dict[str, list[int]] = defaultdict(list)
        for i in atoms:
            if lines[i][16:17].strip():
                alternatives[lines[i][16]].append(i)
        if not alternatives:
            continue
        kept = [*max(alternatives.values(), key=occupied)]
        for i in chain(*alternatives.values()):  # an atom that only another one has, unless the two are different residues
            if lines[i][17:20] == lines[kept[0]][17:20] and all(another(i, k) for k in kept):
                kept.append(i)
        left_out.update(set(chain(*alternatives.values())) - set(kept))
    partly = [i for i in rows if share[i] < 1 and i not in left_out]
    for pair_ in sorted(cKDTree([at[i] for i in partly]).query_pairs(SAME_PLACE)) if partly else ():
        both = [[i for i in residues[lines[partly[k]][21:27]] if i not in left_out] for k in pair_]
        if all(both) and both[0] != both[1]:
            left_out.update(min(reversed(both), key=occupied))
    return left_out


def count(text: str) -> int:
    """How many atoms a PDB file has."""
    return sum(line.startswith(ATOMS) for line in text.split("\n"))


def _listed(line: str) -> list[str]:
    """The numbers in a CONECT line: an atom's, then those of up to four that it has a bond to."""
    return [number for k in range(6, 31, 5) if (number := line[k:k + 5].strip())]


def numbered(text: str) -> str:
    """The same file with its atoms numbered from 1 on where a number is none. Programs go on with stars or letters after atom 99,999,
    and what somebody cuts out of so large a file has them too. The bonds listed for a number that several atoms have, or none has, are
    left out: they follow from the distances."""
    lines = text.split("\n")
    atoms = [line[6:11].strip() for line in lines if line.startswith(ATOMS)]
    listed = chain.from_iterable(_listed(line) for line in lines if line.startswith("CONECT"))
    if all(re.fullmatch(r"-?[0-9]*", number) for number in chain(atoms, listed)):
        return text
    shared, new = Counter(atoms), {number: f"{i:5d}" for i, number in enumerate(atoms, 1)}
    out, place = [], 0
    for line in lines:
        if line.startswith(ATOMS):
            place += 1
            out.append(f"{line[:6]:<6s}{place:5d}{line[11:]}")
        elif line.startswith("CONECT"):
            first, *others = [new[number] if shared[number] == 1 else "" for number in _listed(line)] or [""]
            if first and any(others):
                out.append("CONECT" + first + "".join(others))
        else:
            out.append(line)
    return "\n".join(out)


def perceive(text: str) -> Chem.Mol | None:
    """The molecules of a PDB file, each of its atoms in one place, not yet sanitised; None if the text is none."""
    text = numbered(text)
    atoms = "\n".join(line for line in text.split("\n") if not line.startswith("CONECT"))
    alone, listed, near = (Chem.MolFromPDBBlock(source, sanitize=False, removeHs=False, proximityBonding=by_distance)
                           for source, by_distance in ((atoms, False), (text, False), (atoms, True)))
    if alone is None or not alone.GetNumAtoms():
        return None
    refuse_crowds(near, alone.GetConformer().GetPositions())
    entry = Entry(alone, listed, near)
    if entry.is_trace():
        raise RpcError(CHEMISTRY_ERROR, "The file has only one atom of each residue", {"code": "PDB_TRACE"})
    return entry.read()


def _all_single(mol: Chem.Mol) -> Chem.Mol:
    """The same atoms and bonds without their orders and charges."""
    out = Chem.RWMol()
    for atom in mol.GetAtoms():
        out.AddAtom(Chem.Atom(atom.GetAtomicNum()))
    for b in large.bonds(mol):
        out.AddBond(b.GetBeginAtomIdx(), b.GetEndAtomIdx(), Chem.BondType.SINGLE)
    return out.GetMol()


def _pairs(mol: Chem.Mol) -> dict[Pair, int]:
    return {pair(b.GetBeginAtomIdx(), b.GetEndAtomIdx()): max(1, round(b.GetBondTypeAsDouble())) for b in large.bonds(mol)}  # 0: a metal's


class Entry:
    """The atoms of a file with their residues; ``listed`` has the bonds it states, ``near`` those the distances show."""

    def __init__(self, alone: Chem.Mol, listed: Chem.Mol, near: Chem.Mol) -> None:
        self.mol = Chem.RWMol(alone)
        self.positions: np.ndarray = alone.GetConformer().GetPositions()
        self.numbers: list[int] = []
        self.names: list[str] = []
        self.of: list[Residue] = []
        self.charges: dict[int, int] = {}
        self.members: dict[Residue, list[int]] = defaultdict(list)
        for i, atom in enumerate(alone.GetAtoms()):
            self.numbers.append(atom.GetAtomicNum())
            self.place(i, atom.GetPDBResidueInfo())
            if atom.GetFormalCharge():
                self.charges[i] = atom.GetFormalCharge()
        self.known = {r for r, atoms in self.members.items() if r[3] in RESIDUES and all(self.numbers[i] == 1 or self.names[i] in NAMES[r[3]] for i in atoms)}
        self.stated = _pairs(listed)
        self.stated = {bond: order for bond, order in self.stated.items() if not self.is_far(*bond)}
        self.stated |= dict.fromkeys(self.on_metals(), 1)
        self.told = {self.of[a] for a, b in self.stated if self.of[a] == self.of[b]}
        self.orders = {**self.by_distance(_pairs(near)), **self.by_name(), **{p: max(order, self.usual_order(p)) for p, order in self.stated.items()}}
        self.near: dict[int, list[int]] = defaultdict(list)
        for i, j in self.orders:
            self.near[i].append(j)
            self.near[j].append(i)
        self.complete: set[int] = set()  # atoms that lack no hydrogen

    def place(self, i: int, info: Chem.AtomPDBResidueInfo) -> None:
        """Note an atom's name and residue. Where chains have no names, one residue can follow another of the same number."""
        residue, name = info.GetResidueName().strip(), info.GetName().strip().replace("*", "'")
        residue = SAME.get(residue, residue)
        if residue in RESIDUES:
            name = "CD1" if (residue, name) == ("ILE", "CD") else SAME_ATOM.get(name, name)
        key = (info.GetChainId(), info.GetResidueNumber(), info.GetInsertionCode(), residue)
        again = self.of[-1][4] if self.of and self.of[-1][:4] == key else 0
        if residue in RESIDUES:
            while any(self.names[j] == name for j in self.members.get((*key, again), ())):
                again += 1
        self.names.append(name)
        self.of.append((*key, again))
        self.members[self.of[-1]].append(i)

    def is_trace(self) -> bool:
        """Whether of most residues there is one atom only, the α carbon or the phosphorus: the course of a chain, no molecule."""
        chain = [len(atoms) == 1 for atoms in self.members.values() if any((self.numbers[i], self.names[i]) in {(6, "CA"), (15, "P")} for i in atoms)]
        return sum(chain) > len(chain) / 2

    # -- which atoms are bonded -----------------------------------------------------------------------------------------

    def usual_order(self, bond: Pair) -> int:
        a, b = bond
        return RESIDUES[self.of[a][3]].get(frozenset((self.names[a], self.names[b])), 1) if self.of[a] == self.of[b] and self.of[a] in self.known else 1

    def distance(self, i: int, j: int) -> float:
        return float(np.linalg.norm(self.positions[i] - self.positions[j]))

    def is_far(self, i: int, j: int) -> bool:
        """Whether a metal and an atom the file lists as bound to it are too far apart: the outer oxygen of O₂ on a haem's iron."""
        return (self.numbers[i] in METALS) != (self.numbers[j] in METALS) and self.distance(i, j) > COORDINATE * single_bond(self.numbers[i], self.numbers[j])

    def on_metals(self) -> Iterator[Pair]:
        """The bonds of carbon monoxide, nitric oxide, oxygen, cyanide, azide and the like to a metal, where the file lists none."""
        metals = [i for i, z in enumerate(self.numbers) if z in METALS and z not in S_BLOCK]
        bound = {i for bond in self.stated for i in bond if any(k in metals for k in bond)}
        for r, atoms in self.members.items():
            if r in self.known or not 1 < len(atoms) < 4 or bound.intersection(atoms) or any(self.numbers[i] not in {6, 7, 8, 16} for i in atoms):
                continue
            far, *pair_ = min(((self.distance(i, m) / single_bond(self.numbers[i], self.numbers[m]), i, m) for i in atoms for m in metals), default=(ON_METAL,))
            if far < ON_METAL:
                yield pair(*pair_)

    def lends(self, i: int, j: int) -> bool:
        """Whether this is the bond of a metal to a molecule that is one without it: an atom of another residue, or an ammonia or a
        water in its own."""
        m, i = (i, j) if self.numbers[i] in METALS else (j, i)
        if self.numbers[m] not in METALS or self.numbers[i] in METALS:
            return False
        if self.of[i] != self.of[m]:
            return True
        if self.near[i] != [m]:
            return False
        ammonia = self.numbers[i] == 7 and sum(self.numbers[n] == 7 and self.near[n] == [m] for n in self.near[m]) > 2  # no metal has three nitrides
        return ammonia or self.distance(i, m) > LENT.get(self.numbers[i], np.inf) * single_bond(self.numbers[i], self.numbers[m])

    def by_name(self) -> dict[Pair, int]:
        """The bonds within residues of a known kind, and from each to the next."""
        out: dict[Pair, int] = {}
        before: Residue | None = None
        for r, atoms in self.members.items():
            if r in self.known:
                at = {self.names[i]: i for i in atoms}
                for bond, order in RESIDUES[r[3]].items():
                    a, b = (at.get(name, -1) for name in bond)
                    if min(a, b) >= 0:
                        out[pair(a, b)] = order
                heavy = [i for i in atoms if self.numbers[i] != 1]
                for h in (i for i in atoms if self.numbers[i] == 1 and heavy):
                    nearest = min(heavy, key=lambda i: self.distance(h, i))
                    if self.distance(h, nearest) < X_H:
                        out[pair(h, nearest)] = 1
            if before is not None and before[0] == r[0]:
                for (end, start), most in LINKS.items():
                    for i in (i for i in self.members[before] if self.names[i] == end):
                        for j in (j for j in atoms if self.names[j] == start):
                            if self.distance(i, j) < most:
                                out[pair(i, j)] = 1
            before = r
        return out

    def by_distance(self, near: dict[Pair, int]) -> dict[Pair, int]:
        """Of the pairs of atoms at a bond's distance those that have one although neither the file nor their names say so. An atom
        with four others has no bond left for a metal: the phosphorus of a phosphate, the tellurium in a tungstate."""
        bound = {i for bond in self.stated for i in bond}
        others = Counter(i for bond in near if not any(self.numbers[i] in METALS for i in bond) for i in bond)
        full = {i for i, n in others.items() if n > 3 and self.numbers[i] != 5}
        return {bond: 1 for bond in near if bond not in self.stated and self.is_bond(*bond, bound)
                and not (full.intersection(bond) and any(self.numbers[i] in METALS for i in bond))}

    def is_bond(self, i: int, j: int, bound: set[int]) -> bool:
        a, b = self.of[i], self.of[j]
        if 1 in (len(self.members[a]), len(self.members[b])):  # an ion, water
            return False
        if a == b:
            return a not in self.known and (a not in self.told or any(self.numbers[k] == 1 and k not in bound for k in (i, j)))
        names = tuple(sorted((self.names[i], self.names[j])))
        if names in {("C", "N"), ("O3'", "P")}:  # of a ring, or to a cap
            return True
        if names == ("SG", "SG"):
            return self.distance(i, j) < DISULFIDE
        return not (a in self.known and b in self.known) and not {a, b} & self.told

    # -- the molecules --------------------------------------------------------------------------------------------------

    def read(self) -> Chem.Mol:
        with_orders = any(order > 1 for order in self.stated.values())
        rest = {r for r, atoms in self.members.items() if r not in self.known and len(atoms) > 1 and not (with_orders and r in self.told)}
        atoms = {i for i, r in enumerate(self.of) if r in rest}
        atoms |= {n for i in atoms if self.numbers[i] == 6 for n in self.near[i] if self.of[n][3] == "LYS" and self.numbers[n] == 7}  # C=N of retinal
        for group in self.groups(atoms):
            self.solve(group)
        self.protons()
        self.metals()
        for i in self.alone():
            self.charges[i] = self.ion(i)
        for (i, j), order in sorted(self.orders.items()):
            self.mol.AddBond(i, j, BOND_TYPES[order])
        for i, atom in enumerate(self.mol.GetAtoms()):
            atom.SetFormalCharge(self.charges.get(i, 0))
            atom.SetNoImplicit(i in self.complete or self.numbers[i] in METALS)
        return self.mol.GetMol()

    def alone(self) -> Iterator[int]:
        """The ions among the atoms without bonds."""
        for i, r in enumerate(self.of):
            if (len(self.members[r]) == 1 or self.numbers[i] in HALOGENS) and i not in self.charges and not self.near[i] and (
                    self.numbers[i] in METALS | HALOGENS or r[3] in NAMED_IONS):
                yield i

    def groups(self, atoms: Iterable[int]) -> list[list[int]]:
        """These atoms in sets that are bonded to each other, a metal and the molecules that lend it a pair left apart."""
        left, out = set(atoms), []
        for start in sorted(left):
            if start not in left:
                continue
            group = [start]
            left.discard(start)
            for i in group:
                new = [j for j in self.near[i] if j in left and not self.lends(i, j)]
                left.difference_update(new)
                group.extend(new)
            out.append(sorted(group))
        return out

    def solve(self, group: list[int]) -> None:
        """Bond orders and charges of a ligand, or of a residue of another kind. An atom outside of it that it is bonded to is a
        single bond's end, for which fluorine stands; a metal there binds to what the ligand is by itself."""
        rw, inside, outside = Chem.RWMol(), {i: k for k, i in enumerate(group)}, []
        for i in group:
            rw.AddAtom(Chem.Atom(self.numbers[i]))
        for i, k in inside.items():
            for j in self.near[i]:
                if j in inside:
                    if j > i:
                        rw.AddBond(k, inside[j], Chem.BondType.SINGLE)
                elif self.numbers[j] not in METALS and self.numbers[i] not in METALS:
                    outside.append((k, j))
        for k, _ in outside:
            rw.AddBond(k, rw.AddAtom(Chem.Atom(9)), Chem.BondType.SINGLE)
        conformer = Chem.Conformer(rw.GetNumAtoms())
        for k, i in enumerate([*group, *(j for _, j in outside)]):
            conformer.SetAtomPosition(k, Point3D(*self.positions[i]))
        rw.AddConformer(conformer)
        reader = Reader(rw.GetMol(), others=range(len(group), rw.GetNumAtoms()))
        stated = [self.charges[i] for i in group if i in self.charges]
        complete = None if 1 in self.numbers else False
        lewis = self.cofactor(group, reader) or reader.likeliest(sum(stated) if stated else None, complete)
        for a, i in enumerate(group):
            for b in (b for b in reader.near[a] if a < b < len(group)):
                if order := lewis.orders.get((a, b)):
                    self.orders[pair(i, group[b])] = order
                else:  # the bond of a metal that is an ion
                    self.part(i, group[b])
        for k, i in enumerate(group):
            if lewis.charges.get(k) and i not in self.charges:
                self.charges[i] = lewis.charges[k]
        if not reader.bare and (len(group) > 1 or 1 in self.numbers):
            self.complete.update(group)

    def cofactor(self, group: list[int], reader: Reader) -> Lewis | None:
        """The structure of a residue by its name, where the atoms are bonded as in it: of the ways to lay one on the other the one
        that agrees best with the bonds' lengths."""
        smiles = COFACTORS.get(self.of[group[0]][3])
        if smiles is None or len({self.of[i] for i in group}) > 1 or any(self.numbers[i] == 1 for i in group):
            return None
        whole = Chem.MolFromSmiles(smiles, sanitize=False)
        Chem.SanitizeMol(whole, CHECKS)
        Chem.Kekulize(whole, clearAromaticFlags=True)
        found: list[tuple[float, Lewis]] = []
        size = len(group)
        for match in _all_single(whole).GetSubstructMatches(_all_single(reader.part(list(range(size)))), uniquify=False, maxMatches=64):
            orders = {(a, b): round(whole.GetBondBetweenAtoms(match[a], match[b]).GetBondTypeAsDouble()) for a in range(size) for b in reader.near[a] if a < b < size}
            charges = {k: q for k, i in enumerate(match) if (q := whole.GetAtomWithIdx(i).GetFormalCharge())}
            found.append((sum((reader.multiple(a, b) - order) ** 2 for (a, b), order in orders.items()), Lewis(orders, charges)))
        if not found:
            return None
        reader.bare = any(atom.GetTotalNumHs() for atom in whole.GetAtoms())
        return min(found, key=lambda way: way[0])[1]

    def part(self, i: int, j: int) -> None:
        del self.orders[pair(i, j)]
        self.near[i].remove(j)
        self.near[j].remove(i)

    def bonds_of(self, i: int) -> int:
        return sum(self.orders[pair(i, n)] for n in self.near[i] if self.numbers[n] not in METALS)

    def protons(self) -> None:
        """The charges and double bonds the hydrogens of a residue of a known kind tell. An atom with a bond too many hands its double
        bond to another one on the same carbon atom (a histidine's other nitrogen, an acid's other oxygen) or has a charge."""
        having = {self.of[i] for i, z in enumerate(self.numbers) if z == 1} & self.known
        for i, z in enumerate(self.numbers):
            if z not in {7, 8} or self.of[i] not in having or i in self.charges:
                continue
            usual = 3 if z == 7 else 2
            if self.bonds_of(i) > usual:
                carbon = next((n for n in self.near[i] if self.orders[pair(i, n)] == 2), None)
                other = next((n for n in self.near[carbon] if n != i and self.numbers[n] == z and self.bonds_of(n) < usual), None) if carbon is not None else None
                if other is None or carbon is None:
                    self.charges[i] = 1
                else:
                    self.orders[pair(i, carbon)], self.orders[pair(other, carbon)] = 1, 2
        for i in range(len(self.numbers)):
            if self.names[i] in ACIDS and self.of[i] in having and i not in self.charges and self.bonds_of(i) == 1:
                self.charges[i] = -1

    def ion(self, i: int) -> int:
        return NAMED_IONS.get(self.of[i][3], IONS.get(self.numbers[i], 2))

    def metals(self) -> None:
        """The bonds of metals to other molecules. Each takes a lone pair: of nitrogen, of water, of an acid's anion."""
        for m in [i for i, z in enumerate(self.numbers) if z in METALS]:
            donors = [i for i in self.near[m] if self.lends(i, m)]
            if self.numbers[m] in S_BLOCK:
                for i in donors:
                    self.part(i, m)
                continue
            if donors and len(donors) == len(self.near[m]) and m not in self.charges:
                self.charges[m] = self.ion(m)
            if (cluster := CLUSTERS.get(self.of[m][3])) is not None:
                irons = [i for i in self.members[self.of[m]] if self.numbers[i] in METALS]
                self.charges[m] = self.charges.get(m, 0) + (irons.index(m) < cluster)
            for i in donors:
                if self.numbers[i] == 7 and i in self.complete and i not in self.charges and self.bonds_of(i) == 2:
                    continue  # nitric oxide has an electron for a bond of its own
                partner = next((n for n in self.near[i] if self.numbers[i] == 6 and self.charges.get(n) == 1 and self.orders[pair(i, n)] == 3), None)
                if partner is not None:  # carbon monoxide, an isocyanide: M=C=O, as in an XYZ file
                    self.orders[pair(i, m)] = self.orders[pair(i, partner)] = 2
                    self.charges[i] = self.charges[partner] = 0
                    continue
                self.charges[m] = self.charges.get(m, 0) - 1
                self.charges[i] = self.donor(i) + 1

    def donor(self, i: int) -> int:
        """The charge of an atom before it gives a lone pair to a metal: -1 for a thiolate, a phenolate, an acid's oxygen."""
        if i in self.charges:
            return self.charges[i]
        others = [n for n in self.near[i] if self.numbers[n] not in METALS]
        if self.of[i][3] == "HIS" and self.numbers[i] == 7:
            self.turn_histidine(i, others)
        if self.numbers[i] not in {8, 16, 34} or len(others) != 1 or self.numbers[others[0]] == 1 or self.orders[pair(i, others[0])] > 1:
            return 0
        alcohol = self.numbers[i] == 8 and self.numbers[others[0]] == 6 and all(self.orders[pair(others[0], n)] == 1 for n in self.near[others[0]])
        return 0 if alcohol else -1

    def turn_histidine(self, i: int, others: list[int]) -> None:
        """The nitrogen that binds the metal is the one without a hydrogen, the one with the double bond."""
        between = next((n for n in others if self.names[n] == "CE1"), None)
        if between is None or self.orders[pair(i, between)] == 2:
            return
        other = next((n for n in self.near[between] if n != i and self.numbers[n] == 7), None)
        if other is not None and not any(self.numbers[n] in METALS for n in self.near[other]):
            self.orders[pair(i, between)], self.orders[pair(other, between)] = 2, 1
