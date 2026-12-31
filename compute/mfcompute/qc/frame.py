"""The molecule's own axes, for all that is laid out on spheres or lattices around it: the integration grid, a solvent's cavity and the
points where charges are fitted to the potential.

These have directions of their own, so a molecule that lies otherwise in space gets slightly different numbers: up to 3e-6 Eh with the
M06 functionals, 6e-5 Eh for an ion in a solvent, 10 cm⁻¹ in a soft vibration, 0.06 e in a fitted charge. Gaussian turns every molecule into a
standard orientation first. Here the points turn with the molecule, and all that is reported stays as the molecule was given."""

from __future__ import annotations

from typing import Any

import numpy as np

Array = np.ndarray[Any, Any]

#: Moments of the nuclear charge that differ by less than this part of the largest are taken for equal.
EQUAL = 1e-3


def axes(charges: Array, places: Array) -> Array:
    """The directions of the molecule's axes (columns): the principal axes of its nuclear charge.

    Two equal moments leave the axes free to turn about the third, and three equal ones altogether (NH₃, benzene, CH₄, SF₆). There atoms
    decide, the first of those farthest out: which of several like atoms that is makes no difference to anything."""
    z = np.asarray(charges, dtype=float)
    out = places - z @ places / z.sum()
    moments, vectors = np.linalg.eigh(np.einsum("a,ax,ay->xy", z, out, out))
    if moments[2] < 1e-6:  # a single atom
        return np.eye(3)
    first, second = np.diff(moments) < EQUAL * moments[2]
    if first and second:
        vectors = _through(out, _direction(out))
    elif first or second:
        vectors = _through(out, vectors[:, 2 if first else 0])
    # Not every set of points looks the same from the other end of an axis.
    along = out @ vectors
    for x in range(3):
        far = np.abs(along[:, x])
        if far.max() > 1e-3:
            vectors[:, x] *= np.sign(along[np.argmax(far > 0.1 * far.max()), x])
    return vectors


def _direction(out: Array) -> Array:
    """The direction of the first of the places farthest from the middle."""
    far = np.sqrt((out**2).sum(1))
    chosen: Array = out[np.argmax(far > 0.999 * far.max())]
    return chosen / np.linalg.norm(chosen)


def _through(out: Array, axis: Array) -> Array:
    """Three axes: this one, one from it to the first of the atoms farthest away from it, and the one square to both."""
    beside = out - np.outer(out @ axis, axis)
    if np.abs(beside).max() < 1e-3:  # all atoms on it: any other two will do
        beside = np.eye(3)[[np.argmin(np.abs(axis))]]
        beside = beside - np.outer(beside @ axis, axis)
    second = _direction(beside)
    return np.stack([axis, second, np.cross(axis, second)], axis=1)


def turn_grid(grids: Any, directions: Array) -> None:
    """Lay an integration grid (PySCF's, not yet built) along these directions."""
    make = grids.gen_atomic_grids

    def turned(*args: Any, **kwargs: Any) -> dict[str, tuple[Array, Array]]:
        return {symbol: (points @ directions.T, volumes) for symbol, (points, volumes) in make(*args, **kwargs).items()}

    grids.gen_atomic_grids = turned


class _Cavity:
    """In front of a solvent model of PySCF's: its cavity is made around the molecule turned the other way, and turned back with it."""

    _keys = frozenset({"directions"})
    directions: Array

    def build(self, ng: Any = None) -> Any:
        mol, turned = self.mol, self.mol.copy()  # type: ignore[has-type]
        turned.set_geom_(mol.atom_coords() @ self.directions, unit="Bohr")
        self.mol = turned
        try:
            out = super().build(ng)  # type: ignore[misc]
        finally:
            self.mol = mol
        surface = self.surface  # type: ignore[attr-defined]
        for vectors in ("grid_coords", "norm_vec", "atom_coords"):
            surface[vectors] = surface[vectors] @ self.directions.T
        return out


def turn_cavity(solvent: Any, directions: Array) -> Any:
    """A solvent model of PySCF's (PCM or SMD, not yet built) with its cavity's points along these directions."""
    from pyscf import lib

    solvent = lib.set_class(solvent, (_Cavity, solvent.__class__))
    solvent.directions = directions
    return solvent
