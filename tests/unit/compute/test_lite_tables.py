"""The web edition's tables are the desktop engine's.

MoleculeForge Lite reads bond lengths, angles, the bonds MMFF94 lacks and RDKit's atomic data from a file that
scripts/gen_lite_tables.py writes. A table changed here and not written there makes the two editions disagree without a word.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[3] / "scripts" / "gen_lite_tables.py"


def test_the_generated_tables_are_up_to_date() -> None:
    spec = importlib.util.spec_from_file_location("gen_lite_tables", SCRIPT)
    assert spec is not None and spec.loader is not None
    tables = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(tables)
    # Line by line: a difference names its table instead of printing the whole file.
    for wanted, found in zip(tables.render().splitlines(), tables.OUT.read_text(encoding="utf-8").splitlines(), strict=True):
        name = wanted.split("=")[0].strip()
        assert found == wanted, f"{name}: run scripts/gen_lite_tables.py"
