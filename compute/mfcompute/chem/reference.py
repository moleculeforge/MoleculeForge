"""Reference geometry for repair reports.

Bond-length ranges (Å) are those of common fragments in Allen et al., "Tables of bond lengths determined by X-ray and
neutron diffraction", J. Chem. Soc., Perkin Trans. 2 (1987) S1–S19, and gas-phase microwave and electron-diffraction
values from the CRC Handbook (section 9). Angles follow Gillespie & Hargittai, "The VSEPR Model of Molecular Geometry":
heavier atoms with lone pairs have smaller ones, and the ranges hold those in five-membered rings.
"""

from __future__ import annotations

from dataclasses import dataclass

from rdkit import Chem

from ..data import elements


@dataclass(frozen=True)
class BondRef:
    typical: float
    low: float
    high: float
    source: str = "Allen et al. 1987 / CRC Handbook"


# Keyed by alphabetically sorted element pair and bond order.
BOND_REFS: dict[tuple[str, str, str], BondRef] = {
    ("C", "H", "single"): BondRef(1.09, 1.05, 1.12),
    ("C", "C", "single"): BondRef(1.53, 1.45, 1.58),
    ("C", "C", "double"): BondRef(1.33, 1.30, 1.36),
    ("C", "C", "triple"): BondRef(1.20, 1.17, 1.22),
    ("C", "C", "aromatic"): BondRef(1.39, 1.36, 1.42),
    ("C", "N", "single"): BondRef(1.47, 1.33, 1.50),
    ("C", "N", "double"): BondRef(1.28, 1.25, 1.31),
    ("C", "N", "triple"): BondRef(1.15, 1.13, 1.17),
    ("C", "N", "aromatic"): BondRef(1.34, 1.31, 1.39),
    ("C", "O", "single"): BondRef(1.43, 1.30, 1.47),
    ("C", "O", "double"): BondRef(1.21, 1.15, 1.25),
    ("C", "O", "aromatic"): BondRef(1.36, 1.33, 1.39),
    ("C", "S", "single"): BondRef(1.82, 1.74, 1.86),
    ("C", "S", "double"): BondRef(1.67, 1.59, 1.71),
    ("C", "S", "aromatic"): BondRef(1.71, 1.68, 1.75),
    ("C", "F", "single"): BondRef(1.36, 1.32, 1.40),
    ("C", "Cl", "single"): BondRef(1.76, 1.71, 1.80),
    ("Br", "C", "single"): BondRef(1.94, 1.88, 1.98),
    ("C", "I", "single"): BondRef(2.14, 2.08, 2.18),
    ("H", "N", "single"): BondRef(1.01, 0.98, 1.04),
    ("H", "O", "single"): BondRef(0.96, 0.93, 0.99),
    ("H", "S", "single"): BondRef(1.34, 1.32, 1.37),
    ("H", "P", "single"): BondRef(1.42, 1.38, 1.45),
    ("H", "Si", "single"): BondRef(1.48, 1.46, 1.50),
    ("B", "H", "single"): BondRef(1.19, 1.15, 1.22),
    ("H", "H", "single"): BondRef(0.74, 0.72, 0.76),
    ("F", "H", "single"): BondRef(0.92, 0.90, 0.94),
    ("Cl", "H", "single"): BondRef(1.27, 1.26, 1.30),
    ("Br", "H", "single"): BondRef(1.41, 1.40, 1.44),
    ("H", "I", "single"): BondRef(1.61, 1.59, 1.64),
    ("N", "N", "single"): BondRef(1.43, 1.38, 1.47),
    ("N", "N", "double"): BondRef(1.24, 1.21, 1.27),
    ("N", "N", "triple"): BondRef(1.10, 1.08, 1.12),
    ("N", "N", "aromatic"): BondRef(1.34, 1.30, 1.38),
    ("N", "O", "single"): BondRef(1.40, 1.36, 1.45),
    ("N", "O", "double"): BondRef(1.21, 1.18, 1.25),
    ("N", "O", "aromatic"): BondRef(1.38, 1.34, 1.42),
    ("O", "O", "single"): BondRef(1.47, 1.44, 1.50),
    ("O", "O", "double"): BondRef(1.21, 1.20, 1.23),
    ("O", "P", "single"): BondRef(1.60, 1.55, 1.65),
    ("O", "P", "double"): BondRef(1.48, 1.44, 1.52),
    ("O", "S", "single"): BondRef(1.58, 1.52, 1.64),
    ("O", "S", "double"): BondRef(1.44, 1.41, 1.50),
    ("S", "S", "single"): BondRef(2.05, 2.01, 2.09),
    ("C", "P", "single"): BondRef(1.84, 1.79, 1.88),
    ("C", "Si", "single"): BondRef(1.87, 1.84, 1.90),
    ("N", "S", "single"): BondRef(1.65, 1.60, 1.70),
    ("N", "S", "double"): BondRef(1.53, 1.50, 1.64),
    ("N", "P", "double"): BondRef(1.57, 1.54, 1.62),
    ("B", "N", "single"): BondRef(1.45, 1.40, 1.66),
    ("F", "N", "single"): BondRef(1.37, 1.33, 1.42),
    ("F", "O", "single"): BondRef(1.41, 1.38, 1.45),
    ("F", "F", "single"): BondRef(1.41, 1.39, 1.43),
    ("Cl", "O", "single"): BondRef(1.68, 1.62, 1.72),
    ("Cl", "O", "double"): BondRef(1.43, 1.40, 1.50),
}

#: Double bonds of a carbon or nitrogen that has two: those of CO₂, a carbodiimide or an azide are shorter than others.
CUMULATED: dict[tuple[str, str], BondRef] = {
    ("C", "C"): BondRef(1.31, 1.28, 1.33),
    ("C", "N"): BondRef(1.21, 1.16, 1.31),
    ("C", "O"): BondRef(1.16, 1.15, 1.18),
    ("C", "S"): BondRef(1.56, 1.55, 1.60),
    ("N", "N"): BondRef(1.13, 1.11, 1.25),
    ("N", "O"): BondRef(1.18, 1.15, 1.20),
}

#: How far outside its range (as a share of it) a bond may lie, and an angle (degrees), before the report marks it.
BOND_MARGIN = 0.05
ANGLE_MARGIN = 2.0

FIRST_ROW = {"B", "C", "N", "O", "F"}

#: VSEPR class: ideal angle, and the range for atoms up to fluorine and for heavier ones (degrees). The classes with more
#: than one ideal angle (AX5, AX6, AX4E …) are left out, and metals have none. The web edition takes these tables from here
#: (scripts/gen_lite_tables.py).
VSEPR_ANGLES: dict[str, tuple[float, tuple[float, float], tuple[float, float]]] = {
    "AX2": (180.0, (165.0, 180.0), (165.0, 180.0)),
    "AX2E": (117.0, (100.0, 137.0), (85.0, 125.0)),
    "AX2E2": (104.5, (94.0, 125.0), (84.0, 110.0)),
    "AX2E3": (180.0, (165.0, 180.0), (165.0, 180.0)),
    "AX3": (120.0, (102.0, 138.0), (102.0, 138.0)),
    "AX3E": (107.0, (98.0, 120.0), (85.0, 112.0)),
    "AX4": (109.47, (93.0, 127.0), (93.0, 127.0)),
}


def bond_reference(el_a: str, el_b: str, order: str, *, cumulated: bool = False, anion: bool = False) -> BondRef:
    """The expected length of a bond. ``anion``: a bond drawn single to an anion whose charge is shared, as in a
    carboxylate, a nitro group or perchlorate; it lies between a double and a single one."""
    a, b = sorted((el_a, el_b))
    if cumulated and order == "double" and (a, b) in CUMULATED:
        return CUMULATED[a, b]
    if anion:
        double, single = bond_reference(a, b, "double"), bond_reference(a, b, "single")
        return BondRef(round((double.typical + single.typical) / 2, 3), double.low, single.high, single.source)
    ref = BOND_REFS.get((a, b, order))
    if ref is not None:
        return ref
    expected = elements.expected_bond_length(el_a, el_b, order)
    if elements.is_metal(a) or elements.is_metal(b):
        return BondRef(round(expected, 3), round(expected * 0.85, 3), round(expected * 1.15, 3), "Pyykkö covalent radii")
    # Schomaker and Stevenson (1941): the more polar a bond, the shorter (Si–F 1.55 Å, where the radii add up to 1.80);
    # hydrogen's radius is fitted to such bonds already.
    chi = [elements.get(symbol=s)["electronegativityPauling"]["value"] for s in (a, b)]
    if order == "single" and "H" not in (a, b) and None not in chi:
        expected -= 0.09 * abs(chi[0] - chi[1])
    return BondRef(round(expected, 3), round(expected * 0.95, 3), round(expected * 1.05, 3), "Pyykkö covalent radii")


BOND_SIGN = {"single": "–", "double": "=", "triple": "≡", "aromatic": "–"}


def bond_order(bond: Chem.Bond) -> str:
    return "aromatic" if bond.GetIsAromatic() else {2.0: "double", 3.0: "triple"}.get(bond.GetBondTypeAsDouble(), "single")


def bond_type(bond: Chem.Bond) -> tuple[str, bool, BondRef]:
    """How the report names a bond, whether it is aromatic, and its expected length. A double bond of an atom with two shows
    that (``=C=O``); one drawn single to an anion whose charge is shared shows the charge (``N–O⁻`` in a nitro group)."""
    order = bond_order(bond)
    ends = sorted((bond.GetBeginAtom(), bond.GetEndAtom()), key=lambda a: str(a.GetSymbol()))
    a, b = (str(x.GetSymbol()) for x in ends)
    if order == "double" and (a, b) in CUMULATED:
        for x in ends:
            if x.GetAtomicNum() in (6, 7) and x.GetDegree() == 2 and all(n.GetBondType() == Chem.BondType.DOUBLE for n in x.GetBonds()):
                return f"={x.GetSymbol()}={bond.GetOtherAtom(x).GetSymbol()}", False, bond_reference(a, b, order, cumulated=True)
    anion = [x for x in ends if x.GetFormalCharge() < 0 and x.GetDegree() == 1]
    if order == "single" and len(anion) == 1:
        centre = bond.GetOtherAtom(anion[0])
        if centre.GetFormalCharge() > 0 or any(bond_order(x) != "single" for x in centre.GetBonds()):
            return f"{centre.GetSymbol()}–{anion[0].GetSymbol()}⁻", False, bond_reference(a, b, order, anion=True)
    return f"{a}{BOND_SIGN[order]}{b}", order == "aromatic", bond_reference(a, b, order)


def vsepr_class(steric_bonds: int, lone_pairs: int) -> str:
    return f"AX{steric_bonds}" + (f"E{lone_pairs}" if lone_pairs == 1 else (f"E{lone_pairs}" if lone_pairs > 1 else "")).replace("E1", "E")


def angle_reference(element: str, vsepr: str, *, soft: bool = False) -> tuple[float, float, float] | None:
    """Ideal angle and range at an atom, or None for a class with several ideal angles. ``soft``: an oxygen at a heavier
    atom (a siloxane's) or the nitrogen of an isocyanate, which bend anywhere up to straight."""
    known = VSEPR_ANGLES.get(vsepr)
    if known is None:
        return None
    ideal, light, heavy = known
    low, high = light if element in FIRST_ROW else heavy
    return ideal, low, 180.0 if soft else high
