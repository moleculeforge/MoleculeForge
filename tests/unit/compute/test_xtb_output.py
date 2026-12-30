"""xtb's output as the sidecar reads it (sim/xtb.py): the JSON file, including what xtb writes on Windows, and what it prints
of a GFN-FF run, for which it writes none."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from test_shapes import job, read

from mfcompute.chem import convert
from mfcompute.jobs import JobContext
from mfcompute.models import MinimizeParams
from mfcompute.rpc import RpcError
from mfcompute.sim import minimize, xtb

# xtbout.json as xtb 6.8.0 writes it for water (GFN2-xTB). xtb copies its command line into
# "program call" unescaped, so on Windows the backslashes of the path to xtb.exe are invalid escapes.
XTBOUT = """{
   "total energy":          -5.07036982,
   "HOMO-LUMO gap / eV":          14.64880786,
   "electronic energy":          -5.10544942,
   "dipole / a.u.": [    -0.00000000,     0.00000000,    -0.89315791],
   "partial charges": [
       -0.56361189,
        0.28180594,
        0.28180594],
   "number of molecular orbitals": 6,
   "number of electrons": 8,
   "number of unpaired electrons": 0,
   "orbital energies / eV": [
      -18.55049678,
      -15.41617009,
      -14.00500622,
      -12.17723482,
        2.47157304,
        6.71172419],
   "fractional occupation": [
        2.00000000,
        2.00000000,
        2.00000000,
        2.00000000,
        0.00000000,
        0.00000000],
   "program call": "CALL",
   "method": "GFN2-xTB",
   "xtb version": "6.8.0 (103e542)"
}
"""
CALLS = {
    "Linux": "/opt/moleculeforge/engines/linux-x64/xtb/bin/xtb input.xyz --chrg 0 --uhf 0 --json --gfn 2",
    "Windows": r"D:\a\MoleculeForge\engines\windows-x64\xtb\Library\bin\xtb.exe input.xyz --json --gfn 2",
    # Backslashes that happen to form valid JSON escapes (\n, \t, \b), and one at the very end.
    "Windows, escape-like": "C:\\new\\tools\\bin\\xtb.exe input.xyz\\",
    "Windows share": r"\\server\share\xtb.exe input.xyz",
}


@pytest.mark.parametrize("system", sorted(CALLS))
def test_the_output_is_read_whatever_the_command_line_holds(tmp_path: Path, system: str) -> None:
    (tmp_path / "xtbout.json").write_text(XTBOUT.replace("CALL", CALLS[system]), encoding="utf-8")
    assert xtb.load_xtb_json(tmp_path / "xtbout.json")["program call"] == CALLS[system]
    result = xtb._parse(tmp_path, "", "2")
    assert result.method == "GFN2-xTB" and result.version == "6.8.0 (103e542)"
    assert result.energy_hartree == pytest.approx(-5.07036982)
    assert result.dipole_debye == pytest.approx(0.89315791 * xtb.AU_DIPOLE_TO_DEBYE, abs=1e-4)
    assert result.charges == pytest.approx([-0.56361189, 0.28180594, 0.28180594])
    assert (result.homo_ev, result.lumo_ev) == (pytest.approx(-12.17723482), pytest.approx(2.47157304))


def test_a_command_line_in_another_code_page_is_read(tmp_path: Path) -> None:
    """A Thai user name in the installation path arrives in the system code page (cp874), not UTF-8."""
    call = b"C:\\Users\\" + "สมชาย".encode("cp874") + b"\\AppData\\Local\\MoleculeForge\\xtb.exe input.xyz"
    (tmp_path / "xtbout.json").write_bytes(XTBOUT.encode().replace(b"CALL", call))
    assert xtb._parse(tmp_path, "", "2").energy_hartree == pytest.approx(-5.07036982)


# What xtb 6.8.0 prints of water with GFN-FF, in part.
GFNFF = """
   * xtb version 6.8.0 (103e542) compiled by 'conda@1c529e3309d2' on 2026-11-19
.............................. CYCLE    5 ..............................
   *** GEOMETRY OPTIMIZATION CONVERGED AFTER 5 ITERATIONS ***
         :: total energy              -0.327655943268 Eh    ::
           -------------------------------------------------
          | TOTAL ENERGY               -0.327655943268 Eh   |
          | GRADIENT NORM               0.000062284861 Eh/α |
           -------------------------------------------------
"""


def test_a_run_with_gfn_ff_is_read_from_what_xtb_prints(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """xtb writes xtbout.json for its tight-binding methods only. The app wanted it, so GFN-FF failed for every molecule."""
    asked: list[list[str]] = []
    printed = GFNFF

    def program(ctx: Any, args: list[str], *, cwd: str, on_line: Any, **_: Any) -> tuple[int, str]:
        asked.append(args)
        for line in printed.splitlines():
            on_line(line)
        (Path(cwd) / "xtbopt.xyz").write_text("3\n energy: -0.327655943268\nO 0 0 0.1\nH 0 0.75 -0.5\nH 0 -0.75 -0.5\n", encoding="utf-8")
        return 0, printed

    monkeypatch.setattr(xtb, "run_process", program)
    monkeypatch.setattr(xtb.paths, "executable", lambda *_: tmp_path / "xtb")
    result = xtb.run(convert.to_rdkit(read("O")), job(), task="opt", gfn="ff")
    assert "--gfnff" in asked[0] and "--json" not in asked[0]
    assert (result.method, result.version, result.cycles, result.converged) == ("GFN-FF", "6.8.0 (103e542)", 5, True)
    assert result.energy_hartree == -0.327655943268 and result.coordinates == [[0, 0, 0.1], [0, 0.75, -0.5], [0, -0.75, -0.5]]
    assert set(xtb.as_properties(result)) == {"totalEnergy"}

    printed = GFNFF.partition("TOTAL")[0]  # it stopped before the end
    with pytest.raises(RpcError) as failure:
        xtb.run(convert.to_rdkit(read("O")), job(), task="opt", gfn="ff")
    assert failure.value.data["code"] == "ENGINE_FAILED" and failure.value.data["program"] == "GFN-FF"


# What xtb 6.8.0 prints for water with its force field, for which it writes no xtbout.json (gfnff_lists.json instead).
GFNFF_OUT = """ * xtb version 6.8.0 (103e542) compiled by 'conda@localhost' on 2026-06-11

          | TOTAL ENERGY               -0.327611003821 Eh   |
          | GRADIENT NORM               0.021853177205 Eh/a |

   *** GEOMETRY OPTIMIZATION CONVERGED AFTER 5 ITERATIONS ***

          | TOTAL ENERGY               -0.327656099555 Eh   |
          | GRADIENT NORM               0.000028183821 Eh/a |
"""


def test_the_force_fields_energy_is_read_from_what_xtb_prints(tmp_path: Path) -> None:
    """Audit round 60: the app waited for xtbout.json, so that GFN-FF failed for every molecule."""
    (tmp_path / "xtbopt.xyz").write_text("1\n energy: -0.3\nO 0.1 0.2 0.3\n", encoding="utf-8")
    result = xtb._parse(tmp_path, GFNFF_OUT, "ff")
    assert result is not None
    assert (result.method, result.version, result.energy_hartree) == ("GFN-FF", "6.8.0 (103e542)", pytest.approx(-0.327656099555))
    assert result.coordinates == [[0.1, 0.2, 0.3]]
    assert (result.homo_ev, result.gap_ev, result.charges) == (None, None, [])


@pytest.mark.parametrize("gfn", ["2", "ff"])
def test_a_run_without_results_has_none(tmp_path: Path, gfn: str) -> None:
    assert xtb._parse(tmp_path, "nothing of use", gfn) is None


OFFERED = MinimizeParams.model_fields["method"].annotation.__args__


@pytest.mark.parametrize("method", OFFERED)
def test_every_method_offered_minimises_a_molecule(method: str) -> None:
    if method.startswith("GFN") and not xtb.available():
        pytest.skip("xtb is not on this platform")
    heard: list[str] = []
    out = minimize.run(MinimizeParams(molecule=convert.parse("smiles", "CO")[0], method=method), JobContext("job", lambda *event: heard.append(str(event))))
    used = method if method != "auto" else "MMFF94"
    assert out["converged"], out
    assert (out["forceField"], out["hamiltonian"]) == ((None, used) if used == "GFN2-xTB" else (used, None))
    assert out["properties"]["potentialEnergy"]["method"] == used
    assert heard and not any("GFNff" in event for event in heard)


def test_the_simulate_view_offers_the_methods_the_engine_has() -> None:
    view = (Path(__file__).parents[3] / "ui/src/features/simulate/SimulateView.tsx").read_text(encoding="utf-8")
    offered = view.split("const METHODS = [", 1)[1].split("]", 1)[0]
    assert tuple(name.strip().strip('"') for name in offered.split(",")) == OFFERED


@pytest.mark.skipif(not xtb.available(), reason="xtb is not on this platform")
def test_a_force_field_of_xtb_is_named_where_it_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(xtb, "run_process", lambda *_a, **_k: (1, "it went wrong"))
    with pytest.raises(RpcError) as caught:
        minimize.run(MinimizeParams(molecule=convert.parse("smiles", "O")[0], method="GFN-FF"), JobContext("job"))
    assert caught.value.data["code"] == "ENGINE_FAILED" and caught.value.data["program"] == "GFN-FF"
