"""Molecular point groups and symmetrisation (the builder's Symmetrize command).

The tolerance (Å) is the furthest any atom may be from where the symmetry puts it. Symmetry is
found from the geometry itself:

1. Candidate axes come from the principal axes of inertia and from the atoms: the direction of
   each atom from the centre of mass, and for like atoms at the same distance from the centre
   (those an operation can swap) the bisector, difference and normal of pairs, and the normal of
   the plane through three of them.
2. Each candidate rotation (C2 to C8), reflection and improper rotation (S4, S6, S8), and the
   inversion, proposes a permutation of the atoms: each atom's image is matched to the nearest
   atom of the same element. The orthogonal matrix that best performs that permutation is then
   fitted (Kabsch), so the operation is judged by the atoms and not by how well the candidate axis
   was guessed. It is kept if it maps every atom to within twice the tolerance of its partner.
3. The permutations are closed into a group (products of symmetry operations are symmetry
   operations); with permutations the closure is exact, however noisy the geometry.
4. Symmetrising averages each atom over the group (x_i ← 1/|G| Σ_g R_gᵀ x_π_g(i), the projection
   onto the symmetric geometries), refitting the operations and repeating until the symmetry is
   exact to machine precision. Each atom moves as little as the symmetry allows, the centre of mass
   stays where it was and the molecule is not turned. If an atom would move further than the
   tolerance, the search is repeated with a tighter tolerance, which finds a subgroup.
5. The group is named by the usual flowchart, with Schoenflies symbols as Gaussian prints them
   ("C2v", "D6h", "Td", "Dooh" for D∞h, "Coov" for C∞v, "Kh" for a single atom).

Linear molecules (C∞v and D∞h) are handled apart: their atoms are put on the line through the
centre of mass, and for D∞h made centrosymmetric.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

import numpy as np
from numpy.typing import NDArray

Array = NDArray[np.float64]

#: Default tolerance (Å): loose enough for a structure built by hand or relaxed by a force field,
#: tight enough not to invent symmetry.
DEFAULT_TOLERANCE = 0.05
MAX_GROUP_ORDER = 120  # Ih, the largest molecular point group
_ROTATION_ORDERS = (2, 3, 4, 5, 6, 7, 8)
_IMPROPER_ORDERS = (4, 6, 8)
_MAX_AXES = 4000  # candidate directions tested, at most


@dataclass(frozen=True)
class Operation:
    """A symmetry operation: its matrix (about the centre of mass) and the permutation of the atoms
    it causes (R x_i = x_perm[i])."""

    matrix: Array
    perm: tuple[int, ...]
    det: int


@dataclass(frozen=True)
class SymmetryResult:
    point_group: str
    order: int  # the number of operations; 0 for the infinite groups (linear molecules, atoms)
    operations: tuple[Operation, ...]
    coords: Array  # the symmetrised coordinates, Å, in the original frame
    max_shift: float  # the furthest any atom moved, Å
    equivalent: tuple[tuple[int, ...], ...]  # sets of symmetry-equivalent atoms


# ---------------------------------------------------------------------------------------------
# geometry helpers


def _unit(v: Array) -> Array:
    n = float(np.linalg.norm(v))
    return v / n if n > 1e-9 else np.zeros(3)


def _rotation(axis: Array, angle: float) -> Array:
    """Rotation by `angle` about the unit vector `axis` (Rodrigues)."""
    x, y, z = axis
    c, s = math.cos(angle), math.sin(angle)
    k = np.array([[0.0, -z, y], [z, 0.0, -x], [-y, x, 0.0]])
    r: Array = np.eye(3) * c + s * k + (1 - c) * np.outer(axis, axis)
    return r


def _reflection(normal: Array) -> Array:
    r: Array = np.eye(3) - 2.0 * np.outer(normal, normal)
    return r


def _kabsch(x: Array, y: Array, det: int) -> Array:
    """The orthogonal matrix with determinant `det` that best maps the points x onto y (R x_i ≈ y_i).
    For a planar set the sign of the out-of-plane direction is what `det` decides."""
    u, _, vt = np.linalg.svd(x.T @ y)
    d = 1.0 if np.linalg.det(vt.T @ u.T) >= 0 else -1.0
    r: Array = vt.T @ np.diag([1.0, 1.0, d * det]) @ u.T
    return r


def _masses(symbols: list[str]) -> Array:
    from rdkit import Chem

    table = Chem.GetPeriodicTable()
    out = []
    for s in symbols:
        try:
            out.append(float(table.GetAtomicWeight(s)))
        except Exception:  # an unknown symbol only needs a positive weight, the same for each like atom
            out.append(1.0)
    return np.array(out)


# ---------------------------------------------------------------------------------------------
# finding the operations


class _Mapper:
    """Matches a transformed geometry back onto the atoms of the same element."""

    def __init__(self, x: Array, symbols: list[str]) -> None:
        from scipy.spatial import cKDTree

        self.x = x
        self.identity = tuple(range(len(x)))
        self.groups: list[tuple[NDArray[np.int64], Any]] = []
        tree_of: dict[int, Any] = {}
        for el in sorted(set(symbols)):
            idx = np.array([i for i, s in enumerate(symbols) if s == el], dtype=np.int64)
            tree = cKDTree(x[idx])
            self.groups.append((idx, tree))
            tree_of.update((int(i), tree) for i in idx)
        # A few atoms far from the centre: most wrong candidates already misplace one of them.
        far = np.argsort(-np.linalg.norm(x, axis=1))[:4]
        self.probes = [(x[i], tree_of[int(i)]) for i in far]

    def match(self, matrix: Array, limit: float) -> tuple[int, ...] | None:
        """The permutation `matrix` causes if every image is within `limit` of a distinct like atom."""
        for point, tree in self.probes:
            if not math.isfinite(tree.query(matrix @ point, distance_upper_bound=limit)[0]):
                return None
        y = self.x @ matrix.T
        perm = np.empty(len(self.x), dtype=np.int64)
        for idx, tree in self.groups:
            dist, nearest = tree.query(y[idx], distance_upper_bound=limit)
            if not np.all(np.isfinite(dist)):
                return None
            perm[idx] = idx[nearest]
        if len(np.unique(perm)) != len(perm):
            return None
        return tuple(int(p) for p in perm)

    def misfit(self, matrix: Array, perm: tuple[int, ...]) -> float:
        """The furthest any atom's image is from its partner."""
        return float(np.max(np.linalg.norm(self.x @ matrix.T - self.x[list(perm)], axis=1)))

    def fit(self, perm: tuple[int, ...], det: int) -> float:
        """The misfit of the matrix that best performs a permutation."""
        return self.misfit(_kabsch(self.x, self.x[list(perm)], det), perm)


def _like_atom_classes(x: Array, symbols: list[str], tol: float) -> list[list[int]]:
    """Like atoms at the same distance from the centre (within the tolerance): those an operation
    can swap. Atoms at the centre are left out."""
    radius = np.linalg.norm(x, axis=1)
    by_element: dict[str, list[int]] = {}
    for i, s in enumerate(symbols):
        if radius[i] > tol:
            by_element.setdefault(s, []).append(i)
    classes: list[list[int]] = []
    for members in by_element.values():
        members = sorted(members, key=lambda i: radius[i])
        start = 0
        for k in range(1, len(members) + 1):
            if k == len(members) or radius[members[k]] - radius[members[k - 1]] > 2 * tol:
                if k - start >= 2:
                    classes.append(members[start:k])
                start = k
    classes.sort(key=len)
    return classes


def _candidate_axes(x: Array, symbols: list[str], principal: Array, tol: float) -> list[Array]:
    raw: list[Array] = [principal[:, k] for k in range(3)]
    radius = np.linalg.norm(x, axis=1)
    for i in np.argsort(-radius):
        if radius[i] > tol:
            raw.append(x[i])
            raw.extend(np.cross(principal[:, k], x[i]) for k in range(3))
    for cls in _like_atom_classes(x, symbols, tol)[:2]:
        # Pairs: the axes of C2 rotations and the normals of the planes that swap them.
        heads = cls[: min(len(cls), 12)]
        for a in heads:
            for b in cls:
                if b != a:
                    p, q = x[a], x[b]
                    raw.extend((p + q, p - q, np.cross(p, q)))
        # Triples with the first atom: the axes of the higher rotations through polygons of them.
        first = x[cls[0]]
        for j in range(1, len(cls)):
            for k in range(j + 1, len(cls)):
                p, q = x[cls[j]], x[cls[k]]
                raw.extend((np.cross(p - first, q - first), first + p + q))
                if len(raw) > 4 * _MAX_AXES:
                    break
    kept = np.zeros((_MAX_AXES, 3))
    count = 0
    for v in raw:
        u = _unit(np.asarray(v, dtype=np.float64))
        if not u.any() or (count and float(np.max(np.abs(kept[:count] @ u))) > 1 - 1e-5):
            continue
        kept[count] = u
        count += 1
        if count == _MAX_AXES:
            break
    return list(kept[:count])


Key = tuple[tuple[int, ...], int]


def _close(generators: list[Key], n: int) -> list[Key] | None:
    """The group the operations generate, each as (permutation, determinant), or None if it grows
    beyond any point group."""
    group: dict[Key, None] = {(tuple(range(n)), 1): None}
    for g in generators:
        group[g] = None
    frontier = list(group)
    while frontier:
        new = []
        for p, dp in frontier:
            for q, dq in generators:
                # Applying q, then p: atom i goes to q[i], then to p[q[i]].
                r = (tuple(p[i] for i in q), dp * dq)
                if r not in group:
                    group[r] = None
                    new.append(r)
                    if len(group) > MAX_GROUP_ORDER:
                        return None
        frontier = new
    return list(group)


def _find_group(x: Array, symbols: list[str], principal: Array, tol: float) -> list[Key] | None:
    mapper = _Mapper(x, symbols)
    found: dict[Key, None] = {}

    def consider(matrix: Array, det: int) -> None:
        perm = mapper.match(matrix, 4 * tol)
        if perm is None or (perm == mapper.identity and det > 0) or (perm, det) in found:
            return
        if mapper.misfit(matrix, perm) <= 2 * tol or mapper.fit(perm, det) <= 2 * tol:
            found[(perm, det)] = None

    consider(-np.eye(3), -1)
    for axis in _candidate_axes(x, symbols, principal, tol):
        mirror = _reflection(axis)
        consider(mirror, -1)
        for n in _ROTATION_ORDERS:
            consider(_rotation(axis, 2 * math.pi / n), 1)
        for n in _IMPROPER_ORDERS:
            consider(mirror @ _rotation(axis, 2 * math.pi / n), -1)
    return _close(list(found), len(x))


def _symmetrised(x: Array, group: list[Key]) -> tuple[Array, list[Operation]]:
    """Average the geometry over the group until it is exactly symmetric."""
    y = x.copy()
    ops: list[Operation] = []
    for _ in range(100):
        ops = [Operation(_kabsch(y, y[list(p)], d), p, d) for p, d in group]
        avg = np.zeros_like(y)
        for op in ops:
            avg += y[list(op.perm)] @ op.matrix  # R x_i ≈ x_perm[i], so x_i ≈ Rᵀ x_perm[i]
        avg /= len(ops)
        change = float(np.max(np.abs(avg - y)))
        y = avg
        if change < 1e-14:
            break
    ops = [Operation(_kabsch(y, y[list(p)], d), p, d) for p, d in group]
    return y, ops


# ---------------------------------------------------------------------------------------------
# naming


def _classify(op: Operation) -> tuple[str, int, Array | None]:
    """('E' | 'C' | 'i' | 's' | 'S', order, axis or mirror normal)."""
    r = op.matrix
    trace = float(np.trace(r))
    w, v = np.linalg.eig(r)
    if op.det > 0:
        angle = math.acos(max(-1.0, min(1.0, (trace - 1) / 2)))
        if angle < 1e-6:
            return ("E", 1, None)
        axis = _unit(np.real(v[:, int(np.argmin(np.abs(w - 1)))]))
        return ("C", max(2, round(2 * math.pi / angle)), axis)
    if trace < -3 + 1e-6:
        return ("i", 2, None)
    normal = _unit(np.real(v[:, int(np.argmin(np.abs(w + 1)))]))
    if trace > 1 - 1e-6:
        return ("s", 2, normal)
    # An improper rotation by φ has trace 2 cos φ − 1.
    angle = math.acos(max(-1.0, min(1.0, (trace + 1) / 2)))
    return ("S", max(3, round(2 * math.pi / angle)), normal)


def _parallel(a: Array, b: Array) -> bool:
    return abs(float(a @ b)) > 1 - 1e-6


def _perpendicular(a: Array, b: Array) -> bool:
    return abs(float(a @ b)) < 1e-6


def point_group_name(ops: list[Operation] | tuple[Operation, ...]) -> str:
    """The Schoenflies symbol of a finite group of exact operations."""
    kinds = [_classify(op) for op in ops]
    inversion = any(k == "i" for k, _, _ in kinds)
    mirrors = [v for k, _, v in kinds if k == "s" and v is not None]
    improper = [(v, n) for k, n, v in kinds if k == "S" and v is not None]
    axes: list[tuple[Array, int]] = []  # each proper axis with its highest order
    for k, n, v in kinds:
        if k != "C" or v is None:
            continue
        for j, (a, m) in enumerate(axes):
            if _parallel(a, v):
                axes[j] = (a, max(m, n))
                break
        else:
            axes.append((v, n))
    if sum(1 for _, n in axes if n >= 3) >= 2:  # several high-order axes: the cubic groups
        orders = {n for _, n in axes}
        if 5 in orders:
            return "Ih" if inversion else "I"
        if 4 in orders:
            return "Oh" if inversion else "O"
        if inversion:
            return "Th"
        return "Td" if mirrors else "T"
    if not axes:
        if mirrors:
            return "Cs"
        return "Ci" if inversion else "C1"
    n = max(m for _, m in axes)

    def rank(a: Array) -> tuple[int, int, int]:
        # The principal axis: of the highest order; among several (D2, D2h, D2d), the one an S2n lies
        # along, then the one with the most C2 axes and mirror planes perpendicular to and along it.
        s2n = any(_parallel(a, v) and m == 2 * n for v, m in improper)
        across = sum(1 for b, m in axes if _perpendicular(a, b))
        along = sum(1 for v in mirrors if _perpendicular(v, a))
        return (int(s2n), across, along)

    p = max((a for a, m in axes if m == n), key=rank)
    perpendicular_c2 = sum(1 for a, _ in axes if _perpendicular(a, p))
    horizontal = any(_parallel(v, p) for v in mirrors)
    vertical = sum(1 for v in mirrors if _perpendicular(v, p))
    if perpendicular_c2 >= n:
        if horizontal:
            return f"D{n}h"
        return f"D{n}d" if vertical >= n else f"D{n}"
    if horizontal:
        return f"C{n}h"
    if vertical >= n:
        return f"C{n}v"
    if any(_parallel(v, p) and m == 2 * n for v, m in improper):
        return f"S{2 * n}"
    return f"C{n}"


# ---------------------------------------------------------------------------------------------
# public API


def _orbits(perms: list[tuple[int, ...]], n: int) -> tuple[tuple[int, ...], ...]:
    seen: set[int] = set()
    sets = []
    for i in range(n):
        if i not in seen:
            orbit = tuple(sorted({p[i] for p in perms} | {i}))
            seen.update(orbit)
            sets.append(orbit)
    return tuple(sets)


def _linear(x: Array, symbols: list[str], principal: Array, tol: float) -> SymmetryResult | None:
    """C∞v or D∞h, with the atoms put on the axis, if the molecule is linear within `tol`."""
    axis = principal[:, 0]  # the smallest moment of inertia: along the molecule
    along = x @ axis
    on_axis = np.outer(along, axis)
    if float(np.max(np.linalg.norm(x - on_axis, axis=1))) > tol:
        return None
    n = len(x)
    perm = _Mapper(on_axis, symbols).match(-np.eye(3), 2 * tol)
    if perm is not None:
        centred = 0.5 * (along - along[list(perm)])
        y = np.outer(centred, axis)
        shift = float(np.max(np.linalg.norm(y - x, axis=1)))
        if shift <= tol:
            return SymmetryResult("Dooh", 0, (), y, shift, _orbits([perm], n))
    shift = float(np.max(np.linalg.norm(on_axis - x, axis=1)))
    return SymmetryResult("Coov", 0, (), on_axis, shift, tuple((i,) for i in range(n)))


def symmetrize(symbols: list[str], coords: Array, tolerance: float = DEFAULT_TOLERANCE) -> SymmetryResult:
    """Find the point group of a geometry (Å) within `tolerance` and make that symmetry exact.

    No atom moves further than `tolerance`; the centre of mass and the orientation are kept."""
    if not tolerance > 0:
        raise ValueError("The tolerance must be positive")
    x0 = np.asarray(coords, dtype=np.float64).reshape(-1, 3)
    n = len(x0)
    if len(symbols) != n:
        raise ValueError("One element symbol is needed for each atom")
    if n == 0:
        return SymmetryResult("C1", 1, (), x0.copy(), 0.0, ())
    if n == 1:
        return SymmetryResult("Kh", 0, (), x0.copy(), 0.0, ((0,),))
    masses = _masses(symbols)
    centre = (masses[:, None] * x0).sum(0) / masses.sum()
    x = x0 - centre
    inertia = np.eye(3) * float((masses * (x**2).sum(1)).sum()) - (masses[:, None] * x).T @ x
    _, principal = np.linalg.eigh(inertia)

    linear = _linear(x, symbols, principal, tolerance)
    if linear is not None:
        return SymmetryResult(
            linear.point_group, 0, (), linear.coords + centre, linear.max_shift, linear.equivalent
        )

    best: tuple[Array, list[Operation]] | None = None
    for factor in (1.0, 0.6, 0.35, 0.2, 0.1, 0.05):
        group = _find_group(x, symbols, principal, tolerance * factor)
        if group is None:
            continue
        y, ops = _symmetrised(x, group)
        y -= (masses[:, None] * y).sum(0) / masses.sum()  # exactly where it was, despite rounding
        if float(np.max(np.linalg.norm(y - x, axis=1))) <= tolerance:
            best = (y, ops)
            break
    if best is None:
        best = (x.copy(), [Operation(np.eye(3), tuple(range(n)), 1)])
    y, ops = best
    return SymmetryResult(
        point_group_name(ops),
        len(ops),
        tuple(ops),
        y + centre,
        float(np.max(np.linalg.norm(y - x, axis=1))),
        _orbits([op.perm for op in ops], n),
    )


def point_group(symbols: list[str], coords: Array, tolerance: float = DEFAULT_TOLERANCE) -> str:
    """The point group of a geometry (Å) within `tolerance`, without changing it."""
    return symmetrize(symbols, coords, tolerance).point_group
