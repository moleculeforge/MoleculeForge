"""Conversion between the canonical molecule JSON (spec 6.1), RDKit and file formats.

Round-trip guarantees (verified by tests/integration/compute/test_formats.py):

* ``sdf`` / ``mol``: graph, formal charges, isotopes, stereo and coordinates (1e-4 Å).
* ``pdb``: graph incl. bond orders (multiple CONECT), charges and coordinates (1e-3 Å).
* ``xyz``: elements and coordinates (1e-5 Å), and the net charge on the second line; bonds are perceived again from the
  distances (see ``xyz``).
* ``smiles`` / ``inchi``: molecular graph identity (canonical SMILES / standard InChI);
  coordinates are regenerated with ETKDGv3 when ``embed3d`` is true, the lowest of several forms (``conformers``), separate
  molecules set side by side (``packing``).
"""

from __future__ import annotations

import cmath
import io
import math
import re
import uuid
from collections.abc import Callable, Iterable, Sequence

import numpy as np
from rdkit import Chem, RDLogger
from rdkit.Chem import AllChem, rdMolAlign, rdMolDescriptors, rdMolTransforms
from rdkit.Geometry import Point3D

from ..models import (
    MAX_ATOMS,
    MAX_CHARGE,
    MAX_HYDROGENS,
    MAX_ISOTOPE,
    Atom,
    Bond,
    Molecule,
    MoleculeMeta,
    single_line,
)
from ..rpc import CHEMISTRY_ERROR, RpcError
from . import (
    arrangements,
    conformers,
    donors,
    large,
    lookalikes,
    packing,
    pdb,
    pka,
    reference,
    shapes,
    spin,
    stereocentres,
    valence,
    xyz,
)
from .lewis import HALOGENS

RDLogger.DisableLog("rdApp.*")

PT = Chem.GetPeriodicTable()

ORDER_TO_RD = {
    "single": Chem.BondType.SINGLE,
    "double": Chem.BondType.DOUBLE,
    "triple": Chem.BondType.TRIPLE,
    "aromatic": Chem.BondType.AROMATIC,
}

EMBED_SEED = 0x5EED


#: The most atoms, hydrogens included, of a molecule whose 3D structure is built from a formula or a drawing. The time grows with
#: the cube of their number, from half a minute for 500 to some minutes for so many, and the memory with its square.
LARGEST_BUILT = 1000


def _at_most_atoms(atoms: int) -> None:
    """Refuse a structure with too many atoms before the work, or the memory, that they would take."""
    if atoms > MAX_ATOMS:
        raise RpcError(CHEMISTRY_ERROR, f"The structure has {atoms:,} atoms; the most is {MAX_ATOMS:,}",
                       {"code": "TOO_MANY_ATOMS", "limit": MAX_ATOMS, "atomCount": atoms})


def _only_elements(mol: Chem.Mol) -> None:
    """Refuse an atom that stands for others (an attachment point, an R group, the elements of a search), and a charge, a mass
    number or a number of hydrogens that no atom has."""
    for atom in mol.GetAtoms():
        i, symbol, charge, isotope, hydrogens = atom.GetIdx(), atom.GetSymbol(), atom.GetFormalCharge(), atom.GetIsotope(), atom.GetTotalNumHs()
        if atom.GetAtomicNum() == 0 or atom.HasProp("_MolFileAtomQuery"):
            symbol = "L" if atom.HasProp("_MolFileAtomQuery") else atom.GetQueryType() or symbol  # as the file has it
            raise RpcError(CHEMISTRY_ERROR, f"Unknown element symbol '{symbol}'", {"code": "UNKNOWN_ELEMENT", "element": symbol})
        if isotope > MAX_ISOTOPE:
            raise RpcError(CHEMISTRY_ERROR, f"Atom {i + 1} is labelled {symbol}-{isotope}, an isotope with no known mass",
                           {"code": "UNKNOWN_ISOTOPE", "atom": i + 1, "element": symbol, "isotope": isotope})
        if abs(charge) > MAX_CHARGE or hydrogens > MAX_HYDROGENS:
            detail = f"{symbol} atom # {i} has " + (f"the charge {charge:+d}" if abs(charge) > MAX_CHARGE else f"{hydrogens} hydrogens")
            raise RpcError(CHEMISTRY_ERROR, f"The structure is not chemically valid: {detail}", {"code": "SANITIZE_FAILED", "detail": detail})


def element_number(symbol: str) -> int:
    try:
        z = int(PT.GetAtomicNumber(symbol))
    except Exception as exc:
        raise RpcError(CHEMISTRY_ERROR, f"Unknown element symbol '{symbol}'", {"code": "UNKNOWN_ELEMENT", "element": symbol}) from exc
    if z < 1 or z > 118:
        raise RpcError(CHEMISTRY_ERROR, f"Unknown element symbol '{symbol}'", {"code": "UNKNOWN_ELEMENT", "element": symbol})
    return z


def is_3d(molecule: Molecule) -> bool:
    """Canonical molecules always carry 3D coordinates; only all-zero coordinates mean "none yet".

    Planar molecules (water, benzene, CO2) legitimately have z == 0 for every atom.
    """
    if len(molecule.atoms) == 1:
        return True
    return any(abs(a.x) + abs(a.y) + abs(a.z) > 1e-6 for a in molecule.atoms) and len({(a.x, a.y, a.z) for a in molecule.atoms}) > 1


def _wedge_sketch(molecule: Molecule) -> bool:
    return all(abs(a.z) < 1e-6 for a in molecule.atoms) and any(b.stereo in ("wedge", "hash") for b in molecule.bonds)


def _clear_lone_pair_rings(mol: Chem.Mol, labels: list[Chem.ChiralType]) -> None:
    """RDKit counts the lone pairs of a ring, and takes one of three, five or seven atoms that has nothing else (white phosphorus,
    P₄S₃, triaziridine, S₇) for aromatic. Without a double bond it is not. A ring with carbon has one, or, as urazole, a tautomer
    that has. The atoms, which RDKit took for flat, get the labels back that they had."""
    rings = [ring for ring in mol.GetRingInfo().BondRings() if all(mol.GetBondWithIdx(b).GetIsAromatic() for b in ring)]
    bare = [ring for ring in rings if all(mol.GetBondWithIdx(b).GetBeginAtom().GetAtomicNum() != 6 != mol.GetBondWithIdx(b).GetEndAtom().GetAtomicNum() for b in ring)]
    if not bare:
        return
    kekule = Chem.Mol(mol)
    Chem.Kekulize(kekule)
    single = [ring for ring in bare if all(kekule.GetBondWithIdx(b).GetBondType() == Chem.BondType.SINGLE for b in ring)]
    for b in {b for ring in single for b in ring}.difference(*(ring for ring in rings if ring not in single)):
        bond = mol.GetBondWithIdx(b)
        bond.SetIsAromatic(False)
        bond.SetBondType(Chem.BondType.SINGLE)
    for atom in mol.GetAtoms():
        if atom.GetIsAromatic() and not any(bond.GetIsAromatic() for bond in atom.GetBonds()):
            atom.SetIsAromatic(False)
            atom.SetChiralTag(labels[atom.GetIdx()])
    Chem.SetConjugation(mol)
    Chem.SetHybridization(mol)


def sanitise(mol: Chem.Mol) -> None:
    """RDKit's own check and perception, but for the rings that it takes for aromatic and that are not."""
    labels = [atom.GetChiralTag() for atom in mol.GetAtoms()]
    valence.perceive(mol)
    _clear_lone_pair_rings(mol, labels)


def without_hydrogens(mol: Chem.Mol) -> Chem.Mol:
    """The molecule without those that can be left out, perceived anew."""
    bare = Chem.RemoveHs(mol, sanitize=False)
    sanitise(bare)
    return bare


def to_rdkit(molecule: Molecule, *, sanitize: bool = True) -> Chem.Mol:
    """Build an RDKit molecule. Raises RpcError(CHEMISTRY_ERROR) when it cannot be sanitized."""
    rw = Chem.RWMol()
    for atom in molecule.atoms:
        rd_atom = Chem.Atom(element_number(atom.el))
        rd_atom.SetFormalCharge(atom.charge)
        if atom.isotope:
            rd_atom.SetIsotope(atom.isotope)
        if atom.hCount is not None:
            rd_atom.SetNumExplicitHs(atom.hCount)
            rd_atom.SetNoImplicit(True)
        rw.AddAtom(rd_atom)
    seen: set[tuple[int, int]] = set()
    for bond in molecule.bonds:
        key = (min(bond.a, bond.b), max(bond.a, bond.b))
        if bond.a == bond.b:
            raise RpcError(CHEMISTRY_ERROR, "An atom cannot bond to itself", {"code": "SELF_BOND", "atom": bond.a})
        if key in seen:
            raise RpcError(CHEMISTRY_ERROR, "Duplicate bond", {"code": "DUPLICATE_BOND", "atoms": list(key)})
        seen.add(key)
        rw.AddBond(bond.a, bond.b, ORDER_TO_RD[bond.order])
        if bond.order == "aromatic":
            rd_bond = rw.GetBondBetweenAtoms(bond.a, bond.b)
            rd_bond.SetIsAromatic(True)
            rw.GetAtomWithIdx(bond.a).SetIsAromatic(True)
            rw.GetAtomWithIdx(bond.b).SetIsAromatic(True)
    three_d = is_3d(molecule) and not _wedge_sketch(molecule)
    if molecule.atoms:
        conf = Chem.Conformer(len(molecule.atoms))
        for atom in molecule.atoms:
            conf.SetAtomPosition(atom.i, Point3D(atom.x, atom.y, atom.z))
        conf.Set3D(three_d)
        rw.AddConformer(conf, assignId=True)
    if not three_d:
        for bond, spec in zip(large.bonds(rw), molecule.bonds, strict=True):
            if spec.stereo == "wedge":
                bond.SetBondDir(Chem.BondDir.BEGINWEDGE)
            elif spec.stereo == "hash":
                bond.SetBondDir(Chem.BondDir.BEGINDASH)
    mol = rw.GetMol()
    large.refuse_networks(mol)
    if sanitize:
        try:
            sanitise(mol)
        except Exception as exc:
            raise RpcError(CHEMISTRY_ERROR, f"Structure is not chemically valid: {exc}", {"code": "SANITIZE_FAILED", "detail": str(exc)}) from exc
        assign_stereo(mol)
    return mol


def _pyramid(atom: Chem.Atom) -> bool:
    """Whether RDKit takes an atom for a stereocentre in a text (and InChI in coordinates), but not in coordinates: the
    phosphorus of a phosphine, the arsenic of an arsine, the nitrogen of an aziridine or oxaziridine. That of a phosphole,
    which RDKit takes for aromatic, turns over freely."""
    if atom.GetDegree() != 3 or atom.GetTotalNumHs() or atom.GetIsAromatic():
        return False
    z = atom.GetAtomicNum()
    return z in (15, 33) or (z == 7 and atom.IsInRingSize(3) and all(n.GetAtomicNum() != 1 for n in atom.GetNeighbors()))


def _aside(mol: Chem.Mol) -> Chem.Mol:
    """A copy with every atom a little to the side (about 0.01 Å). RDKit ends in an error ("Cannot normalize a zero length
    vector") where it needs the direction between two atoms in one place, or the one between two that are the same."""
    aside = Chem.Mol(mol)
    at = mol.GetConformer().GetPositions()
    aside.GetConformer().SetPositions(at + np.random.default_rng(EMBED_SEED).normal(scale=0.01, size=at.shape))
    return aside


def label_as_placed(mol: Chem.Mol) -> None:
    """Label the double bonds and stereocentres as the 3D coordinates have them: RDKit's AssignStereochemistryFrom3D, and
    the centres it leaves out."""
    for bond in large.bonds(mol):  # one drawn crossed, for "either": here it is one of the two
        if bond.GetStereo() == Chem.BondStereo.STEREOANY or bond.GetBondDir() == Chem.BondDir.EITHERDOUBLE:
            bond.SetStereo(Chem.BondStereo.STEREONONE)
            bond.SetBondDir(Chem.BondDir.NONE)
    read_double_bonds(mol)
    try:
        Chem.AssignAtomChiralTagsFromStructure(mol)
    except RuntimeError:  # a phosphorus or a metal in one place with a neighbour: how its ligands are arranged cannot be told
        seen = _aside(mol)
        Chem.AssignAtomChiralTagsFromStructure(seen)
        for atom, tag in zip(mol.GetAtoms(), [a.GetChiralTag() for a in seen.GetAtoms()], strict=True):
            atom.SetChiralTag(Chem.ChiralType.CHI_UNSPECIFIED if tag in shapes.FORMS else tag)
    conf = mol.GetConformer()
    at = conf.GetPositions()
    for atom in mol.GetAtoms():
        if atom.GetChiralTag() in shapes.FORMS:
            arms = at[[n.GetIdx() for n in atom.GetNeighbors()]] - at[atom.GetIdx()]
            arms /= np.linalg.norm(arms, axis=1, keepdims=True)
            shapes.four_of_six(atom, arms)
            if arrangements.is_centre(atom):  # RDKit takes some see-saws for their mirror image
                atom.SetUnsignedProp(shapes.NUMBER, shapes.nearest(atom.GetChiralTag(), arms))
    for atom in filter(_pyramid, mol.GetAtoms()):
        centre = conf.GetAtomPosition(atom.GetIdx())
        a, b, c = (conf.GetAtomPosition(n.GetIdx()) - centre for n in atom.GetNeighbors())
        volume = a.DotProduct(b.CrossProduct(c)) / max(a.Length() * b.Length() * c.Length(), 1e-6)
        if abs(volume) > FLAT_VOLUME:
            atom.SetChiralTag(Chem.ChiralType.CHI_TETRAHEDRAL_CCW if volume > 0 else Chem.ChiralType.CHI_TETRAHEDRAL_CW)
    Chem.AssignStereochemistry(mol, cleanIt=True, force=True)


def drawn_label(bond: Chem.Bond, at: np.ndarray) -> tuple[str, bool]:
    """Whether the stereo atoms of a labelled double bond are drawn cis or trans (empty: that cannot be told), and whether that is
    plain to see: the two groups at either end lie on different sides of it. Where both lie on one side, as at the double bond of
    a cage, the one farther back belongs to the other side, as the bonds go round the atom. InChI reads a drawing so."""
    left, plain = [], True
    for atom, beyond, group in zip((bond.GetBeginAtom(), bond.GetEndAtom()), (bond.GetEndAtomIdx(), bond.GetBeginAtomIdx()), bond.GetStereoAtoms(), strict=True):
        here = complex(*at[atom.GetIdx(), :2])
        ways = {n.GetIdx(): complex(*at[n.GetIdx(), :2]) - here for n in atom.GetNeighbors()}
        if not all(map(abs, ways.values())):
            return "", False
        turn = {i: cmath.phase(way / ways[beyond]) % math.tau for i, way in ways.items() if i != beyond}
        others = [way for i, way in turn.items() if i != group]
        left.append(turn[group] < min(others, default=math.pi))
        plain = plain and all((way < math.pi) != (turn[group] < math.pi) for way in others)
    return "trans" if left[0] == left[1] else "cis", plain


def _crowded(bond: Chem.Bond, at: np.ndarray) -> bool:
    """Whether both groups at an end of a double bond are drawn on the same side of it."""
    for atom, beyond in ((bond.GetBeginAtom(), bond.GetEndAtomIdx()), (bond.GetEndAtom(), bond.GetBeginAtomIdx())):
        axis = at[beyond] - at[atom.GetIdx()]
        sides = [axis[0] * way[1] - axis[1] * way[0] for n in atom.GetNeighbors() if n.GetIdx() != beyond for way in [at[n.GetIdx()] - at[atom.GetIdx()]]]
        if len(sides) == 2 and sides[0] * sides[1] > 0:
            return True
    return False


def read_double_bonds(mol: Chem.Mol) -> None:
    """Have the double bonds, which AssignStereochemistry then labels, as the coordinates show them: RDKit's
    DetectBondStereochemistry. In a drawing with both groups of an atom on one side of its double bond that takes one of them, by
    their order in the file, for the one on that side, and so perhaps the other isomer."""
    Chem.DetectBondStereochemistry(mol)
    at = mol.GetConformer().GetPositions()
    if len(at) == 0 or np.ptp(at[:, 2]) > 1e-3 or not any(bond.GetBondType() == Chem.BondType.DOUBLE and _crowded(bond, at) for bond in large.bonds(mol)):
        return
    read = Chem.Mol(mol)
    Chem.AssignStereochemistry(read, cleanIt=True, force=True)
    labels = {bond.GetIdx(): bond for bond in large.bonds(read) if cis_or_trans(bond) and len(bond.GetStereoAtoms()) == 2}
    if all(drawn_label(bond, at)[0] in ("", cis_or_trans(bond)) for bond in labels.values()):
        return
    for bond in large.bonds(mol):
        if bond.GetBondDir() in (Chem.BondDir.ENDUPRIGHT, Chem.BondDir.ENDDOWNRIGHT):
            bond.SetBondDir(Chem.BondDir.NONE)
        if (seen := labels.get(bond.GetIdx())) is not None:
            bond.SetStereoAtoms(*seen.GetStereoAtoms())
            bond.SetStereo(Chem.BondStereo.STEREOCIS if (drawn_label(seen, at)[0] or cis_or_trans(seen)) == "cis" else Chem.BondStereo.STEREOTRANS)
    Chem.SetDoubleBondNeighborDirections(mol)


def _read_oxides(mol: Chem.Mol) -> None:
    """The wedges of a drawing at selenium and arsenic atoms with a double bond: RDKit reads those of sulfoxides and phosphine
    oxides, but not of selenoxides and arsine oxides."""
    double = [bond.GetIdx() for atom in mol.GetAtoms() if atom.GetAtomicNum() in (33, 34)
              for bond in atom.GetBonds() if bond.GetBondType() == Chem.BondType.DOUBLE]
    if double:
        single = Chem.Mol(mol)
        for i in double:
            single.GetBondWithIdx(i).SetBondType(Chem.BondType.SINGLE)
        Chem.ReapplyMolBlockWedging(single)
        Chem.AssignChiralTypesFromBondDirs(single)
        for i in double:
            for atom in (mol.GetBondWithIdx(i).GetBeginAtom(), mol.GetBondWithIdx(i).GetEndAtom()):
                if atom.GetAtomicNum() in (33, 34):
                    atom.SetChiralTag(single.GetAtomWithIdx(atom.GetIdx()).GetChiralTag())


def assign_stereo(mol: Chem.Mol) -> None:
    """Stereochemistry from the 3D coordinates; without them from a sketch's wedges and the way its double bonds are drawn."""
    if mol.GetNumConformers() and mol.GetConformer().Is3D():
        label_as_placed(mol)
    else:
        Chem.AssignChiralTypesFromBondDirs(mol)
        if mol.GetNumConformers():
            shapes.keep_wedges(mol)
            _read_oxides(mol)
            read_double_bonds(mol)
        Chem.AssignStereochemistry(mol, cleanIt=True, force=True)
    _clear_idle_tags(mol)


#: Below this volume of the directions of an atom's three bonds it is flat (a phosphine's is 0.95, an aziridine's 0.6).
FLAT_VOLUME = 0.1


def labels(mol: Chem.Mol) -> list[tuple[Chem.ChiralType, int | None]]:
    """What each atom's label says, to be put back after a structure has been built from it."""
    number = shapes.NUMBER
    return [(atom.GetChiralTag(), atom.GetUnsignedProp(number) if atom.HasProp(number) else None) for atom in mol.GetAtoms()]


def label_as_built(mol: Chem.Mol, stated: list[tuple[Chem.ChiralType, int | None]]) -> None:
    """Label a structure built from a text as the isomer that was built, where the text leaves that open: butan-2-ol typed flat is
    the (R) one it becomes, and is named as that, and [Co(NH₃)₄Cl₂]⁺ is the cis one. ``stated`` holds the labels of the text, before
    the structure was built: how the text arranges four to six ligands around an atom stays where the coordinates are too far from
    any such form for RDKit."""
    label_as_placed(mol)
    for atom, (tag, order) in zip(mol.GetAtoms(), stated, strict=False):
        if tag in shapes.FORMS and atom.GetChiralTag() not in shapes.FORMS and order is not None:
            atom.SetChiralTag(tag)
            atom.SetUnsignedProp(shapes.NUMBER, order)
    _clear_idle_tags(mol)  # a phosphate's phosphorus and the like are no centres, whatever the coordinates say


def _clear_idle_tags(mol: Chem.Mol) -> None:
    """RDKit labels every such centre (@SP, @TB, @OH in SMILES). In SF₆, IF₅ or PF₅, whose ligands can be arranged in one
    way only, the label says nothing, and one molecule would have as many SMILES as there are labels. A sulfate drawn flat,
    with right angles, is no square either, and the carbons of ferrocene and their metal are no such centres at all, nor is
    the phosphorus of a phosphate."""
    for i in shapes.alike_from_both_sides(mol):
        mol.GetAtomWithIdx(i).SetChiralTag(Chem.ChiralType.CHI_UNSPECIFIED)
    flat = shapes.is_flat(mol)
    for atom in mol.GetAtoms():
        if atom.GetChiralTag() != Chem.ChiralType.CHI_UNSPECIFIED and shapes.holds_side_on(atom):
            atom.SetChiralTag(Chem.ChiralType.CHI_UNSPECIFIED)
        if atom.GetChiralTag() in stereocentres.TETRAHEDRAL and stereocentres.exchanges(atom):
            atom.SetChiralTag(Chem.ChiralType.CHI_UNSPECIFIED)
        square = atom.GetChiralTag() == Chem.ChiralType.CHI_SQUAREPLANAR and atom.GetAtomicNum() in shapes.MAIN_GROUP
        if (square or (flat and atom.GetChiralTag() in shapes.FORMS)) and not shapes.arrangement_shown(atom):
            atom.SetChiralTag(Chem.ChiralType.CHI_UNSPECIFIED)
    tagged = [a for a in mol.GetAtoms() if a.GetChiralTag() in shapes.FORMS and not a.IsInRing()]  # a chelate's ligands keep an order
    if not tagged:
        return
    bare = Chem.Mol(mol)
    for atom in tagged:
        bare.GetAtomWithIdx(atom.GetIdx()).SetChiralTag(Chem.ChiralType.CHI_UNSPECIFIED)
    ranks = Chem.CanonicalRankAtoms(bare, breakTies=False)
    for atom in tagged:
        ligands = [ranks[n.GetIdx()] for n in atom.GetNeighbors()] + [-1] * atom.GetTotalNumHs()
        others = len(shapes.FORMS[atom.GetChiralTag()].corners) - max(map(ligands.count, ligands), default=0)
        if len(set(ligands)) <= 1 or (others == 1 and atom.GetChiralTag() != Chem.ChiralType.CHI_TRIGONALBIPYRAMIDAL):
            atom.SetChiralTag(Chem.ChiralType.CHI_UNSPECIFIED)


def cis_or_trans(bond: Chem.Bond) -> str:
    """A double bond's label, for its stereo atoms; empty if it has none."""
    stereo = bond.GetStereo()
    if stereo in (Chem.BondStereo.STEREOE, Chem.BondStereo.STEREOTRANS):
        return "trans"
    return "cis" if stereo in (Chem.BondStereo.STEREOZ, Chem.BondStereo.STEREOCIS) else ""


def _bond_stereo(bond: Chem.Bond, drawn: bool) -> str:
    if drawn and (wedge := shapes.wedge(bond)):
        return "wedge" if wedge > 0 else "hash"
    return cis_or_trans(bond) or "none"


def _bond_order(bond: Chem.Bond) -> str:
    return "aromatic" if bond.GetBondType() == Chem.BondType.AROMATIC else reference.bond_order(bond)


def _stated_hydrogens(atom: Chem.Atom) -> int | None:
    """The hydrogens an atom has beside those drawn, where the source settles their number, as it does for an atom with
    unpaired electrons and the nitrogen of pyrrole; None where they follow from the valence."""
    if atom.GetAtomicNum() == 1 and atom.GetDegree():
        return None
    stated = atom.GetNoImplicit() or atom.GetNumRadicalElectrons() or atom.GetNumExplicitHs()
    return atom.GetTotalNumHs() if stated else None


def from_rdkit(
    mol: Chem.Mol,
    *,
    mol_id: str | None = None,
    name: str = "",
    source: str = "user",
    props: dict[str, object] | None = None,
    category: str = "",
) -> Molecule:
    _at_most_atoms(mol.GetNumAtoms())
    conf = mol.GetConformer() if mol.GetNumConformers() else None
    atoms: list[Atom] = []
    # A coordinate bond (NH₃→Pt), which molecules here have no kind of their own for: a single bond, with + on the donor and
    # - on the metal. Without them the donor would have a bond too many.
    given = [0] * mol.GetNumAtoms()
    for bond in large.bonds(mol):
        if bond.GetBondType() == Chem.BondType.DATIVE:
            given[bond.GetBeginAtomIdx()] += 1
            given[bond.GetEndAtomIdx()] -= 1
    for rd_atom in mol.GetAtoms():
        idx = rd_atom.GetIdx()
        pos = conf.GetAtomPosition(idx) if conf is not None else Point3D(0, 0, 0)
        atoms.append(
            Atom(
                i=idx,
                el=rd_atom.GetSymbol(),
                x=round(float(pos.x), 6),
                y=round(float(pos.y), 6),
                z=round(float(pos.z), 6),
                charge=rd_atom.GetFormalCharge() + given[idx],
                isotope=rd_atom.GetIsotope() or None,
                hCount=_stated_hydrogens(rd_atom),
            )
        )
    bonds = [
        Bond(a=b.GetBeginAtomIdx(), b=b.GetEndAtomIdx(), order=_bond_order(b), stereo=_bond_stereo(b, conf is not None and not conf.Is3D()))
        for b in large.bonds(mol)
    ]
    molecule = Molecule(
        id=mol_id or f"mol-{uuid.uuid4().hex[:12]}",
        name=name,
        atoms=atoms,
        bonds=bonds,
        props=dict(props or {}),
        meta=MoleculeMeta(source=source, category=category),
    )
    return annotate(molecule, mol)


def calculated(mol: Chem.Mol, molecule: Molecule) -> Molecule:
    """``molecule`` as a calculation left it in ``mol``, named by where its atoms are now: forces can make another isomer of it."""
    label_as_built(mol, labels(mol))
    return from_rdkit(mol, mol_id=molecule.id, name=molecule.name, source=molecule.meta.source, props=molecule.props, category=molecule.meta.category)


def inchikey_block(mol: Chem.Mol) -> str:
    """First (connectivity) block of the molecule's InChIKey; "" when RDKit cannot make one."""
    try:
        inchi = Chem.MolToInchi(mol, options="-w") or ""
        return (Chem.InchiToInchiKey(inchi) or "").split("-")[0] if inchi else ""
    except Exception:
        return ""


def _named(mol: Chem.Mol) -> Chem.Mol:
    """A structure as its names have it: without hydrogens and coordinates, by the labels of its stereocentres and double bonds."""
    # This also takes the labels off atoms that are flat, such as phosphorus with two double bonds, and looks for the rings again.
    # A crystal, in which that takes long, has neither.
    bare = without_hydrogens(mol) if mol.GetNumHeavyAtoms() < max(mol.GetNumAtoms(), large.MANY) else Chem.Mol(mol)
    stereocentres.settle_cages(bare)
    bare.RemoveAllConformers()
    return bare


def canonical_smiles(mol: Chem.Mol) -> str:
    """The SMILES of a structure, without hydrogens, the same wherever it comes from."""
    return arrangements.smiles(_named(mol))


def standard_inchi(mol: Chem.Mol, options: str = "") -> str:
    """The standard InChI of a structure, by the same labels as its SMILES. From coordinates InChI would read more: which way round
    the only form of a cage is (amantadine), and which bonds of a porphyrin's rings are Z, by where its drawing or the last
    calculation left them. Databases have neither, and a molecule would have another name after every one."""
    return large.inchi(_named(mol), options) if mol.GetNumHeavyAtoms() <= large.INCHI_LIMIT else ""


def annotate(molecule: Molecule, mol: Chem.Mol | None = None) -> Molecule:
    """Fill formula, SMILES, InChI and InChIKey from the structure (best effort)."""
    try:
        rd = mol if mol is not None else to_rdkit(molecule)
    except RpcError:
        return molecule
    try:
        formula = rdMolDescriptors.CalcMolFormula(rd)
    except Exception:
        formula = ""
    smiles = inchi = inchikey = ""
    try:
        smiles = canonical_smiles(rd)
    except Exception:
        smiles = ""
    try:
        inchi = standard_inchi(rd, "-w")
        inchikey = Chem.InchiToInchiKey(inchi) if inchi else ""
    except Exception:
        inchi = inchikey = ""
    meta = molecule.meta.model_copy(update={"smiles": smiles, "inchi": inchi, "inchikey": inchikey or ""})
    return molecule.model_copy(update={"formula": formula, "meta": meta})


#: Tries for each way of building a molecule: a few do (taxol takes 50) if it can be built that way at all, more only when
#: no way has worked. A helicene, a cyclophane or a fullerene fits none of the angles ETKDG expects, whatever the number.
EMBED_TRIES = (50, 250)
#: Tries for a further form of a molecule that has one, and for one with the torsion angles of small rings.
MORE_TRIES, RING_TRIES = 10, 5


class _Embedding:
    """Coordinates for a molecule by ETKDGv3, in place. ``bounds``: distance bounds other than RDKit's own; ``together``:
    they tie separate molecules to each other."""

    def __init__(self, mol: Chem.Mol, bounds: np.ndarray | None = None, *, together: bool = False) -> None:
        self.mol = mol
        self.params = AllChem.ETKDGv3()
        self.own_bounds = bounds is None
        if bounds is not None:
            self.params.SetBoundsMat(bounds)
        # RDKit checks each of several pieces on its own, by its rules for valences alone, which know no ClF₃.
        self.params.embedFragmentsSeparately = not together and len(Chem.GetMolFrags(mol)) > 1
        self.straight = not any(map(shapes.bent, mol.GetAtoms()))
        # (random start, what is known of organic molecules); the last way does without that, as M=C=O fits none of it
        self.ways = [(mol.GetNumAtoms() > 200, True), (True, True), (True, False)]
        self.by_ring = bool(conformers.saturated_rings(mol))

    def _found(self, seed: int, tries: int, way: tuple[bool, bool], *, by_ring: bool = False) -> bool:
        random, organic = way
        self.params.randomSeed, self.params.maxIterations = seed, tries
        self.params.useRandomCoords, self.params.useSmallRingTorsions = random, by_ring
        self.params.useExpTorsionAnglePrefs, self.params.useBasicKnowledge = organic, organic and self.straight
        return bool(AllChem.EmbedMolecule(self.mol, self.params) == 0)

    def like_crystals(self, seed: int) -> bool:
        """With the torsion angles that small rings have in crystals, which make chairs of substituted rings. The rings of a
        cage (morphine) fit none of them, and then this is not tried again."""
        if self.by_ring:
            self.by_ring = self._found(seed, RING_TRIES, self.ways[0], by_ring=True)
        return self.by_ring

    def first(self, seed: int) -> bool:
        """One form, by whichever way can build the molecule, the crowded groups beside a double bond moved apart if need be."""
        for tries in EMBED_TRIES:
            for way in self.ways:
                if self._found(seed, tries, way):
                    self.ways = [way]
                    return True
            if self.own_bounds and (bounds := shapes.opened(self.mol)) is not None:
                self.params.SetBoundsMat(bounds)
        return False

    def another(self, seed: int) -> bool:
        return self._found(seed, MORE_TRIES, self.ways[0])


#: One in two comes out right for each wedge drawing or label (@OH3), and for each ring or chain held side on whose labels say
#: which way round.
HANDEDNESS_ATTEMPTS = 40


def _with_shapes(mol: Chem.Mol, special: list[shapes.Shape], seed: int) -> Callable[[int], bool]:
    """Builds forms of a molecule with centres RDKit has no angles for: SF₆, XeF₄, cisplatin."""
    loose = shapes.loosened(mol, special)
    bounds = shapes.distance_bounds(loose, special)
    for bond in loose.GetBonds():
        ends = {bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()}
        if bond.GetBondType() == Chem.BondType.DOUBLE and ends & {shape.atom for shape in special}:
            bond.SetBondType(Chem.BondType.SINGLE)  # RDKit refuses a double bond in line with another: W(CO)₆, uranyl
    embedding = _Embedding(loose, bounds, together=any(shape.side_on for shape in special))
    plain = _Embedding(mol)

    def build(n: int) -> bool:
        placed = right = False
        for attempt in range(HANDEDNESS_ATTEMPTS if bounds is not None else 0):  # distances are the same in a mirror image
            at = seed + n * HANDEDNESS_ATTEMPTS + attempt
            placed = embedding.another(at) if n else embedding.first(at)
            right = placed and not (shapes.turned_over(mol, loose, special) or any(shapes.misplaced(loose, s) for s in special))
            if right or not placed:
                break
        if n and not right:
            return False
        if not placed:
            return not n and plain.first(seed)
        mol.RemoveAllConformers()
        mol.AddConformer(loose.GetConformer(), assignId=True)
        return True

    return build


def _plain(mol: Chem.Mol, seed: int, forms: int) -> Callable[[int], bool]:
    embedding = _Embedding(mol)

    def build(n: int) -> bool:
        if (forms == 1 or n % 2) and embedding.like_crystals(seed + n):
            return True
        return embedding.another(seed + n) if n else embedding.first(seed)

    return build


def _no_form(mol: Chem.Mol) -> RpcError:
    """Why a molecule has no 3D form: often its labels ask for what cannot be, such as a bridge across the outside of a cage."""
    said = Chem.MolToSmiles(mol)
    Chem.RemoveStereochemistry(mol)
    if said != Chem.MolToSmiles(mol) and _Embedding(mol).first(EMBED_SEED):
        return RpcError(CHEMISTRY_ERROR, "No 3D structure with the stated stereochemistry could be built", {"code": "EMBED_STEREO_FAILED"})
    return RpcError(CHEMISTRY_ERROR, "Could not generate 3D coordinates for this structure", {"code": "EMBED_FAILED"})


def embed_3d(mol: Chem.Mol, *, seed: int = EMBED_SEED, most: int = conformers.MOST_FORMS) -> Chem.Mol:
    """Return a hydrogen-complete molecule in the lowest of several 3D forms (ETKDGv3 and a short force-field minimisation of
    each; ``most``: how many at most), labelled as the isomer that it is now."""
    has_coords = mol.GetNumConformers() > 0
    mol_h = place_hydrogens(mol) if has_coords else Chem.AddHs(mol)
    if mol_h.GetNumAtoms() > LARGEST_BUILT:
        raise RpcError(CHEMISTRY_ERROR, f"3D structures of at most {LARGEST_BUILT:,} atoms are built, hydrogens included",
                       {"code": "TOO_LARGE_TO_BUILD", "limit": LARGEST_BUILT})
    stated = labels(mol_h)
    if len(Chem.GetMolFrags(mol_h)) == 1:
        _build(mol_h, seed, most)
    else:
        _build_each(mol_h, seed, most, has_coords)
    label_as_built(mol_h, stated)
    return mol_h


def _build_each(mol_h: Chem.Mol, seed: int, most: int, has_coords: bool) -> None:
    """Give separate molecules their 3D form, those that are alike the same one, and set them side by side."""
    numbers: list[tuple[int, ...]] = []
    built: dict[str, np.ndarray] = {}
    positions = np.zeros((mol_h.GetNumAtoms(), 3))
    pieces = Chem.GetMolFrags(mol_h, asMols=True, sanitizeFrags=False, fragsMolAtomMapping=numbers)
    for piece, atoms in zip(pieces, numbers, strict=True):
        Chem.GetSymmSSSR(piece)  # a piece comes without its rings
        smiles, order = arrangements.written(piece)
        if smiles not in built or (has_coords and shapes.shapes(piece)):  # only a drawing tells cisplatin from transplatin
            _build(piece, seed, most)
            built[smiles] = piece.GetConformer().GetPositions()[order]
        positions[[atoms[i] for i in order]] = built[smiles]
    conformer = Chem.Conformer(len(positions))
    conformer.SetPositions(positions)
    mol_h.RemoveAllConformers()
    mol_h.AddConformer(conformer, assignId=True)
    packing.set_apart(mol_h)


def _build(mol: Chem.Mol, seed: int, most: int) -> None:
    """Give one molecule its 3D form, in place. Separate molecules are built one by one: RDKit puts all of them around the same
    point, two that are alike atom on atom, from where a force field that knows of both shoots them apart."""
    from ..sim import forcefield

    drawing = mol.GetNumConformers() > 0 and not mol.GetConformer().Is3D()  # its labels are read from flat coordinates
    special = shapes.shapes(mol, labelled=not drawing)
    if special and all(mol.GetAtomWithIdx(s.atom).GetAtomicNum() == 17 and len(s.neighbours) == 4 for s in special) and forcefield.covers(mol, "MMFF94s"):
        special = []  # the one halogen with more than one neighbour that MMFF94 knows is that of perchlorates
    forms = conformers.count(mol.GetNumAtoms(), most)
    build = _with_shapes(mol, special, seed) if special else _plain(mol, seed, forms)
    if not conformers.lowest(mol, build, forcefield.shaper(mol, special), forms):
        raise _no_form(mol)
    for bond in mol.GetBonds():
        a, b = bond.GetBeginAtom(), bond.GetEndAtom()
        if a.GetDegree() == b.GetDegree() == 1:  # H₂, HCl: the table's length is the measured one
            rdMolTransforms.SetBondLength(mol.GetConformer(), a.GetIdx(), b.GetIdx(), shapes.bond_length(a, b.GetIdx()))


def place_hydrogens(mol: Chem.Mol) -> Chem.Mol:
    """The molecule with every hydrogen an atom, those it lacks placed around the atoms it has. RDKit cannot place any on an
    atom whose two neighbours are in the same direction, as in a ring of three seen edge on or a chain drawn back over
    itself: there it is done for atoms a little to the side. And it may place one where a separate molecule is, as on a
    hydrogen that has lost its bond: then the separate molecules are moved beside the largest, which stays where it is."""
    try:
        full = Chem.AddHs(mol, addCoords=True)
    except RuntimeError:
        full, n = Chem.AddHs(_aside(mol), addCoords=True), mol.GetNumAtoms()
        full.GetConformer().SetPositions(np.vstack([mol.GetConformer().GetPositions(), full.GetConformer().GetPositions()[n:]]))
    parts = Chem.GetMolFrags(full)
    if len(parts) > 1 and full.GetNumAtoms() > mol.GetNumAtoms() and mol.GetConformer().Is3D() and shapes.jumbled(full) and not shapes.jumbled(mol):
        placed = Chem.Mol(full)
        packing.set_apart(full)
        rdMolAlign.AlignMol(full, placed, atomMap=[(i, i) for i in max(parts, key=len)])
    return full


def with_hydrogens(mol: Chem.Mol) -> Chem.Mol:
    """The molecule with every hydrogen an atom, for a calculation: where it is, or in new coordinates if it has none, only a
    drawing's, or some that are no structure."""
    if mol.GetNumConformers() == 0 or not mol.GetConformer().Is3D() or shapes.is_drawing(mol) or shapes.jumbled(mol):
        return embed_3d(mol)
    return place_hydrogens(mol)


# ---------------------------------------------------------------------------
# File formats
# ---------------------------------------------------------------------------


def stereo_origin(mol: Chem.Mol) -> str:
    """Where the stereo of a structure comes from, before any embedding (see ``MoleculeMeta.stereo``)."""
    if mol.GetNumConformers() and mol.GetConformer().Is3D():
        return "coordinates"
    return stereocentres.stated(mol)


#: Of a file with more molecules than this, each gets one form only: a thousand of them would take minutes otherwise.
MANY_RECORDS = 50


def _finish(mol: Chem.Mol, name: str, embed3d: bool, records: int = 1) -> Molecule:
    """A molecule as it was read: with 3D coordinates of its own, or new ones, or as a drawing, whose wedges show what is stated."""
    _only_elements(mol)
    origin = stereo_origin(mol)
    if mol.GetNumConformers() == 0 or not mol.GetConformer().Is3D():
        if embed3d:
            mol = embed_3d(mol, most=conformers.MOST_FORMS if records <= MANY_RECORDS else 1)
        elif mol.GetNumConformers() == 0:
            from . import depict

            mol = depict.draw(mol)
            Chem.WedgeMolBonds(mol, mol.GetConformer())
            shapes.keep_wedges(mol)
            Chem.SetDoubleBondNeighborDirections(mol)  # a wedge took the place of the one that said cis or trans
    molecule = from_rdkit(mol, name=name)
    return molecule.model_copy(update={"meta": molecule.meta.model_copy(update={"stereo": origin})})


def _inchi_charge(inchi: str) -> int:
    """The total charge an InChI states: "/q;;-1", "/q2*+1;-2" and the protons of "/p-1"."""
    layers = {layer[:1]: layer[1:] for layer in reversed(inchi.split("/")[2:])}
    own = [re.fullmatch(r"(?:(\d+)\*)?([+-]\d+)?", part) for part in layers.get("q", "").split(";")]
    protons = re.fullmatch(r"[+-]\d+", layers.get("p", ""))
    return sum(int(m[1] or 1) * int(m[2] or 0) for m in own if m) + (int(protons[0]) if protons else 0)


def _from_inchi(inchi: str) -> Chem.Mol | None:
    """The structure of an InChI. From that of an atom with more bonds than usual, or fewer, the InChI library makes another:
    TeCl₄ comes with a triple bond to one of its chlorines, SeCl₄²⁻ without its charge, CF₃⁺ with the charge on a fluorine.
    RDKit refuses ClF₃ and Br₃⁻ for their valences."""
    mol: Chem.Mol | None = Chem.MolFromInchi(inchi, sanitize=True, removeHs=True)
    if mol is not None and Chem.GetFormalCharge(mol) == _inchi_charge(inchi) and not _multiply_bound_halogens(mol):
        return mol
    whole = Chem.MolFromInchi(inchi, sanitize=False, removeHs=False)
    if whole is None:
        return mol
    changed = set()
    for i, bond in _multiply_bound_halogens(whole):
        halogen, other = whole.GetAtomWithIdx(i), bond.GetOtherAtom(whole.GetAtomWithIdx(i))
        bond.SetBondType(Chem.BondType.SINGLE)
        other.SetFormalCharge(other.GetFormalCharge() + halogen.GetFormalCharge())
        halogen.SetFormalCharge(0)
        changed.add(other.GetIdx())
    crowded = changed or {a.GetIdx() for a in whole.GetAtoms() if a.GetDegree() > 1 and all(n.GetAtomicNum() in HALOGENS for n in a.GetNeighbors())}
    if missing := _inchi_charge(inchi) - Chem.GetFormalCharge(whole):
        if len(crowded) != 1:
            return mol
        atom = whole.GetAtomWithIdx(*crowded)
        atom.SetFormalCharge(atom.GetFormalCharge() + missing)
    try:
        return without_hydrogens(donors.state(whole))
    except ValueError:
        return mol


def _multiply_bound_halogens(mol: Chem.Mol) -> list[tuple[int, Chem.Bond]]:
    return [(atom.GetIdx(), bond) for atom in mol.GetAtoms() if atom.GetAtomicNum() in HALOGENS and atom.GetDegree() == 1
            for bond in atom.GetBonds() if bond.GetBondTypeAsDouble() > 1]


def _sanitized(mol: Chem.Mol | None, what: str) -> Chem.Mol:
    if mol is None:
        raise RpcError(CHEMISTRY_ERROR, f"Could not parse {what}", {"code": "PARSE_FAILED", "format": what.lower()})
    _at_most_atoms(mol.GetNumAtoms())
    large.refuse_networks(mol)
    mol = donors.state(mol)
    try:
        sanitise(mol)
    except Exception as exc:
        raise RpcError(CHEMISTRY_ERROR, f"{what} record is not chemically valid: {exc}", {"code": "SANITIZE_FAILED", "detail": str(exc)}) from exc
    assign_stereo(mol)
    return mol


def from_coordinates(symbols: Sequence[str], coordinates: Sequence[Sequence[float]], charge: int, *,
                     isotopes: Sequence[int | None] | None = None, name: str = "") -> Molecule:
    """The molecule of a calculation, whose output gives its atoms' positions and its total charge: the bonds with their orders
    and the atoms' charges are read off the distances as in an XYZ file (see ``xyz``), but no hydrogen is ever left out."""
    rows = [f"{el} {x:.8f} {y:.8f} {z:.8f}" for el, (x, y, z) in zip(symbols, coordinates, strict=True)]
    mol = xyz.perceive("\n".join([str(len(rows)), "", *rows, ""]), charge, complete=True)
    if mol is not None:
        for atom, isotope in zip(mol.GetAtoms(), isotopes or [None] * len(rows), strict=True):
            atom.SetIsotope(isotope or 0)
    return _finish(_sanitized(mol, "XYZ"), name, embed3d=False)


#: Most molecules read from one file or text. A 64 MB SDF can hold hundreds of thousands of records,
#: each embedded in 3D, which would keep the engine busy for hours (security review F-13).
MAX_RECORDS = 10_000


def _too_many_records(fmt: str) -> RpcError:
    return RpcError(CHEMISTRY_ERROR, f"The file has more than {MAX_RECORDS:,} molecules; split it into smaller files",
                    {"code": "TOO_MANY_RECORDS", "format": fmt, "limit": MAX_RECORDS})


def _whole_header(record: str) -> str:
    """A MOL record begins with three lines that may be empty. Copied text often has one too few or too many."""
    rows = record.split("\n", 9)
    counts = [i for i, row in enumerate(rows[:9]) if row.rstrip().endswith(("V2000", "V3000"))]
    if not counts or 3 in counts:
        return record
    if counts[0] < 3:
        return "\n" * (3 - counts[0]) + record
    surplus = rows[: counts[0] - 3]
    return record if any(row.strip() for row in surplus) else "\n".join(rows[len(surplus):])


def _refuse_networks(record: str) -> None:
    """The same as ``large.refuse_networks`` for a MOL record that is still text: RDKit looks for the rings while it reads one."""
    rows = record.split("\n")
    counts = rows[3] if len(rows) > 3 else ""
    if counts.rstrip().endswith("V3000"):
        pairs = re.findall(r"^M  V30 +\d+ +\d+ +(\d+) +(\d+)(?= |-?$)", record[record.find("M  V30 BEGIN BOND"):].partition("M  V30 END BOND")[0], flags=re.MULTILINE)
    elif counts[:3].strip().isdecimal() and counts[3:6].strip().isdecimal():
        bonds = 4 + int(counts[:3])
        pairs = [(row[:3], row[3:6]) for row in rows[bonds: bonds + int(counts[3:6])]]
    else:  # RDKit says what is wrong with it
        return
    if len(pairs) <= large.MOST_DENSE_RINGS or not all(end.strip().isdecimal() for pair in pairs for end in pair):
        return
    ends = [(int(a), int(b)) for a, b in pairs]
    near: list[list[int]] = [[] for _ in range(min(MAX_ATOMS, max(map(max, ends))) + 1)]
    for a, b in ends:
        if max(a, b) <= MAX_ATOMS:
            near[a].append(b)
            near[b].append(a)
    large.refuse_rings(near)


def parse(fmt: str, data: str, *, charge: int = 0, embed3d: bool = True, name: str = "") -> list[Molecule]:
    text = data.strip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")  # without the byte-order mark
    if not text.strip():
        raise RpcError(CHEMISTRY_ERROR, "No input data", {"code": "EMPTY_INPUT"})
    out: list[Molecule] = []
    if fmt in ("sdf", "mol"):
        records = re.split(r"^\$\$\$\$.*\n?", text, flags=re.MULTILINE)
        if len(records) > MAX_RECORDS + 1:
            raise _too_many_records(fmt)  # refused before any record is parsed
        records = [_whole_header(record) for record in records if record.strip()]
        for record in records:
            _refuse_networks(record)
        text = "$$$$\n".join(records)
        supplier = Chem.ForwardSDMolSupplier(io.BytesIO(text.encode("utf-8")), sanitize=False, removeHs=False, strictParsing=False)
        for record in supplier:
            if len(out) >= MAX_RECORDS:
                raise _too_many_records(fmt)
            mol = _sanitized(record, fmt.upper())
            title = mol.GetProp("_Name") if mol.HasProp("_Name") else ""
            category = single_line(mol.GetProp("CATEGORY"))[:64] if mol.HasProp("CATEGORY") else ""
            molecule = _finish(mol, title or name, embed3d, len(records))
            if category:
                # The category a library export wrote (">  <CATEGORY>"); the library keeps it when it is one of its own.
                molecule = molecule.model_copy(update={"meta": molecule.meta.model_copy(update={"category": category})})
            out.append(molecule)
        if not out:
            raise RpcError(CHEMISTRY_ERROR, "No molecules found in file", {"code": "PARSE_FAILED", "format": fmt})
    elif fmt == "smiles":
        lines = _limited(_lines(text), fmt)
        for line in lines:
            parts = line.split(maxsplit=1)
            smiles = lookalikes.smiles(parts[0])
            known = smiles.isascii() and smiles.isprintable()  # RDKit takes any other character for the end
            mol = _sanitized(Chem.MolFromSmiles(smiles, sanitize=False) if smiles and known else None, "SMILES")
            for atom in mol.GetAtoms():
                shapes.four_of_six(atom)
            out.append(_finish(mol, parts[1] if len(parts) > 1 else name, embed3d, len(lines)))
    elif fmt == "inchi":
        lines = _limited(_lines(text), fmt)
        for line in lines:
            try:
                mol = _from_inchi(line.split()[0])
            except RuntimeError:  # an element that is none: the Zz with which a polymer's ends are written
                mol = None
            if mol is None:
                raise RpcError(CHEMISTRY_ERROR, "Could not parse InChI", {"code": "PARSE_FAILED", "format": "inchi"})
            sanitise(mol)
            out.append(_finish(mol, name, embed3d, len(lines)))
    elif fmt == "xyz":
        structures: list[xyz.Frame] = []
        for frame in xyz.frames(text, _at_most_atoms):
            structures.append(frame)
            if len(structures) > MAX_RECORDS:
                raise _too_many_records(fmt)  # refused before any is worked out
        for frame in structures:
            stated, title = xyz.stated_charge(frame.title)
            total = charge or stated
            mol = _sanitized(frame.perceive(total), "XYZ")
            out.append(_finish(mol if total is None else pka.ionised(mol, total), title or name, embed3d=False))
    elif fmt == "pdb":
        text = pdb.one_place(text)
        _at_most_atoms(pdb.count(text))
        out.append(_finish(_sanitized(pdb.perceive(text), "PDB"), name, embed3d=False))
    else:
        raise RpcError(CHEMISTRY_ERROR, f"Unsupported input format {fmt}", {"code": "UNSUPPORTED_FORMAT", "format": fmt})
    return out


def assumed(data: str, molecule: Molecule) -> dict[str, int] | None:
    """What the first molecule of an XYZ file was taken for, its charge and its unpaired electrons, if whoever opens it should check
    that: where the file states no charge and there is either, or states one (``stated``) that its atoms cannot have."""
    title = re.split(r"\r\n?|\n", data.strip("\ufeff").lstrip(), maxsplit=2)[1]
    stated, found = xyz.stated_charge(title)[0], {"charge": sum(a.charge for a in molecule.atoms), "unpaired": spin.unpaired(to_rdkit(molecule))}
    if stated is None:
        return found if any(found.values()) else None
    return {**found, "stated": stated} if stated != found["charge"] else None


def _lines(text: str) -> Iterable[str]:
    return [ln.strip() for ln in text.splitlines() if ln.strip() and not ln.lstrip().startswith("#")]


def _limited(lines: Iterable[str], fmt: str) -> list[str]:
    items = list(lines)
    if len(items) > MAX_RECORDS:
        raise _too_many_records(fmt)
    return items


def write(fmt: str, molecules: list[Molecule]) -> str:
    if not molecules:
        raise RpcError(CHEMISTRY_ERROR, "Nothing to export", {"code": "EMPTY_INPUT"})
    if fmt in ("sdf", "mol"):
        buf = io.StringIO()
        for molecule in molecules if fmt == "sdf" else molecules[:1]:
            mol = to_rdkit(molecule)
            mol.SetProp("_Name", single_line(molecule.name or molecule.id))  # F-26: one title line
            block = Chem.MolToV3KMolBlock(mol) if mol.GetNumAtoms() > 999 else Chem.MolToMolBlock(mol)
            buf.write(block)
            if fmt == "sdf":
                named = annotate(molecule, mol).meta  # of the structure written: what it was opened with may since have been edited
                for key in ("smiles", "inchikey", "category"):
                    value = single_line(str(getattr(named, key)))
                    if value:
                        buf.write(f">  <{key.upper()}>\n{value}\n\n")
                buf.write("$$$$\n")
        return buf.getvalue()
    if fmt == "smiles":
        return "".join(f"{canonical_smiles(to_rdkit(m))} {single_line(m.name)}".rstrip() + "\n" for m in molecules)
    if fmt == "inchi":
        names = [standard_inchi(to_rdkit(m)) for m in molecules]
        if not all(names):
            raise RpcError(CHEMISTRY_ERROR, f"InChI covers at most {large.INCHI_LIMIT:,} atoms", {"code": "INCHI_TOO_LARGE", "limit": large.INCHI_LIMIT})
        return "".join(name + "\n" for name in names)
    if fmt == "xyz":
        chunks = []
        for m in molecules:
            rows = [f"{a.el:<3}{a.x:15.8f}{a.y:15.8f}{a.z:15.8f}" for a in m.atoms]
            charge = sum(a.charge for a in m.atoms)
            odd = (sum(PT.GetAtomicNumber(a.el) for a in m.atoms) - charge) % 2 == 1
            title = xyz.title_line(single_line(m.name or m.id), charge, unsure=odd or any(a.charge for a in m.atoms))
            chunks.append(f"{len(m.atoms)}\n{title}\n" + "\n".join(rows) + "\n")
        return "".join(chunks)
    if fmt == "pdb":
        blocks = []
        for m in molecules:
            mol = to_rdkit(m)
            mol.SetProp("_Name", single_line(m.name or m.id))
            blocks.append(Chem.MolToPDBBlock(mol))
        return "".join(blocks)
    raise RpcError(CHEMISTRY_ERROR, f"Unsupported output format {fmt}", {"code": "UNSUPPORTED_FORMAT", "format": fmt})
