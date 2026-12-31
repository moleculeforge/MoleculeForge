"""Reading quantum-chemistry output files (qc.importOutput) back into MoleculeForge's result shape.

tests/fixtures/gaussian-water.log is written in Gaussian 16's layout for these tests (HF/STO-3G water with
orbital energies, two excited states and Mulliken charges); values must come back exactly as it prints them.
scripts/gen_qc_contract.py records the sidecar's answer for it, which the interface's schemas then check.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from mfcompute import handlers
from mfcompute.chem import convert
from mfcompute.jobs import JobContext
from mfcompute.models import QcImportParams
from mfcompute.qc import gaussian_io
from mfcompute.qc.errors import QcError

WATER_LOG = (Path(__file__).resolve().parents[2] / "fixtures" / "gaussian-water.log").read_text(encoding="utf-8")


def test_gaussian_output_is_read_as_printed() -> None:
    out = gaussian_io.read_output(WATER_LOG, "water.log")
    assert out["program"].startswith("Gaussian") and out["level"] == "HF/STO-3G" and out["imported"] is True
    assert out["symbols"] == ["O", "H", "H"]
    assert out["coordinates"] == [[0.0, 0.0, 0.1173], [0.0, 0.7572, -0.4692], [0.0, -0.7572, -0.4692]]
    assert (out["charge"], out["multiplicity"]) == (0, 1)
    # Exactly the printed hartree values (cclib stores eV; converting back by another factor moved them).
    assert out["energy"] == {"total": -74.9629466565, "scf": -74.9629466565}
    orbitals = out["orbitals"]
    assert orbitals["energies"] == pytest.approx([-20.25153, -1.25748, -0.59393, -0.45974, -0.39262, 0.58179, 0.69267],
                                                 rel=1e-13)
    assert (orbitals["homo"], orbitals["lumo"], orbitals["unrestricted"]) == (4, 5, False)
    assert orbitals["occupations"] == [2.0] * 5 + [0.0] * 2
    states = out["excitedStates"]
    assert [s["energyEv"] for s in states] == pytest.approx([7.8215, 9.4518], rel=1e-13)
    assert [s["label"] for s in states] == ["Singlet-B1", "Singlet-A2"]
    assert states[0]["oscillator"] == pytest.approx(0.0102)
    # Coefficients as Gaussian prints them (squares sum to 1/2 for a closed shell), not cclib's ×√2.
    assert states[0]["transitions"] == [{"from": 5, "to": 6, "spin": "", "coefficient": pytest.approx(0.70711, abs=1e-12),
                                         "deexcitation": False}]
    assert out["charges"] == {"mulliken": pytest.approx([-0.36612, 0.18306, 0.18306])}
    assert out["warnings"] == []


def test_ghost_atoms_are_refused() -> None:
    ghost = WATER_LOG.replace("      3          1           0", "      3          0           0")
    with pytest.raises(QcError, match="ghost or dummy atoms") as err:
        gaussian_io.read_output(ghost, "counterpoise.log")
    assert err.value.data() == {"code": "QC_IMPORT_GHOST_ATOMS"}


@pytest.mark.parametrize("text", ["not an output file\n", "Gaussian\n" * 3, "{\"atoms\": []}\n"])
def test_other_files_are_refused_with_a_reason(text: str) -> None:
    with pytest.raises(QcError) as err:
        gaussian_io.read_output(text, "notes.txt")
    assert err.value.code.startswith("QC_IMPORT_") and str(err.value)


def test_the_structure_of_an_output_file_has_its_bonds() -> None:
    """Audit loop 57: a structure read back had single bonds only, so benzene opened in Build with six unpaired electrons and
    was repaired into cyclohexane. An output states the positions and the charge; the orders follow from them (chem.xyz)."""
    benzene = convert.parse("smiles", "c1ccccc1")[0]
    molecule = convert.from_coordinates([a.el for a in benzene.atoms], [[a.x, a.y, a.z] for a in benzene.atoms], 0)
    rd = convert.to_rdkit(molecule)
    assert sum(b.GetIsAromatic() for b in rd.GetBonds()) == 6
    assert not any(a.GetNumRadicalElectrons() for a in rd.GetAtoms())


def test_an_imported_output_brings_a_molecule_to_build() -> None:
    out = handlers.qc_import_output(QcImportParams(text=WATER_LOG, name="water.log"), JobContext("job", lambda *a, **k: None))
    molecule = out["molecule"]
    assert [a.el for a in molecule.atoms] == ["O", "H", "H"]
    assert {(b.a, b.b, b.order) for b in molecule.bonds} == {(0, 1, "single"), (0, 2, "single")}
