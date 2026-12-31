"""Audit round 60: Pople basis sets that did not have what their names promise.

The library's 6-311++G(d,p) has no diffuse functions on Ga–Kr and iodine, and its 6-31++G(d,p) none on Sc–Zn: both ran without a
word as if they were 6-311G(d,p) and 6-31G(d,p). It lacks 6-311+G(2d,p), 6-311++G(2d,2p) and 6-311+G(2df,2p) beyond neon, so the
usual level for NMR refused sulfur and chlorine and, as the reference compound holds silicon, gave no shift for any molecule. The
core-valence sets cc-pCVXZ, which exist only for atoms with a core, refused every molecule with a hydrogen."""

from __future__ import annotations

import re
from collections import Counter
from typing import Any

import numpy as np
import pytest

pytest.importorskip("pyscf")

from pyscf import gto
from pyscf.data import elements

from mfcompute.models import QcSettings, QcTask
from mfcompute.qc import catalog, gaussian_basis, nmr, worker
from mfcompute.qc.errors import QcError
from mfcompute.qc.gaussian_io import write_input
from mfcompute.qc.scf import Settings, _has_basis, build_mol

SYMBOLS = [str(elements.ELEMENTS[z]) for z in range(1, 87)]
POPLE = re.compile(r"(6-311?)(\+{0,2})G(?:\((?:(\d?)d(f?))(?:,(\d?)p(d?))?\))?")
POPLE_SETS = [b.keyword for b in catalog.BASES if POPLE.fullmatch(b.keyword)]


def _shells(keyword: str, symbol: str) -> list[list[Any]]:
    own = gaussian_basis.element_basis(keyword, symbol)
    return own if own is not None else gto.basis.load(catalog.basis(keyword).pyscf, symbol)


def _functions(keyword: str, symbol: str) -> Counter[int]:
    """Contracted functions of each angular momentum (0 for s, 1 for p and so on)."""
    return Counter({shell[0]: 0 for shell in _shells(keyword, symbol)}) + Counter(
        shell[0] for shell in _shells(keyword, symbol) for _ in shell[1][1:])


def _single(keyword: str, symbol: str, momentum: int) -> list[float]:
    return sorted((shell[1][0] for shell in _shells(keyword, symbol) if shell[0] == momentum and len(shell) == 2), reverse=True)


@pytest.mark.parametrize("keyword", POPLE_SETS)
def test_a_set_has_what_its_name_promises_on_every_element_it_accepts(keyword: str) -> None:
    valence, plus, d, f, p, d_on_h = POPLE.fullmatch(keyword).groups()  # type: ignore[union-attr]
    accepted = [s for s in SYMBOLS if _has_basis(s, catalog.basis(keyword))]
    assert set(accepted) >= set(SYMBOLS[:20]) - {"He", *(() if keyword != "6-31G(2df,p)" else ("K", "Ca"))}
    for symbol in accepted:
        if symbol in gaussian_basis.TRANSITION_3D:
            assert not plus, f"{keyword} has no diffuse functions on {symbol}"
            continue  # their polarisation functions are f functions
        promised: Counter[int] = Counter()
        if symbol in ("H", "He"):
            promised[0] = int(plus == "++" and symbol == "H")  # helium has no diffuse function in any of them
            promised[1], promised[2] = int(p or 1) if p is not None else 0, int(bool(d_on_h))
        else:
            promised[0] = promised[1] = int(bool(plus))
            promised[2], promised[3] = int(d or 1) if d is not None else 0, int(bool(f))
        added = _functions(keyword, symbol)
        added.subtract(_functions(f"{valence}G", symbol))
        assert +added == +promised, f"{keyword} on {symbol}: {dict(+added)} added, {dict(+promised)} promised"
        if plus and symbol not in ("H", "He"):
            for momentum in (0, 1):
                *_, last, diffuse = _single(keyword, symbol, momentum)
                assert diffuse < 0.8 * last, f"{keyword} on {symbol}"


def test_several_d_functions_share_out_the_exponent_of_one() -> None:
    for symbol in (*gaussian_basis.NA_AR, *gaussian_basis.KCA_D, *gaussian_basis.GA_KR):
        a = _single("6-311G(d)", symbol, 2)[-1]
        valence = _single("6-311G", symbol, 2)
        for keyword, shares in (("6-311+G(2d,p)", (2, 1 / 2)), ("6-311++G(2d,2p)", (2, 1 / 2)), ("6-311+G(2df,2p)", (2, 1 / 2)),
                                ("6-311+G(3df,2p)", (4, 1, 1 / 4) if symbol in gaussian_basis.NA_AR else (3, 1, 1 / 3))):
            assert _single(keyword, symbol, 2) == pytest.approx(sorted([*valence, *(a * s for s in shares)], reverse=True)), (keyword, symbol)
        f = [gaussian_basis.F_POLARISATION[symbol]]
        assert _single("6-311+G(2df,2p)", symbol, 3) == _single("6-311+G(3df,2p)", symbol, 3) == _single("6-311++G(3df,3pd)", symbol, 3) == f
        # The same diffuse functions, whatever stands beside them.
        assert len({(_single(k, symbol, 0)[-1], _single(k, symbol, 1)[-1]) for k in POPLE_SETS if k.startswith("6-311+")}) == 1


def test_a_set_without_the_diffuse_functions_it_promises_is_refused() -> None:
    for keyword, symbols, named in (("6-311++G(d,p)", ["C", "I", "H"], "I"), ("6-31++G(d,p)", ["Ti", "Cl", "Cl", "Fe"], "Fe, Ti"),
                                    ("6-31+G(d,p)", ["Ti", "Cl"], "Ti"), ("6-311G(d)", ["Fe", "I", "Xe"], "Fe, Xe")):
        settings = Settings(method=catalog.method("HF"), basis=catalog.basis(keyword))
        with pytest.raises(QcError) as refused:
            build_mol(symbols, np.arange(3.0 * len(symbols)).reshape(-1, 3), settings)
        assert refused.value.data() == {"code": "QC_BASIS_ELEMENTS", "basis": keyword, "elements": named}


@pytest.mark.parametrize("x", ["D", "T", "Q"])
def test_a_core_valence_set_takes_hydrogen_from_the_valence_set(x: str) -> None:
    core, valence = catalog.basis(f"cc-pCV{x}Z"), catalog.basis(f"cc-pV{x}Z")
    symbols, places = ["O", "H", "H"], np.array([[0.0, 0.0, 0.117], [0.0, 0.757, -0.469], [0.0, -0.757, -0.469]])
    with_core, without = (Settings(method=catalog.method("HF"), basis=b, stable=False) for b in (core, valence))
    more = {"D": 1 + 3, "T": 2 + 6 + 5, "Q": 3 + 9 + 10 + 7}[x]  # functions for oxygen's 1s: 1s1p, 2s2p1d, 3s3p2d1f
    assert build_mol(symbols, places, with_core).nao == build_mol(symbols, places, without).nao + more
    for symbol in ("H", "He"):
        assert _shells(core.keyword, symbol) == gto.basis.load(valence.pyscf, symbol)
        assert _has_basis(symbol, core)


def _written_out(text: str) -> dict[str, Counter[int]]:
    """The functions of each element in the Gen section of an exported input."""
    blocks = re.findall(r"^([A-Z][a-z]?) 0\n((?:[SPDFGHI] .*\n(?: .*\n)+)+)\*{4}$", text, re.M)
    return {symbol: Counter("SPDFGHI".index(line[0]) for line in block.splitlines() if line[0] != " ") for symbol, block in blocks}


@pytest.mark.parametrize(("keyword", "symbols", "method", "route"), [
    # Gaussian has no core-valence sets (gaussian.com/basissets), its 6-311G ends at Kr and its 3-21G at Xe.
    ("cc-pCVTZ", ["O", "H", "H"], "MP2", "#P MP2/Gen"),
    ("def2-TZVPD", ["O", "H", "H"], "B3LYP", "#P B3LYP/Gen"),
    ("6-311G(d,p)", ["I", "H"], "HF", "#P HF/Gen"),
    # Gaussian's default core goes by the set's name, which it doesn't see here: iodine's 4d electrons are to stay frozen.
    ("6-311G(d,p)", ["I", "H"], "MP2", "#P MP2(FreezeG2)/Gen"),
    ("6-311G(d)", ["I", "H"], "CCSD(T)", "#P CCSD(T,FreezeG2)/Gen"),
    ("3-21G", ["Cs", "H"], "MP2", "#P MP2/Gen"),
    ("6-311G(d,p)", ["Br", "H"], "MP2", "#P MP2/6-311G(d,p)"),
    ("6-311+G(2d,p)", ["S", "H", "H"], "B3LYP", "#P B3LYP/6-311+G(2d,p)"),
])
def test_an_exported_input_writes_out_the_sets_gaussian_lacks(keyword: str, symbols: list[str], method: str, route: str) -> None:
    settings = Settings(method=catalog.method(method), basis=catalog.basis(keyword))
    text = write_input(symbols, [[0.0, 0.0, 1.5 * i] for i in range(len(symbols))], settings, {"type": "energy"})
    routes = [line for line in text.splitlines() if line.startswith("#P")]
    assert routes[-1].startswith(route + " ") and all(line.split()[1].endswith("/" + route.split("/", 1)[1]) for line in routes)
    assert all(("6D 10F" if catalog.basis(keyword).cartesian else "5D 7F") in line for line in routes)
    written = {symbol: _functions(keyword, symbol) for symbol in symbols} if "/Gen" in route else {}
    assert all(_written_out(step) == written for step in text.split("--Link1--\n"))


def test_every_basis_set_can_compute_every_reference_compound() -> None:
    """A set that lacks an element of TMS would leave every molecule without its ¹H and ¹³C shifts."""
    for basis in catalog.BASES:
        settings = Settings(method=catalog.method("HF"), basis=basis)
        for compound, atoms in nmr.REFERENCES.items():
            mol = build_mol([symbol for symbol, _ in atoms], np.array([place for _, place in atoms]), settings)
            assert mol.natm == len(atoms), (basis.keyword, compound)


def test_shifts_at_the_usual_level_for_nmr() -> None:
    class Channel:
        def put(self, _item: Any) -> None:
            pass

    settings = QcSettings(method="HF", basis="6-311+G(2d,p)", stable=False)
    result = worker.Job({"symbols": ["P", "P"], "coordinates": [[0.0, 0.0, 0.0], [0.0, 0.0, 1.893]], "settings": settings.model_dump(),
                         "task": QcTask(type="energy", nmr=True).model_dump(exclude_none=True)}, worker.Reporter(Channel())).run()
    first, second = (atom["shift"] for atom in result["nmr"]["atoms"])
    assert first == pytest.approx(second, abs=1e-3) and 900 < first < 1000  # Hartree–Fock overstates the measured 800 or so
    assert result["nmr"]["reference"]["compounds"] == {"P": "PH3"}
