"""Classical force-field minimisation (MMFF94 / MMFF94s / UFF via RDKit) with live frame streaming."""

from __future__ import annotations

import math
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, cast

import numpy as np
from rdkit import Chem
from rdkit.Chem import AllChem, rdMolAlign, rdMolTransforms
from rdkit.ForceField import rdForceField

from ..chem import conformers, convert, large, shapes, uff
from ..chem.uff import settle
from ..jobs import JobContext
from ..progress import say
from ..rpc import CHEMISTRY_ERROR, RpcError
from . import mmff

LARGE_SYSTEM = 300  # atoms; above this the static non-bonded list is truncated at 9 Å
#: kcal/mol. The hydroxyl groups of a sugar drawn flat stay where they fall, which can weigh more than its ring's form does.
CHAIR_FAVOUR = 5.0
SADDLE_DROP = 0.01  # kcal/mol; what a nudge of a structure at its minimum gives back is far less
TORN = 1.5  # times the sum of the covalent radii; the longest bonds there are reach 1.2


@dataclass
class MinimizationResult:
    method: str
    converged: bool
    iterations: int
    energy_initial: float
    energy_final: float
    gradient_rms: float
    duration_ms: int
    frames: int = 0
    # The force field has no minimum for this isomer: the coordinates are a generated 3D form of it.
    isomer_lost: bool = False
    notes: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return {
            "method": self.method,
            "converged": self.converged,
            "iterations": self.iterations,
            "energyInitial": round(self.energy_initial, 6),
            "energyFinal": round(self.energy_final, 6),
            "energyUnit": "kcal/mol",
            "gradientRms": round(self.gradient_rms, 6),
            "gradientUnit": "kcal/(mol·Å)",
            "durationMs": self.duration_ms,
            "notes": self.notes,
        }


def covers(mol: Chem.Mol, method: str) -> bool:
    """Whether a force field describes every atom. RDKit answers for the elements and their bonds only: its MMFF94 takes the
    sulfur of SF₄ for a sulfate's, that of SO₃ for a sulfoxide's, the carbon of a methyl anion for an alkene's and the
    silicon of SiF₆²⁻ for a silane's, and its UFF gives a bent iodine (PhICl₂) an energy of 10⁹ kcal/mol."""
    if method == "UFF":
        return uff.has_types(mol) and all(uff.fits(a) for a in mol.GetAtoms())
    odd = (shapes.lone_pair_shape, shapes.open_carbon, shapes.trigonal, shapes.crowded, shapes.in_line, shapes.unsaturated_silicon)
    return bool(AllChem.MMFFHasAllMoleculeParams(mol)) and not any(is_odd(a) for a in mol.GetAtoms() for is_odd in odd)


def choose_force_field(mol: Chem.Mol, preference: str = "auto") -> str:
    """Pick MMFF94 when it has every atom, otherwise UFF."""
    if preference in ("MMFF94", "MMFF94s"):
        if covers(mol, preference):
            return preference
        preference = "auto"
    if preference == "UFF":
        if covers(mol, "UFF"):
            return "UFF"
        raise RpcError(CHEMISTRY_ERROR, "UFF has no parameters for at least one atom in this structure", {"code": "NO_FF_PARAMS"})
    for method in ("MMFF94", "UFF"):
        if covers(mol, method):
            return method
    raise RpcError(CHEMISTRY_ERROR, "No classical force field describes every atom in this structure", {"code": "NO_FF_PARAMS"})


def _field(mol: Chem.Mol, method: str, *, between_molecules: bool = True, lengths: Mapping[tuple[int, int], float] | None = None) -> rdForceField.ForceField:
    many = mol.GetNumAtoms() > LARGE_SYSTEM
    ff = (uff.Field(mol, between_molecules=between_molecules, reach=4.0 if many else 10.0) if method == "UFF" else
          mmff.Field(mol, method, between_molecules=between_molecules, reach=9.0 if many else 100.0, lengths=lengths))
    return cast(rdForceField.ForceField, ff)  # they have the calls made of it here


def build_force_field(mol: Chem.Mol, method: str, *, between_molecules: bool = True) -> rdForceField.ForceField:
    if not covers(mol, method):
        raise RpcError(CHEMISTRY_ERROR, f"{method} does not describe every atom in this structure", {"code": "NO_FF_PARAMS"})
    return _field(mol, method, between_molecules=between_molecules)


def nudge(mol: Chem.Mol, amplitude: float = 0.02) -> None:
    """Move every atom by a tiny, reproducible amount (Å). A minimiser leaves a structure that symmetry holds on a saddle
    point where it is: water drawn straight, biphenyl drawn flat, two methyl groups face to face."""
    if mol.GetNumConformers() == 0:
        return
    conf = mol.GetConformer()
    pos = conf.GetPositions() + np.random.default_rng(convert.EMBED_SEED).normal(scale=amplitude, size=(mol.GetNumAtoms(), 3))
    for i, p in enumerate(pos):
        conf.SetAtomPosition(i, p.tolist())


def _on_saddle(mol: Chem.Mol, method: str, energy: float) -> bool:
    """Whether a structure without forces on it is at a saddle point: a nudge then leads to a lower energy."""
    trial = Chem.Mol(mol)
    nudge(trial)
    ff = build_force_field(trial, method)
    settle(ff, 1000)
    return float(ff.CalcEnergy()) < energy - SADDLE_DROP


def gradient_rms(ff: rdForceField.ForceField) -> float:
    grad = np.asarray(ff.CalcGrad(), dtype=float)
    return float(np.sqrt(np.mean(grad**2))) if grad.size else 0.0


def coordinates(mol: Chem.Mol, conf_id: int = -1) -> list[list[float]]:
    pos = mol.GetConformer(conf_id).GetPositions()
    return [[round(float(x), 5), round(float(y), 5), round(float(z), 5)] for x, y, z in pos]


Turn = tuple[int, int, int, int]
#: The labels of a stereocentre. Those of squares and octahedra (@SP, @OH) say nothing here: no force moves a ligand past
#: another, and TiCl₄ built nearly flat has one until it is the tetrahedron it should be.
HANDS = (Chem.ChiralType.CHI_TETRAHEDRAL_CW, Chem.ChiralType.CHI_TETRAHEDRAL_CCW)


def _as_placed(mol: Chem.Mol) -> Chem.Mol:
    """A copy whose double bonds and stereocentres are labelled as its coordinates have them."""
    seen = Chem.Mol(mol)
    convert.label_as_placed(seen)
    return seen


def turned_over(before: Chem.Mol, after: Chem.Mol) -> tuple[list[Turn], bool]:
    """The double bonds that are the other way round in ``after`` than in ``before`` (``_as_placed``), each by the four atoms
    of its turn, and whether a stereocentre is."""
    seen = _as_placed(after)
    unsaid = (Chem.BondStereo.STEREONONE, Chem.BondStereo.STEREOANY)
    bonds = [(b.GetStereoAtoms()[0], b.GetBeginAtomIdx(), b.GetEndAtomIdx(), b.GetStereoAtoms()[1])
             for b, now in zip(large.bonds(before), large.bonds(seen), strict=True) if b.GetStereo() not in unsaid and b.GetStereo() != now.GetStereo()]
    centres = any(a.GetChiralTag() in HANDS and a.GetChiralTag() != now.GetChiralTag()
                  for a, now in zip(before.GetAtoms(), seen.GetAtoms(), strict=True))
    return bonds, centres


def changed_isomer(before: Chem.Mol, after: Chem.Mol) -> bool:
    """Whether a double bond or a stereocentre is the other way round in ``after``, by the coordinates of both."""
    return any(turned_over(_as_placed(before), after))


@dataclass(frozen=True)
class Heavy:
    """What sets the heavier atoms of a molecule apart from those that stand in for them in MMFF94: the lengths of their bonds
    (Å; by their two atoms, the lower index first) and the angles beside a lone pair (degrees; three atoms, the heavy one in
    the middle)."""

    lengths: dict[tuple[int, int], float]
    angles: list[tuple[int, int, int, float]]


def descend(mol: Chem.Mol, method: str, turns: Sequence[conformers.Turn] = (), *, heavy: Heavy | None = None, steps: int = 500,
            between_molecules: bool = True) -> float:
    """Downhill in place, without frames, the given torsion angles held within 5°; returns the energy in kcal/mol. ``heavy``:
    by MMFF94, for a relative of the molecule."""
    if turns or heavy:
        ff = _field(mol, method, between_molecules=between_molecules, lengths=heavy.lengths if heavy else None)
        hold = ff.UFFAddTorsionConstraint if method == "UFF" else ff.MMFFAddTorsionConstraint
        for atoms, degrees in turns:
            hold(*atoms, False, degrees - 5.0, degrees + 5.0, 1.0)
        for i, j, k, degrees in heavy.angles if heavy else ():
            ff.MMFFAddAngleConstraint(i, j, k, False, degrees, degrees, 0.07)  # as stiff as three of its own angles
    else:
        ff = build_force_field(mol, method, between_molecules=between_molecules)
    settle(ff, steps)
    return float(ff.CalcEnergy())


def _same_isomer(mol: Chem.Mol, relax: Callable[[Sequence[conformers.Turn]], float | None], turns: Sequence[conformers.Turn]) -> float | None:
    """``relax`` a generated structure in place, these torsion angles held; the energy, or infinity where a stereocentre turned
    over. MMFF94 has too weak a hold on the P=P of a crowded cis diphosphene: such a double bond is held flat."""
    before = _as_placed(mol)
    energy = relax(turns)
    bonds, centres = turned_over(before, mol)
    if bonds:
        conf = mol.GetConformer()
        conf.SetPositions(before.GetConformer().GetPositions())
        flat = [(turn, 0.0 if abs(rdMolTransforms.GetDihedralDeg(conf, *turn)) < 90 else 180.0) for turn in bonds]
        energy = relax([*turns, *flat])
        centres = turned_over(before, mol)[1]
    return math.inf if centres else energy


def polish(mol: Chem.Mol, method: str, turns: Sequence[conformers.Turn] = (), heavy: Heavy | None = None) -> float:
    """A short minimisation of a generated structure, in place (``_same_isomer``)."""
    return cast(float, _same_isomer(mol, lambda held: descend(mol, method, held, heavy=heavy, between_molecules=False), turns))


def shaper(mol: Chem.Mol, special: list[shapes.Shape]) -> conformers.Settle:
    """The short minimisation that every generated form of ``mol`` gets: by MMFF94s, by MMFF94s for its lighter relative, or
    where that is not known either by UFF, with the shapes of its ``special`` centres held (tin and lead with four bonds are
    in that list, but as good as silicon)."""
    known = next((method for method in ("MMFF94s", "UFF") if not special and covers(mol, method)), None)
    relative = _relative(mol) if known != "MMFF94s" and all(mol.GetAtomWithIdx(s.atom).GetAtomicNum() in uff.LIGHTER for s in special) else None
    if relative is not None:
        return _as_relative(mol, relative)
    charges = uff.coulomb(mol) if known != "MMFF94s" else None

    def settle(turns: Sequence[conformers.Turn]) -> float | None:
        if special:
            energy = _same_isomer(mol, lambda held: uff.tidy(mol, special, held), turns)
        else:
            energy = polish(mol, known, turns) if known else None
        if energy is None:
            return None
        return energy + conformers.lone_pairs(mol) + (charges(mol.GetConformer().GetPositions()) if charges else 0.0)

    return settle


def _relative(mol: Chem.Mol) -> Chem.Mol | None:
    """The molecule's lighter relative, if MMFF94 knows that."""
    relative = uff.lighter_relative(mol)
    try:
        Chem.SanitizeMol(relative)
    except ValueError:  # tin or lead with a valence that silicon has not
        return None
    if not covers(relative, "MMFF94s"):
        return None
    relative.RemoveAllConformers()
    relative.AddConformer(Chem.Conformer(mol.GetNumAtoms()))
    return relative


def _as_relative(mol: Chem.Mol, relative: Chem.Mol) -> conformers.Settle:
    """MMFF94s for the lighter relative, the bonds of the atoms it stands in for at their own lengths."""
    atoms = [a for a in mol.GetAtoms() if a.GetAtomicNum() in uff.LIGHTER]
    heavy = Heavy({(min(a.GetIdx(), n.GetIdx()), max(a.GetIdx(), n.GetIdx())): shapes.bond_length(a, n.GetIdx()) for a in atoms for n in a.GetNeighbors()},
                  [(i, a.GetIdx(), k, degrees) for a in atoms for i, k, degrees in uff.beside_pair(a)])

    def settle(turns: Sequence[conformers.Turn]) -> float:
        relative.GetConformer().SetPositions(mol.GetConformer().GetPositions())
        energy = polish(relative, "MMFF94s", turns, heavy)
        mol.GetConformer().SetPositions(relative.GetConformer().GetPositions())
        return energy + conformers.lone_pairs(mol)

    return settle


def torn(mol: Chem.Mol) -> bool:
    """Whether some bond is far longer than any is. From atoms that lie in one another RDKit's minimiser can shoot a molecule
    apart, until its pieces feel no force, and call that converged."""
    table, at = Chem.GetPeriodicTable(), mol.GetConformer().GetPositions()
    return any(
        float(np.linalg.norm(at[b.GetBeginAtomIdx()] - at[b.GetEndAtomIdx()])) > TORN * sum(table.GetRcovalent(a.GetAtomicNum()) for a in (b.GetBeginAtom(), b.GetEndAtom()))
        for b in large.bonds(mol))


def _start_over(mol: Chem.Mol, before: Chem.Mol) -> bool:
    """Give ``mol`` a generated 3D form of ``before``, turned as that was; False where there is none."""
    try:
        fresh = convert.embed_3d(before)
    except RpcError:
        return False
    if fresh.GetNumAtoms() != before.GetNumAtoms():  # the generator writes every hydrogen out
        return False
    rdMolAlign.AlignMol(fresh, before, atomMap=[(i, i) for i in range(before.GetNumAtoms())])
    mol.GetConformer().SetPositions(fresh.GetConformer().GetPositions())
    return True


def minimize(
    mol: Chem.Mol,
    method: str,
    ctx: JobContext,
    *,
    max_steps: int = 2000,
    stream: bool = True,
    stage: str = "minimize",
    percent_from: float = 0.0,
    percent_to: float = 100.0,
    force_tol: float = 1e-4,
    energy_tol: float = 1e-7,
    start: Chem.Mol | None = None,
) -> MinimizationResult:
    """Minimise in place (conformer coordinates are updated), streaming intermediate frames. ``start``: the structure before it
    was nudged, if it was, with the labels that count: a nudge gives every stereocentre of a flat drawing one by chance.

    Up to ``LARGE_SYSTEM`` atoms the result is the isomer that came in, and at a minimum: where the forces turned a double
    bond or a stereocentre over (the rings of a flat cis-azobenzene push each other through N=N), it starts over from a
    generated 3D form, as it does where UFF ends in a false minimum (a nearly flat TiCl₄, 70 kcal/mol above the tetrahedron),
    and past a saddle point it goes on. If they turn it over again, the result is that form as generated, or what came in where
    there is none (``isomer_lost``). A saturated six-membered ring that came in flat, as in a drawing, would become a chair or
    a boat by chance: it is made a chair unless a boat is much lower."""
    started = time.perf_counter()
    small = mol.GetNumAtoms() <= LARGE_SYSTEM
    before = start if start is not None else _as_placed(mol) if small else mol
    flat_rings = conformers.undecided(mol) if small else []
    chunk = 25 if mol.GetNumAtoms() < 200 else 10
    done = frames = 0
    placed = mol.GetConformer().GetPositions()
    ff = build_force_field(mol, method)
    e0 = float(ff.CalcEnergy())

    def downhill() -> bool:
        nonlocal ff, done, frames
        ff = build_force_field(mol, method)
        converged = False
        while done < max_steps and not converged:
            ctx.check()
            steps = min(chunk, max_steps - done)
            converged = settle(ff, steps, force_tol, energy_tol) == 0
            done += steps
            fraction = min(1.0, done / max_steps) if not converged else 1.0
            percent = percent_from + (percent_to - percent_from) * fraction
            data = None
            if stream:
                data = {"frame": coordinates(mol), "energy": round(float(ff.CalcEnergy()), 5), "unit": "kcal/mol", "method": method, "step": done}
                frames += 1
            ctx.progress(percent, stage, say("methodStep", method=method, step=done), data)
        return converged

    def another_isomer() -> bool:
        return small and any(turned_over(before, mol))

    def held(turns: Sequence[conformers.Turn]) -> float:
        energy = descend(mol, method, turns)
        return math.inf if another_isomer() else energy

    converged = downhill()
    if torn(mol):
        converged = small and _start_over(mol, before) and downhill()
        if torn(mol):  # what came in is worth more than its pieces
            converged = False
            mol.GetConformer().SetPositions(placed)
            ff = build_force_field(mol, method)
    isomer_lost = False
    if another_isomer():
        right = placed
        if _start_over(mol, before):
            right = mol.GetConformer().GetPositions()
            converged = downhill()
        if another_isomer():
            mol.GetConformer().SetPositions(right)
            ff, converged, isomer_lost = build_force_field(mol, method), False, True
    if small and method == "UFF" and shapes.furthest_off(mol) > shapes.STRAYED:
        folded, energy_folded = mol.GetConformer().GetPositions(), float(ff.CalcEnergy())
        if _start_over(mol, before):
            converged = downhill()
            if float(ff.CalcEnergy()) > energy_folded or another_isomer():
                mol.GetConformer().SetPositions(folded)
                ff = build_force_field(mol, method)
                converged = downhill()
    if small and converged and start is None and _on_saddle(mol, method, float(ff.CalcEnergy())):
        nudge(mol)
        converged = downhill()
    if flat_rings and not isomer_lost:
        conformers.to_chairs(mol, flat_rings, held, float(ff.CalcEnergy()), CHAIR_FAVOUR)
        ff = build_force_field(mol, method)
        converged = settle(ff, 500, force_tol, energy_tol) == 0
    return MinimizationResult(
        method=method,
        converged=converged,
        iterations=done,
        energy_initial=e0,
        energy_final=float(ff.CalcEnergy()),
        gradient_rms=gradient_rms(ff),
        duration_ms=int((time.perf_counter() - started) * 1000),
        frames=frames,
        isomer_lost=isomer_lost,
    )


def energy(mol: Chem.Mol, method: str) -> float:
    return float(build_force_field(mol, method).CalcEnergy())
