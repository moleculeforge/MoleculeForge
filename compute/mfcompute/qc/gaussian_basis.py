"""Gaussian's own definitions of the Pople basis sets for gallium to krypton.

PySCF's basis library follows the Basis Set Exchange, whose 6-31G family for Ga–Kr is the 2001 basis of
Rassolov, Ratner, Pople, Redfern and Curtiss. Gaussian 16 (and the CCCBDB reference data, computed with
it) uses the older Binning–Curtiss basis there, plus its own diffuse and 3-21G* polarisation functions.
Total energies differ by about 2 Eh between the two, so a calculation meant to match Gaussian has to use
Gaussian's definitions. With these, Hartree–Fock energies of GaCl3, GeH4, AsH3, H2Se, HBr and Kr agree
with CCCBDB's Gaussian values to 3e-6 Eh or better (tests/chem-validation/test_gaussian_parity.py):

* 6-31G: the Binning–Curtiss [6s4p1d] basis (R. C. Binning Jr. and L. A. Curtiss, J. Comput. Chem. 11,
  1206 (1990)), with Cartesian (6D) d functions as Gaussian uses for the 6-31G family; data from the
  Basis Set Exchange 0.12 ("Binning/Curtiss 641", B. P. Pritchard et al., J. Chem. Inf. Model. 59, 4814
  (2019); BSD-3-Clause, LICENSES/adapted/basis_set_exchange-0.12).
* 6-31G(d) and 6-31G(d,p): plus the Binning–Curtiss d polarisation shell.
* 6-31+G(d), 6-31+G(d,p), 6-31++G(d,p): plus one diffuse sp shell. Gaussian's exponents were identified
  from CCCBDB energies, where each reproduces the reference to 1e-6 Eh and a change of 0.1 % in the
  exponent does not.
* 3-21G*: the 3-21G basis plus one Cartesian d shell, identified the same way.

For K and Ca, PySCF's 6-31G(d) d exponent (0.2) is a placeholder; Gaussian's, identified the same way
from two molecules each (KCl and KF; CaCl2 and CaF2, all within 6e-7 Eh), are K 0.235 and Ca 0.216.
For Sc–Zn, Gaussian's 6-31G(d) adds pure (7F) f functions while keeping Cartesian (6D) d; PySCF applies
one convention to all shells, so this engine uses 10F there and exported Gaussian inputs say so (6D 10F).
Combinations that were not checked against Gaussian carry a warning in the results (``unverified``).
Elements beyond Kr have no Pople basis in Gaussian except STO-3G, 3-21G and (for I) 6-311G.
"""

from __future__ import annotations

from typing import Any

GA_KR = ("Ga", "Ge", "As", "Se", "Br", "Kr")

# Binning–Curtiss 641 contracted shells, [l, [exponent, coefficient], ...] in PySCF's format.
BC641: dict[str, list[list[Any]]] = {
    "Ga": [
        [0, [457600.0, 0.000221], [68470.0, 0.001722], [15590.0, 0.008866], [4450.0, 0.035919], [1472.0, 0.11446], [541.3, 0.28163], [214.8, 0.4481], [88.81, 0.29552]],
        [0, [27.18, 0.48025], [11.54, 1.1478]],
        [0, [3.303, 1.0]],
        [0, [1.334, 1.0]],
        [0, [0.1947, 1.0]],
        [0, [0.07158, 1.0]],
        [1, [3274.0, 0.001474], [765.4, 0.01327], [241.6, 0.065384], [89.39, 0.22961], [36.36, 0.39929], [15.6, 0.43593]],
        [1, [6.472, 0.26105], [2.748, 0.48347], [1.09, 0.28721]],
        [1, [0.2202, 1.0]],
        [1, [0.0613, 1.0]],
        [2, [59.66, 0.03196], [17.1, 0.16358], [6.03, 0.3672], [2.171, 0.45704], [0.6844, 0.30477]],
    ],
    "Ge": [
        [0, [489000.0, 0.000222], [73100.0, 0.001728], [16640.0, 0.00895], [4742.0, 0.035905], [1569.0, 0.11284], [577.0, 0.28748], [229.0, 0.43449], [94.81, 0.30683]],
        [0, [29.22, 0.47759], [12.45, 1.11445]],
        [0, [3.642, 1.0]],
        [0, [1.502, 1.0]],
        [0, [0.2462, 1.0]],
        [0, [0.09209, 1.0]],
        [1, [3596.0, 0.001442], [843.7, 0.012442], [266.2, 0.064694], [98.28, 0.218665], [39.93, 0.39335], [17.14, 0.43453]],
        [1, [7.157, 0.249975], [3.068, 0.46938], [1.246, 0.28896]],
        [1, [0.2795, 1.0]],
        [1, [0.0834, 1.0]],
        [2, [70.18, 0.02877], [20.07, 0.15525], [7.059, 0.36814], [2.553, 0.46578], [0.8301, 0.28648]],
    ],
    "As": [
        [0, [526200.0, 0.00022], [78310.0, 0.00172], [17800.0, 0.00889], [5070.0, 0.03535], [1677.0, 0.11226], [617.0, 0.28625], [245.0, 0.43406], [101.5, 0.3088]],
        [0, [31.39, 0.47299], [13.43, 1.12375]],
        [0, [4.0, 1.0]],
        [0, [1.683, 1.0]],
        [0, [0.3003, 1.0]],
        [0, [0.1137, 1.0]],
        [1, [3909.0, 0.00133], [924.0, 0.0114], [291.8, 0.05981], [107.5, 0.20511], [43.62, 0.37432], [18.73, 0.42141]],
        [1, [7.841, 0.21901], [3.391, 0.42955], [1.405, 0.264]],
        [1, [0.3441, 1.0]],
        [1, [0.1068, 1.0]],
        [2, [81.59, 0.02558], [23.26, 0.14492], [8.148, 0.36044], [2.954, 0.46255], [0.9827, 0.26813]],
    ],
    "Se": [
        [0, [560600.0, 0.00022], [84010.0, 0.0017], [19030.0, 0.00883], [5419.0, 0.03508], [1792.0, 0.11266], [659.5, 0.28471], [262.0, 0.43348], [108.6, 0.3114]],
        [0, [33.66, 0.46823], [14.45, 1.09261]],
        [0, [4.378, 1.0]],
        [0, [1.876, 1.0]],
        [0, [0.3592, 1.0]],
        [0, [0.1367, 1.0]],
        [1, [4114.0, 0.00117], [980.4, 0.00985], [310.7, 0.05177], [114.2, 0.17869], [46.26, 0.32504], [19.87, 0.36089]],
        [1, [8.309, 0.21488], [3.598, 0.39629], [1.522, 0.22508]],
        [1, [0.4032, 1.0]],
        [1, [0.1231, 1.0]],
        [2, [94.03, 0.02063], [26.79, 0.12227], [9.336, 0.31972], [3.383, 0.41738], [1.145, 0.23184]],
    ],
    "Br": [
        [0, [574300.0, 0.00022], [89070.0, 0.001687], [20210.0, 0.008746], [5736.0, 0.035597], [1899.0, 0.11352], [698.7, 0.27973], [277.8, 0.44938], [115.2, 0.30023]],
        [0, [35.97, 0.45726], [15.5, 1.22978]],
        [0, [4.771, 1.0]],
        [0, [2.077, 1.0]],
        [0, [0.4211, 1.0]],
        [0, [0.161, 1.0]],
        [1, [4406.0, 0.001377], [1042.0, 0.012207], [332.1, 0.06019], [121.9, 0.2237], [49.24, 0.40047], [21.16, 0.44458]],
        [1, [8.836, 0.27245], [3.829, 0.49469], [1.643, 0.25684]],
        [1, [0.465, 1.0]],
        [1, [0.1427, 1.0]],
        [2, [108.4, 0.021521], [30.71, 0.13376], [10.66, 0.36673], [3.851, 0.49037], [1.317, 0.26749]],
    ],
    "Kr": [
        [0, [605700.0, 0.00023], [90300.0, 0.001743], [20920.0, 0.009046], [5889.0, 0.036901], [1950.0, 0.11743], [718.2, 0.28617], [285.4, 0.45408], [118.6, 0.28501]],
        [0, [38.16, 0.46465], [16.45, 1.24448]],
        [0, [5.211, 1.0]],
        [0, [2.291, 1.0]],
        [0, [0.4837, 1.0]],
        [0, [0.1855, 1.0]],
        [1, [4678.0, 0.001344], [1120.0, 0.011821], [357.1, 0.058277], [131.4, 0.21854], [52.86, 0.39757], [22.7, 0.44119]],
        [1, [9.547, 0.26887], [4.167, 0.49381], [1.811, 0.25069]],
        [1, [0.5337, 1.0]],
        [1, [0.1654, 1.0]],
        [2, [125.6, 0.015695], [35.31, 0.10301], [12.15, 0.29968], [4.35, 0.41171], [1.494, 0.21548]],
    ],
}

# Binning–Curtiss d polarisation exponents (6-31G(d)).
BC641_D = {"Ga": 0.141, "Ge": 0.202, "As": 0.273, "Se": 0.315, "Br": 0.338, "Kr": 0.318}

# Gaussian's diffuse sp exponents for 6-31+G (identified from CCCBDB; Ga and Se pending data).
DIFFUSE_SP = {"Ge": 0.023, "As": 0.026, "Br": 0.035, "Kr": 0.040}

# Gaussian's 3-21G* d exponents for Ga–Kr (identified from CCCBDB).
D_321 = {"Ga": 0.207, "Ge": 0.246, "As": 0.293, "Se": 0.338, "Br": 0.389, "Kr": 0.443}

# Gaussian's 6-31G(d) d exponents for K and Ca (identified from CCCBDB; PySCF has 0.2 for both).
KCA_D = {"K": 0.235, "Ca": 0.216}

_SIX_31 = {"6-31G": (False, False), "6-31G(d)": (True, False), "6-31G(d,p)": (True, False),
           "6-31+G(d)": (True, True), "6-31+G(d,p)": (True, True), "6-31++G(d,p)": (True, True)}


def element_basis(keyword: str, symbol: str) -> list[list[Any]] | None:
    """Gaussian's basis for ``symbol`` under the Gaussian basis name ``keyword``, where it differs from
    PySCF's library; None where PySCF's own definition is Gaussian's (or no Gaussian definition is known)."""
    if symbol in KCA_D:
        if keyword in ("6-31G(d)", "6-31G(d,p)"):
            from pyscf import gto

            return [*gto.basis.load("6-31g", symbol), [2, [KCA_D[symbol], 1.0]]]
        return None
    if symbol not in GA_KR:
        return None
    if keyword in _SIX_31:
        polarised, diffuse = _SIX_31[keyword]
        if diffuse and symbol not in DIFFUSE_SP:
            return None
        shells = [list(s) for s in BC641[symbol]]
        if polarised:
            shells.append([2, [BC641_D[symbol], 1.0]])
        if diffuse:
            a = DIFFUSE_SP[symbol]
            shells += [[0, [a, 1.0]], [1, [a, 1.0]]]
        return shells
    if keyword == "3-21G*":
        from pyscf import gto

        return [*gto.basis.load("3-21g", symbol), [2, [D_321[symbol], 1.0]]]
    return None


# Basis sets checked against Gaussian (CCCBDB Hartree–Fock energies within 2e-5 Eh) for elements past Ar.
_POPLE = ("STO-3G", "3-21G", "3-21G*", "6-31G", "6-31G(d)", "6-31G(d,p)", "6-311G", "6-311G(d)", "6-311G(d,p)")
VERIFIED: dict[str, set[str]] = {el: set(_POPLE) for el in GA_KR}
for _el in DIFFUSE_SP:
    VERIFIED[_el] |= {"6-31+G(d)", "6-31+G(d,p)", "6-31++G(d,p)"}
for _el in KCA_D:
    VERIFIED[_el] = set(_POPLE) - {"3-21G*"}
for _el in ("Sc", "Ti", "V", "Cr", "Mn", "Fe", "Co", "Ni", "Cu", "Zn"):
    VERIFIED[_el] = {"STO-3G", "3-21G", "3-21G*", "6-31G"}
TRANSITION_3D = ("Sc", "Ti", "V", "Cr", "Mn", "Fe", "Co", "Ni", "Cu", "Zn")


def unverified(keyword: str, symbols: list[str]) -> list[str]:
    """Elements past Ar whose Pople basis under ``keyword`` was not checked against Gaussian's."""
    from pyscf.data import elements

    if not keyword.startswith(("6-31", "3-21", "STO-3G")):
        return []
    return [sym for sym in sorted(set(symbols)) if elements.charge(sym) > 18 and keyword not in VERIFIED.get(sym, set())]


def warning(keyword: str, symbols: list[str]) -> str | None:
    """A sentence for the results when the basis may differ from Gaussian's for some elements."""
    missing = unverified(keyword, symbols)
    if not missing:
        return None
    f_shell = [sym for sym in missing if sym in TRANSITION_3D and keyword.startswith("6-31") and keyword != "6-31G"]
    text = (f"{keyword} for {', '.join(missing)} was not checked against Gaussian's definition; "
            f"energies may differ from a Gaussian run by 1e-4 to 1e-2 Eh")
    if f_shell:
        text += (f" ({', '.join(f_shell)}: Gaussian uses pure 7F f functions with this basis, this calculation "
                 f"Cartesian 10F, as an exported Gaussian input states with 6D 10F)")
    return text
