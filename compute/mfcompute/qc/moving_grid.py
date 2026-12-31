"""First and second derivatives of the exchange-correlation energy on a grid that moves with the atoms.

The points of the integration grid sit on the atoms, and a point's weight says how much of the place is its atom's among all the atoms.
Both change as the atoms move, and the energy with them, so an exact derivative has terms for both (Johnson, Gill and Pople, J. Chem. Phys.
98, 5612 (1993); Johnson and Frisch, Chem. Phys. Lett. 216, 133 (1993)). PySCF leaves them out. That is of no account for B3LYP, but for
the M06 and ωB97 families it makes up to 1e-4 Eh/bohr in the forces and 20 cm⁻¹ in soft vibrations: the forces on CO with ωB97X-D did not
add up to zero, and an optimisation to very tight criteria went on for a hundred steps, because the forces did not belong to the energy.
PySCF's ``grid_response`` has the terms for gradients, not for second derivatives, takes the effective charge of an atom with a core
potential for its atomic number, and its memory grows with the square of the number of atoms (2 GB for fifty).

The points are taken one atom at a time, and seen from that atom: they stand still, and the other atoms move. What the move of the atom
itself does then follows, because moving the whole molecule changes nothing (``_with_own``). Turning it does change the energy a little,
as the grid keeps its axes: ``vib.invariant`` takes that out of the second derivatives."""

from __future__ import annotations

from collections.abc import Iterator
from concurrent.futures import Executor, ThreadPoolExecutor
from dataclasses import dataclass
from functools import cached_property
from itertools import groupby
from typing import Any

import numpy as np

Array = np.ndarray[Any, Any]

#: Points worked on at a time: at most this many, a multiple of PySCF's screening block (56).
BLOCK, UNIT = 4032, 56
#: Numbers in the largest arrays made for them.
ROOM = 2e7
#: An atom's cell does not count where its function is smaller than this, which its switches towards so many atoms nearest to the place show.
OUTSIDE, NEAREST = 1e-14, 6
#: Numbers in the arrays for the weights' derivatives (atom, atom, point), of which there are dozens: they have to fit in a processor's cache.
CACHE = 2e5
#: PySCF's order of a basis function's second and third derivatives.
SECOND = ((4, 5, 6), (5, 7, 8), (6, 8, 9))
THIRD = (((10, 11, 12), (11, 13, 14), (12, 14, 15)), ((11, 13, 14), (13, 16, 17), (14, 17, 18)), ((12, 14, 15), (14, 17, 18), (15, 18, 19)))


class Cells:
    """Becke's cells around the atoms (J. Chem. Phys. 88, 2547 (1988)) at some points of one atom: the logarithm of the points' weights,
    differentiated by the places of the other atoms. The weight of a point of atom G is its cell function P(G) over the sum of all atoms',
    and P(i) is the product over the other atoms j of s(μ), a switch from 1 to 0 in μ = (r(i) - r(j)) / R(ij).

    Arrays have the atoms i first, but only those with a share of any of the points (``cells``), then all atoms j."""

    def __init__(self, frame: Frame, atom: int, points: Array) -> None:
        self.atom, self.frame = atom, frame
        away = frame.places[:, :, None] - points.T[None]  # atom, xyz, point
        self.distance = np.maximum(np.sqrt((away**2).sum(1)), 1e-30)
        self.toward = away / self.distance[:, None]  # derivative of the distance by the atom's place
        # No atom has more of a place than its switches towards the atoms next to it let it have.
        nearest = np.argsort(self.distance.min(1))[:NEAREST]
        most = self._switch(np.arange(frame.n), nearest)[2]
        most[nearest, np.arange(len(nearest))] = 1.0
        counts = most.prod(1).max(1) > OUTSIDE
        counts[atom] = True
        self.cells = np.nonzero(counts)[0]
        self.own = int(np.searchsorted(self.cells, atom))
        self.mu, self._q, inside, self._slope = self._switch(self.cells, slice(None))
        self._itself = np.arange(len(self.cells)), self.cells
        inside[self._itself] = 1.0
        cell = inside.prod(1)
        self.share = cell / cell.sum(0)
        self._by_nu = -27 / self._q[0]  # d ln s / dν
        for x in self._q:
            g = 2 - x
            g /= 3 - x
            self._by_nu *= g
        self.first = self._by_nu * self._slope  # d ln s / dμ
        self.first[self._itself] = 0.0

    def _switch(self, i: Any, j: Any) -> tuple[Array, list[Array], Array, Array]:
        """μ, the steps on the way to s, s itself and dν/dμ, for some pairs of atoms."""
        # In place wherever it can be: a new array takes four times as long as what is done with it.
        shift = self.frame.shift[i][:, j, None]
        mu = self.distance[i][:, None] - self.distance[None, j]
        mu /= self.frame.apart[i][:, j, None]
        # s = q₃/2 with q₀ = 1 - ν, q → q²(3 - q)/2, which has no cancellation where s vanishes.
        slope = mu * -shift
        q = [1 - mu]
        q[0] *= slope + (1 - shift)
        np.maximum(q[0], 1e-30, out=q[0])
        for _ in range(3):
            q.append(q[-1] * -0.5)
            q[-1] += 1.5
            q[-1] *= q[-2]
            q[-1] *= q[-2]
        slope *= 2
        slope += 1
        q[3] *= 0.5
        return mu, q[:3], q[3], slope

    @cached_property
    def second(self) -> Array:
        """d² ln s / dμ²."""
        q0, q1, q2 = self._q
        g0, g1, g2 = ((2 - x) / (3 - x) for x in self._q)
        dq1 = 1.5 * q0 * (2 - q0)
        dq2 = 1.5 * q1 * (2 - q1) * dq1
        dg = -(g1 * g2 / (3 - q0)**2 + g0 * g2 * dq1 / (3 - q1)**2 + g0 * g1 * dq2 / (3 - q2)**2)
        shift = self.frame.shift[self.cells][:, :, None]
        out: Array = 27 * (dg / q0 - g0 * g1 * g2 / q0**2) * self._slope**2 - 2 * shift * self._by_nu
        out[self._itself] = 0.0
        return out

    @cached_property
    def log(self) -> Array:
        """The derivatives of ln w by the atoms' places (atom, xyz, point)."""
        apart, axis = self.frame.apart[self.cells], self.frame.axis[self.cells]
        y = self.first * -self.share[:, None]
        y[self.own] += self.first[self.own]
        y /= apart[:, :, None]
        out: Array = -self.toward * y.sum(0)[:, None]
        out[self.cells] += self.toward[self.cells] * y.sum(1)[:, None]
        y *= self.mu
        out += np.matmul(axis.transpose(1, 2, 0), y.transpose(1, 0, 2))
        out[self.cells] -= np.matmul(axis.transpose(0, 2, 1), y)
        return _with_own(out, self.atom)

    def curvature(self, c: Array) -> Array:
        """Σ c (∂²w/∂A∂B) / w over the points (atom A, atom B, xyz, xyz)."""
        cells, n, mu, share = self.cells, self.frame.n, self.mu, self.share
        r, axis = self.frame.apart[cells], self.frame.axis[cells]
        u, ui = self.toward, self.toward[cells]
        # The logarithms' own second derivatives, Σ k(i) ∂² ln P(i): over the cells i and in each over the pairs (i, j), those of
        # μ = (r(i) - r(j)) / R times one, and the products of its first, (u(i) - μ axis) / R and (μ axis - u(j)) / R, times two.
        k = -c * share
        k[self.own] += c
        one, two = k[:, None] * self.first, k[:, None] * self.second
        one /= r[:, :, None]
        two /= r[:, :, None]**2
        by_i, by_j = one.sum(1) / self.distance[cells], one.sum(0) / self.distance
        square = np.einsum("ijx,ijy->ijxy", axis, axis)
        both = two * mu
        along = (np.einsum("ijg,ijg->ij", one, mu) / r)[:, :, None, None] * (3 * square - np.eye(3))
        along += np.einsum("ijg,ijg->ij", both, mu)[:, :, None, None] * square
        both += one / r[:, :, None]
        left = np.matmul(both, ui.transpose(0, 2, 1))  # i, j, x
        right = np.matmul(both.transpose(1, 0, 2), u.transpose(0, 2, 1)).transpose(1, 0, 2)
        left, right = np.einsum("ijx,ijy->ijxy", left, axis), np.einsum("ijx,ijy->ijxy", axis, right)
        out = np.zeros((n, n, 3, 3))
        cross, uu = left + right - along, np.empty_like(u)
        for i in range(len(cells)):
            cross[i] -= np.matmul(np.multiply(ui[i][None], two[i][:, None], out=uu), u.transpose(0, 2, 1))
        out[cells] += cross
        out[:, cells] += cross.transpose(1, 0, 3, 2)
        ii = np.matmul(ui * (two.sum(1) - by_i)[:, None], ui.transpose(0, 2, 1)) + by_i.sum(1)[:, None, None] * np.eye(3)
        jj = np.matmul(u * (two.sum(0) + by_j)[:, None], u.transpose(0, 2, 1)) - by_j.sum(1)[:, None, None] * np.eye(3)
        out[cells, cells] += ii + (along - left - left.transpose(0, 1, 3, 2)).sum(1)
        out[np.arange(n), np.arange(n)] += jj + (along - right - right.transpose(0, 1, 3, 2)).sum(0)
        # The products of first derivatives: that of ln w, less the spread of the cells' around their mean.
        by = self.first / r[:, :, None]
        log = axis[..., None] * mu[:, :, None]  # cell, atom, xyz, point
        log -= u
        log *= by[:, :, None]
        log[self._itself] = ui * by.sum(1)[:, None] - np.matmul(axis.transpose(0, 2, 1), by * mu)
        log -= np.einsum("ig,ijxg->jxg", share, log)
        weights = -c * share
        weights[self.own] += c
        ends = (log * weights[:, None, None]).transpose(1, 2, 0, 3).reshape(3 * n, -1)
        out += (ends @ log.transpose(1, 2, 0, 3).reshape(3 * n, -1).T).reshape(n, 3, n, 3).transpose(0, 2, 1, 3)
        return _with_own(_with_own(out, self.atom).transpose(1, 0, 2, 3), self.atom).transpose(1, 0, 2, 3)


class Weights:
    """``Cells`` for any number of an atom's points, a few at a time and on several threads (NumPy lets the others work meanwhile)."""

    def __init__(self, frame: Frame, atom: int, points: Array, pool: Executor) -> None:
        size = max(UNIT, int(CACHE / (frame.n * min(frame.n, 15))) // UNIT * UNIT)
        self.pool, self.splits = pool, list(range(size, len(points), size))
        self.cells = list(pool.map(lambda some: Cells(frame, atom, some), np.split(points, self.splits)))

    @property
    def share(self) -> Array:
        """How much of each point's place is its atom's: what PySCF multiplies the point's volume by. PySCF's own number has rounding
        noise where it should vanish, which the derivatives of its logarithm, without bounds there, would bring to light."""
        return np.concatenate([cells.share[cells.own] for cells in self.cells])

    @cached_property
    def log(self) -> Array:
        return np.concatenate(list(self.pool.map(lambda cells: cells.log, self.cells)), axis=2)

    def curvature(self, c: Array) -> Array:
        out: Array = sum(self.pool.map(lambda cells, some: cells.curvature(some), self.cells, np.split(c, self.splits)))
        return out


class Frame:
    """The atoms' places and Becke's shifts of the borders between their cells by their radii."""

    def __init__(self, grids: Any) -> None:
        from pyscf.dft import gen_grid

        if grids.becke_scheme is not gen_grid.original_becke:
            raise NotImplementedError("the derivatives of the weights are Becke's")
        mol = grids.mol
        self.n = n = int(mol.natm)
        self.places = np.asarray(mol.atom_coords())
        adjust = grids.radii_adjust(mol, grids.atomic_radii)
        self.shift = np.array([[adjust(i, j, 0.0) if i != j else 0.0 for j in range(n)] for i in range(n)])
        between = self.places[:, None] - self.places[None]
        self.apart = np.sqrt((between**2).sum(2)) + np.eye(n)
        self.axis = between / self.apart[:, :, None]


def _with_own(derivative: Array, atom: int) -> Array:
    """The derivatives by all atoms' places (first axis) from those of the atoms other than ``atom``, seen from which they were made."""
    derivative[atom] = 0
    derivative[atom] = -derivative.sum(0)
    return derivative


@dataclass
class Points:
    """Some of an atom's points, with the functional there and what the density is made of. Axes: spin ``s``, atom ``A``, ``x``, part of the
    density ``k`` (ρ, ∇ρ, τ), basis function ``m``, point ``g``. Functions that vanish on all of the points are left out."""

    atom: int
    weight: Array  # g
    energy: Array  # g, the functional's energy per volume
    potential: Array  # s k g
    kernel: Array | None  # s k s' k' g
    moved: Array  # s A x k g, the density's derivative by the atoms' places, the points going with their atom
    cells: Weights
    seen: Array  # the functions
    owned: list[tuple[int, slice]]  # which of them are an atom's
    basis: Array  # derivative, m, g
    with_density: Array  # s, derivative, m, g


def _walk(mf: Any, dms: Array, *, second: bool) -> Iterator[Points]:
    """The grid of a converged calculation, some of an atom's points at a time."""
    from pyscf import lib
    from pyscf.dft import gen_grid

    mol, ni, grids = mf.mol, mf._numint, mf.grids
    kind = ni._xc_type(mf.xc)
    parts, near = {"LDA": (1, 1), "GGA": (4, 4), "MGGA": (5, 4)}[kind]
    order = (0 if kind == "LDA" else 1) + (2 if second else 1)
    frame, n, nao, spins = Frame(grids), int(mol.natm), int(mol.nao), len(dms)
    slices, width = mol.aoslice_by_atom()[:, 2:], np.diff(mol.ao_loc_nr())
    functions = (order + 1) * (order + 2) * (order + 3) // 6
    size = int(ROOM / max(functions * nao, n * n * 4, 3 * n * parts * spins))
    size = min(BLOCK, max(1, size // UNIT) * UNIT)
    with ThreadPoolExecutor(lib.num_threads()) as pool:
        for atom in range(n):
            mine = np.nonzero(grids.atm_idx == atom)[0]
            for start in range(0, len(mine), size):
                chosen = mine[start:start + size]
                places = np.asarray(grids.coords[chosen], order="C")
                cells = Weights(frame, atom, places, pool)
                mask = gen_grid.make_mask(mol, places)
                seen = np.nonzero(np.repeat(mask.any(0), width))[0]
                basis = ni.eval_ao(mol, places, deriv=order, non0tab=mask, cutoff=grids.cutoff).transpose(0, 2, 1)
                if len(seen) < nao:
                    basis = basis.take(seen, axis=1)  # in one piece, unlike basis[:, seen]
                owned = [(a, slice(*np.searchsorted(seen, slices[a]))) for a in range(n)]
                owned = [(a, m) for a, m in owned if m.stop > m.start]
                with_density = np.array([[lib.dot(dm[np.ix_(seen, seen)], basis[c]) for c in range(near)] for dm in dms])
                density, moved = np.empty((spins, parts, len(chosen))), np.zeros((spins, n, 3, parts, len(chosen)))
                for s, by in enumerate(with_density):
                    density[s, 0] = np.einsum("mg,mg->g", basis[0], by[0])
                    for c in range(1, near):
                        density[s, c] = 2 * np.einsum("mg,mg->g", basis[c], by[0])
                    if kind == "MGGA":
                        density[s, 4] = 0.5 * np.einsum("cmg,cmg->g", basis[1:4], by[1:4])
                    for a, m in owned:
                        for x in range(3):
                            moved[s, a, x, 0] = -2 * np.einsum("mg,mg->g", basis[1 + x, m], by[0, m])
                            for c in range(1, near):
                                twice = basis[SECOND[x][c - 1], m]
                                moved[s, a, x, c] = -2 * (np.einsum("mg,mg->g", twice, by[0, m]) + np.einsum("mg,mg->g", basis[1 + x, m], by[c, m]))
                                if kind == "MGGA":
                                    moved[s, a, x, 4] -= np.einsum("mg,mg->g", twice, by[c, m])
                    _with_own(moved[s], atom)
                rho = density if spins == 2 else density[0]
                if kind == "LDA":
                    rho = rho[..., 0, :]
                exc, vxc, fxc = ni.eval_xc_eff(mf.xc, rho, deriv=2 if second else 1, xctype=kind, spin=spins - 1)[:3]
                yield Points(atom, grids.quadrature_weights[chosen] * cells.share, exc * density[:, 0].sum(0),
                             np.reshape(vxc, (spins, parts, -1)), np.reshape(fxc, (spins, parts, spins, parts, -1)) if second else None,
                             moved, cells, seen, owned, basis, with_density)


def _densities(mf: Any) -> Array:
    """The density matrices (one of all electrons if every orbital is doubly occupied, else one for each spin)."""
    dm = np.asarray(mf.make_rdm1())
    return dm.reshape(-1, *dm.shape[-2:])


def exchange_correlation_gradient(mf: Any) -> Array:
    """The derivative of the exchange-correlation energy by the atoms' places with the orbitals held (atom, xyz), in Eh/bohr."""
    out = np.zeros((mf.mol.natm, 3))
    for p in _walk(mf, _densities(mf), second=False):
        out += np.einsum("g,axg->ax", p.weight * p.energy, p.cells.log)
        out += np.einsum("skg,saxkg->ax", p.weight * p.potential, p.moved)
    return out


def _empty_grid(mol: Any) -> Any:
    """A grid without points, on which PySCF's own routines leave the exchange-correlation part out."""
    from pyscf.dft import gen_grid

    grids = gen_grid.Grids(mol)
    grids.coords, grids.weights = np.zeros((0, 3)), np.zeros(0)
    grids.non0tab = grids.screen_index = np.zeros((0, mol.nbas), dtype=np.uint8)
    return grids


def gradient(mf: Any) -> Array:
    """The analytic gradient of a converged HF or Kohn-Sham energy (Eh/bohr), exact for the grid it was made on."""
    method = mf.nuc_grad_method()
    if not hasattr(mf, "xc"):
        return np.asarray(method.kernel(), dtype=float)
    method.grids = _empty_grid(mf.mol)
    out: Array = np.asarray(method.kernel(), dtype=float) + exchange_correlation_gradient(mf)
    return out


def second_derivatives(mf: Any) -> tuple[Array, list[Array]]:
    """The second derivatives of the exchange-correlation energy by the atoms' places with the orbitals held (atom A, atom B, xyz, xyz),
    and for each density of ``_densities`` the first derivatives of its potential's matrix (atom, xyz, function, function). These are
    right where the occupied orbitals are on one side, which is all that is ever asked of them."""
    from pyscf import lib

    mol, dms = mf.mol, _densities(mf)
    n, nao, spins = int(mol.natm), int(mol.nao), len(dms)
    occupied = [c[:, o > 0] for c, o in zip(np.reshape(mf.mo_coeff, (spins, nao, -1)), np.reshape(mf.mo_occ, (spins, -1)), strict=True)]
    energy = np.zeros((n, n, 3, 3))
    half = np.zeros((spins, n, 3, nao, nao))  # what the functions' moves do to the potential's matrix: this and its transpose
    onto = [np.zeros((n, 3, nao, c.shape[1])) for c in occupied]  # what the changes at the points do to it, times the occupied orbitals
    for atom, points in groupby(_walk(mf, dms, second=True), key=lambda p: p.atom):
        still = np.zeros((n, n, 3, 3))
        pairs, ket = np.zeros((spins, 3, 3, nao, nao)), np.zeros((spins, 3, nao, nao))
        for p in points:
            assert p.kernel is not None
            parts, size = p.moved.shape[3:]
            basis, among, near = p.basis, np.ix_(p.seen, p.seen), min(parts, 4)
            moved = p.moved.transpose(1, 2, 0, 3, 4).reshape(3 * n, spins * parts, size)
            potential, log = p.weight * p.potential, p.cells.log.reshape(3 * n, size)
            change = np.einsum("klg,alg->akg", p.weight * p.kernel.reshape(spins * parts, spins * parts, size), moved)
            density = lib.dot(change.reshape(3 * n, -1), moved.reshape(3 * n, -1).T)
            weights = lib.dot(log, np.einsum("kg,akg->ag", potential.reshape(-1, size), moved).T)
            energy += (density + weights + weights.T).reshape(n, 3, n, 3).transpose(0, 2, 1, 3) + p.cells.curvature(p.weight * p.energy)
            change = (change + potential.reshape(-1, size) * log[:, None]).reshape(n, 3, spins, parts, size)
            for s in range(spins):
                by, v = p.with_density[s], potential[s]
                tau = 0.5 * v[4] if parts == 5 else None
                # A function's own second derivatives, by the rest of the density
                rest = [np.einsum("cmg,cg->mg", by[:near], v[:near])]
                rest += [by[0] * v[c] + (0 if tau is None else by[c] * tau) for c in range(1, near)]
                for x in range(3):
                    for y in range(x, 3):
                        twice = np.einsum("mg,mg->m", basis[SECOND[x][y]], rest[0])
                        for c in range(1, near):
                            twice += np.einsum("mg,mg->m", basis[THIRD[x][y][c - 1]], rest[c])
                        for a, m in p.owned:
                            still[a, a, x, y] += 2 * twice[m].sum()
                            still[a, a, y, x] = still[a, a, x, y]
                # Two functions' first derivatives, and one function's: these too are half of what they stand for, or for x < y all of it.
                ends = np.einsum("cmg,cg->mg", basis[:near], np.array([0.5 * v[0], *v[1:near]]))
                for x in range(3):
                    slope = 0.5 * v[0] * basis[1 + x]
                    for c in range(1, near):
                        slope += v[c] * basis[SECOND[x][c - 1]]
                    ket[s, x][among] += lib.dot(basis[1 + x], ends.T) + lib.dot(slope, basis[0].T)
                    for y in range(3):
                        pairs[s, x, y][among] += lib.dot(slope, basis[1 + y].T)
                    if tau is not None:
                        for c in range(3):
                            bent = tau * basis[SECOND[c][x]]
                            ket[s, x][among] += lib.dot(bent, basis[1 + c].T)
                            for y in range(x, 3):
                                pairs[s, x, y][among] += (0.5 if x == y else 1) * lib.dot(bent, basis[SECOND[c][y]].T)
                orbitals = [lib.dot(occupied[s][p.seen].T, basis[c]) for c in range(near)]
                for a in range(n):
                    w = change[a, :, s]
                    for c in range(near):
                        if c == 0:
                            by_orbitals = np.einsum("xkg,kig->xig", w[:, :near], np.array(orbitals))
                        else:
                            by_orbitals = w[:, c, None] * orbitals[0] + (0 if tau is None else 0.5 * w[:, 4, None] * orbitals[c])
                        onto[s][a][:, p.seen] += lib.dot(basis[c], by_orbitals.reshape(-1, size).T).reshape(len(p.seen), 3, -1).transpose(1, 0, 2)
        slices = mol.aoslice_by_atom()[:, 2:]
        for s, dm in enumerate(dms):
            for a, (p0, p1) in enumerate(slices):
                for b, (q0, q1) in enumerate(slices):
                    block = 2 * np.einsum("xymn,mn->xy", pairs[s][:, :, p0:p1, q0:q1], dm[p0:p1, q0:q1])
                    still[a, b] += block
                    still[b, a] += block.T
                half[s, a, :, p0:p1] -= ket[s][:, p0:p1]
            half[s, atom] += ket[s]
        energy += _with_own(_with_own(still, atom).transpose(1, 0, 2, 3), atom).transpose(1, 0, 2, 3)
    overlap, matrices = mol.intor_symmetric("int1e_ovlp"), []
    for own, product, orbital in zip(half, onto, occupied, strict=True):
        dual = overlap @ orbital
        for a in range(n):
            for x in range(3):
                y = product[a, x]
                own[a, x] += own[a, x].T.copy()
                own[a, x] += y @ dual.T + dual @ y.T - dual @ (orbital.T @ y) @ dual.T
        matrices.append(own)
    return energy, matrices


class _Moving:
    """In front of a Hessian class of PySCF's (a solvent's too): that has the rest of the second derivatives on a grid without points."""

    _keys = frozenset({"potentials"})

    def partial_hess_elec(self, *args: Any, **kwargs: Any) -> Array:
        self.grids = _empty_grid(self.mol)  # type: ignore[attr-defined]
        rest = super().partial_hess_elec(*args, **kwargs)  # type: ignore[misc]
        energy, self.potentials = second_derivatives(self.base)  # type: ignore[attr-defined]
        out: Array = rest + energy
        return out

    def make_h1(self, *args: Any, **kwargs: Any) -> Any:
        rest = super().make_h1(*args, **kwargs)  # type: ignore[misc]
        for matrices, own in zip(rest if isinstance(rest, tuple) else (rest,), self.potentials, strict=True):
            matrices += own
        return rest


def hessian(mf: Any) -> Array:
    """The analytic second derivatives of a converged HF or Kohn-Sham energy (atom A, atom B, xyz, xyz) in Eh/bohr², exact for its grid."""
    from pyscf import lib

    method = mf.Hessian()
    if hasattr(mf, "xc"):
        method = lib.set_class(method, (_Moving, method.__class__))
    return np.asarray(method.kernel(), dtype=float)
