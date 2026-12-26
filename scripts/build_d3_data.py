"""Build compute/mfcompute/qc/data/d3.npz from the s-dftd3 sources (Grimme's D3 reference data).

The data are those of the original DFT-D3 (Grimme, Antony, Ehrlich and Krieg, J. Chem. Phys. 132,
154104 (2010); Grimme, Ehrlich and Goerigk, J. Comput. Chem. 32, 1456 (2011)) as s-dftd3 distributes
them under the LGPL-3.0-or-later (LICENSES/adapted/s-dftd3-1.7.0), with mctc-lib 0.7.0's covalent radii
(Apache-2.0, LICENSES/adapted/mctc-lib-0.7.0). Run with those two source trees, read as text:

    python3 scripts/build_d3_data.py path/to/simple-dftd3 path/to/mctc-lib

It reads reference.f90 (C6 references and their coordination numbers), data/r4r2.f90, data/vdwrad.f90,
param.f90 (damping parameters) from s-dftd3 and data/covrad.f90 from mctc-lib.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import numpy as np

MAX_ELEM = 103  # elements with D3 reference data
MAX_REF = 7
BOHR_PER_ANGSTROM = 1.0 / 0.52917721090380  # mctc-lib's aatoau


def _numbers(text: str) -> list[float]:
    return [float(v) for v in re.findall(r"[-+]?\d+\.\d+(?:[eEdD][-+]?\d+)?(?=_wp)", text)]


def _block(text: str, start: str, end: str) -> str:
    i = text.index(start)
    return text[i:text.index(end, i)]


def main(sdftd3: Path, mctc: Path) -> None:
    src = sdftd3 / "src" / "dftd3"
    reference = (src / "reference.f90").read_text(encoding="utf-8")
    nref_text = _block(reference, "number_of_references(max_elem) = [", "]")
    nref = [int(v) for v in re.findall(r"\b\d+\b", nref_text.split("=", 1)[1])]
    assert len(nref) == MAX_ELEM, len(nref)
    ref_cn = np.array(_numbers(_block(reference, "reference_cn(max_ref, max_elem)", "[max_ref, max_elem]")))
    ref_cn = ref_cn.reshape(MAX_ELEM, MAX_REF)  # Fortran (max_ref, max_elem), column-major
    c6_text = _block(reference, "pure subroutine copy_c6", "end subroutine copy_c6")
    values: list[float] = []
    for chunk in re.finditer(r"c6ab_view\((\d+):(\d+)\) = \[(.*?)\]", c6_text, re.S):
        lo, hi = int(chunk.group(1)), int(chunk.group(2))
        nums = [float(v) for v in re.findall(r"[-+]?\d+(?:\.\d*)?(?=_wp)", chunk.group(3))]
        assert len(nums) == hi - lo + 1, (lo, hi, len(nums))
        if len(values) < hi:
            values.extend([0.0] * (hi - len(values)))
        values[lo - 1:hi] = nums
    npair = MAX_ELEM * (MAX_ELEM + 1) // 2
    flat = np.zeros(MAX_REF * MAX_REF * npair)
    flat[:len(values)] = values
    c6 = flat.reshape(npair, MAX_REF, MAX_REF)  # [pair, jref, iref] in C order from Fortran (iref, jref, pair)
    c6 = np.ascontiguousarray(c6.transpose(0, 2, 1))  # [pair, iref, jref]

    r4r2 = np.array(_numbers(_block((src / "data" / "r4r2.f90").read_text(encoding="utf-8"),
                                    "r4_over_r2(max_elem) = [", "]")))
    vdw = np.array(_numbers(_block((src / "data" / "vdwrad.f90").read_text(encoding="utf-8"),
                                   "vdwrad(max_elem*(1+max_elem)/2) = aatoau * [", "]"))) * BOHR_PER_ANGSTROM
    assert vdw.size == npair, vdw.size
    cov = np.array(_numbers(_block((mctc / "src" / "mctc" / "data" / "covrad.f90").read_text(encoding="utf-8"),
                                   "covalent_rad_2009(max_elem) = aatoau * [", "]"))) * BOHR_PER_ANGSTROM

    params = _damping_parameters((src / "param.f90").read_text(encoding="utf-8"))
    out = Path(__file__).resolve().parents[1] / "compute" / "mfcompute" / "qc" / "data" / "d3.npz"
    out.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(out, nref=np.array(nref, dtype=np.int8), ref_cn=ref_cn, c6=c6.astype(np.float64),
                        r4r2=r4r2, vdw=vdw, rcov=cov * 4.0 / 3.0, params=np.array(json.dumps(params, sort_keys=True)))
    print(f"wrote {out} ({out.stat().st_size} bytes): {len(params)} parameter sets")


def _damping_parameters(text: str) -> dict[str, dict[str, dict[str, float]]]:
    """{functional alias: {"bj": {...}, "zero": {...}}} from param.f90."""
    names: dict[str, list[str]] = {}
    for m in re.finditer(r'case\(("[^)]*)\); id = (p_\w+)', text):
        for alias in re.findall(r'"([^"]+)"', m.group(1)):
            names.setdefault(m.group(2), []).append(alias)
    out: dict[str, dict[str, dict[str, float]]] = {}
    for kind, sub in (("bj", "get_rational_damping"), ("zero", "get_zero_damping")):
        body = re.search(rf"subroutine {sub}\(.*?end subroutine {sub}", text, re.S)
        assert body is not None
        for case in re.finditer(r"case\(([^)]*)\)\s*\n\s*param = d3_param\(([^)]*)\)", body.group(0)):
            values = {k: float(v.replace("_wp", "")) for k, v in re.findall(r"(\w+)=([-0-9.eE]+)_wp", case.group(2))}
            for ident in (s.strip() for s in case.group(1).split(",")):
                for alias in names.get(ident, []):
                    out.setdefault(alias, {})[kind] = values
    return out


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
