"""Audit loop 57: which orbitals are occupied, whatever told the engine, and how much room a surface gets.

xtb spreads the electrons over near levels, and a level holding a thousandth of one was called the HOMO; a radical's singly
occupied orbitals read from another program's output held two electrons each; of a radical only the α orbitals were sent on;
and the surface of a diffuse orbital ended flat at the side of the grid.
"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest
from test_shapes import job, read

from mfcompute.chem import convert
from mfcompute.qc import analysis, gaussian_io
from mfcompute.qc.worker import _orbitals
from mfcompute.sim import dft, xtb

WATER_LOG = (Path(__file__).resolve().parents[2] / "fixtures" / "gaussian-water.log").read_text(encoding="utf-8")


def _levels(energies: Any, occupations: Any) -> dict[str, Any]:
    return _orbitals(SimpleNamespace(mo_energy=np.array(energies), mo_occ=np.array(occupations)))


def test_frontier_orbitals_of_one_set() -> None:
    water = _levels([-20.0, -1.3, -0.5, 0.2, 0.7], [2, 2, 2, 0, 0])
    assert (water["unrestricted"], water["homo"], water["lumo"]) == (False, 2, 3)
    assert water["gapEv"] == pytest.approx(0.7 * 27.211386, abs=1e-5)
    # A restricted open shell: the highest singly occupied orbital is the HOMO.
    nitrogen_dioxide = _levels([-1.0, -0.6, -0.4, 0.1], [2, 2, 1, 0])
    assert (nitrogen_dioxide["homo"], nitrogen_dioxide["lumo"], nitrogen_dioxide["occupations"]) == (2, 3, [2, 2, 1, 0])
    # Helium in a minimal basis has no empty orbital, a bare proton no filled one.
    helium, proton = _levels([-0.9], [2]), _levels([-0.5], [0])
    assert (helium["homo"], helium["lumo"], "gapEv" in helium) == (0, None, False)
    assert (proton["homo"], proton["lumo"], "gapEv" in proton) == (None, 0, False)


def test_a_radical_has_frontier_orbitals_for_each_spin() -> None:
    methyl = _levels([[-0.9, -0.36, 0.1], [-0.88, 0.02, 0.12]], [[1, 1, 0], [1, 0, 0]])
    assert methyl["unrestricted"] is True
    assert [(methyl[s]["homo"], methyl[s]["lumo"]) for s in ("alpha", "beta")] == [(1, 2), (0, 1)]
    hydrogen = _levels([[-0.5, 0.4], [0.05, 0.9]], [[1, 0], [0, 0]])
    assert (hydrogen["alpha"]["homo"], hydrogen["beta"]["homo"], hydrogen["beta"]["lumo"]) == (0, None, 0)


@pytest.mark.parametrize(("electrons", "unpaired", "occupations", "homo"), [
    (8, 0, [2, 2, 2, 2, 0, 0], 3),
    (8, 0, [2, 2, 2, 1.9985, 0.0015, 0], 3),   # a small gap: a trace of an electron in the LUMO
    (8, 0, [2, 2, 2, 1.31, 0.69, 0], 3),
    (7, 1, [2, 2, 2, 1, 0, 0], 3),
    (7, 1, [2, 2, 1.7, 1.2, 0.1, 0], 3),
    (8, 2, [2, 2, 2, 1, 1, 0], 4),             # O₂
])
def test_xtb_levels_are_filled_one_after_another(tmp_path: Path, electrons: int, unpaired: int, occupations: list[float], homo: int) -> None:
    assert sum(occupations) == pytest.approx(electrons)
    energies = [-20.0 + 3 * i for i in range(len(occupations))]
    (tmp_path / "xtbout.json").write_text(json.dumps(
        {"total energy": -5.0, "orbital energies / eV": energies, "fractional occupation": occupations}), encoding="utf-8")
    result = xtb._parse(tmp_path, "", "2", unpaired)
    assert (result.homo, result.homo_ev, result.lumo_ev) == (homo, energies[homo], energies[homo + 1])


def test_dft_levels_of_one_spin() -> None:
    assert dft._level_set([-0.5, 0.1], [1.0, 0.0]) == {
        "energiesEv": pytest.approx([-0.5 * dft.HARTREE_TO_EV, 0.1 * dft.HARTREE_TO_EV]), "occupations": [1.0, 0.0], "homo": 0}
    assert dft._level_set([0.1], [0.0])["homo"] is None


def test_the_lowest_empty_level_of_a_radical_is_the_other_spins() -> None:
    """In the methyl radical it is the place beside the unpaired electron, 5 eV below the first empty level of that one's spin."""
    pytest.importorskip("pyscf")
    found = dft.single_point(convert.to_rdkit(read("[CH3]")), job(), polarizability=False, threads=1, percent_from=0, percent_to=100)
    alpha, beta = found["orbitals"]
    assert (alpha["homo"], beta["homo"]) == (4, 3)
    empty = [s["energiesEv"][s["homo"] + 1] for s in (alpha, beta)]
    assert found["homo"] == alpha["energiesEv"][4] and found["lumo"] == empty[1] < empty[0] - 1


def test_an_imported_open_shell_has_its_unpaired_electrons_alone() -> None:
    """Water's cation by ROHF: one set of energies, the highest occupied level holding one electron."""
    pytest.importorskip("pyscf")
    cation = (WATER_LOG.replace("Charge =  0 Multiplicity = 1", "Charge =  1 Multiplicity = 2")
              .replace("5 beta electrons", "4 beta electrons").replace("E(RHF)", "E(ROHF)"))
    orbitals = gaussian_io.read_output(cation, "cation.log")["orbitals"]
    assert (orbitals["unrestricted"], orbitals["homo"], orbitals["lumo"]) == (False, 4, 5)
    assert orbitals["occupations"] == [2, 2, 2, 2, 1, 0, 0]
    # Unrestricted: a set for each spin, one electron to a level.
    beta = """  Beta  occ. eigenvalues --  -20.20000  -1.10000  -0.50000  -0.40000
  Beta virt. eigenvalues --    0.05000   0.60000   0.70000
"""
    lines = cation.replace("E(ROHF)", "E(UHF)").splitlines(keepends=True)
    after = max(i for i, line in enumerate(lines) if "Alpha virt. eigenvalues" in line)
    orbitals = gaussian_io.read_output("".join([*lines[:after + 1], beta, *lines[after + 1:]]), "cation.log")["orbitals"]
    assert orbitals["unrestricted"] is True
    assert (orbitals["alpha"]["homo"], orbitals["beta"]["homo"], orbitals["beta"]["lumo"]) == (4, 3, 4)
    assert (orbitals["alpha"]["occupations"], orbitals["beta"]["occupations"]) == ([1] * 5 + [0] * 2, [1] * 4 + [0] * 3)


WATER = "O 0 0 0.117; H 0 0.757 -0.469; H 0 -0.757 -0.469"


@pytest.mark.parametrize(("name", "atom", "basis", "charge", "spin", "wide"), [
    ("water", WATER, "sto-3g", 0, 0, False),
    ("hydride", "H 0 0 0", "aug-cc-pvdz", -1, 0, True),
    ("sodium", "Na 0 0 0", "6-31g*", 0, 1, True),
], ids=["water", "hydride", "sodium"])
def test_a_surface_never_meets_the_side_of_its_grid(name: str, atom: str, basis: str, charge: int, spin: int, wide: bool) -> None:
    """The lowest isovalue on offer: a surface that reaches the side of the grid is cut off flat there."""
    gto, scf = pytest.importorskip("pyscf.gto"), pytest.importorskip("pyscf.scf")
    mol = gto.M(atom=atom, basis=basis, charge=charge, spin=spin, verbose=0)
    mf = (scf.UHF if spin else scf.RHF)(mol).run()
    homo = mol.nelec[0] - 1
    boxes = {}
    for kind, index in (("orbital", homo), ("density", None), ("potential", None)):
        grid = analysis.volume(mol, mf.mo_coeff, mf.mo_occ, kind, index, spacing=0.4)
        counts, step = grid["counts"], grid["spacing"]
        assert max(counts) <= 80 and len(grid["values"]) == np.prod(counts)
        origin = np.array(grid["origin"])
        places = mol.atom_coords(unit="Angstrom")
        boxes[kind] = min((places.min(0) - origin).min(), (origin + step * (np.array(counts) - 1) - places.max(0)).min())
        if kind == "potential":
            continue
        values = np.abs(grid["values"].reshape(counts))
        side = max(float(values.take(end, axis=k).max()) for k in range(3) for end in (0, -1))
        assert side < analysis.LOWEST_ISO[kind], (name, kind)
        assert values.max() > 10 * analysis.LOWEST_ISO[kind]
    assert bool(boxes["orbital"] > 4.5) is wide
    # The potential is mapped on the density's surface: it needs the same room.
    assert boxes["potential"] == pytest.approx(boxes["density"], abs=0.4)


def test_the_grid_stays_within_its_number_of_points() -> None:
    mol = SimpleNamespace(atom_coords=lambda: np.array([[0.0, 0.0, 0.0], [60.0, 0.0, 4.0]]))
    lo, counts, step = analysis.grid_box(mol, spacing=0.2, margin=4.0, max_points=80)
    assert counts[0] == 80 and counts[1] < counts[2] < 80
    assert step * analysis.BOHR > 0.2
    for k, far in enumerate((60.0, 0.0, 4.0)):
        assert lo[k] == pytest.approx(-4.0 / analysis.BOHR)
        assert lo[k] + step * (counts[k] - 1) >= far + 4.0 / analysis.BOHR - 1e-9
