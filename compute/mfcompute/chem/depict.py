"""2D depiction coordinates shared by the sketcher (chem.layout2d), the library build and reports."""

from __future__ import annotations

import contextlib

import numpy as np
from rdkit import Chem
from rdkit.Chem import rdDepictor

from . import convert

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


def _as_labelled(drawn: Chem.Mol) -> bool:
    """Whether a drawing has coordinates, and every double bond cis or trans as it is labelled."""
    at = drawn.GetConformer().GetPositions()[:, :2]
    for bond in drawn.GetBonds():
        if (label := convert.cis_or_trans(bond)) and len(ends := bond.GetStereoAtoms()) == 2:
            a, b = at[bond.GetBeginAtomIdx()], at[bond.GetEndAtomIdx()]
            across = np.array([a[1] - b[1], b[0] - a[0]])
            same_side = np.dot(at[ends[0]] - a, across) * np.dot(at[ends[1]] - b, across) > 0
            if same_side != (label == "cis"):
                return False
    return bool(np.all(np.isfinite(at)))


def draw(mol: Chem.Mol) -> Chem.Mol:
    """The molecule in 2D coordinates, by CoordGen, or by RDKit's own depictor where CoordGen gives none (H₂) or draws another
    isomer, as it does of a trans double bond in a ring of eight or nine atoms."""
    drawn = Chem.Mol(mol)
    with rdDepictor.UsingCoordGen(True):  # a switch for the whole process: it is put back
        rdDepictor.Compute2DCoords(drawn)
    if not _as_labelled(drawn):
        rdDepictor.Compute2DCoords(drawn, forceRDKit=True, bondLength=1.0)  # CoordGen's bonds are 1 long
    return drawn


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
            Chem.DetectBondStereochemistry(tagged)
            Chem.AssignStereochemistry(tagged, cleanIt=True, force=True)
    heavy = [a.GetIdx() for a in rd.GetAtoms() if a.GetAtomicNum() != 1]
    if heavy and len(heavy) < n:
        # As many are put back as were taken off, also on an atom with too many bonds.
        skeleton = Chem.RemoveHs(tagged, updateExplicitCount=True, sanitize=False)
        skeleton.UpdatePropertyCache(strict=False)
        full = convert.place_hydrogens(draw(skeleton))
        pos = full.GetConformer().GetPositions()
        coords: dict[int, list[float]] = {}
        new_h: dict[int, list[int]] = {}
        for atom in full.GetAtoms():
            if atom.HasProp("orig"):
                coords[atom.GetIntProp("orig")] = [round(float(pos[atom.GetIdx()][0]), 4), round(float(pos[atom.GetIdx()][1]), 4)]
            else:  # hydrogen re-added by AddHs: belongs to its single heavy neighbour
                anchor = atom.GetNeighbors()[0].GetIntProp("orig")
                new_h.setdefault(anchor, []).append(atom.GetIdx())
        for anchor, added in new_h.items():
            originals = sorted(nb.GetIdx() for nb in rd.GetAtomWithIdx(anchor).GetNeighbors()
                               if nb.GetAtomicNum() == 1 and nb.GetIdx() not in coords)
            for orig, idx in zip(originals, added, strict=False):
                coords[orig] = [round(float(pos[idx][0]), 4), round(float(pos[idx][1]), 4)]
        if len(coords) == n and all(np.isfinite(v) for xy in coords.values() for v in xy):
            return [coords[i] for i in range(n)]
    drawn = draw(tagged).GetConformer().GetPositions()
    if np.all(np.isfinite(drawn)):
        return [[round(float(x), 4), round(float(y), 4)] for x, y, _ in drawn]
    return [[round(1.5 * i, 4), 0.0] for i in range(n)]


def _keep_stereogenic(mol: Chem.Mol) -> bool:
    """Clear tetrahedral labels that define no isomer; return whether any remain.

    A label is kept if inverting the centre gives another compound (another canonical isomeric
    SMILES). In a ring with three such centres (1,3,5-cyclohexanetriol) inverting one can give the
    same compound seen from another side, but not when another one is inverted as well. The
    bridgeheads of a cage such as adamantane's, labelled from 3D, never matter.
    """
    tagged = [a.GetIdx() for a in mol.GetAtoms() if a.GetChiralTag() in (Chem.ChiralType.CHI_TETRAHEDRAL_CW,
                                                                         Chem.ChiralType.CHI_TETRAHEDRAL_CCW)]

    def smiles(*inverted: int) -> str:
        copy = Chem.Mol(mol)
        for idx in inverted:
            copy.GetAtomWithIdx(idx).InvertChirality()
        return Chem.MolToSmiles(Chem.RemoveHs(copy, sanitize=False))

    reference, alone = smiles(), {idx: smiles(idx) for idx in tagged}
    idle = [idx for idx in tagged
            if alone[idx] == reference and all(smiles(idx, other) == alone[other] for other in tagged if other != idx)]
    for idx in idle:
        mol.GetAtomWithIdx(idx).SetChiralTag(Chem.ChiralType.CHI_UNSPECIFIED)
    return len(idle) < len(tagged)


def wedges(mol3d: Chem.Mol, layout: list[list[float]], explicit_h: bool = False) -> list[dict[str, object]]:
    """Wedge/hash bonds that show the 3D structure's tetrahedral stereocentres in a 2D layout.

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
    convert.label_as_placed(tagged)
    if not _keep_stereogenic(tagged):
        return []
    for atom in tagged.GetAtoms():
        atom.SetIntProp("orig", atom.GetIdx())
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
    for bond in skeleton.GetBonds():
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
