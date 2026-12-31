"""Isotope labels reach every mass-dependent result (audit loop 52).

Before, an atom labelled with an isotope (``[2H]`` in SMILES, an isotope line in a MOL file) was weighted as the
common isotope: heavy water had exactly water's frequencies and zero-point energy, in the Quantum workspace and in
Simulate alike. These tests check the physics rather than the code: the Teller–Redlich product rule, which an
isotopic pair's harmonic frequencies obey exactly for any force field, the Sackur–Tetrode and rigid-rotor
entropies, and the point group a label breaks (HDO is Cs, with rotational symmetry number 1).
"""

from __future__ import annotations

import math
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest

from mfcompute.chem import isotopes
from mfcompute.models import Molecule
from mfcompute.qc import vib
from mfcompute.rpc import CHEMISTRY_ERROR, RpcError

SYMBOLS = ["O", "H", "H"]
WATER_ANGSTROM = [[0.0, 0.0, 0.1173], [0.0, 0.7572, -0.4692], [0.0, -0.7572, -0.4692]]
WATER_BOHR = np.array(WATER_ANGSTROM) / 0.52917721092
D2O = [None, 2, 2]
HDO = [None, 2, None]
WATER_LOG = (Path(__file__).resolve().parents[2] / "fixtures" / "gaussian-water.log").read_text(encoding="utf-8")


def _valence_hessian(coords_bohr: np.ndarray) -> np.ndarray:
    """A harmonic valence force field for water (two O–H stretches, their coupling and the bend) as a Cartesian
    Hessian (Eh/bohr², natm × natm × 3 × 3): H = Bᵀ F B with Wilson's B matrix, so it has no component along a
    translation or a rotation, as a Hessian at a stationary point has none."""
    o, h1, h2 = coords_bohr
    r1, r2 = h1 - o, h2 - o
    l1, l2 = float(np.linalg.norm(r1)), float(np.linalg.norm(r2))
    e1, e2 = r1 / l1, r2 / l2
    cos = float(e1 @ e2)
    sin = math.sqrt(1.0 - cos * cos)
    b = np.zeros((3, 9))
    b[0, 3:6], b[0, 0:3] = e1, -e1
    b[1, 6:9], b[1, 0:3] = e2, -e2
    d1 = (cos * e1 - e2) / (l1 * sin)
    d2 = (cos * e2 - e1) / (l2 * sin)
    b[2, 3:6], b[2, 6:9], b[2, 0:3] = d1, d2, -(d1 + d2)
    f = np.array([[0.50, -0.01, 0.02], [-0.01, 0.50, 0.02], [0.02, 0.02, 0.16]])
    return (b.T @ f @ b).reshape(3, 3, 3, 3).transpose(0, 2, 1, 3)


def _inertia_product(coords: np.ndarray, m: np.ndarray) -> float:
    x = coords - (m @ coords) / m.sum()
    inertia = sum(mi * (np.dot(r, r) * np.eye(3) - np.outer(r, r)) for mi, r in zip(m, x, strict=True))
    return float(np.linalg.det(inertia))


def _product_rule(coords: np.ndarray, light: np.ndarray, heavy: np.ndarray) -> float:
    """Π ν'/ν for a non-linear molecule: [Π (m/m')³ · (M'/M)³ · (I'a I'b I'c)/(Ia Ib Ic)]^½."""
    return math.sqrt(float(np.prod((light / heavy) ** 3)) * (heavy.sum() / light.sum()) ** 3
                     * _inertia_product(coords, heavy) / _inertia_product(coords, light))


def _molecule(isotope_labels: list[int | None], elements: list[str] | None = None) -> Molecule:
    els = elements or SYMBOLS
    return Molecule.model_validate({
        "id": "m", "atoms": [{"i": i, "el": el, "x": x, "y": y, "z": z, "isotope": isotope_labels[i]}
                             for i, (el, (x, y, z)) in enumerate(zip(els, WATER_ANGSTROM, strict=True))],
        "bonds": [{"a": 0, "b": 1}, {"a": 0, "b": 2}]})


# ------------------------------------------------------------------------------------------------ masses


@pytest.mark.parametrize(("element", "mass_number", "mass"), [
    ("H", 2, 2.014101778), ("H", 3, 3.016049278), ("C", 13, 13.003354835), ("O", 18, 17.99916),
    ("Cl", 37, 36.965902602), ("cl", 37, 36.965902602), ("U", 235, 235.043928),
])
def test_isotope_masses_are_the_nuclides(element: str, mass_number: int, mass: float) -> None:
    assert isotopes.isotope_mass(element, mass_number) == pytest.approx(mass, abs=2e-5)


@pytest.mark.parametrize(("element", "mass_number"), [("O", 99), ("H", 0), ("H", -2), ("Xx", 2), ("", 2), ("Uuo", 294)])
def test_no_mass_for_what_is_no_nuclide(element: str, mass_number: int) -> None:
    assert isotopes.isotope_mass(element, mass_number) == 0.0


def test_unknown_isotope_is_refused_with_what_the_interface_translates() -> None:
    isotopes.check(_molecule(D2O))  # deuterium is fine
    with pytest.raises(RpcError) as err:
        isotopes.check(_molecule([99, None, None]))
    assert err.value.code == CHEMISTRY_ERROR
    assert err.value.data == {"code": "UNKNOWN_ISOTOPE", "atom": 1, "element": "O", "isotope": 99}
    assert isotopes.labelled(_molecule(HDO)) and not isotopes.labelled(_molecule([None, None, None]))


def test_quantum_masses_follow_the_labels() -> None:
    common = vib.masses(SYMBOLS)
    assert common == pytest.approx([15.9949146, 1.0078250, 1.0078250], abs=1e-6)  # Gaussian's defaults
    assert vib.masses(SYMBOLS, [None, None, None]) == pytest.approx(common, abs=0)
    assert vib.masses(SYMBOLS, D2O) == pytest.approx([15.9949146, 2.0141018, 2.0141018], abs=1e-6)
    assert vib.masses(["Cl", "O"], [37, 18]) == pytest.approx([36.96590260, 17.99916], abs=2e-5)


def test_labels_break_symmetry() -> None:
    assert vib.symmetry_labels(SYMBOLS, HDO) == ["O", "H@2", "H"]
    assert vib.symmetry_labels(SYMBOLS) == SYMBOLS
    assert vib.point_group(vib.symmetry_labels(SYMBOLS, HDO), WATER_BOHR) == "Cs"
    assert vib.point_group(vib.symmetry_labels(SYMBOLS, D2O), WATER_BOHR) == "C2v"


# ------------------------------------------------------------------------------------------------ physics


def test_frequencies_obey_the_product_rule() -> None:
    """Teller–Redlich: Π ν(D₂O)/ν(H₂O) depends only on masses and geometry, whatever the force field."""
    hessian = _valence_hessian(WATER_BOHR)
    light, heavy = vib.masses(SYMBOLS), vib.masses(SYMBOLS, D2O)
    h2o = vib.harmonic(hessian, WATER_BOHR, light)["frequencies"]
    d2o = vib.harmonic(hessian, WATER_BOHR, heavy)["frequencies"]
    assert len(h2o) == len(d2o) == 3 and (d2o < h2o).all()
    assert float(np.prod(d2o / h2o)) == pytest.approx(_product_rule(WATER_BOHR, light, heavy), rel=1e-10)
    hdo = vib.harmonic(hessian, WATER_BOHR, vib.masses(SYMBOLS, HDO))["frequencies"]
    assert float(np.prod(hdo / h2o)) == pytest.approx(_product_rule(WATER_BOHR, light, vib.masses(SYMBOLS, HDO)), rel=1e-10)


def test_thermochemistry_weighs_labelled_atoms() -> None:
    frequencies = np.array([1600.0, 3700.0, 3800.0])
    h2o = vib.thermochemistry(SYMBOLS, WATER_BOHR, frequencies, -76.0, 1)
    d2o = vib.thermochemistry(SYMBOLS, WATER_BOHR, frequencies, -76.0, 1, isotopes=D2O)
    hdo = vib.thermochemistry(SYMBOLS, WATER_BOHR, frequencies, -76.0, 1, isotopes=HDO)
    light, heavy, mixed = vib.masses(SYMBOLS), vib.masses(SYMBOLS, D2O), vib.masses(SYMBOLS, HDO)
    r = vib.R_GAS
    # Sackur–Tetrode: the translational entropy grows by (3/2) R ln(M'/M).
    gained = d2o["entropy"]["translational"] - h2o["entropy"]["translational"]
    assert gained == pytest.approx(1.5 * r * math.log(heavy.sum() / light.sum()), rel=1e-9)
    # Rigid rotor: (1/2) R ln(Ia Ib Ic) plus R ln σ for what the label takes away (HDO has no C2 axis).
    rotation = d2o["entropy"]["rotational"] - h2o["entropy"]["rotational"]
    assert rotation == pytest.approx(0.5 * r * math.log(_inertia_product(WATER_BOHR, heavy) / _inertia_product(WATER_BOHR, light)), rel=1e-9)
    rotation = hdo["entropy"]["rotational"] - h2o["entropy"]["rotational"]
    expected = r * math.log(2) + 0.5 * r * math.log(_inertia_product(WATER_BOHR, mixed) / _inertia_product(WATER_BOHR, light))
    assert rotation == pytest.approx(expected, rel=1e-9)
    assert (h2o["pointGroup"], h2o["symmetryNumber"]) == (d2o["pointGroup"], d2o["symmetryNumber"]) == ("C2v", 2)
    assert (hdo["pointGroup"], hdo["symmetryNumber"]) == ("Cs", 1)
    # The frequencies are given, so the vibrational terms are the same.
    assert d2o["zeroPointCorrection"] == h2o["zeroPointCorrection"]


def test_geomeTRIC_weights_the_path_with_the_given_masses() -> None:
    """IRC steps and a transition state's normal modes are mass-weighted inside geomeTRIC; its own table holds
    standard atomic weights, so the run lends it the atoms' masses and takes them back afterwards."""
    import geometric.internal as internal
    import geometric.optimize as gopt
    from geometric.molecule import Molecule as GeometricMolecule

    from mfcompute.qc import optimize

    molecule = GeometricMolecule()
    molecule.elem = list(SYMBOLS)
    molecule.xyzs = [np.array(WATER_ANGSTROM)]
    molecule.build_topology()
    saved = (internal.PrimitiveInternalCoordinates.__init__, internal.DelocalizedInternalCoordinates.__init__,
             gopt.frequency_analysis)
    heavy = vib.masses(SYMBOLS, D2O)
    hessian = _valence_hessian(WATER_BOHR)
    with optimize._masses(heavy):
        assert np.array_equal(internal.PrimitiveInternalCoordinates(molecule).mass, np.repeat(heavy, 3))
        assert np.array_equal(internal.DelocalizedInternalCoordinates(molecule, build=True).mass, np.repeat(heavy, 3))
        lent, _modes, _g = gopt.frequency_analysis(WATER_BOHR.ravel(), hessian.transpose(0, 2, 1, 3).reshape(9, 9),
                                                   elem=list(SYMBOLS), mass=None, verbose=0)
    assert (internal.PrimitiveInternalCoordinates.__init__, internal.DelocalizedInternalCoordinates.__init__,
            gopt.frequency_analysis) == saved
    own = internal.PrimitiveInternalCoordinates(molecule).mass
    assert own[3] == pytest.approx(1.008, abs=1e-3) and own[3] != heavy[1]  # back to geomeTRIC's own table
    ours = vib.harmonic(hessian, WATER_BOHR, heavy)["frequencies"]
    assert np.sort(np.asarray(lent))[-3:] == pytest.approx(ours, rel=1e-4)  # two programs, one answer
    with optimize._masses(None):
        assert internal.PrimitiveInternalCoordinates.__init__ is saved[0]


# ------------------------------------------------------------------------------------------------ files


def test_gaussian_input_names_each_isotope() -> None:
    from mfcompute.qc import gaussian_io
    from mfcompute.qc.scf import Settings

    settings = Settings.from_payload({"method": "HF", "basis": "STO-3G"})
    task = {"type": "energy", "frequencies": True}
    text = gaussian_io.write_input(SYMBOLS, WATER_ANGSTROM, settings, task, title="heavy water", isotopes=HDO)
    atoms = [line.split()[0] for line in text.split("\n\n")[2].splitlines()[1:]]
    assert atoms == ["O", "H(Iso=2)", "H"]
    assert "Iso=" not in gaussian_io.write_input(SYMBOLS, WATER_ANGSTROM, settings, task, title="water")


def _with_masses(log: str, masses: str) -> str:
    """The water log with Gaussian 16's list of the atoms' masses (Link 101), as a frequency job prints it."""
    block = (" Isotopes and Nuclear Properties:\n (Nuclear quadrupole moments (NQMom) in fm**2, nuclear magnetic moments (NMagM)\n"
             "  in nuclear magnetons)\n\n  Atom         1           2           3\n"
             " IAtWgt=          16           2           1\n"
             f" AtmWgt=  {masses}\n"
             " NucSpn=           0           2           1\n"
             " Leave Link  101 at Wed Dec  9 10:00:00 2026, MaxMem=  104857600 cpu:               0.1 elap:               0.1\n")
    marker = " Standard orientation:"
    assert marker in log
    return log.replace(marker, block + marker, 1)


def test_imported_output_keeps_its_isotopes() -> None:
    from mfcompute.qc import gaussian_io

    assert "isotopes" not in gaussian_io.read_output(WATER_LOG, "water.log")  # no masses listed
    common = gaussian_io.read_output(_with_masses(WATER_LOG, "15.9949146   1.0078250   1.0078250"), "water.log")
    assert "isotopes" not in common
    heavy = gaussian_io.read_output(_with_masses(WATER_LOG, "15.9949146   2.0141018   1.0078250"), "hdo.log")
    assert heavy["isotopes"] == [None, 2, None]


@pytest.mark.parametrize(("masses", "labels"), [
    ([15.9949146, 2.0141018, 2.0141018], [None, 2, 2]),
    ([17.9991610, 1.0078250, 1.0078250], [18, None, None]),
    ([15.9949146, 1.0078250, 1.0078250], None),  # Gaussian's defaults
    ([15.9949146, 2.5, 1.0078250], None),  # a mass no nuclide has (Iso=2.5) is not a mass number
    ([15.9949146, 1.0078250, 1.0078250, 15.9949146, 2.0141018, 1.0078250], [None, 2, None]),  # two jobs: the last
    ([15.9949146, 2.0141018, 1.0078250, 1.0], None),  # not the atoms of this structure
    ([float("nan"), 2.0141018, 1.0078250], [None, 2, None]),
    ([], None),
])
def test_imported_masses_become_labels(masses: list[float], labels: list[int | None] | None) -> None:
    from mfcompute.qc import gaussian_io

    assert gaussian_io._imported_isotopes(SimpleNamespace(atommasses=np.array(masses)), SYMBOLS) == labels
    assert gaussian_io._imported_isotopes(SimpleNamespace(), SYMBOLS) is None


def _hessian_file(path: Path, values: list[float]) -> Path:
    lines = ["$hessian"] + [" ".join(f"{v:.10f}" for v in values[k:k + 5]) for k in range(0, len(values), 5)] + ["$end"]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def test_xtb_hessian_is_read_whole_or_not_at_all(tmp_path: Path) -> None:
    from mfcompute.sim import xtb

    square = list(np.arange(81, dtype=float) / 100)
    assert xtb._parse_hessian(_hessian_file(tmp_path / "ok", square)) == pytest.approx(square, abs=1e-10)
    assert xtb._parse_hessian(_hessian_file(tmp_path / "short", square[:80])) is None
    assert xtb._parse_hessian(_hessian_file(tmp_path / "four", square[:16])) is None  # 4 × 4: not 3N × 3N
    assert xtb._parse_hessian(_hessian_file(tmp_path / "empty", [])) is None
    (tmp_path / "junk").write_text("$hessian\n 0.1 0.2 nonsense\n$end\n", encoding="utf-8")
    assert xtb._parse_hessian(tmp_path / "junk") is None


# ------------------------------------------------------------------------------------------------ Simulate


def _rdkit_water(labels: list[int | None]) -> Any:
    from rdkit import Chem
    from rdkit.Geometry import Point3D

    rw = Chem.RWMol()
    for el, label in zip(SYMBOLS, labels, strict=True):
        atom = Chem.Atom(el)
        atom.SetIsotope(label or 0)
        atom.SetNoImplicit(True)
        rw.AddAtom(atom)
    rw.AddBond(0, 1, Chem.BondType.SINGLE)
    rw.AddBond(0, 2, Chem.BondType.SINGLE)
    mol = rw.GetMol()
    Chem.SanitizeMol(mol)
    conformer = Chem.Conformer(3)
    for i, (x, y, z) in enumerate(WATER_ANGSTROM):
        conformer.SetAtomPosition(i, Point3D(x, y, z))
    mol.AddConformer(conformer, assignId=True)
    return mol


def test_simulate_redoes_the_modes_with_the_labelled_masses() -> None:
    """GFN2-xTB weighs atoms by element. Its Hessian file (3N × 3N, atom-major rows) is diagonalised again with the
    masses RDKit gives the atoms: the labelled isotope's, else the standard atomic weight, as xtb uses."""
    from mfcompute.sim import properties, xtb

    hessian = _valence_hessian(WATER_BOHR)
    flat = hessian.transpose(0, 2, 1, 3).reshape(-1).tolist()  # as xtb writes it
    result = xtb.XtbResult("GFN2-xTB", hessian=flat)
    assert properties._isotope_modes(_rdkit_water([None, None, None]), result) is None  # xtb's own modes stand
    assert properties._isotope_modes(_rdkit_water(D2O), xtb.XtbResult("GFN2-xTB")) is None  # no Hessian file
    assert properties._isotope_modes(_rdkit_water(D2O), xtb.XtbResult("GFN2-xTB", hessian=flat[:-9])) is None
    modes = properties._isotope_modes(_rdkit_water(D2O), result)
    assert modes is not None
    frequencies, reduced, displacements = modes
    standard = np.array([15.999, 1.008, 1.008])  # what xtb weighed water with
    heavy = np.array([15.999, 2.014101778, 2.014101778])
    water = vib.harmonic(hessian, WATER_BOHR, standard)
    ratio = float(np.prod(np.array(frequencies) / water["frequencies"]))
    assert ratio == pytest.approx(_product_rule(WATER_BOHR, standard, heavy), rel=1e-6)  # the coordinates round-trip Å
    assert len(reduced) == len(displacements) == 3 and all(len(mode) == 3 for mode in displacements)
    # Each mode moves the hydrogens almost alone: deuterium about doubles its reduced mass.
    assert all(1.9 < d / h < 2.2 for d, h in zip(reduced, water["reducedMasses"], strict=True))


# ------------------------------------------------------------------------------------------------ the assistant


def test_the_assistant_reads_frequencies_without_intensities(monkeypatch: pytest.MonkeyPatch) -> None:
    """With isotope labels Simulate gives frequencies and no IR intensities; the assistant's tool read both together
    and failed ("KeyError: 'irIntensities'") on every labelled molecule."""
    from mfcompute.ai import tools
    from mfcompute.jobs import JobContext
    from mfcompute.sim import properties

    frequencies = {"value": [0.0, 1127.41, 2623.68, 2678.86], "unit": "cm⁻¹", "method": "GFN2-xTB Hessian, isotope masses"}
    intensities: dict[str, Any] = {}

    def fake(params: Any, ctx: Any) -> dict[str, Any]:
        return {"properties": {"vibrationalFrequencies": frequencies, **intensities}, "data": {"methods": ["GFN2-xTB"]}, "warnings": []}

    monkeypatch.setattr(properties, "run", fake)
    ok, result, _ = tools.execute("simulate", '{"level": "standard"}', tools.ToolContext(_molecule(D2O), JobContext("t")))
    assert ok and result["vibrationalFrequencies"] == {"value": [1127.4, 2623.7, 2678.9], "unit": "cm-1"}
    assert "strongestIrBands" not in result
    intensities["irIntensities"] = {"value": [0.0, 50.0, 1.0, 20.0], "unit": "km/mol", "method": "GFN2-xTB dipole derivatives"}
    ok, result, _ = tools.execute("simulate", '{"level": "standard"}', tools.ToolContext(_molecule([None, None, None]), JobContext("t")))
    assert ok and [b["frequency"] for b in result["strongestIrBands"]] == [1127.4, 2678.9, 2623.7]
    assert "vibrationalFrequencies" not in result


def test_every_way_into_simulate_refuses_an_unknown_isotope() -> None:
    """The check sits in the simulations themselves, so the assistant, which calls them directly, is refused too."""
    from mfcompute.ai import tools
    from mfcompute.jobs import JobContext
    from mfcompute.models import MdParams, PropertiesParams
    from mfcompute.sim import md, properties

    odd = _molecule([99, None, None])
    for call in (lambda: properties.run(PropertiesParams(molecule=odd, level="fast"), JobContext("t")),
                 lambda: md.run(MdParams(molecule=odd, steps=100), JobContext("t"))):
        with pytest.raises(RpcError) as err:
            call()
        assert err.value.data["code"] == "UNKNOWN_ISOTOPE"
    ok, result, _ = tools.execute("simulate", "{}", tools.ToolContext(odd, JobContext("t")))
    assert not ok and "O-99" in result["error"]
