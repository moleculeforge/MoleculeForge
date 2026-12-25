"""Places for several molecules in one structure: the ions of a salt, a drug and its hydrochloride, water around an ion.

RDKit's 3D generator makes each molecule on its own, all of them around the same point, so that they lie inside one another.
Here each is moved, as it is, to where it touches those already placed: of the places around them the one of lowest energy,
from the charges (Gasteiger's, else the formal ones) and van der Waals attraction.
"""

from __future__ import annotations

import itertools
import math

import numpy as np
from rdkit import Chem
from rdkit.Chem import rdPartialCharges

from ..data import elements

COULOMB = 332.06  # kcal/mol·Å per squared elementary charge
DEPTH = 0.1  # kcal/mol: the van der Waals attraction of two atoms in contact
DIRECTIONS = 120
PAIRS = 4_000_000  # pairs of atoms compared for one molecule, about a fifth of a second


def _turns() -> np.ndarray:
    """The 24 rotations of a cube: of a molecule set along its axes, they hold every parallel and every upright one."""
    out = []
    for order in itertools.permutations(range(3)):
        for signs in itertools.product((1.0, -1.0), repeat=3):
            turn = np.zeros((3, 3))
            turn[range(3), order] = signs
            if np.linalg.det(turn) > 0:
                out.append(turn)
    return np.array(out)


def _sphere(n: int) -> np.ndarray:
    """``n`` directions, evenly spread."""
    k = np.arange(n) + 0.5
    polar, around = np.arccos(1 - 2 * k / n), math.pi * (1 + math.sqrt(5)) * k
    return np.stack([np.sin(polar) * np.cos(around), np.sin(polar) * np.sin(around), np.cos(polar)], axis=1)


def _along_axes(points: np.ndarray) -> np.ndarray:
    """The points around their centre, turned until their longest extent lies along x and their shortest along z."""
    centred = points - points.mean(axis=0)
    _, axes = np.linalg.eigh(centred.T @ centred)
    axes = axes[:, ::-1]
    if np.linalg.det(axes) < 0:  # a rotation, not a reflection: a chiral molecule stays what it is
        axes[:, 2] *= -1
    turned: np.ndarray = centred @ axes
    return turned


class Atoms:
    """What decides how near two molecules come: each atom's size, charge, and whether it is a bare metal ion or can take
    part in a hydrogen bond."""

    def __init__(self, mol: Chem.Mol) -> None:
        atoms = list(mol.GetAtoms())
        symbols = [a.GetSymbol() for a in atoms]
        self.radius = np.array([elements.vdw_radius(s) for s in symbols])
        self.covalent = np.array([elements.covalent_radius(s) for s in symbols])
        self.hetero = np.array([a.GetAtomicNum() in (7, 8, 9, 16, 17, 34, 35, 53) for a in atoms])
        self.polar = np.array([a.GetAtomicNum() == 1 and any(n.GetAtomicNum() in (7, 8, 9, 17, 35, 53) for n in a.GetNeighbors()) for a in atoms])
        self.ion = np.array([a.GetDegree() == 0 and a.GetFormalCharge() > 0 and a.GetAtomicNum() > 1 for a in atoms])
        formal = np.array([float(a.GetFormalCharge()) for a in atoms])
        copy = Chem.Mol(mol)
        rdPartialCharges.ComputeGasteigerCharges(copy, throwOnParamFailure=False)
        partial = np.array([a.GetDoubleProp("_GasteigerCharge") for a in copy.GetAtoms()])
        self.charge = np.where(np.isfinite(partial), partial, formal)

    def contact(self, a: np.ndarray, b: np.ndarray) -> np.ndarray:
        """The distance at which each atom of ``a`` touches each of ``b``. A bare cation is no larger than it is in a bond:
        Na⁺···O 2.3 Å, K⁺···O 2.7, Na⁺···Cl⁻ 2.6."""
        size_a, size_b = self.radius[a, None], self.radius[None, b]
        ion_a, ion_b = self.ion[a, None], self.ion[None, b]
        bond_a, bond_b = self.covalent[a, None] + 0.1, self.covalent[None, b] + 0.1
        apart: np.ndarray = 0.95 * (size_a + size_b)
        apart = np.where((self.polar[a, None] & self.hetero[None, b]) | (self.hetero[a, None] & self.polar[None, b]), 0.72 * (size_a + size_b), apart)
        apart = np.where(ion_a & ~ion_b, bond_a + np.where(self.charge[None, b] < 0, bond_b - 0.1, 0.85 * size_b), apart)
        return np.where(ion_b & ~ion_a, bond_b + np.where(self.charge[a, None] < 0, bond_a - 0.1, 0.85 * size_a), apart)


def _place(moving: np.ndarray, placed: np.ndarray, contact: np.ndarray, charges: np.ndarray) -> np.ndarray:
    """Where the molecule ``moving`` goes beside the atoms ``placed``: its turns and the directions, tried one with another,
    as many of each as the time allows."""
    count = max(8, min(DIRECTIONS, PAIRS // (24 * contact.size)))
    turns = _turns()[: max(1, min(24, PAIRS // (count * contact.size)))]
    portions = np.array_split(_sphere(count), max(1, count * contact.size // PAIRS))
    best, where = math.inf, moving
    for turn, directions in itertools.product(turns, portions):
        turned = moving @ turn.T
        gap = placed[None, :, :] - turned[:, None, :]
        along = gap @ directions.T  # atoms of the one, atoms of the other, directions
        across = (gap**2).sum(axis=2)[:, :, None] - along**2
        reach = contact[:, :, None] ** 2 - across
        touching = np.where(reach > 0, along + np.sqrt(np.maximum(reach, 0)), 0.0).max(axis=(0, 1))
        distance = np.sqrt(np.maximum(across, 0) + (along - touching) ** 2)
        pull = (contact[:, :, None] / 0.95 / distance) ** 6
        energy = (COULOMB * charges[:, :, None] / distance + DEPTH * (pull**2 - 2 * pull)).sum(axis=(0, 1))
        k = int(np.argmin(energy))
        if energy[k] < best - 1e-9:
            best, where = float(energy[k]), turned + touching[k] * directions[k]
    return where


def set_apart(mol: Chem.Mol) -> None:
    """Move the separate molecules of ``mol`` beside each other. Each keeps its own geometry."""
    parts = [np.array(sorted(part)) for part in Chem.GetMolFrags(mol)]
    if len(parts) < 2:
        return
    atoms, conformer = Atoms(mol), mol.GetConformer()
    positions = conformer.GetPositions()
    net = {int(p[0]): sum(mol.GetAtomWithIdx(int(i)).GetFormalCharge() for i in p) for p in parts}
    waiting = sorted(parts, key=lambda p: (-len(p), int(p[0])))
    first = waiting.pop(0)
    positions[first] = _along_axes(positions[first])
    done, total = first, net[int(first[0])]
    while waiting:  # the one that leaves the least charge comes next, so that an anion lies between two cations
        k = min(range(len(waiting)), key=lambda k: (abs(total + net[int(waiting[k][0])]), k))
        part = waiting.pop(k)
        positions[done] -= positions[done].mean(axis=0)
        charges = atoms.charge[part, None] * atoms.charge[None, done]
        positions[part] = _place(_along_axes(positions[part]), positions[done], atoms.contact(part, done), charges)
        done, total = np.concatenate([done, part]), total + net[int(part[0])]
    positions -= positions.mean(axis=0)
    for i, point in enumerate(positions):
        conformer.SetAtomPosition(i, [float(v) for v in point])
