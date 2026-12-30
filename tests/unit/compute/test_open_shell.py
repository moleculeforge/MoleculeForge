"""Minimising a structure with an unpaired electron (mfcompute.sim.minimize, mfcompute.chem.shapes.open_shell).

Audit loop 57: MMFF94 and UFF have no parameters for a radical, and no one said so. A nitroxide's N–O came out 1.44 Å long
where TEMPO's crystal structures give 1.285 (18) Å (Acta Cryst. E70, o1003), a peroxyl radical's O–O 1.47 Å against the
1.335 Å of the microwave structure of HO₂ (Beers & Howard, J. Chem. Phys. 64, 1541), and chlorine dioxide's Cl–O 1.70 Å
against 1.470 Å. Such a structure is now minimised with GFN2-xTB, which has them, and where it is too large for that, the
result says that the force field's bonds at the radical are not to be trusted.
"""

from __future__ import annotations

import pytest
from rdkit import Chem
from rdkit.Chem import rdMolTransforms

from mfcompute.chem import convert, shapes
from mfcompute.jobs import JobContext
from mfcompute.models import MinimizeParams, Molecule
from mfcompute.sim import minimize, xtb

pytestmark = pytest.mark.skipif(not xtb.available(), reason="GFN2-xTB is not on this platform")

TEMPO = "CC1(C)CCCC(C)(C)N1[O]"
PEROXYL = "O[O]"


def built(smiles: str) -> Molecule:
    return convert.parse("smiles", smiles)[0]


def minimised(smiles: str, **extra: object) -> dict:
    params = MinimizeParams(molecule=built(smiles), **extra)  # type: ignore[arg-type]
    return minimize.run(params, JobContext("job", lambda *_a, **_k: None))


def length(molecule: Molecule, elements: set[str]) -> float:
    """The bond between these two elements that has an unpaired electron at one end."""
    rd = convert.to_rdkit(molecule)
    conf = rd.GetConformer()
    for bond in rd.GetBonds():
        a, b = bond.GetBeginAtom(), bond.GetEndAtom()
        if {a.GetSymbol(), b.GetSymbol()} == elements and (a.GetNumRadicalElectrons() or b.GetNumRadicalElectrons()):
            return rdMolTransforms.GetBondLength(conf, a.GetIdx(), b.GetIdx())
    raise AssertionError(f"no bond {elements} at a radical")


# How far from the measured length the result may be. GFN2-xTB makes the O–O of a peroxyl radical 1.302 Å, 0.033 short,
# where the force field's 1.470 is 0.135 long.
@pytest.mark.parametrize(("smiles", "elements", "known", "within"), [(TEMPO, {"N", "O"}, 1.285, 0.03), (PEROXYL, {"O"}, 1.335, 0.04)])
def test_a_radicals_bonds_come_out_as_they_are_measured(smiles: str, elements: set[str], known: float, within: float) -> None:
    out = minimised(smiles)
    assert out["hamiltonian"] == "GFN2-xTB" and out["forceField"] is None
    assert length(out["geometry"], elements) == pytest.approx(known, abs=within)
    assert not [note for note in out["warningCodes"] if note["code"] == "openShell"]


def test_a_radical_on_carbon_is_left_to_the_force_field() -> None:
    """MMFF94 comes within 0.05 Å there, and a force field is the faster way."""
    out = minimised("C[CH2]")
    assert out["forceField"] in ("MMFF94", "MMFF94s")
    assert not [note for note in out["warningCodes"] if note["code"] == "openShell"]


def test_a_large_radical_keeps_the_force_field_and_says_so() -> None:
    """GFN2-xTB would take minutes on a structure of this size; what it costs the geometry is said instead of hidden."""
    out = minimised("C" * 110 + "[O]")
    assert out["forceField"] in ("MMFF94", "MMFF94s")
    note = next(note for note in out["warningCodes"] if note["code"] == "openShell")
    assert note["params"]["atom"].startswith("O")
    assert any("unpaired electron" in text for text in out["warnings"])


@pytest.mark.parametrize("method", ["UFF", "GFN-FF"])
def test_every_force_field_says_so(method: str) -> None:
    """GFN-FF bends NO₂ to 111° (GFN2-xTB 134°, measured 134.1°)."""
    out = minimised("[O]N=O", method=method)
    assert out["forceField"] == method
    assert [note["params"]["method"] for note in out["warningCodes"] if note["code"] == "openShell"] == [method]


@pytest.mark.parametrize(("smiles", "which"), [(TEMPO, ["O"]), (PEROXYL, ["O"]), ("[O][Cl+][O-]", ["O"]),
                                               ("C[CH2]", []), ("[CH3]", []), ("c1ccccc1", []), ("O=O", [])])
def test_which_atoms_no_force_field_covers(smiles: str, which: list[str]) -> None:
    rd = convert.to_rdkit(built(smiles))
    assert [a.GetSymbol() for a in rd.GetAtoms() if shapes.open_shell(a)] == which


def test_molecular_oxygen_is_not_called_a_radical_here() -> None:
    """O₂ has two unpaired electrons in its ground state, but MMFF94 has its bond: the Lewis structure is O=O."""
    rd = convert.to_rdkit(built("O=O"))
    assert not any(a.GetNumRadicalElectrons() for a in rd.GetAtoms())
    assert Chem.MolToSmiles(rd) == "O=O"
