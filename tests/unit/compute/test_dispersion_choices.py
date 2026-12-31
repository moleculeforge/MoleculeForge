"""Audit round 60: the Quantum workspace offered both of Grimme's D3 corrections for every functional with either, so
M06-2X, M06 and M06-L with D3(BJ), which nobody has fitted, stopped with an internal error. The catalogue now lists what each
method has, the interface offers that, and any other request is refused with a message of its own."""

from __future__ import annotations

import numpy as np
import pytest

from mfcompute.qc import catalog, dispersion
from mfcompute.qc.errors import QcError
from mfcompute.qc.scf import Settings

CORRECTIONS = {"gd3": "d3zero", "gd3bj": "d3bj"}
# Two methane carbons and an oxygen, 3.5 Å apart (bohr).
ATOMS, PLACES = [6, 6, 8], np.array([[0.0, 0.0, 0.0], [6.6, 0.0, 0.0], [0.0, 6.6, 0.0]])


@pytest.mark.parametrize("method", catalog.METHODS, ids=lambda m: m.keyword)
def test_a_method_takes_the_corrections_the_catalogue_lists_and_no_other(method: catalog.Method) -> None:
    listed = next(m for m in catalog.as_json()["methods"] if m["keyword"] == method.keyword)["dispersions"]  # type: ignore[attr-defined]
    assert listed == method.dispersions
    for keyword, kind in CORRECTIONS.items():
        payload = {"method": method.keyword, "basis": "STO-3G", "dispersion": keyword}
        if keyword in listed:
            parameters = Settings.from_payload(payload).dispersion_parameters()
            assert parameters is not None and parameters.kind == kind
            assert -0.01 < dispersion.energy_gradient(ATOMS, PLACES, parameters)[0] < 0
        elif method.builtin_dispersion:  # its own correction, whatever is asked for
            settings = Settings.from_payload(payload)
            assert settings.dispersion == "none" and settings.label() == Settings.from_payload({**payload, "dispersion": "none"}).label()
            own = settings.dispersion_parameters()
            assert own is not None and own.kind == method.builtin_dispersion
        else:
            with pytest.raises(QcError) as refused:
                Settings.from_payload(payload)
            assert refused.value.data() == {"code": "QC_DISPERSION_METHOD", "dispersion": keyword.upper(), "method": method.keyword}


def test_the_minnesota_functionals_have_zero_damping_only() -> None:
    offered = {m.keyword: m.dispersions for m in catalog.METHODS}
    assert [offered[k] for k in ("M06L", "M06", "M062X")] == [["gd3"]] * 3
    assert offered["B3LYP"] == offered["CAM-B3LYP"] == ["gd3", "gd3bj"]
    assert offered["HF"] == offered["MP2"] == offered["wB97XD"] == offered["B97D3"] == []
