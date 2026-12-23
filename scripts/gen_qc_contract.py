#!/usr/bin/env python3
"""Record the sidecar's real answers to the Quantum workspace's qc.* methods.

The interface checks every answer against zod schemas (ui/src/ipc/qc.ts) and refuses one that does not
fit, so a field renamed or retyped on one side alone leaves the screen without data. This script asks a
real sidecar, through the same JSON-RPC calls the app makes, for one answer of each shape:

* the catalogue (qc.catalog);
* a closed-shell energy with every property (frequencies, Raman, NMR, excited states, polarisability,
  all five charge schemes), an open-shell energy (unrestricted orbitals), an optimisation, a relaxed
  scan, a transition-state search and a reaction path (qc.run);
* an orbital on a coarse grid (qc.volume), a Gaussian input (qc.exportInput) and the results read from
  a Gaussian output file (qc.importOutput, tests/fixtures/gaussian-water.log);

and writes them, with the requests, to tests/fixtures/qc-contract.json. tests/unit/ui/qc-contract.test.ts
parses each answer with the interface's schema; tests/integration/compute/test_quantum.py replays the
requests and checks that the answers keep the recorded shape. Regenerate after changing an answer:

    compute/.venv/bin/python scripts/gen_qc_contract.py
"""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tests"))
from conftest import Sidecar  # noqa: E402

FIXTURE = ROOT / "tests" / "fixtures" / "qc-contract.json"
GAUSSIAN_LOG = ROOT / "tests" / "fixtures" / "gaussian-water.log"


def molecule(name: str, atoms: list[tuple[str, float, float, float]], bonds: list[tuple[int, int]]) -> dict[str, Any]:
    return {"id": name, "name": name,
            "atoms": [{"i": i, "el": el, "x": x, "y": y, "z": z} for i, (el, x, y, z) in enumerate(atoms)],
            "bonds": [{"a": a, "b": b, "order": "single"} for a, b in bonds]}


WATER = molecule("water", [("O", 0.0, 0.0, 0.1173), ("H", 0.0, 0.7572, -0.4692), ("H", 0.0, -0.7572, -0.4692)], [(0, 1), (0, 2)])
AMIDOGEN = molecule("amidogen", [("N", 0.0, 0.0, 0.1427), ("H", 0.0, 0.8018, -0.4995), ("H", 0.0, -0.8018, -0.4995)], [(0, 1), (0, 2)])
# HCN ⇌ HNC: a rough guess at the transition state, and the HF/STO-3G one found from it.
HCN_TS_GUESS = molecule("hcn-ts", [("C", 0.0, 0.0, 0.0), ("N", 1.18, 0.0, 0.0), ("H", 0.62, 1.12, 0.0)], [(0, 1), (0, 2)])
HCN_TS = molecule("hcn-ts", [("C", -0.00206, 0.12745, 0.0), ("N", 1.183858, -0.164543, 0.0), ("H", 0.618201, 1.157093, 0.0)],
                  [(0, 1), (0, 2)])

# Small basis sets keep the recording quick; the shapes do not depend on the level of theory.
REQUESTS: dict[str, dict[str, Any]] = {
    "energy": {
        "molecule": WATER,
        "settings": {"method": "B3LYP", "basis": "STO-3G"},
        "task": {"type": "energy", "frequencies": True, "raman": True, "nmr": True, "polarizability": True,
                 "excitedStates": {"states": 3}, "population": ["mulliken", "lowdin", "npa", "chelpg", "mk"]},
    },
    "openShell": {
        "molecule": AMIDOGEN,
        "settings": {"method": "HF", "basis": "STO-3G", "multiplicity": 2},
        "task": {"type": "energy", "population": ["mulliken"]},
    },
    "opt": {
        "molecule": WATER,
        "settings": {"method": "HF", "basis": "STO-3G"},
        "task": {"type": "opt"},
    },
    "scan": {
        "molecule": WATER,
        "settings": {"method": "HF", "basis": "STO-3G"},
        "task": {"type": "scan", "scan": {"coordinate": {"type": "distance", "atoms": [1, 2]}, "start": 0.95, "stop": 1.05, "steps": 2}},
    },
    "ts": {
        "molecule": HCN_TS_GUESS,
        "settings": {"method": "HF", "basis": "STO-3G"},
        "task": {"type": "ts", "frequencies": True},
    },
    "irc": {
        "molecule": HCN_TS,
        "settings": {"method": "HF", "basis": "STO-3G"},
        "task": {"type": "irc", "irc": {"maxPoints": 6, "stepSize": 0.2}},
    },
}


def record(sidecar: Sidecar) -> dict[str, Any]:
    out: dict[str, Any] = {"requests": REQUESTS, "catalog": sidecar.call("qc.catalog", {}), "results": {}}
    for name, request in REQUESTS.items():
        out["results"][name] = sidecar.call("qc.run", request, timeout=1800, job_id=f"contract-{name}")
    energy = out["results"]["energy"]
    out["volume"] = sidecar.call("qc.volume", {"checkpoint": energy["checkpoint"], "kind": "orbital", "orbital": energy["orbitals"]["homo"],
                                               "spacing": 1.0}, job_id="contract-volume")
    out["export"] = sidecar.call("qc.exportInput", {**REQUESTS["energy"], "title": "water"})
    out["imported"] = sidecar.call("qc.importOutput", {"text": GAUSSIAN_LOG.read_text(encoding="utf-8"), "name": "water.log"},
                                   job_id="contract-import")
    out["imported"]["molecule"]["id"] = "imported"  # differs from run to run, as does the time it was made
    out["imported"]["molecule"]["meta"]["created"] = "2026-12-23T00:00:00+00:00"
    return out


def main() -> int:
    with tempfile.TemporaryDirectory(prefix="mf-qc-contract-") as data:
        sidecar = Sidecar(Path(data))
        try:
            recorded = record(sidecar)
        finally:
            sidecar.close()
    if not recorded["catalog"]["available"]:
        print("PySCF is not installed here: nothing to record", file=sys.stderr)
        return 1
    FIXTURE.write_text(json.dumps(recorded, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"wrote {FIXTURE.relative_to(ROOT)} ({FIXTURE.stat().st_size // 1024} KiB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
