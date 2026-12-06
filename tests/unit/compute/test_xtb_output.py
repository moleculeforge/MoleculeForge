"""xtb's JSON output as the sidecar reads it (sim/xtb.py), including what xtb writes on Windows."""

from __future__ import annotations

from pathlib import Path

import pytest

from mfcompute.sim import xtb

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
