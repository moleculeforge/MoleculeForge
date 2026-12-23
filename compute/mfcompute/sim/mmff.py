"""MMFF94 as RDKit has it, with its known faults put right.

* RDKit writes the bonds as MMFF94 sees them into the molecule it is handed: caffeine and the pyridones would come back from
  every relaxation with single and double bonds in place of aromatic ones. Here it gets a copy (``typed``).
* It takes a ring of seven atoms or more for aromatic by its 4n + 2 π electrons, where MMFF94 has aromatic rings of five and
  six atoms only: tropone and colchicine would get six double bonds, a porphyrin C–C bonds of 1.54 Å. And it takes a ring that
  goes through a sulfone for thiophene's: the S=O of a benzisothiazole dioxide would be 1.61 Å, its C=N 1.34. Here such rings
  are hidden from it. MMFF94 would then have single and double bonds alternate in azulene, tropylium and porphyrins too, where
  they are alike: there a bond has the mean of both lengths over the Kekulé structures (within 0.02 Å of GFN2-xTB, not 0.05).
* Where MMFF94 has no parameters for a bond, those of mmff_bonds.py take the place of RDKit's.
"""

from __future__ import annotations

import functools
import itertools
from collections.abc import Callable, Mapping
from typing import Any

import numpy as np
from rdkit import Chem
from rdkit.Chem import rdForceFieldHelpers

from ..rpc import CHEMISTRY_ERROR, RpcError
from .mmff_bonds import BONDS

SHARE = "_share"  # on a bond: the share of the Kekulé structures in which it is a double one
# MMFF94's (force constant, length) of a double bond and of a single one between unsaturated atoms, by their atomic numbers.
DOUBLE_OR_SINGLE = {(6, 6): ((9.505, 1.333), (5.310, 1.430)), (6, 7): ((10.077, 1.290), (6.385, 1.360))}
FLAT = 12.0  # kcal/mol; how strongly MMFF94 resists turning a C=C, for each of the torsions about it
LARGEST_SYSTEM = 64  # atoms; counting the structures of larger ones could take long


def typed(mol: Chem.Mol, variant: str = "MMFF94") -> tuple[Chem.Mol, Any]:
    """A copy of the molecule with the bonds MMFF94 sees in it, and RDKit's parameters for that (None where some atom has no
    type). RDKit takes them from the molecule it is asked with: always ask with this copy."""
    seen = Chem.Mol(mol)
    properties = rdForceFieldHelpers.MMFFGetMoleculeProperties(seen, mmffVariant=variant)
    if properties is None:
        return seen, None
    mistaken = [set(ring) for ring in _aromatic_rings(seen) if len(ring) > 6 or _through_sulfone(seen, ring)]
    if mistaken:
        seen = Chem.Mol(mol)
        Chem.Kekulize(seen, clearAromaticFlags=True)
        _hide_rings(seen, mistaken)
        properties = rdForceFieldHelpers.MMFFGetMoleculeProperties(seen, mmffVariant=variant)
    for bond, share in _shares(mol, seen).items():
        seen.GetBondWithIdx(bond).SetDoubleProp(SHARE, share)
    return seen, properties


def _aromatic_rings(mol: Chem.Mol) -> list[tuple[int, ...]]:
    return [ring for ring in mol.GetRingInfo().BondRings() if all(mol.GetBondWithIdx(b).GetIsAromatic() for b in ring)]


def _through_sulfone(mol: Chem.Mol, ring: tuple[int, ...]) -> bool:
    """Whether a ring, given by its bonds, goes through a sulfur with more than two neighbours."""
    return any(a.GetAtomicNum() == 16 and a.GetDegree() > 2 for bond in ring for a in (mol.GetBondWithIdx(bond).GetBeginAtom(), mol.GetBondWithIdx(bond).GetEndAtom()))


def _shares(mol: Chem.Mol, seen: Chem.Mol) -> dict[int, float]:
    """The share of the Kekulé structures in which a bond is a double one, for the bonds of azulenes, tropylium, porphyrins and
    the like: aromatic by Hückel's rule in ``mol`` and not to MMFF94 in ``seen``. Systems with a C=O in the ring (tropone,
    pyridones) are left out: their bonds alternate in truth as well."""
    if all(seen.GetBondWithIdx(b.GetIdx()).GetIsAromatic() for b in mol.GetBonds() if b.GetIsAromatic()):
        return {}
    drawn = Chem.Mol(mol)
    Chem.Kekulize(drawn, clearAromaticFlags=True)
    double = {b.GetIdx() for b in drawn.GetBonds() if b.GetBondType() == Chem.BondType.DOUBLE}
    known = {b for ring in _aromatic_rings(seen) if len(ring) == 6 for b in ring}
    around = {a.GetIdx(): [b for b in a.GetBonds() if b.GetIsAromatic()] for a in mol.GetAtoms()}
    shares: dict[int, float] = {}
    met: set[int] = set()
    for start in around:
        if start in met or not around[start]:
            continue
        system = [start]
        met.add(start)
        for atom in system:
            further = [n for n in (b.GetOtherAtomIdx(atom) for b in around[atom]) if n not in met]
            met.update(further)
            system += further
        bonds = {b.GetIdx(): (b.GetBeginAtomIdx(), b.GetEndAtomIdx()) for atom in system for b in around[atom]}
        if len(system) > LARGEST_SYSTEM or all(seen.GetBondWithIdx(b).GetIsAromatic() for b in bonds):
            continue
        if any(b.GetIdx() in double and b.GetIdx() not in bonds for atom in system for b in mol.GetAtomWithIdx(atom).GetBonds()):
            continue
        paired = {atom for b in double & bonds.keys() for atom in bonds[b]}
        carbon = {atom for atom in system if mol.GetAtomWithIdx(atom).GetAtomicNum() == 6}
        atoms = [atom for atom in system if atom in paired or atom in carbon]  # the others give a lone pair
        place = {atom: n for n, atom in enumerate(atoms)}
        structures = _structures(
            [[place[n] for n in (b.GetOtherAtomIdx(atom) for b in around[atom]) if n in place] for atom in atoms],
            [atom in carbon for atom in atoms], len(carbon - paired))
        everything = (1 << len(atoms)) - 1
        for b, (i, j) in bonds.items():
            if b not in known and i in place and j in place:
                share = structures(everything & ~(1 << place[i]) & ~(1 << place[j])) / structures(everything)
                if 0 < share < 1:
                    shares[b] = share
    return shares


def _structures(neighbours: list[list[int]], carbon: list[bool], charged: int) -> Callable[[int], int]:
    """How many ways there are to draw double bonds between the atoms of a set, given as bits, so that each has one but for as
    many carbon atoms as are charged."""

    @functools.cache
    def ways(left: int, without: int) -> int:
        if not left:
            return int(without == 0)
        atom = (left & -left).bit_length() - 1
        rest = left & ~(1 << atom)
        charge = ways(rest, without - 1) if without and carbon[atom] else 0
        return charge + sum(ways(rest & ~(1 << n), without) for n in neighbours[atom] if rest >> n & 1)

    return lambda atoms: ways(atoms, charged)


def _hide_rings(mol: Chem.Mol, mistaken: list[set[int]]) -> None:
    """Take these rings, and all of more than six atoms, out of the molecule's list of rings, which is where RDKit looks for
    them. A ring that shares every bond with others stays."""
    opened: dict[int, Chem.BondType] = {}
    while True:
        rings = mol.GetRingInfo().BondRings()
        hide = [ring for ring in rings if len(ring) > 6 or set(ring) in mistaken]
        kept = {b for ring in rings if ring not in hide for b in ring}
        open_here = next((b for ring in hide for b in ring if b not in kept), None)
        if open_here is None:
            break
        bond = mol.GetBondWithIdx(open_here)
        opened[open_here] = bond.GetBondType()
        bond.SetBondType(Chem.BondType.ZERO)  # RDKit finds no ring through such a bond
        mol.ClearComputedProps(includeRings=True)
        Chem.GetSymmSSSR(mol)
    for b, order in opened.items():
        mol.GetBondWithIdx(b).SetBondType(order)


def stretch(mol: Chem.Mol, properties: Any, a: int, b: int) -> tuple[int, float, float] | None:
    """MMFF94's (type, force constant, length) of a bond of the copy ``typed`` made: RDKit's, or the one here."""
    found: tuple[int, float, float] | None = properties.GetMMFFBondStretchParams(mol, a, b)
    if found is None:
        return None
    bond = mol.GetBondBetweenAtoms(a, b)
    if bond.HasProp(SHARE):
        kinds = DOUBLE_OR_SINGLE.get(_sorted(bond.GetBeginAtom().GetAtomicNum(), bond.GetEndAtom().GetAtomicNum()))
        if kinds is not None:
            share, ((force_2, length_2), (force_1, length_1)) = bond.GetDoubleProp(SHARE), kinds
            return found[0], share * force_2 + (1 - share) * force_1, share * length_2 + (1 - share) * length_1
    own = BONDS.get((found[0], *_sorted(properties.GetMMFFAtomType(a), properties.GetMMFFAtomType(b))))
    return found if own is None else (found[0], *own)


def torsion(mol: Chem.Mol, properties: Any, h: int, i: int, j: int, k: int) -> tuple[float, float, float]:
    """MMFF94's V1, V2 and V3 (kcal/mol) for turning the bond i–j of the copy ``typed`` made. RDKit has none for some pairs of
    types in porphyrins, and those of a single bond let the rings buckle that these bonds are in."""
    found = properties.GetMMFFTorsionParams(mol, h, i, j, k)
    v1, v2, v3 = found[1:] if found is not None else (0.0, 0.0, 0.0)
    return v1, max(v2, FLAT) if mol.GetBondBetweenAtoms(i, j).HasProp(SHARE) else v2, v3


def _sorted(a: int, b: int) -> tuple[int, int]:
    return (a, b) if a <= b else (b, a)


MDYNE_A_TO_KCAL = 143.9325
RAD_TO_DEG = 57.29577951308232
STRETCH_BEND_K = MDYNE_A_TO_KCAL / RAD_TO_DEG
LINEAR_TYPES = {4, 42, 53, 61}  # MMFFPROP "lin" flag: sp carbon, sp nitrogen, central =N=, isonitrile N
FAR = 10.0  # Å; where the second spring of a corrected bond sets out from
HELD = 35.0  # mdyn/Å; how strongly a stated length is held, some ten times as strongly as a bond


class Field:
    """RDKit's MMFF94 on the molecule's own coordinates, with its calls. A bond that is in ``BONDS`` is put right by two springs
    on top of RDKit's own term, from 0 and from ``FAR`` Å: together they are a straight line and a parabola, which take off
    RDKit's force where the bond should rest and give it its strength there."""

    def __init__(self, mol: Chem.Mol, variant: str = "MMFF94", *, between_molecules: bool = True, reach: float = 100.0,
                 lengths: Mapping[tuple[int, int], float] | None = None) -> None:
        """``lengths`` (Å): of the bonds to a heavier element that an atom here stands in for, each by its two atoms, the lower
        index first. The coupling of bonds and angles would take them for strained ones and close every angle beside them
        (H–C–Bi to 99°): it is left out."""
        self._mol = mol
        self._seen, properties = typed(mol, variant)
        field = None
        if properties is not None:
            if lengths:
                properties.SetMMFFStretchBendTerm(False)
            field = rdForceFieldHelpers.MMFFGetMoleculeForceField(self._seen, properties, nonBondedThresh=reach, ignoreInterfragInteractions=not between_molecules)
        if field is None:
            raise RpcError(CHEMISTRY_ERROR, f"Could not set up {variant}", {"code": "NO_FF_PARAMS"})
        self._ff: Any = field
        self._ff.Initialize()
        self._at_rest = 0.0
        too_long = self._correct_bonds(properties, lengths or {})
        if too_long and not lengths:
            self._correct_coupling(properties, too_long)
        self._keep_flat(properties)

    def _correct_bonds(self, properties: Any, lengths: Mapping[tuple[int, int], float]) -> dict[tuple[int, int], float]:
        """How much too long RDKit has each bond that is put right (Å), by its two atoms either way round."""
        too_long: dict[tuple[int, int], float] = {}
        for bond in self._seen.GetBonds():
            i, j = bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()
            by_rule, right = properties.GetMMFFBondStretchParams(self._seen, i, j), stretch(self._seen, properties, i, j)
            stated = lengths.get(_sorted(i, j))
            if right is not None and stated is not None:
                right = right[0], HELD, stated
            if right is None or right == by_rule:
                continue
            (_, force, length), (_, own_force, own_length) = by_rule, right
            off = own_length - length
            energy = MDYNE_A_TO_KCAL * force * (off**2 / 2 - off**3 + 7 / 6 * off**4)
            slope = MDYNE_A_TO_KCAL * force * (off - 3 * off**2 + 14 / 3 * off**3)
            more = MDYNE_A_TO_KCAL * own_force - MDYNE_A_TO_KCAL * force * (1 - 6 * off + 14 * off**2)
            far = (more * own_length + slope) / FAR
            near = more - far
            self._ff.MMFFAddDistanceConstraint(i, j, False, 0.0, 0.0, near)
            self._ff.MMFFAddDistanceConstraint(i, j, False, FAR, FAR, far)
            self._at_rest += energy + near * own_length**2 / 2 + far * (own_length - FAR) ** 2 / 2
            too_long[i, j] = too_long[j, i] = -off
        return too_long

    def _correct_coupling(self, properties: Any, too_long: dict[tuple[int, int], float]) -> None:
        """MMFF94 couples each angle to how much its two bonds are stretched, which RDKit reckons from the length it has."""
        for atom in self._seen.GetAtoms():
            j = atom.GetIdx()
            if properties.GetMMFFAtomType(j) in LINEAR_TYPES:
                continue
            for i, k in itertools.combinations(sorted(n.GetIdx() for n in atom.GetNeighbors()), 2):
                if (i, j) not in too_long and (k, j) not in too_long:
                    continue
                coupled, bend = properties.GetMMFFStretchBendParams(self._seen, i, j, k), properties.GetMMFFAngleBendParams(self._seen, i, j, k)
                if coupled is None or bend is None:
                    continue
                slope = STRETCH_BEND_K * (coupled[1] * too_long.get((i, j), 0.0) + coupled[2] * too_long.get((k, j), 0.0))
                self._ff.MMFFAddAngleConstraint(i, j, k, False, 0.0, 0.0, slope / 360)
                self._ff.MMFFAddAngleConstraint(i, j, k, False, 180.0, 180.0, -slope / 360)
                self._at_rest += slope * (bend[2] - 90)

    def _keep_flat(self, properties: Any) -> None:
        """What ``torsion`` adds to RDKit's own terms, as a parabola about whichever flat position is the nearer one."""
        at = self._seen.GetConformer().GetPositions()
        for bond in self._seen.GetBonds():
            if not bond.HasProp(SHARE):
                continue
            i, j = bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()
            for h, k in itertools.product((n.GetIdx() for n in bond.GetBeginAtom().GetNeighbors()), [n.GetIdx() for n in bond.GetEndAtom().GetNeighbors()]):
                if h in (j, k) or k == i:
                    continue
                known = properties.GetMMFFTorsionParams(self._seen, h, i, j, k)
                lacking = torsion(self._seen, properties, h, i, j, k)[1] - (known[2] if known is not None else 0.0)
                same_side = np.cross(at[h] - at[i], at[j] - at[i]) @ np.cross(at[k] - at[j], at[j] - at[i]) > 0
                if lacking > 0:
                    flat = 0.0 if same_side else 180.0
                    self._ff.MMFFAddTorsionConstraint(h, i, j, k, False, flat, flat, lacking / RAD_TO_DEG**2)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._ff, name)

    def _follow(self) -> None:
        self._seen.GetConformer().SetPositions(self._mol.GetConformer().GetPositions())
        self._ff.Initialize()  # it keeps the distances between the atoms

    def CalcEnergy(self) -> float:
        self._follow()
        return float(self._ff.CalcEnergy()) - self._at_rest

    def CalcGrad(self) -> Any:
        self._follow()
        return self._ff.CalcGrad()

    def Minimize(self, maxIts: int = 200, forceTol: float = 1e-4, energyTol: float = 1e-6) -> int:
        self._follow()
        forceTol /= max(1.0, 0.1 * abs(self._at_rest))  # RDKit allows more force the larger the energy is, that of the springs included
        more_steps_needed = int(self._ff.Minimize(maxIts=maxIts, forceTol=forceTol, energyTol=energyTol))
        self._mol.GetConformer().SetPositions(self._seen.GetConformer().GetPositions())
        return more_steps_needed
