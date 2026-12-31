"""UFF, the force field for what MMFF94 does not know, as RDKit has it and with its known faults put right.

* A bond's length in UFF is the sum of two radii. That does for most of organic chemistry, but the bonds of boron, silicon,
  phosphorus and what lies below them are 0.07 Å off on average, and those to fluorine 0.13. These get their usual length
  (``reference``), as does any other that UFF would have outside its usual range (O–O 1.32 Å), and a metal's bond that of
  ``shapes.metal_bond``.
* The oxygen of a boronic acid is an ether's to UFF, which turns the O–H at right angles to the plane around boron: the top
  of the barrier. The lone pairs of O, N and S fill the empty orbital of a boron with three neighbours, and lie flat with it.
* At selenium, arsenic, bismuth and their like every angle is the hydride's (90.6° at Se), at divalent tin a tetrahedron's.
  Between other ligands than hydrogen they are 94 to 100° (``beside_pair``).
* It has no charges: a carboxylic acid with its O–H turned away from the C=O, 6 kcal/mol higher, is as good as any other.
  Where forms are compared, ``coulomb`` adds them.
* A metal is a tetrahedron (zinc) or all right angles (iron, the lanthanides), whatever its ligands are, and an element may
  have no type at all: ``fits`` says so, and ``tidy`` holds the shape around such an atom instead.
* It has no term for the groups at the ends of C=C=C and the like, which are at right angles: ``torsions.across``.
"""

from __future__ import annotations

import itertools
import math
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from typing import Any

import numpy as np
from rdkit import Chem
from rdkit.Chem import rdForceFieldHelpers, rdPartialCharges
from rdkit.ForceField import rdForceField

from . import conformers, diatomics, large, reference, shapes, torsions
from .packing import COULOMB
from .xyz import METALS


@contextmanager
def _typed(mol: Chem.Mol) -> Iterator[None]:
    """RDKit takes UFF's type of an atom from its hybridisation."""
    flat = [mol.GetAtomWithIdx(i) for i in conformers.flat_lone_pairs(mol)]
    for atom in flat:
        atom.SetHybridization(Chem.HybridizationType.SP2)
    try:
        yield
    finally:
        for atom in flat:
            atom.SetHybridization(Chem.HybridizationType.SP3)


def has_types(mol: Chem.Mol) -> bool:
    with _typed(mol):
        return bool(rdForceFieldHelpers.UFFHasAllMoleculeParams(mol))


#: Between these, how long a bond is depends on what is beside it (an amide's C–N), which UFF knows and a table does not.
ORGANIC = {1, 6, 7, 8, 9, 16, 17, 35, 53}


def _ether(one: Chem.Atom, other: Chem.Atom) -> bool:
    """Whether a bond is one between a saturated carbon and an oxygen no metal holds: 1.41 to 1.45 Å, for which UFF has 1.38 to
    1.39, as it is in an alkoxide (B3LYP)."""
    ends = {a.GetAtomicNum(): a for a in (one, other)}
    return ends.keys() == {6, 8} and ends[6].GetDegree() == 4 and all(a.GetAtomicNum() not in METALS for a in ends[8].GetNeighbors())


def _length(bond: Chem.Bond, by_uff: float) -> float:
    ends = bond.GetBeginAtom(), bond.GetEndAtom()
    if any(a.GetAtomicNum() in METALS for a in ends) or diatomics.length(bond) is not None:
        return shapes.bond_length(ends[0], ends[1].GetIdx())
    usual, extra = reference.bond_type(bond)[2], max(shapes.longer(*ends), shapes.longer(*ends[::-1]))
    known = not extra and reference.shared(bond) is None and usual.low <= by_uff <= usual.high and all(a.GetAtomicNum() in ORGANIC for a in ends) and not _ether(*ends)
    return by_uff if known else usual.typical + extra


#: How strong the springs that correct a length are, beside UFF's own.
SPRING = 0.25


def beside_pair(atom: Chem.Atom) -> Iterator[tuple[int, int, float]]:
    """The usual angles (degrees) at a heavier atom under a lone pair, each by its two ends: (CH₃)₂Se has 96.3, CH₃SeH 95.5,
    AsF₃ 95.8, AsCl₃ 98.7, SnCl₂ 99, OSeF₂ 104.8 beside the oxygen, SeO₂ 113.8 and TeO₂ 110. A ring sets its own. Those of a
    lighter atom are UFF's but for a few (``shapes.own_angle``) and those of a ring of four with a metal."""
    z, n = atom.GetAtomicNum(), atom.GetDegree()
    yield from shapes.in_chelate_of_four(atom)
    for one, other in itertools.combinations(atom.GetNeighbors(), 2):
        if (own := shapes.own_angle(atom, one, other)) is not None:
            yield one.GetIdx(), other.GetIdx(), own
    if z not in (32, 33, 34, 50, 51, 52, 82, 83) or not 2 <= n <= 3 or not n < shapes.electron_pairs(atom) <= 4:
        return
    rings = atom.GetOwningMol().GetRingInfo()
    for one, other in itertools.combinations(atom.GetBonds(), 2):
        ends = [bond.GetOtherAtom(atom) for bond in (one, other)]
        if not any({atom.GetIdx(), *(end.GetIdx() for end in ends)} <= set(ring) for ring in rings.AtomRings()):
            room = [112.0 if bond.GetBondType() != Chem.BondType.SINGLE else {1: 91.0, 6: 96.0, 9: 96.0}.get(end.GetAtomicNum(), 99.0)
                    for bond, end in zip((one, other), ends, strict=True)]
            yield ends[0].GetIdx(), ends[1].GetIdx(), sum(room) / 2


def _bend(by_uff: float, degrees: float, flat: bool) -> tuple[float, float]:
    """UFF's energy for an angle that would be ``by_uff``, or 120° at a ``flat`` atom, and its slope (per radian), for a
    strength of 1."""
    rest, angle = math.radians(by_uff), math.radians(degrees)
    if flat:
        return (1 - math.cos(3 * angle)) / 9, math.sin(3 * angle) / 3
    two = 1 / (4 * math.sin(rest) ** 2)
    one = -4 * two * math.cos(rest)
    none = two * (2 * math.cos(rest) ** 2 + 1)
    return none + one * math.cos(angle) + two * math.cos(2 * angle), -one * math.sin(angle) - 2 * two * math.sin(2 * angle)


#: The angles (degrees) that RDKit gives a flat atom in a ring of three or four for UFF's 120: in the ring, and beside it.
IN_SMALL_RING = {3: (60.0, 150.0), 4: (90.0, 135.0)}


def _bending(mol: Chem.Mol, a: int, i: int, b: int) -> tuple[float, float, bool] | None:
    """How strong UFF's angle term is that RDKit sets up, the angle (degrees) it prefers, and whether it is that of a flat atom."""
    known = rdForceFieldHelpers.GetUFFAngleBendParams(mol, a, i, b)
    if known is None or mol.GetAtomWithIdx(i).GetHybridization() != Chem.HybridizationType.SP2:
        return known and (*known, False)
    rings = mol.GetRingInfo()
    small = next((n for n in IN_SMALL_RING if rings.IsAtomInRingOfSize(i, n)), None)
    if small is None:
        return *known, True
    (_, one), (_, other) = (rdForceFieldHelpers.GetUFFBondStretchParams(mol, i, k) for k in (a, b))

    def strength(degrees: float) -> float:  # by UFF's formula, but for what the angle does not change
        cosine = math.cos(math.radians(degrees))
        across = one**2 + other**2 - 2 * one * other * cosine
        return float((3 * one * other * (1 - cosine**2) - across * cosine) / across**2.5)

    rest = IN_SMALL_RING[small][not all(rings.IsAtomInRingOfSize(k, small) for k in (a, b))]
    return known[0] * strength(rest) / strength(known[1]), rest, False


#: How much better off (kcal/mol) what lies in the plane of a flat atom's bonds is about its bond to divalent sulfur, selenium
#: or tellurium than what stands across it: 1.2 in thioanisole and 4.6 in methyl vinyl sulfide (M06-2X/def2-SVP). UFF has 8
#: to 14 the other way round, and folded the flat rings of dithiolates.
ALONG = 2.0


def _across_sulfur(mol: Chem.Mol) -> Iterator[tuple[torsions.Torsion, float, float]]:
    """The torsions about such bonds, each with its share of ``ALONG`` and of what UFF has against it (kcal/mol)."""
    for bond in mol.GetBonds():
        for flat, sulfur in ((bond.GetBeginAtom(), bond.GetEndAtom()), (bond.GetEndAtom(), bond.GetBeginAtom())):
            if sulfur.GetAtomicNum() not in {16, 34, 52} or sulfur.GetDegree() != 2 or sulfur.GetHybridization() != Chem.HybridizationType.SP3:
                continue
            if flat.GetHybridization() != Chem.HybridizationType.SP2 or flat.GetAtomicNum() in {8, 16, 34, 52}:
                continue
            i, j = flat.GetIdx(), sulfur.GetIdx()
            around = [(a.GetIdx(), i, j, b.GetIdx()) for a in flat.GetNeighbors() for b in sulfur.GetNeighbors() if len({a.GetIdx(), i, j, b.GetIdx()}) == 4]
            for atoms in around:
                against = rdForceFieldHelpers.GetUFFTorsionParams(mol, *atoms)
                if against is not None:
                    yield atoms, ALONG / len(around), against / len(around)


class Field:
    """RDKit's force field on the molecule's own coordinates, with its calls. A bond's length is put right by a second,
    weaker spring that sets out from beyond it, so that the two of them rest at the right one, and so is an angle; what
    energy they hold there is taken off."""

    def __init__(self, mol: Chem.Mol, *, between_molecules: bool = True, reach: float = 10.0, original: Chem.Mol | None = None, done: Sequence[int] = ()) -> None:
        """``original``: the molecule as it is, where some atoms of ``mol`` stand in for others; ``done``: atoms whose bonds
        get their lengths otherwise."""
        like = original or mol
        with _typed(mol):
            self._ff: Any = rdForceFieldHelpers.UFFGetMoleculeForceField(mol, vdwThresh=reach, ignoreInterfragInteractions=not between_molecules)
            self._ff.Initialize()
            self._at_rest = 0.0
            for bond in large.bonds(mol):
                i, j = bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()
                stretch = rdForceFieldHelpers.GetUFFBondStretchParams(mol, i, j)
                if stretch is None or i in done or j in done:
                    continue
                strength, by_uff = stretch
                right = _length(like.GetBondBetweenAtoms(i, j), by_uff)
                off = right - by_uff
                if abs(off) > 0.005:
                    start = right + off / SPRING
                    self._ff.UFFAddDistanceConstraint(i, j, False, start, start, SPRING * strength)
                    self._at_rest += 0.5 * strength * off**2 * (1 + 1 / SPRING)
            for atom in like.GetAtoms():
                i = atom.GetIdx()
                for a, b, usual in beside_pair(atom) if i not in done else ():
                    known = _bending(mol, a, i, b)
                    if known is None:
                        continue
                    strength, by_uff, flat = known
                    held, slope = _bend(by_uff, usual, flat)
                    spring = max(SPRING, slope / math.radians(180.0 - usual), -slope / math.radians(usual))  # it may set out from 0 to 180°
                    beyond = math.degrees(slope / spring)
                    second = 0.5 * spring * strength * math.radians(1) ** 2  # its energy goes by the degrees off, squared
                    start = min(180.0, max(0.0, usual + beyond))
                    self._ff.UFFAddAngleConstraint(a, i, b, False, start, start, second)
                    self._at_rest += strength * held + second * beyond**2
            for atoms, v2 in torsions.across(like):
                for bound, force in torsions.wave(v2):
                    self._ff.UFFAddTorsionConstraint(*atoms, False, -bound, bound, force)
                self._at_rest += min(0.0, v2)
            for atoms, along, against in _across_sulfur(mol):
                for bound, force in torsions.wave(along + against):
                    self._ff.UFFAddTorsionConstraint(*atoms, False, -bound, bound, force)
                self._at_rest += against

    def __getattr__(self, name: str) -> Any:
        return getattr(self._ff, name)

    def CalcEnergy(self, *positions: Any) -> float:
        return float(self._ff.CalcEnergy(*positions)) - self._at_rest


#: The element above in the periodic table, or the one above that.
LIGHTER = {34: 16, 52: 16, 33: 15, 51: 15, 83: 15, 32: 14, 50: 14, 82: 14, 31: 13, 49: 13}


def lighter_relative(mol: Chem.Mol) -> Chem.Mol:
    """Methionine for selenomethionine: the forms of the two are the same, and more is known about sulfur."""
    relative = Chem.RWMol(mol)
    for atom in relative.GetAtoms():
        atom.SetAtomicNum(LIGHTER.get(atom.GetAtomicNum(), atom.GetAtomicNum()))
    return relative.GetMol()


def coulomb(mol: Chem.Mol) -> Callable[[np.ndarray], float]:
    """The energy (kcal/mol) between the charges of a molecule's atoms, Gasteiger's, at given positions; those of atoms three
    bonds apart count three quarters, as in MMFF94. Zero for a molecule with an element that has none, such as a metal."""
    copy = lighter_relative(mol)
    with _typed(copy):
        rdPartialCharges.ComputeGasteigerCharges(copy, throwOnParamFailure=False)
    charge = np.array([a.GetDoubleProp("_GasteigerCharge") for a in copy.GetAtoms()])
    if not np.isfinite(charge).all():
        return lambda positions: 0.0
    bonds = Chem.GetDistanceMatrix(mol)
    a, b = np.nonzero(np.triu(bonds > 2))
    strength = COULOMB * charge[a] * charge[b] * np.where(bonds[a, b] == 3, 0.75, 1.0)
    return lambda positions: float((strength / np.maximum(0.5, np.linalg.norm(positions[a] - positions[b], axis=1))).sum())


#: UFF gives these a straight angle, by a formula that has no other: RDKit's energy for a bent one is 10⁹ kcal/mol.
STRAIGHT = {3, 11, 19, 37, 55, 87, 9, 17, 35, 53, 85, 47, 80}


def _angles(atom: Chem.Atom) -> tuple[float, ...]:
    """The angles at which RDKit's UFF terms for an atom are lowest."""
    hybrid = atom.GetHybridization()
    periodic = {Chem.HybridizationType.SP: (180.0,), Chem.HybridizationType.SP2: (120.0,), Chem.HybridizationType.SP3D2: (90.0, 180.0)}
    if hybrid in periodic:
        return periodic[hybrid]
    a, b = (n.GetIdx() for n in list(atom.GetNeighbors())[:2])
    typed = rdForceFieldHelpers.GetUFFAngleBendParams(atom.GetOwningMol(), a, atom.GetIdx(), b)
    rest = 180.0 if atom.GetAtomicNum() in STRAIGHT else float(typed[1]) if typed else 109.47
    if hybrid == Chem.HybridizationType.SP3D and atom.GetDegree() == 5 and rest < 179.0:
        return 90.0, 120.0, 180.0
    return (rest,)


def fits(atom: Chem.Atom) -> bool:
    """Whether UFF, where it has a type for the atom, has one for its shape: the angles its terms prefer are the shape's. It
    knows a metal as a tetrahedron (zinc) or by right angles (iron, the lanthanides), whatever its ligands are: it folds
    FeCl₄⁻, buckles a zinc porphyrin and pulls the legs of (C₆H₆)Cr(CO)₃ out of place."""
    z, n = atom.GetAtomicNum(), atom.GetDegree()
    if n < 2:
        return True
    if z not in STRAIGHT and z in shapes.MAIN_GROUP and shapes.electron_pairs(atom) <= 4 and (z not in METALS or shapes.electron_pairs(atom) > n):
        # An ordinary atom, or a heavy one under a lone pair. Phosphorus is a pyramid in UFF, whatever its type.
        return not (z in (15, 33, 51) and shapes.trigonal(atom)) and not shapes.in_line(atom)
    shape = shapes.shape_of(atom)
    if shape is None or (not shape.held and z in STRAIGHT):  # a small ring's angle is not straight: Al₂Cl₆
        return False
    rest = _angles(atom)
    # The ligand of a narrow chelate ring sets the angle, not the metal: 65° at the calcium of its EDTA complex, for UFF's 90.
    off = [min(abs(min(angle, shape.bites.get(pair, angle)) - r) for r in rest) for pair, angle in shape.held.items()]
    return math.sqrt(sum(x * x for x in off) / max(1, len(off))) < shapes.STRAYED


def settle(ff: rdForceField.ForceField | Field, max_steps: int, force_tol: float = 1e-4, energy_tol: float = 1e-6) -> int:
    """``ff.Minimize``, 0 when it converged. RDKit raises an error where every force is zero at the start, as in Cl₂ at its
    rest length: that structure is at its minimum already."""
    if max(map(abs, ff.CalcGrad()), default=0.0) < 1e-9:
        return 0
    return int(ff.Minimize(maxIts=max_steps, forceTol=force_tol, energyTol=energy_tol))


#: Stands in, while a structure is tidied, for an element UFF cannot do: UFF takes it with any number of bonds.
STAND_IN = 12
#: The springs (kcal/mol per squared degree) that hold the angles of a shape, and those between ligands that a narrow chelate
#: ring draws aside: they share out among them what the ring takes from the shape. Beyond so many degrees these give way: the
#: outer donors of calcium's EDTA complex, opposite each other in an octahedron, are some 130° apart, and pulled the rings open.
HOLDS, SHARES, ASIDE = 1.0, 0.1, 10.0


def _lean(mol: Chem.Mol, ends: tuple[int, int], middle: int, degrees: float) -> float:
    """How hard (kcal/mol per degree) UFF's own term pulls at an angle of so many degrees, up if below zero. To an atom that
    stands in for a metal every angle is a tetrahedron's, and a square with a chelate ring in it buckled."""
    hybrid, known = mol.GetAtomWithIdx(middle).GetHybridization(), rdForceFieldHelpers.GetUFFAngleBendParams(mol, ends[0], middle, ends[1])
    if known is None or hybrid in (Chem.HybridizationType.SP, Chem.HybridizationType.SP2, Chem.HybridizationType.SP3D, Chem.HybridizationType.SP3D2):
        return 0.0
    return float(known[0]) * _bend(known[1], degrees, False)[1] * math.radians(1)


def tidy(mol: Chem.Mol, found: list[shapes.Shape], turns: Sequence[conformers.Turn] = ()) -> float | None:
    """A short UFF minimisation in place with the shapes held, and their bonds at their lengths. An atom UFF cannot do
    (platinum, xenon, the sulfur of SF₆) is stood in for. ``turns``: torsion angles held as well. Returns the energy, good
    for comparing forms of the same molecule only; None where UFF knows an atom besides those not."""
    found = [shapes.as_embedded(mol, s) for s in found]
    work = shapes.loosened(mol, found)
    centres = [(s, mol.GetAtomWithIdx(s.atom)) for s in found]
    unknown = [s for s, atom in centres if shapes.in_line(atom) or (atom.GetAtomicNum() in STRAIGHT and not fits(atom))]
    if not has_types(work):
        unknown = [s for s in found if s in unknown or any(
            rdForceFieldHelpers.GetUFFBondStretchParams(mol, s.atom, n) is None for n in s.neighbours)]
    for shape in unknown:
        work.GetAtomWithIdx(shape.atom).SetAtomicNum(STAND_IN)
    work.UpdatePropertyCache(strict=False)
    if not has_types(work):  # it has none for selenium or arsenic with a double bond, in an aromatic ring too
        for atom in work.GetAtoms():
            if atom.GetAtomicNum() in LIGHTER and atom.GetHybridization() in (Chem.HybridizationType.SP2, Chem.HybridizationType.SP):
                atom.SetAtomicNum(LIGHTER[atom.GetAtomicNum()])
        if not has_types(work):
            return None
    ff = Field(work, original=mol, done=[s.atom for s in found])
    for shape in found:
        for n, length in zip(shape.neighbours, shape.lengths, strict=True):
            spring = 20000.0 if shape.side_on else 5000.0
            own, by_uff = rdForceFieldHelpers.GetUFFBondStretchParams(work, shape.atom, n) or (0.0, 0.0)
            start = length + (length - by_uff) * own / spring  # from where it and UFF's own rest at the right length
            ff.UFFAddDistanceConstraint(shape.atom, n, False, start, start, spring)
        nearly = {pair: angle for pair, angle in shape.loose.items() if shape.slack[pair] == shapes.NEARLY}
        if not shape.side_on:
            aside = shape.give()
            for (a, b), angle in (shape.held | nearly).items():
                far = max(aside.get(a, 0.0), aside.get(b, 0.0))
                shared = (a, b) not in shape.bites and ((a, b) in nearly or far > 2.0)
                strength = SHARES * min(1.0, (ASIDE / max(far, 1.0)) ** 2) if shared else HOLDS
                ends = shape.neighbours[a], shape.neighbours[b]
                middle = angle + _lean(work, ends, shape.atom, angle) / (2 * strength)
                ff.UFFAddAngleConstraint(ends[0], shape.atom, ends[1], False, min(179.0, middle - 0.5), min(180.0, middle + 0.5), strength)
            continue
        # As distances: UFF's angle constraints between so many neighbours, some of them opposite each other, end anywhere.
        for (a, b), angle in (shape.held | shape.loose).items():
            give = 0.0 if (a, b) in shape.held else shapes.NEARLY / 2 if (a, b) in nearly else 30.0
            low, high = max(0.0, angle - give), min(180.0, angle + give)
            near, far = (shapes.third_side(shape.lengths[a], shape.lengths[b], x) for x in (low, high))
            ff.UFFAddDistanceConstraint(shape.neighbours[a], shape.neighbours[b], False, near, far, 500.0)
        for site in shape.side_on:
            for a, b in itertools.combinations(site, 2):
                if work.GetBondBetweenAtoms(a, b) is not None:
                    held = shapes.held_bond(mol.GetAtomWithIdx(a), mol.GetAtomWithIdx(b))
                    ff.UFFAddDistanceConstraint(a, b, False, held, held, 5000.0)
    for atoms, degrees in turns:
        ff.UFFAddTorsionConstraint(*atoms, False, degrees - 5.0, degrees + 5.0, 1.0)
    settle(ff, 500)
    mol.GetConformer().SetPositions(work.GetConformer().GetPositions())
    return float(ff.CalcEnergy())
