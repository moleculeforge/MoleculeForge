"""What the integration grid adds to a functional's gradient.

The grid belongs to the atoms: when one moves, its grid points move with it, and the weights of all points change. PySCF
leaves both out of the gradient unless asked. What is missing vanishes with the size of the grid, but at Gaussian's
default UltraFine it still is 1e-4 hartree/bohr for a functional as uneven as ωB97X-D: the forces on CO did not add up to
zero, and an optimisation to very tight criteria went on for a hundred steps, because the forces did not belong to the
energy. With it, the gradient is the derivative of the energy as computed. (Gaussian has the derivatives of the weights as
well: Johnson and Frisch, Chem. Phys. Lett. 216, 133 (1993).)

PySCF's own code for it holds a table of atoms × atoms × 3 × 32,000 numbers for every atom, 2 GB in a molecule of fifty.
Here the energy density is contracted with the derivatives block by block.
"""

from __future__ import annotations

from typing import Any

import numpy as np
from pyscf.dft import gen_grid, numint

_POINTS = 4000  # grid points at a time
_PAIR_VALUES = 40_000  # atom pairs × grid points at a time: small enough for the processor's cache
_SECOND = ((4, 5, 6), (5, 7, 8), (6, 8, 9))  # where PySCF puts the orbitals' second derivatives


def gradient(mf: Any) -> np.ndarray[Any, Any]:
    """The grid's part of the gradient (hartree/bohr, a row for each atom) of a converged Kohn–Sham calculation."""
    mol, grids, ni = mf.mol, mf.grids, mf._numint
    dm = np.asarray(mf.make_rdm1())
    densities = dm if dm.ndim == 3 else dm[None]  # one for each spin, or one for both
    kind = ni._xc_type(mf.xc)
    table = grids.gen_atomic_grids(mol, grids.atom_grid, grids.radi_method, grids.level, grids.prune)
    partition = _Partition(mol, grids)
    out = np.zeros((mol.natm, 3))
    for atom in range(mol.natm):
        points, volumes = table[mol.atom_symbol(atom)]
        for k in range(0, len(points), _POINTS):
            coords = points[k:k + _POINTS] + mol.atom_coord(atom)
            density = _Density(mol, ni, kind, densities, coords)
            energy, potential = density.functional(mf.xc)
            weights, change = partition.derivatives(atom, coords, volumes[k:k + _POINTS], energy)
            out += change  # the weights of its points change with every atom
            out[atom] += density.slope(weights * potential)  # the points move with their atom
    return out


class _Density:
    """The electron density at some points: for each spin its value, its gradient and the kinetic energy density, as far
    as this kind of functional uses them."""

    def __init__(self, mol: Any, ni: Any, kind: str, densities: np.ndarray[Any, Any], coords: np.ndarray[Any, Any]) -> None:
        self.ni, self.kind = ni, kind
        self.basis = mol, ni.make_mask(mol, coords), (0, mol.nbas), mol.ao_loc_nr()
        self.ao = ni.eval_ao(mol, coords, deriv=1 if kind == "LDA" else 2, non0tab=self.basis[1])
        self.dms = densities
        self.dots = [[self._times(a, dm) for a in self.ao[:4 if kind == "MGGA" else 1]] for dm in densities]
        self.rho = np.array([self._values(dot) for dot in self.dots])

    def _times(self, values: np.ndarray[Any, Any], dm: np.ndarray[Any, Any]) -> Any:
        """The basis functions' values at the points times a density matrix."""
        mol, mask, shells, loc = self.basis
        return numint._dot_ao_dm(mol, values, dm, mask, shells, loc)

    def _values(self, dot: list[Any]) -> list[np.ndarray[Any, Any]]:
        values = [numint._contract_rho(dot[0], self.ao[0])]
        if self.kind != "LDA":
            values += [2 * numint._contract_rho(dot[0], self.ao[1 + x]) for x in range(3)]
        if self.kind == "MGGA":
            values.append(sum(numint._contract_rho(dot[1 + x], self.ao[1 + x]) for x in range(3)) / 2)
        return values

    def functional(self, xc: str) -> tuple[np.ndarray[Any, Any], np.ndarray[Any, Any]]:
        """The exchange–correlation energy per volume, and its derivatives with respect to the values above."""
        spin = len(self.rho) - 1
        rho = self.rho[:, 0] if self.kind == "LDA" else self.rho
        exc, vxc = self.ni.eval_xc_eff(xc, rho if spin else rho[0], deriv=1, xctype=self.kind, spin=spin)[:2]
        return exc * self.rho[:, 0].sum(0), np.reshape(vxc, self.rho.shape)

    def slope(self, v: np.ndarray[Any, Any]) -> np.ndarray[Any, Any]:
        """Σ v × ∂value/∂x over the points, for x, y and z."""
        out, ao = np.zeros(3), self.ao
        for dm, dot, w in zip(self.dms, self.dots, v, strict=True):
            if self.kind == "LDA":
                out += [2 * w[0] @ numint._contract_rho(dot[0], ao[1 + x]) for x in range(3)]
                continue
            left = self._times(np.asfortranarray(numint._scale_ao(ao[1:4], w[1:4])), dm) + numint._scale_ao(dot[0], w[0])
            second = [numint._contract_rho(dot[0], a) for a in ao[4:10]]
            for x in range(3):
                out[x] += 2 * numint._contract_rho(left, ao[1 + x]).sum()
                out[x] += 2 * sum(w[1 + i] @ second[k - 4] for i, k in enumerate(_SECOND[x]))
                if self.kind == "MGGA":
                    out[x] += sum(w[4] @ numint._contract_rho(dot[1 + i], ao[k]) for i, k in enumerate(_SECOND[x]))
        return out


class _Partition:
    """Becke's weights (J. Chem. Phys. 88, 2547 (1988)) and their derivatives when the atoms move."""

    def __init__(self, mol: Any, grids: Any) -> None:
        if grids.becke_scheme != gen_grid.original_becke:
            raise NotImplementedError("the derivatives of other weights than Becke's")
        self.atoms = mol.atom_coords()
        self.i, self.j = np.tril_indices(mol.natm, -1)
        between = self.atoms[self.i] - self.atoms[self.j]
        self.distance = np.linalg.norm(between, axis=1)[:, None]
        self.direction = between / self.distance
        # μ + a (1 − μ²): the border between two atoms moved by their sizes
        self.shift = grids.radii_adjust(mol, grids.atomic_radii)(self.i, self.j, np.zeros(len(self.i)))[:, None]
        self.first = [np.flatnonzero(self.i == c) for c in range(mol.natm)]
        self.second = [np.flatnonzero(self.j == c) for c in range(mol.natm)]

    def derivatives(self, own: int, coords: np.ndarray[Any, Any], volumes: np.ndarray[Any, Any],
                    energy: np.ndarray[Any, Any]) -> tuple[np.ndarray[Any, Any], np.ndarray[Any, Any]]:
        """The weights of these points of atom ``own``, and Σ energy × ∂weight/∂atom."""
        weights, out = np.empty(len(coords)), np.zeros_like(self.atoms)
        size = max(_PAIR_VALUES // max(len(self.i), 1), 64)
        for k in range(0, len(coords), size):
            part = slice(k, k + size)
            weights[part], change = self._block(own, coords[part], volumes[part], energy[part])
            out += change
        return weights, out

    def _block(self, own: int, coords: np.ndarray[Any, Any], volumes: np.ndarray[Any, Any],
               energy: np.ndarray[Any, Any]) -> tuple[np.ndarray[Any, Any], np.ndarray[Any, Any]]:
        away = coords.T[None] - self.atoms[:, :, None]  # atom, axis, point
        far = np.sqrt((away**2).sum(1))
        mu = (far[self.i] - far[self.j]) / self.distance
        p0 = mu + self.shift * (1 - mu * mu)
        p1 = p0 * (1.5 - .5 * p0 * p0)
        p2 = p1 * (1.5 - .5 * p1 * p1)
        p3 = p2 * (1.5 - .5 * p2 * p2)
        mine, others = (1 - p3) / 2, (1 + p3) / 2  # how far a point belongs to the first atom of a pair, to the second
        cells = np.array([mine[a].prod(0) * others[b].prod(0) for a, b in zip(self.first, self.second, strict=True)])
        total = cells.sum(0)
        weights = volumes * cells[own] / total
        value = energy * weights
        share = -value * cells / total  # Σ energy × ∂weight = Σ share × ∂ln(cell)
        share[own] += value
        steep = 27 / 16 * (1 - p0 * p0) * (1 - p1 * p1) * (1 - p2 * p2) * (1 - 2 * self.shift * mu) / self.distance
        pull = steep * (_over(share[self.j], others) - _over(share[self.i], mine))  # Σ energy × ∂weight = Σ pull × distance × ∂μ
        by_atom = np.array([pull[a].sum(0) - pull[b].sum(0) for a, b in zip(self.first, self.second, strict=True)])
        moved = np.einsum("cg,cxg->cx", _over(by_atom, far), away)  # by the distances from the points to the atoms ...
        moved[own] = 0  # (its points move with it)
        out = -moved
        out[own] = moved.sum(0)
        apart = np.einsum("pg,pg->p", pull, mu)[:, None] * self.direction  # ... and by those between the atoms
        np.subtract.at(out, self.i, apart)
        np.add.at(out, self.j, apart)
        return weights, out


def _over(a: np.ndarray[Any, Any], b: np.ndarray[Any, Any]) -> np.ndarray[Any, Any]:
    """a / b, and 0 where b vanishes (deep inside another atom's cell, or on a nucleus)."""
    out = np.zeros_like(a)
    np.divide(a, b, out=out, where=b > 1e-14)
    return out
