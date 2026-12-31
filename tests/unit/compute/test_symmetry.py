"""Point groups and symmetrisation (the builder's Symmetrize command): every point group, real
molecules, noise, the tolerance guarantee, and what is kept (frame, centre of mass)."""

from __future__ import annotations

import itertools
import math

import numpy as np
import pytest

from mfcompute.chem.symmetry import _reflection, _rotation, symmetrize

PHI = (1 + 5**0.5) / 2
X, Y, Z = np.eye(3)
INVERSION = -np.eye(3)


def _unit(v: object) -> np.ndarray:
    a = np.asarray(v, dtype=float)
    return a / np.linalg.norm(a)


def C(axis: object, n: int) -> np.ndarray:
    return _rotation(_unit(axis), 2 * math.pi / n)


def S(axis: object, n: int) -> np.ndarray:
    return _reflection(_unit(axis)) @ _rotation(_unit(axis), 2 * math.pi / n)


def mirror(normal: object) -> np.ndarray:
    return _reflection(_unit(normal))


# Generators of every finite point group a molecule can have (to order 8 for the axial groups),
# with the group's order.
GROUPS: dict[str, tuple[list[np.ndarray], int]] = {
    "C1": ([], 1), "Cs": ([mirror(Z)], 2), "Ci": ([INVERSION], 2),
    "C2": ([C(Z, 2)], 2), "C3": ([C(Z, 3)], 3), "C4": ([C(Z, 4)], 4), "C5": ([C(Z, 5)], 5), "C6": ([C(Z, 6)], 6),
    "C2v": ([C(Z, 2), mirror(Y)], 4), "C3v": ([C(Z, 3), mirror(Y)], 6), "C4v": ([C(Z, 4), mirror(Y)], 8),
    "C5v": ([C(Z, 5), mirror(Y)], 10), "C6v": ([C(Z, 6), mirror(Y)], 12),
    "C2h": ([C(Z, 2), mirror(Z)], 4), "C3h": ([C(Z, 3), mirror(Z)], 6), "C4h": ([C(Z, 4), mirror(Z)], 8),
    "C6h": ([C(Z, 6), mirror(Z)], 12),
    "D2": ([C(Z, 2), C(X, 2)], 4), "D3": ([C(Z, 3), C(X, 2)], 6), "D4": ([C(Z, 4), C(X, 2)], 8),
    "D5": ([C(Z, 5), C(X, 2)], 10), "D6": ([C(Z, 6), C(X, 2)], 12),
    "D2h": ([C(Z, 2), C(X, 2), mirror(Z)], 8), "D3h": ([C(Z, 3), C(X, 2), mirror(Z)], 12),
    "D4h": ([C(Z, 4), C(X, 2), mirror(Z)], 16), "D5h": ([C(Z, 5), C(X, 2), mirror(Z)], 20),
    "D6h": ([C(Z, 6), C(X, 2), mirror(Z)], 24), "D8h": ([C(Z, 8), C(X, 2), mirror(Z)], 32),
    "D2d": ([S(Z, 4), C(X, 2)], 8), "D3d": ([S(Z, 6), C(X, 2)], 12), "D4d": ([S(Z, 8), C(X, 2)], 16),
    "D5d": ([C(Z, 5), C(X, 2), INVERSION], 20),
    "S4": ([S(Z, 4)], 4), "S6": ([S(Z, 6)], 6), "S8": ([S(Z, 8)], 8),
    "T": ([C(Z, 2), C([1, 1, 1], 3)], 12), "Td": ([C(Z, 2), C([1, 1, 1], 3), mirror([1, -1, 0])], 24),
    "Th": ([C(Z, 2), C([1, 1, 1], 3), INVERSION], 24), "O": ([C(Z, 4), C([1, 1, 1], 3)], 24),
    "Oh": ([C(Z, 4), C([1, 1, 1], 3), INVERSION], 48),
    "I": ([C([0, 1, PHI], 5), C(Z, 2)], 60), "Ih": ([C([0, 1, PHI], 5), C(Z, 2), INVERSION], 120),
}


def _close(generators: list[np.ndarray]) -> list[np.ndarray]:
    group = [np.eye(3)]
    frontier = [np.eye(3)]
    while frontier:
        new = []
        for a in frontier:
            for g in generators:
                b = g @ a
                if not any(np.allclose(b, m, atol=1e-9) for m in group):
                    group.append(b)
                    new.append(b)
        frontier = new
    return group


def _orbit_structure(name: str) -> tuple[list[str], np.ndarray]:
    """Atoms in general positions under the group: a few seeds of different elements and their
    images, with no two atoms closer than 0.9 Å (as in a real molecule)."""
    generators, order = GROUPS[name]
    matrices = _close(generators)
    assert len(matrices) == order, name
    rng = np.random.default_rng(sum(map(ord, name)))
    elements = ["C", "N", "O", "H"]
    size = 2.2 * max(1.0, order / 2) ** (1 / 3)  # room for every image
    for _ in range(500):
        symbols: list[str] = []
        points: list[np.ndarray] = []
        for el in elements:
            seed = rng.uniform(-1, 1, 3) * size
            images: list[np.ndarray] = []
            for m in matrices:
                q = m @ seed
                if not any(np.linalg.norm(q - r) < 1e-6 for r in images):
                    images.append(q)
            symbols += [el] * len(images)
            points += images
        pts = np.array(points)
        gaps = np.linalg.norm(pts[:, None] - pts[None], axis=2) + np.eye(len(pts)) * 9
        if gaps.min() >= 0.9:
            return symbols, pts
    raise AssertionError(f"no well-separated seeds for {name}")


def _placed(points: np.ndarray, seed: int) -> np.ndarray:
    """The same structure turned to an arbitrary orientation and moved away from the origin."""
    rng = np.random.default_rng(seed)
    q, _ = np.linalg.qr(rng.normal(size=(3, 3)))
    return points @ q.T + rng.uniform(-5, 5, 3)


def _centre(symbols: list[str], x: np.ndarray) -> np.ndarray:
    from rdkit import Chem

    table = Chem.GetPeriodicTable()
    w = np.array([table.GetAtomicWeight(s) for s in symbols])
    return np.asarray((w[:, None] * x).sum(0) / w.sum())


@pytest.mark.parametrize("name", list(GROUPS))
def test_every_point_group_is_found_exactly_and_under_noise(name: str) -> None:
    symbols, points = _orbit_structure(name)
    order = GROUPS[name][1]
    x = _placed(points, 11)
    exact = symmetrize(symbols, x)
    assert (exact.point_group, exact.order) == (name, order)
    assert exact.max_shift < 1e-6

    noisy = x + np.random.default_rng(7).normal(scale=0.008, size=x.shape)
    result = symmetrize(symbols, noisy)
    assert (result.point_group, result.order) == (name, order)
    assert result.max_shift <= 0.05
    # The symmetry is now exact: it holds at a tolerance a million times tighter.
    again = symmetrize(symbols, result.coords, 1e-7)
    assert (again.point_group, again.order) == (name, order)
    # Nothing is turned or moved as a whole: the centre of mass stays put.
    assert np.allclose(_centre(symbols, result.coords), _centre(symbols, noisy), atol=1e-9)
    # Symmetry-equivalent atoms are those of one seed (each seed is in a general position).
    assert sorted(len(e) for e in result.equivalent) == sorted(symbols.count(el) for el in ("C", "N", "O", "H"))


def _embedded(smiles: str) -> tuple[list[str], np.ndarray]:
    from rdkit import Chem
    from rdkit.Chem import AllChem

    m = Chem.AddHs(Chem.MolFromSmiles(smiles))
    assert AllChem.EmbedMolecule(m, randomSeed=7) == 0
    assert AllChem.MMFFOptimizeMolecule(m, maxIters=5000) == 0
    return [a.GetSymbol() for a in m.GetAtoms()], m.GetConformer().GetPositions()


@pytest.mark.parametrize(
    ("smiles", "group"),
    [
        ("O", "C2v"), ("N", "C3v"), ("C", "Td"), ("C=C", "D2h"), ("c1ccccc1", "D6h"), ("CC", "D3d"),
        ("C1CC1", "D3h"), ("C1CCCCC1", "D3d"), ("C=C=C", "D2d"), ("OO", "C2"), ("CO", "Cs"),
        ("c1ccncc1", "C2v"), ("ClC(Cl)(Cl)Cl", "Td"), ("FC(Cl)(Br)I", "C1"), ("O=C=O", "Dooh"),
        ("C#N", "Coov"), ("C#C", "Dooh"), ("C12CC3CC(CC(C3)C1)C2", "Td"),
    ],
)
def test_molecules_relaxed_by_a_force_field(smiles: str, group: str) -> None:
    symbols, x = _embedded(smiles)
    assert symmetrize(symbols, x).point_group == group
    noisy = x + np.random.default_rng(3).normal(scale=0.01, size=x.shape)
    result = symmetrize(symbols, noisy)
    assert result.point_group == group
    assert result.max_shift <= 0.05


def _c60() -> tuple[list[str], np.ndarray]:
    """Buckminsterfullerene: the truncated icosahedron, cyclic permutations of (0, ±1, ±3φ),
    (±1, ±(2 + φ), ±2φ) and (±φ, ±2, ±φ³), with edges of 1.4 Å."""
    points: set[tuple[float, ...]] = set()
    for base in ((0, 1, 3 * PHI), (1, 2 + PHI, 2 * PHI), (PHI, 2, PHI**3)):
        for signs in itertools.product((1, -1), repeat=3):
            v = [s * c for s, c in zip(signs, base, strict=True)]
            for k in range(3):
                points.add(tuple(round(v[(i + k) % 3], 9) for i in range(3)))
    assert len(points) == 60
    return ["C"] * 60, np.array(sorted(points)) * 0.7


def _ferrocene(staggered: bool) -> tuple[list[str], np.ndarray]:
    symbols, points = ["Fe"], [[0.0, 0.0, 0.0]]
    for z in (1.66, -1.66):
        turn = math.pi / 5 if staggered and z < 0 else 0.0
        for k in range(5):
            a = 2 * math.pi * k / 5 + turn
            symbols += ["C", "H"]
            points += [[1.21 * math.cos(a), 1.21 * math.sin(a), z], [2.29 * math.cos(a), 2.29 * math.sin(a), z * 1.03]]
    return symbols, np.array(points)


@pytest.mark.parametrize(
    ("structure", "group", "order"),
    [
        (_c60(), "Ih", 120),
        ((["S"] + ["F"] * 6, np.vstack([np.zeros(3), np.eye(3) * 1.56, -np.eye(3) * 1.56])), "Oh", 48),
        ((["B", "F", "F", "F"], np.array([[0, 0, 0]] + [[1.31 * math.cos(a), 1.31 * math.sin(a), 0] for a in (0, 2.0943951, 4.1887902)])), "D3h", 12),
        (_ferrocene(staggered=False), "D5h", 20),
        (_ferrocene(staggered=True), "D5d", 20),
    ],
    ids=["C60", "SF6", "BF3", "ferrocene-eclipsed", "ferrocene-staggered"],
)
def test_built_structures(structure: tuple[list[str], np.ndarray], group: str, order: int) -> None:
    symbols, points = structure
    x = _placed(points, 5)
    noisy = x + np.random.default_rng(1).normal(scale=0.01, size=x.shape)
    for geometry in (x, noisy):
        result = symmetrize(symbols, geometry)
        assert (result.point_group, result.order) == (group, order)
        assert result.max_shift <= 0.05


def test_the_tolerance_decides_and_no_atom_moves_further() -> None:
    """Water with one O–H bond 0.08 Å longer: C2v within 0.1 Å; within 0.02 Å only its plane."""
    a = math.radians(104.5 / 2)
    x = np.array([[0, 0, 0], [0.96 * math.sin(a), 0.96 * math.cos(a), 0], [-1.04 * math.sin(a), 1.04 * math.cos(a), 0]])
    symbols = ["O", "H", "H"]
    assert symmetrize(symbols, x, 0.02).point_group == "Cs"
    loose = symmetrize(symbols, x, 0.1)
    assert loose.point_group == "C2v"
    assert 0.02 < loose.max_shift <= 0.1
    oh = [np.linalg.norm(loose.coords[i] - loose.coords[0]) for i in (1, 2)]
    assert oh[0] == pytest.approx(oh[1], abs=1e-12)
    assert oh[0] == pytest.approx(1.0, abs=0.01)  # the average of the two bonds


def test_linear_molecules_atoms_and_empty_input() -> None:
    bent = np.array([[0, 0, 0], [1.16, 0.02, 0], [-1.16, -0.01, 0.01]])
    result = symmetrize(["C", "O", "O"], bent)
    assert (result.point_group, result.order) == ("Dooh", 0)
    assert result.max_shift <= 0.05
    on_line = result.coords - result.coords[0]
    assert np.linalg.norm(np.cross(on_line[1], on_line[2])) < 1e-12  # exactly linear
    assert np.linalg.norm(on_line[1]) == pytest.approx(np.linalg.norm(on_line[2]), abs=1e-12)  # centrosymmetric
    assert symmetrize(["H", "Cl"], np.array([[0, 0, 0], [1.27, 0, 0]])).point_group == "Coov"
    assert symmetrize(["Ne"], np.array([[1.0, 2.0, 3.0]])).point_group == "Kh"
    assert symmetrize([], np.zeros((0, 3))).point_group == "C1"


def test_bad_input_is_refused() -> None:
    with pytest.raises(ValueError, match="tolerance"):
        symmetrize(["O"], np.zeros((1, 3)), 0.0)
    with pytest.raises(ValueError, match="symbol"):
        symmetrize(["O", "H"], np.zeros((3, 3)))


def test_rpc_method_returns_the_symmetrised_molecule() -> None:
    from mfcompute.handlers import chem_symmetrize
    from mfcompute.models import Molecule, SymmetrizeParams

    symbols, x = _embedded("C")
    x = x + np.random.default_rng(2).normal(scale=0.01, size=x.shape)
    molecule = Molecule.model_validate({
        "id": "methane", "name": "methane",
        "atoms": [{"i": i, "el": s, "x": p[0], "y": p[1], "z": p[2]} for i, (s, p) in enumerate(zip(symbols, x, strict=True))],
        "bonds": [{"a": 0, "b": i} for i in range(1, 5)],
    })
    result = chem_symmetrize(SymmetrizeParams(molecule=molecule), None)  # type: ignore[arg-type]
    assert (result["pointGroup"], result["order"]) == ("Td", 24)
    out = result["molecule"]
    assert [a.el for a in out.atoms] == symbols and out.bonds == molecule.bonds
    ch = [math.dist((out.atoms[0].x, out.atoms[0].y, out.atoms[0].z), (a.x, a.y, a.z)) for a in out.atoms[1:]]
    assert max(ch) - min(ch) < 1e-12
    assert sorted(map(len, result["equivalent"])) == [1, 4]
    with pytest.raises(ValueError):
        SymmetrizeParams(molecule=molecule, tolerance=0.5)
