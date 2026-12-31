"""Quantum workspace energies against Gaussian's, from NIST CCCBDB.

Each case in tests/fixtures/gaussian-parity.json is a total energy that CCCBDB lists for a Gaussian
calculation, with the geometry it was computed at. The production code (mfcompute.qc) must reproduce it
to the case's tolerance: 2e-6 Eh where the method and basis are defined identically, a little more where
the integration grid's pruning or a functional's implementation differs at the 1e-5 level. The cases
pin down every Gaussian convention the catalogue follows: Cartesian d functions for the 6-31G family,
VWN functional III in B3LYP, PBE's printed constants, the frozen core (FreezeG2 for 6-31G/6-311G,
FreezeNobleGasCore otherwise) and Gaussian's own Pople basis sets for K, Ca and Ga–Kr.

Where PySCF is not installed these tests are skipped, as the quantum workspace reports itself unavailable.
"""

from __future__ import annotations

import json
from functools import cache
from pathlib import Path
from typing import Any

import numpy as np
import pytest

pytest.importorskip("pyscf")

from mfcompute.qc import catalog
from mfcompute.qc.scf import Settings, build_mol, correlated, make_scf, run_scf

FIXTURE = Path(__file__).resolve().parent.parent / "fixtures" / "gaussian-parity.json"
CASES: list[dict[str, Any]] = json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]


def _id(case: dict[str, Any]) -> str:
    return f"{case['formula']}-{case['method']}/{case['basis']}"


@pytest.mark.parametrize("case", CASES, ids=[_id(c) for c in CASES])
def test_energy_matches_gaussian(case: dict[str, Any]) -> None:
    symbols = [a[0] for a in case["atoms"]]
    coords = np.array([a[1:] for a in case["atoms"]], dtype=float)
    electrons = sum(catalog_charge(s) for s in symbols)
    s = Settings(method=catalog.method(case["method"]), basis=catalog.basis(case["basis"]),
                 multiplicity=2 if electrons % 2 else 1, stable=False,
                 frozen_core=bool(case["options"].get("frozenCore", True)))
    mf = run_scf(make_scf(build_mol(symbols, coords, s), s))
    assert mf.converged
    energy = correlated(mf, s).total
    assert abs(energy - case["reference"]) < case["tolerance"], (
        f"{_id(case)} ({case['checks']}): {energy:.7f} vs Gaussian {case['reference']:.6f}, "
        f"difference {energy - case['reference']:+.2e} Eh")


def catalog_charge(symbol: str) -> int:
    from pyscf.data import elements

    return int(elements.charge(symbol))


# Energies (Eh) Gaussian 03 gave for one isomer of BrO4F with a DZP++ basis: L. Gong et al., "Density Functional Study of
# Structures and Electron Affinities of BrO4F/BrO4F-", Int. J. Mol. Sci. 10, 3128 (2009), Table 5.
BRO4F = {"BHandHLYP": -2974.29785, "B3P86": -2976.08610, "B3LYP": -2974.56896, "BP86": -2974.89229, "BLYP": -2974.61332}


@cache
def _bromine_fluoride_and_oxygen(method: str) -> float:
    """BrF and two O2, the atoms of BrO4F."""
    total = 0.0
    for count, symbols, length, multiplicity in ((1, ["Br", "F"], 1.77, 1), (2, ["O", "O"], 1.215, 3)):
        s = Settings(method=catalog.method(method), basis=catalog.basis("6-31G(d)"), grid="fine", multiplicity=multiplicity, stable=False)
        mf = run_scf(make_scf(build_mol(symbols, np.array([[0.0, 0.0, 0.0], [0.0, 0.0, length]]), s), s))
        assert mf.converged
        total += count * mf.e_tot
    return total


@pytest.mark.parametrize(("method", "beside", "tolerance"), [("B3P86", "B3LYP", 0.01), ("BP86", "BLYP", 0.01), ("BHandHLYP", "B3LYP", 0.04)])
def test_definitions_of_functionals_cccbdb_does_not_list(method: str, beside: str, tolerance: float) -> None:
    """How far one functional's energy lies from another's is set by what they are made of, and hardly by the structure or the basis
    set. libxc's own B3P86 lies 0.2 Eh below B3LYP here and Gaussian's 1.5: Gaussian adds P86's gradient correction to VWN's
    functional III, libxc mixes it with Perdew and Zunger's local correlation, which is what Gaussian's BP86 has.
    """
    ours = _bromine_fluoride_and_oxygen(method) - _bromine_fluoride_and_oxygen(beside)
    assert ours == pytest.approx(BRO4F[method] - BRO4F[beside], abs=tolerance)


def test_every_validated_entry_has_a_case() -> None:
    """The catalogue's ``validated`` flags are claims; each must be backed by a case here."""
    methods = {c["method"] for c in CASES}
    bases = {c["basis"] for c in CASES}
    for m in catalog.METHODS:
        if m.validated:
            assert m.keyword in methods, f"{m.keyword} is marked validated but has no Gaussian parity case"
    for b in catalog.BASES:
        if b.validated:
            assert b.keyword in bases, f"{b.keyword} is marked validated but has no Gaussian parity case"


@pytest.mark.parametrize(("charges", "basis", "frozen"), [
    ([35, 1], "6-31G(d)", 14),   # FreezeG2: Br 3d frozen
    ([35, 1], "cc-pVTZ", 9),     # FreezeNobleGasCore: [Ar] only
    ([35, 1], "3-21G", 9),
    ([20, 17, 17], "cc-pVTZ", 19),  # Ca [Ne]3s3p frozen
    ([20, 17, 17], "6-31G(d)", 15),  # G2 correlates Ca 3s3p
    ([19, 9], "6-311G(d)", 6),
    ([6, 6, 1, 1], "6-31G(d)", 2),
])
def test_frozen_core_follows_gaussian(charges: list[int], basis: str, frozen: int) -> None:
    assert catalog.gaussian_frozen_core(charges, basis) == frozen
