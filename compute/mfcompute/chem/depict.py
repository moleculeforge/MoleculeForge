"""2D depiction coordinates shared by the sketcher (chem.layout2d), the library build and reports."""

from __future__ import annotations

import contextlib
import math
from collections.abc import Iterable

import numpy as np
from numpy.typing import NDArray
from rdkit import Chem
from rdkit.Chem import rdDepictor
from scipy.spatial import cKDTree

from . import convert, large, stereocentres
from .xyz import METALS

FloatArray = NDArray[np.float64]

#: The most atoms, hydrogen aside, that are drawn as a chemist would draw them, counted over the pieces with more than ``SMALL``
#: atoms. CoordGen needs 1–3 s for so many, and minutes for a protein whose disulfide bonds close rings of hundreds of atoms.
LARGEST, SMALL = 500, 50


def too_large(rd: Chem.Mol) -> bool:
    """Whether a molecule has too many atoms for a drawing that could be read, or made in time."""
    if rd.GetNumAtoms() <= LARGEST:
        return False
    sizes = (sum(rd.GetAtomWithIdx(i).GetAtomicNum() != 1 for i in piece) for piece in Chem.GetMolFrags(rd))
    return sum(size for size in sizes if size > SMALL) > LARGEST


def _seen_from_the_side(rd: Chem.Mol) -> list[list[float]]:
    """The 3D structure as it looks where it is widest."""
    at = rd.GetConformer().GetPositions()
    at = at - at.mean(axis=0)
    axes = np.linalg.eigh(at.T @ at)[1][:, ::-1][:, :2]
    axes *= np.where(axes[np.abs(axes).argmax(axis=0), [0, 1]] < 0, -1, 1)  # an axis has no sign of its own
    return [[round(float(x), 4), round(float(y), 4)] for x, y in at @ axes]


def _shows(drawn: Chem.Mol) -> int:
    """How well a drawing shows its double bonds as they are labelled: 2 plainly, 1 where both groups at an end of one lie on the
    same side of it, 0 as another isomer, or if it has no coordinates."""
    at = drawn.GetConformer().GetPositions()
    if not np.all(np.isfinite(at)):
        return 0
    seen = [(label, *convert.drawn_label(bond, at)) for bond in large.bonds(drawn) if (label := convert.cis_or_trans(bond)) and len(bond.GetStereoAtoms()) == 2]
    return 0 if any(label != shown for label, shown, _ in seen) else 2 if all(plain for *_, plain in seen) else 1


def settled_by_chance(mol: Chem.Mol) -> bool:
    """Whether CoordGen would lay this molecule out from a start of its own choosing, so that it is drawn differently every time
    it is opened: it does so where a ring holds a metal with more than one of its atoms, as ferrocene, chromocene, Ni(cod)₂ and
    the chelates of Ru(bpy)₃ and Co(en)₃ do. RDKit's own depictor draws those, the same way each time."""
    return any(atom.GetAtomicNum() in METALS and sum(bond.GetOtherAtom(atom).IsInRing() for bond in atom.GetBonds()) > 1
               for atom in mol.GetAtoms())


def draw(mol: Chem.Mol) -> Chem.Mol:
    """The molecule in 2D coordinates, by CoordGen, or by RDKit's own depictor where CoordGen gives none (H₂), would draw it
    differently every time, or shows the double bonds less well: another isomer, as of a trans double bond in a ring of eight or
    nine atoms, or one that is hard to tell, as at the double bond of a cage (sarpagine)."""
    clear, first = 0, Chem.Mol(mol)
    if not settled_by_chance(mol):
        with rdDepictor.UsingCoordGen(True):  # a switch for the whole process: it is put back
            rdDepictor.Compute2DCoords(first)
        clear = _shows(first)
        if clear == 2:
            return first
    own = Chem.Mol(mol)
    rdDepictor.Compute2DCoords(own, forceRDKit=True, bondLength=1.0)  # CoordGen's bonds are 1 long
    return own if clear == 0 or _shows(own) > clear else first


#: Between the hydrogens of a methyl or methylene group, in degrees: at 90° those of two methyl groups on one atom would meet.
BESIDE = 65.0

#: Hydrogens nearer than this to another atom, in bonds, are turned aside if there is more room, by the least of these angles.
NEAR, TURNS = 0.6, (0.0, 15.0, -15.0, 30.0, -30.0, 45.0, -45.0)


def _around(atom: Chem.Atom, count: int, here: FloatArray, bonded: FloatArray, skeleton: FloatArray, others: FloatArray) -> FloatArray:
    """Places for so many hydrogens of an atom drawn ``here``, one bond away, in the widest gaps between the bonds to the atoms it
    is ``bonded`` to. With two bonds in all it is bent, as water is, unless it is a metal or boron or has a triple bond, and with
    three they are 120° apart. Of two places that are equally good the one farther from the ``skeleton`` is taken: outside a ring
    rather than in it, and along a chain rather than back over it. The ``others`` are all atoms that have a place already."""

    def places(ways: Iterable[float]) -> FloatArray:
        return np.asarray(here + [(math.cos(math.radians(way)), math.sin(math.radians(way))) for way in ways])

    def room(*ways: float) -> tuple[float, float]:
        """How far the nearest atom is from hydrogens in these directions, up to a bond's length, and the skeleton's together."""
        at = places(ways)
        near, far = np.linalg.norm(others[:, None] - at, axis=2), np.linalg.norm(skeleton[:, None] - at, axis=2)
        return round(float(near.min(initial=1.0)), 3), round(float(far.sum()), 3)

    straight = atom.GetAtomicNum() in METALS | {5} or any(b.GetBondType() == Chem.BondType.TRIPLE for b in atom.GetBonds())
    bonds = sorted(math.degrees(math.atan2(y, x)) % 360.0 for x, y in bonded - here)
    if len(bonds) + count == 2 and not straight:
        ways = [max(bonds[0] + 120.0, bonds[0] - 120.0, key=room)] if bonds else [210.0, 330.0]
    elif not bonds:
        ways = [(90.0 if count > 2 else 0.0) + 360.0 * k / count for k in range(count)]
    else:
        gaps = [(after - way) % 360.0 or 360.0 for way, after in zip(bonds, [*bonds[1:], bonds[0]], strict=True)]
        rooms = [room(way + gap / 2) for way, gap in zip(bonds, gaps, strict=True)]
        number = [0] * len(gaps)
        for _ in range(count):
            number[max(range(len(gaps)), key=lambda g: (round(gaps[g] / (number[g] + 2)), rooms[g]))] += 1
        ways = []
        for way, gap, many in zip(bonds, gaps, number, strict=True):
            apart = gap / (many + 1) if len(bonds) + count < 4 else min(BESIDE, gap / (many + 1))
            ways += [way + gap / 2 + (k - (many - 1) / 2) * apart for k in range(many)]
    return places(max(([way + turn for way in ways] for turn in TURNS), key=lambda turned: min(room(*turned)[0], NEAR)))


def _add_hydrogens(mol: Chem.Mol, atoms: list[int], at: FloatArray) -> None:
    """Places for the hydrogens that the drawing of a molecule, these ``atoms``, leaves out (NaN)."""
    index = np.array(atoms)
    drawn = {i for i in atoms if not np.isnan(at[i, 0])}
    near = {i: [n.GetIdx() for n in mol.GetAtomWithIdx(i).GetNeighbors()] for i in sorted(drawn)}
    bonded = {i: [k for k in those if k in drawn] for i, those in near.items()}
    skeleton = at[sorted(drawn)]
    for i in sorted(near, key=lambda i: -len(bonded[i])):  # those with least choice first
        if left := sorted(set(near[i]) - drawn):
            others = at[index[index != i]]
            at[left] = _around(mol.GetAtomWithIdx(i), len(left), at[i], at[bonded[i]], skeleton, others[~np.isnan(others[:, 0])])


def _set_apart(pieces: list[list[int]], at: FloatArray) -> None:
    """Separate molecules, set in rows with a gap as wide as a bond is long, where they would be nearer to each other: CoordGen
    leaves no room for their hydrogens, and beyond some hundred molecules it draws them on top of each other."""
    piece = np.empty(len(at), dtype=int)
    for k, atoms in enumerate(pieces):
        piece[atoms] = k
    near = cKDTree(at).query_pairs(0.99, output_type="ndarray")
    if not np.any(piece[near[:, 0]] != piece[near[:, 1]]):
        return
    low = np.array([at[atoms].min(axis=0) for atoms in pieces])
    size = np.array([at[atoms].max(axis=0) for atoms in pieces]) - low + 1.0
    across = max(float(size[:, 0].max()), 2 * math.sqrt(float(size.prod(axis=1).sum())))
    rows: list[list[int]] = [[]]
    width = 0.0
    for k in range(len(pieces)):
        if rows[-1] and width + size[k, 0] > across:
            rows.append([])
            width = 0.0
        rows[-1].append(k)
        width += size[k, 0]
    down = 0.0
    for row in rows:
        right, high = 0.0, float(size[row, 1].max())
        for k in row:
            at[pieces[k]] += (right, down - (high + size[k, 1]) / 2) - low[k]
            right += size[k, 0]
        down -= high


def layout_2d(rd: Chem.Mol) -> list[list[float]]:
    """Textbook 2D layout: depict the heavy-atom skeleton, then place each hydrogen around it. Double bonds are drawn cis or
    trans as the coordinates of ``rd`` have them.

    Laying out with every hydrogen present lets CoordGen bend the skeleton to make room for
    them (1,3-butadiene came out U-shaped); the skeleton-first layout gives the usual zigzags.
    Index order matches ``rd`` exactly. A protein is shown as its 3D structure looks from one side.
    """
    n = rd.GetNumAtoms()
    if n == 0:
        return []
    if rd.GetNumConformers() and rd.GetConformer().Is3D() and too_large(rd):
        return _seen_from_the_side(rd)
    tagged = Chem.Mol(rd)
    for atom in tagged.GetAtoms():
        atom.SetIntProp("orig", atom.GetIdx())
    if tagged.GetNumConformers():
        with contextlib.suppress(Exception):  # what is not chemically valid gets a drawing all the same
            convert.read_double_bonds(tagged)
            Chem.AssignStereochemistry(tagged, cleanIt=True, force=True)
    skeleton = Chem.RemoveHs(tagged, sanitize=False)
    skeleton.UpdatePropertyCache(strict=False)
    drawn = draw(skeleton).GetConformer().GetPositions()
    if not np.all(np.isfinite(drawn)):
        return [[round(1.5 * i, 4), 0.0] for i in range(n)]
    at = np.full((n, 2), np.nan)
    at[[atom.GetIntProp("orig") for atom in skeleton.GetAtoms()]] = drawn[:, :2]
    pieces = [list(atoms) for atoms in Chem.GetMolFrags(rd)]
    for atoms in pieces:
        _add_hydrogens(rd, atoms, at)
    if len(pieces) > 1:
        _set_apart(pieces, at)
    return [[round(float(x), 4), round(float(y), 4)] for x, y in at]


def wedges(mol3d: Chem.Mol, layout: list[list[float]], explicit_h: bool = False) -> list[dict[str, object]]:
    """Wedge/hash bonds that show the 3D structure's tetrahedral stereocentres in a 2D layout, those that define an isomer.

    Chirality is perceived from the 3D coordinates, then RDKit picks the bonds to wedge using the
    given 2D positions. For a skeletal drawing (``explicit_h`` False, hydrogens on carbon hidden)
    the wedges are chosen on the hydrogen-suppressed skeleton, so they sit on heavy-atom bonds as
    in print. When hydrogens are drawn, their 2D positions take part in the reading, so the wedges
    are chosen on the full structure instead. Returned bond indices refer to ``mol3d``; ``from`` is
    the narrow (stereocentre) end. A structure too large to be drawn gets none.
    """
    n = mol3d.GetNumAtoms()
    if n == 0 or len(layout) != n or mol3d.GetNumConformers() == 0 or not mol3d.GetConformer().Is3D() or too_large(mol3d):
        return []
    tagged = Chem.Mol(mol3d)
    convert.assign_stereo(tagged)
    centres = stereocentres.defining(tagged)
    if not centres:
        return []
    for atom in tagged.GetAtoms():
        atom.SetIntProp("orig", atom.GetIdx())
        if atom.GetIdx() not in centres:
            atom.SetChiralTag(Chem.ChiralType.CHI_UNSPECIFIED)
    tagged.RemoveAllConformers()
    flat = Chem.Conformer(n)
    for i, (x, y) in enumerate(layout):
        flat.SetAtomPosition(i, (float(x), float(y), 0.0))
    flat.Set3D(False)
    tagged.AddConformer(flat, assignId=True)
    skeleton = tagged if explicit_h else Chem.RemoveHs(tagged, sanitize=False)
    skeleton.UpdatePropertyCache(strict=False)
    if skeleton.GetNumConformers() == 0:
        return []
    Chem.WedgeMolBonds(skeleton, skeleton.GetConformer())
    out: list[dict[str, object]] = []
    for bond in large.bonds(skeleton):
        direction = bond.GetBondDir()
        if direction not in (Chem.BondDir.BEGINWEDGE, Chem.BondDir.BEGINDASH):
            continue
        a = bond.GetBeginAtom().GetIntProp("orig")
        b = bond.GetEndAtom().GetIntProp("orig")
        original = mol3d.GetBondBetweenAtoms(a, b)
        if original is None:
            continue
        out.append({"bond": original.GetIdx(), "kind": "wedge" if direction == Chem.BondDir.BEGINWEDGE else "hash", "from": a})
    return out
