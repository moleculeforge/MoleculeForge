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
from . import diatomics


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
    ("C", "Se", "aromatic"): BondRef(1.86, 1.82, 1.91),
    ("C", "Te", "aromatic"): BondRef(2.06, 2.02, 2.12),
    ("C", "P", "aromatic"): BondRef(1.74, 1.71, 1.79),
    ("B", "C", "aromatic"): BondRef(1.51, 1.47, 1.55),
    ("N", "S", "aromatic"): BondRef(1.65, 1.60, 1.74),
    ("N", "Se", "aromatic"): BondRef(1.85, 1.78, 1.91),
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
    ("N", "N", "single"): BondRef(1.43, 1.33, 1.47),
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
    ("F", "N", "single"): BondRef(1.37, 1.33, 1.42),
    ("F", "O", "single"): BondRef(1.41, 1.38, 1.45),
    ("F", "F", "single"): BondRef(1.41, 1.39, 1.43),
    ("Cl", "O", "single"): BondRef(1.68, 1.62, 1.72),
    ("Cl", "O", "double"): BondRef(1.43, 1.40, 1.50),
    # Boron with three neighbours; for four see FOUR_ON_BORON.
    ("B", "F", "single"): BondRef(1.32, 1.29, 1.36),
    ("B", "Cl", "single"): BondRef(1.75, 1.72, 1.79),
    ("B", "Br", "single"): BondRef(1.90, 1.87, 1.94),
    ("B", "I", "single"): BondRef(2.12, 2.08, 2.16),
    ("B", "O", "single"): BondRef(1.37, 1.32, 1.41),
    ("B", "N", "single"): BondRef(1.42, 1.38, 1.46),
    ("B", "S", "single"): BondRef(1.80, 1.77, 1.86),
    ("B", "C", "single"): BondRef(1.57, 1.53, 1.61),
    ("B", "B", "single"): BondRef(1.71, 1.66, 1.77),
    ("B", "P", "single"): BondRef(1.89, 1.80, 1.98),
    ("B", "Si", "single"): BondRef(2.02, 1.97, 2.07),
    # Silicon and germanium.
    ("F", "Si", "single"): BondRef(1.58, 1.55, 1.63),
    ("Cl", "Si", "single"): BondRef(2.04, 2.01, 2.09),
    ("Br", "Si", "single"): BondRef(2.21, 2.18, 2.25),
    ("I", "Si", "single"): BondRef(2.46, 2.42, 2.50),
    ("O", "Si", "single"): BondRef(1.64, 1.58, 1.69),
    ("N", "Si", "single"): BondRef(1.74, 1.69, 1.79),
    ("S", "Si", "single"): BondRef(2.14, 2.10, 2.18),
    ("Si", "Si", "single"): BondRef(2.34, 2.31, 2.40),
    ("Ge", "H", "single"): BondRef(1.53, 1.51, 1.55),
    ("C", "Ge", "single"): BondRef(1.95, 1.91, 1.98),
    ("F", "Ge", "single"): BondRef(1.69, 1.66, 1.77),
    ("Cl", "Ge", "single"): BondRef(2.13, 2.09, 2.19),
    ("Br", "Ge", "single"): BondRef(2.29, 2.26, 2.34),
    ("Ge", "I", "single"): BondRef(2.51, 2.48, 2.56),
    ("Ge", "O", "single"): BondRef(1.77, 1.73, 1.82),
    ("Ge", "S", "single"): BondRef(2.22, 2.18, 2.26),
    ("Ge", "N", "single"): BondRef(1.84, 1.80, 1.89),
    ("Ge", "Ge", "single"): BondRef(2.42, 2.39, 2.48),
    # Phosphorus, arsenic and antimony.
    ("F", "P", "single"): BondRef(1.57, 1.52, 1.61),
    ("Cl", "P", "single"): BondRef(2.03, 1.98, 2.08),
    ("Br", "P", "single"): BondRef(2.22, 2.17, 2.27),
    ("I", "P", "single"): BondRef(2.44, 2.40, 2.49),
    ("N", "P", "single"): BondRef(1.68, 1.62, 1.74),
    ("P", "P", "single"): BondRef(2.22, 2.18, 2.27),
    ("P", "S", "single"): BondRef(2.08, 2.04, 2.13),
    ("As", "H", "single"): BondRef(1.51, 1.49, 1.54),
    ("As", "C", "single"): BondRef(1.95, 1.89, 1.99),
    ("As", "F", "single"): BondRef(1.71, 1.66, 1.74),
    ("As", "Cl", "single"): BondRef(2.17, 2.12, 2.24),
    ("As", "Br", "single"): BondRef(2.33, 2.29, 2.41),
    ("As", "I", "single"): BondRef(2.56, 2.51, 2.61),
    ("As", "O", "single"): BondRef(1.76, 1.69, 1.82),
    ("As", "N", "single"): BondRef(1.86, 1.81, 1.90),
    ("As", "S", "single"): BondRef(2.25, 2.20, 2.30),
    ("As", "As", "single"): BondRef(2.44, 2.40, 2.49),
    ("H", "Sb", "single"): BondRef(1.70, 1.68, 1.73),
    ("C", "Sb", "single"): BondRef(2.15, 2.10, 2.19),
    ("F", "Sb", "single"): BondRef(1.89, 1.84, 1.96),
    ("Cl", "Sb", "single"): BondRef(2.34, 2.30, 2.39),
    ("Br", "Sb", "single"): BondRef(2.50, 2.46, 2.55),
    ("I", "Sb", "single"): BondRef(2.72, 2.68, 2.76),
    ("O", "Sb", "single"): BondRef(1.96, 1.91, 2.02),
    ("Sb", "Sb", "single"): BondRef(2.83, 2.79, 2.87),
    # Sulfur, selenium and tellurium.
    ("F", "S", "single"): BondRef(1.58, 1.53, 1.65),
    ("Cl", "S", "single"): BondRef(2.02, 1.98, 2.09),
    ("Br", "S", "single"): BondRef(2.24, 2.20, 2.29),
    ("H", "Se", "single"): BondRef(1.47, 1.45, 1.49),
    ("C", "Se", "single"): BondRef(1.94, 1.88, 1.98),
    ("Se", "Se", "single"): BondRef(2.33, 2.30, 2.36),
    ("F", "Se", "single"): BondRef(1.73, 1.68, 1.78),
    ("Cl", "Se", "single"): BondRef(2.17, 2.13, 2.22),
    ("Br", "Se", "single"): BondRef(2.33, 2.29, 2.37),
    ("O", "Se", "single"): BondRef(1.74, 1.69, 1.82),
    ("N", "Se", "single"): BondRef(1.83, 1.78, 1.87),
    ("S", "Se", "single"): BondRef(2.19, 2.16, 2.23),
    ("H", "Te", "single"): BondRef(1.66, 1.64, 1.69),
    ("C", "Te", "single"): BondRef(2.14, 2.08, 2.17),
    ("Te", "Te", "single"): BondRef(2.70, 2.67, 2.75),
    ("F", "Te", "single"): BondRef(1.84, 1.80, 1.90),
    ("Cl", "Te", "single"): BondRef(2.34, 2.30, 2.39),
    ("Br", "Te", "single"): BondRef(2.50, 2.47, 2.55),
    ("O", "Te", "single"): BondRef(1.95, 1.89, 2.01),
    # Halogens with each other and with nitrogen.
    ("Cl", "Cl", "single"): BondRef(1.99, 1.97, 2.01),
    ("Br", "Br", "single"): BondRef(2.28, 2.26, 2.30),
    ("I", "I", "single"): BondRef(2.67, 2.64, 2.72),
    ("Cl", "F", "single"): BondRef(1.63, 1.59, 1.70),
    ("Br", "F", "single"): BondRef(1.76, 1.70, 1.82),
    ("F", "I", "single"): BondRef(1.89, 1.82, 1.98),
    ("Br", "Cl", "single"): BondRef(2.14, 2.11, 2.17),
    ("Cl", "I", "single"): BondRef(2.32, 2.29, 2.38),
    ("Br", "I", "single"): BondRef(2.47, 2.45, 2.52),
    ("Cl", "N", "single"): BondRef(1.74, 1.68, 1.78),
    ("Br", "N", "single"): BondRef(1.86, 1.80, 1.91),
    # Double bonds of the heavier elements.
    ("P", "S", "double"): BondRef(1.94, 1.90, 1.98),
    ("P", "Se", "double"): BondRef(2.10, 2.07, 2.14),
    ("As", "O", "double"): BondRef(1.65, 1.61, 1.69),
    ("As", "S", "double"): BondRef(2.09, 2.05, 2.13),
    ("O", "Se", "double"): BondRef(1.62, 1.57, 1.67),
    ("O", "Te", "double"): BondRef(1.83, 1.79, 1.87),
    ("C", "Se", "double"): BondRef(1.76, 1.69, 1.86),
    ("C", "P", "double"): BondRef(1.67, 1.64, 1.71),
    # Disilenes have 2.14 to 2.25; the others are B3LYP's (SiO₂ 1.510, H₂SiO 1.520, SiS₂ 1.926, H₂SiCH₂ 1.701, H₂SiNH 1.595, H₂SiPH 2.071,
    # GeO₂ 1.624, H₂GeO 1.642, GeS₂ 2.011, H₂GeS 2.035).
    ("O", "Si", "double"): BondRef(1.51, 1.49, 1.55),
    ("S", "Si", "double"): BondRef(1.94, 1.91, 1.98),
    ("C", "Si", "double"): BondRef(1.70, 1.68, 1.77),
    ("N", "Si", "double"): BondRef(1.60, 1.55, 1.63),
    ("P", "Si", "double"): BondRef(2.07, 2.04, 2.11),
    ("Si", "Si", "double"): BondRef(2.16, 2.12, 2.26),
    ("Ge", "O", "double"): BondRef(1.63, 1.61, 1.67),
    ("Ge", "S", "double"): BondRef(2.03, 2.00, 2.07),
    ("C", "Ge", "double"): BondRef(1.79, 1.76, 1.84),
}

#: A boron with four neighbours has no empty orbital left that the lone pairs of these could fill: its bonds are longer.
FOUR_ON_BORON: dict[tuple[str, str], BondRef] = {
    ("B", "H"): BondRef(1.22, 1.17, 1.26),
    ("B", "C"): BondRef(1.62, 1.57, 1.68),
    ("B", "N"): BondRef(1.60, 1.52, 1.67),
    ("B", "O"): BondRef(1.47, 1.42, 1.54),
    ("B", "F"): BondRef(1.39, 1.35, 1.44),
    ("B", "P"): BondRef(1.92, 1.88, 1.99),
    ("B", "S"): BondRef(1.92, 1.87, 1.97),
    ("B", "Cl"): BondRef(1.84, 1.80, 1.88),
    ("B", "Br"): BondRef(2.02, 1.97, 2.07),
    ("B", "I"): BondRef(2.24, 2.19, 2.29),
    ("B", "B"): BondRef(1.77, 1.70, 1.84),
}

#: The double bonds of a boron with two neighbours, by B3LYP: CH₃BO 1.205, HOBO 1.212, CH₃BS 1.610, CH₃BNCH₃ 1.238, CH₃BCH₂ 1.379.
TWO_ON_BORON: dict[tuple[str, str], BondRef] = {
    ("B", "O"): BondRef(1.21, 1.19, 1.24),
    ("B", "S"): BondRef(1.61, 1.58, 1.64),
    ("B", "N"): BondRef(1.24, 1.22, 1.29),
    ("B", "C"): BondRef(1.38, 1.35, 1.42),
}
#: And how much shorter its single bonds are than those of one with three (Å): HO–BO 1.324, F–BO 1.286, CH₃–BO 1.532.
CLOSER = 0.04

#: A carbon–carbon bond drawn single between two unsaturated atoms: 1.46 in butadiene, 1.49 in biphenyl, 1.38 in butadiyne, 1.36 to
#: 1.44 round a corrin or a porphyrin.
CONJUGATED = BondRef(1.46, 1.37, 1.51)
#: One in an aromatic ring, at an atom where another ring or a double bond sets out: 1.42 in naphthalene, 1.45 in 2-pyridone, 1.47
#: in perylene.
AT_A_JUNCTION = BondRef(1.42, 1.36, 1.48)
#: A carbon's bond to a nitrogen with four neighbours: 1.49 beside NH₃⁺, 1.50 beside the others, 1.51 in N(CH₃)₄⁺ (crystals).
AMMONIUM = BondRef(1.50, 1.47, 1.53)
#: The S–S bond between two sulfurs with oxygens: 2.14 in dithionate, 2.19 in disulfones, 2.21 in disulfite, 2.39 in dithionite.
BETWEEN_THIONYLS = BondRef(2.20, 2.12, 2.42)

#: Double bonds of a carbon or nitrogen that has two: those of CO₂, a carbodiimide or an azide are shorter than others.
CUMULATED: dict[tuple[str, str], BondRef] = {
    ("C", "C"): BondRef(1.31, 1.28, 1.33),
    ("C", "N"): BondRef(1.21, 1.16, 1.31),
    ("C", "O"): BondRef(1.16, 1.15, 1.18),
    ("C", "S"): BondRef(1.56, 1.55, 1.60),
    ("N", "N"): BondRef(1.13, 1.11, 1.25),
    ("N", "O"): BondRef(1.18, 1.15, 1.20),
}

#: Oxygen on a halogen or xenon: the length (Å) of a double bond, of a single one, and of a single one to a halogen with two
#: lone pairs or more. HOClO₃ has 1.41 and 1.64, HOCl 1.70, HOBr 1.83, HOI 1.99, XeO₄ 1.74. The bonds of an ion lie between
#: these as their order does (``_oxide``): ClO₄⁻ 1.45, ClO₃⁻ 1.49, ClO₂⁻ 1.56, BrO₄⁻ 1.61, BrO₃⁻ 1.65, BrO₂⁻ 1.72, IO₄⁻ 1.78.
OXIDES: dict[str, tuple[float, float, float]] = {"Cl": (1.41, 1.64, 1.70), "Br": (1.58, 1.75, 1.83), "I": (1.75, 1.89, 1.99), "Xe": (1.74, 1.86, 1.86)}

#: The same for other atoms, by the centre and what shares its ion's charge, and with all their bonds alike: CO₃²⁻ 1.28 and RCO₂⁻
#: 1.26, a nitro group 1.22 and NO₃⁻ 1.24, O₃ 1.28, RSO₃⁻ 1.45 and SO₄²⁻ 1.47, R₂PO₂⁻ 1.51 and PO₄³⁻ 1.54, SeO₄²⁻ 1.65, AsO₄³⁻ 1.69,
#: R₂NCS₂⁻ 1.70, (RO)₂PS₂⁻ 1.98, BO₂⁻ 1.26. A nitrogen's or oxygen's positive charge is a double bond more, that it has no room for.
SHARED: dict[tuple[str, str], tuple[float, float]] = {
    ("C", "O"): (1.21, 1.31), ("N", "O"): (1.22, 1.29), ("O", "O"): (1.28, 1.35), ("S", "O"): (1.43, 1.51), ("P", "O"): (1.47, 1.56), ("Se", "O"): (1.60, 1.70),
    ("As", "O"): (1.65, 1.70), ("C", "S"): (1.65, 1.74), ("P", "S"): (1.93, 2.03), ("C", "Se"): (1.79, 1.90), ("B", "O"): (1.21, 1.32),
}

#: The bonds (Å) between two donors of a ligand that a metal could hold either way round, by their two elements: drawn single and
#: double in turn, in truth all alike. C–O is 1.27 and C–C 1.40 in Cu(acac)₂, C–S 1.72 in a dithiocarbamate, C–N 1.33 in an amidinate.
BETWEEN_DONORS: dict[tuple[str, str], BondRef] = {
    ("C", "C"): BondRef(1.40, 1.36, 1.46), ("C", "N"): BondRef(1.33, 1.28, 1.40), ("C", "O"): BondRef(1.27, 1.22, 1.34),
    ("C", "S"): BondRef(1.71, 1.65, 1.77), ("C", "Se"): BondRef(1.87, 1.80, 1.93), ("N", "N"): BondRef(1.31, 1.26, 1.37),
    ("N", "O"): BondRef(1.30, 1.24, 1.37), ("N", "P"): BondRef(1.60, 1.55, 1.67), ("N", "S"): BondRef(1.60, 1.53, 1.67),
    ("O", "P"): BondRef(1.51, 1.47, 1.57), ("O", "S"): BondRef(1.49, 1.44, 1.55), ("P", "S"): BondRef(1.99, 1.93, 2.06),
    ("As", "O"): BondRef(1.69, 1.63, 1.75), ("O", "Se"): BondRef(1.64, 1.59, 1.71),
}
#: And those of a nitrogen or an oxygen beside two such donors, whose lone pair takes part: a dithiocarbamate's and a xanthate's.
BESIDE_DONORS = {"N": BondRef(1.33, 1.30, 1.40), "O": BondRef(1.32, 1.29, 1.38)}
#: The most bonds from one donor to the other: a tropolonate has eight.
FURTHEST_DONOR = 8

#: The single bonds (Å) of a carbene's carbon to an atom whose lone pair fills its empty orbital, which makes them partly double:
#: where a second such atom shares the work, and where none does. CF₂ has 1.300 and CCl₂ 1.716, 1,3,4,5-tetramethylimidazol-2-ylidene
#: 1.363, HCF 1.305; the others by B3LYP (HCNH₂ 1.31, HCOH 1.31, HCSH 1.67, HCPH₂ 1.64, CBr₂ 1.90, HCI 2.09).
CARBENE: dict[str, tuple[float, float]] = {
    "N": (1.36, 1.31), "O": (1.32, 1.31), "F": (1.30, 1.31), "P": (1.70, 1.64), "S": (1.70, 1.67), "Cl": (1.72, 1.70), "Br": (1.89, 1.87), "I": (2.11, 2.09),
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
    "AX3E": (107.0, (98.0, 120.0), (85.0, 114.0)),
    "AX4": (109.47, (93.0, 127.0), (93.0, 127.0)),
}


def bond_reference(el_a: str, el_b: str, order: str, *, cumulated: bool = False, anion: bool = False, on_boron: int = 3) -> BondRef:
    """The expected length of a bond. ``anion``: a bond drawn single to an anion whose charge is shared, as in a
    carboxylate, a nitro group or perchlorate; it lies between a double and a single one. ``on_boron``: how many neighbours
    the boron has whose bond it is."""
    a, b = sorted((el_a, el_b))
    if on_boron == 4 and order == "single" and (a, b) in FOUR_ON_BORON:
        return FOUR_ON_BORON[a, b]
    if on_boron == 2 and order == "double" and (a, b) in TWO_ON_BORON:
        return TWO_ON_BORON[a, b]
    if on_boron == 2 and order == "single" and "H" not in (a, b):
        usual = bond_reference(a, b, order)
        return BondRef(round(usual.typical - CLOSER, 3), round(usual.low - CLOSER, 3), usual.high, usual.source)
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


def is_aromatic(bond: Chem.Bond) -> bool:
    """RDKit marks the triple bond of benzyne too, which without its order would be benzene."""
    return bool(bond.GetIsAromatic()) and bond.GetBondType() != Chem.BondType.TRIPLE


def bond_order(bond: Chem.Bond) -> str:
    return "aromatic" if is_aromatic(bond) else {2.0: "double", 3.0: "triple"}.get(bond.GetBondTypeAsDouble(), "single")


def _oxide(halogen: Chem.Atom, oxygen: Chem.Atom) -> BondRef | None:
    """The length of a halogen's or xenon's bond to an oxygen. Those that hold nothing else, or only a metal, share the ion's
    charge: by a bond of order 1¾ each in ClO₄⁻, 1⅔ in ClO₃⁻. An unpaired electron counts half (ClO₂ 1.47, IO 1.87)."""
    if oxygen.GetAtomicNum() != 8 or halogen.GetSymbol() not in OXIDES:
        return None
    double, single, loose = OXIDES[halogen.GetSymbol()]
    mol, x = halogen.GetOwningMol(), halogen.GetIdx()
    share: dict[int, float] = {}
    for o in (n for n in halogen.GetNeighbors() if n.GetAtomicNum() == 8 and not n.GetTotalNumHs()):
        others = [n for n in o.GetNeighbors() if n.GetIdx() != x]
        if all(elements.is_metal(n.GetSymbol()) for n in others):
            twice = mol.GetBondBetweenAtoms(x, o.GetIdx()).GetBondTypeAsDouble() == 2.0
            share[o.GetIdx()] = 0.0 if twice else 1.0 if others or o.GetFormalCharge() else 0.5
    unshared = halogen.GetFormalCharge() + sum(b.GetBondTypeAsDouble() for b in halogen.GetBonds()) < 4  # of its 7 electrons 4 or more
    if oxygen.GetIdx() not in share:
        length = loose if halogen.GetDegree() == 1 else single
    else:
        missing = min(1.0, max(0.0, (sum(share.values()) - halogen.GetFormalCharge()) / len(share)))
        if unshared and 0.5 not in share.values():
            missing = max(0.5, missing)
        length = double + missing * ((loose if unshared else single) - double)
    return BondRef(round(length, 3), round(length * 0.96, 3), round(length * 1.06, 3), "NIST CCCBDB")


def _shared(centre: Chem.Atom, end: Chem.Atom) -> BondRef | None:
    """The length of a bond in an ion whose charge is on several atoms of one element that ``centre`` alone holds, or shares with
    a metal: the same for all of them, whichever is drawn with the double bond or the charge."""
    if (lengths := SHARED.get((centre.GetSymbol(), end.GetSymbol()))) is None:
        return None
    mol, x = centre.GetOwningMol(), centre.GetIdx()
    missing: dict[int, float] = {}  # from a double bond
    for other in (n for n in centre.GetNeighbors() if n.GetAtomicNum() == end.GetAtomicNum() and not n.GetTotalNumHs()):
        rest = [n for n in other.GetNeighbors() if n.GetIdx() != x]
        order = mol.GetBondBetweenAtoms(x, other.GetIdx()).GetBondTypeAsDouble()
        if all(elements.is_metal(n.GetSymbol()) for n in rest) and (order == 2.0 or rest or other.GetFormalCharge() < 0):
            missing[other.GetIdx()] = 2.0 - order
    if end.GetIdx() not in missing or len(missing) < 2 or max(missing.values()) < 1 or (min(missing.values()) > 0 and centre.GetFormalCharge() <= 0):
        return None
    double, single = lengths
    length = double + min(1.0, max(0.0, (sum(missing.values()) - centre.GetFormalCharge()) / len(missing))) * (single - double)
    return BondRef(round(length, 3), round(double * 0.96, 3), round(single * 1.06, 3))


def is_carbene(atom: Chem.Atom) -> bool:
    """A carbon with two single bonds and nothing else. Beside an atom with a lone pair to lend, its own electrons are paired."""
    return bool(atom.GetAtomicNum() == 6 and not atom.GetFormalCharge() and atom.GetTotalDegree() == 2
                and sum(b.GetBondTypeAsDouble() for b in atom.GetBonds()) + atom.GetTotalNumHs() == 2)


def _to_carbene(carbon: Chem.Atom, other: Chem.Atom) -> BondRef | None:
    lends = [n.GetSymbol() in CARBENE and not n.GetFormalCharge() for n in (other, *carbon.GetNeighbors())]
    if not lends[0] or not is_carbene(carbon):
        return None
    length = CARBENE[other.GetSymbol()][0 if sum(lends) > 2 else 1]  # the first is there twice
    return BondRef(length, round(length * 0.95, 3), round(length * 1.08, 3))


def _on_a_metal(atom: Chem.Atom) -> bool:
    return any(elements.is_metal(n.GetSymbol()) for n in atom.GetNeighbors())


def _leads(atom: Chem.Atom, met: tuple[int, ...], order: str, charged: bool) -> bool:
    """Whether single and double bonds in turn lead on from an atom, which a bond of this order leads to, to a donor of a metal:
    one that holds its ligand by a double bond, drawn with a charge, or one by single bonds only."""
    if _on_a_metal(atom):
        return atom.GetAtomicNum() in (7, 8, 16, 34) and order == ("double" if charged else "single") and (atom.GetFormalCharge() > 0) == charged
    if len(met) > FURTHEST_DONOR:
        return False
    turn = "single" if order == "double" else "double"
    return any(
        bond_order(b) == turn and b.GetOtherAtomIdx(atom.GetIdx()) not in met and _leads(b.GetOtherAtom(atom), (*met, atom.GetIdx()), turn, charged)
        for b in atom.GetBonds())


def _between_donors(bond: Chem.Bond) -> BondRef | None:
    """The length of a bond in a ligand whose two ends could change places at their metal or metals."""
    ends, order = (bond.GetBeginAtom(), bond.GetEndAtom()), bond_order(bond)
    first, last = sorted(str(end.GetSymbol()) for end in ends)
    known = BETWEEN_DONORS.get((first, last))
    if known is None or order not in ("single", "double"):
        return None
    return known if any(_leads(a, (b.GetIdx(),), order, False) and _leads(b, (a.GetIdx(),), order, True) for a, b in (ends, ends[::-1])) else None


def _beside_donors(bond: Chem.Bond) -> BondRef | None:
    """The length of the bond of a dithiocarbamate's nitrogen or a xanthate's oxygen to the carbon between the two donors."""
    for x, carbon in ((bond.GetBeginAtom(), bond.GetEndAtom()), (bond.GetEndAtom(), bond.GetBeginAtom())):
        known = BESIDE_DONORS.get(str(x.GetSymbol()))
        if known is None or carbon.GetAtomicNum() != 6 or x.GetFormalCharge() or _on_a_metal(x) or any(b.GetBondType() != Chem.BondType.SINGLE for b in x.GetBonds()):
            continue
        others = [b for b in carbon.GetBonds() if b.GetIdx() != bond.GetIdx()]
        if len(others) == 2 and all(b.GetOtherAtom(carbon).GetAtomicNum() in (8, 16, 34) and _between_donors(b) is not None for b in others):
            return known
    return None


def shared(bond: Chem.Bond) -> BondRef | None:
    """The length of a bond that is as long as others because they share a charge, a metal, or a carbene's empty orbital."""
    if (known := _between_donors(bond) or _beside_donors(bond)) is not None:
        return known
    ends = bond.GetBeginAtom(), bond.GetEndAtom()
    return next((found for rule in (_oxide, _shared, _to_carbene) for pair in (ends, ends[::-1]) if (found := rule(*pair))), None)


def _to_ammonium(bond: Chem.Bond) -> BondRef | None:
    """The length of a carbon's bond to a nitrogen that has four neighbours."""
    ends = {end.GetAtomicNum(): end for end in (bond.GetBeginAtom(), bond.GetEndAtom())}
    return AMMONIUM if ends.keys() == {6, 7} and ends[7].GetFormalCharge() == 1 and ends[7].GetTotalDegree() == 4 else None


def _between_thionyls(bond: Chem.Bond) -> BondRef | None:
    """The length of the S–S bond of a dithionite, a disulfite or a disulfone."""
    ends = bond.GetBeginAtom(), bond.GetEndAtom()
    holding = [any(b.GetBondType() == Chem.BondType.DOUBLE and b.GetOtherAtom(end).GetAtomicNum() == 8 for b in end.GetBonds()) for end in ends]
    return BETWEEN_THIONYLS if {end.GetAtomicNum() for end in ends} == {16} and all(holding) else None


def _between_unsaturated(bond: Chem.Bond) -> BondRef | None:
    order, around = bond_order(bond), [[bond_order(b) for b in end.GetBonds()] for end in (bond.GetBeginAtom(), bond.GetEndAtom())]
    if order == "single" and all(set(orders) != {"single"} for orders in around):
        return CONJUGATED
    if order == "aromatic" and any(len(orders) == 3 and "single" not in orders for orders in around):
        return AT_A_JUNCTION
    return None


def bond_type(bond: Chem.Bond) -> tuple[str, bool, BondRef]:
    """How the report names a bond, whether it is aromatic, and its expected length. A double bond of an atom with two shows
    that (``=C=O``); one drawn single to an anion whose charge is shared shows the charge (``N–O⁻`` in a nitro group)."""
    order = bond_order(bond)
    ends = sorted((bond.GetBeginAtom(), bond.GetEndAtom()), key=lambda a: str(a.GetSymbol()))
    a, b = (str(x.GetSymbol()) for x in ends)
    if (measured := diatomics.length(bond)) is not None:
        return f"{a}{BOND_SIGN[order]}{b}", False, BondRef(measured, round(measured - 0.05, 3), round(measured + 0.05, 3), "NIST")
    if order == "double" and (a, b) in CUMULATED:
        for x in ends:
            if x.GetAtomicNum() in (6, 7) and x.GetDegree() == 2 and all(n.GetBondType() == Chem.BondType.DOUBLE for n in x.GetBonds()):
                return f"={x.GetSymbol()}={bond.GetOtherAtom(x).GetSymbol()}", False, bond_reference(a, b, order, cumulated=True)
    alike = shared(bond)
    special = {("C", "C"): _between_unsaturated, ("C", "N"): _to_ammonium, ("S", "S"): _between_thionyls}.get((a, b))
    if alike is None and special is not None and (known := special(bond)) is not None:
        return f"{a}{BOND_SIGN[order]}{b}", order == "aromatic", known
    anion = [x for x in ends if x.GetFormalCharge() < 0 and x.GetDegree() == 1]
    if order == "single" and len(anion) == 1:
        centre = bond.GetOtherAtom(anion[0])
        if centre.GetFormalCharge() > 0 or any(bond_order(x) != "single" for x in centre.GetBonds()):
            return f"{centre.GetSymbol()}–{anion[0].GetSymbol()}⁻", False, alike or bond_reference(a, b, order, anion=True)
    on_boron = {x.GetDegree() for x in ends if x.GetAtomicNum() == 5}
    return f"{a}{BOND_SIGN[order]}{b}", order == "aromatic", alike or bond_reference(a, b, order, on_boron=4 if 4 in on_boron else min(on_boron, default=3))


def vsepr_class(steric_bonds: int, lone_pairs: int) -> str:
    return f"AX{steric_bonds}" + (f"E{lone_pairs}" if lone_pairs == 1 else (f"E{lone_pairs}" if lone_pairs > 1 else "")).replace("E1", "E")


def angle_reference(element: str, vsepr: str, *, soft: bool = False) -> tuple[float, float, float] | None:
    """Ideal angle and range at an atom, or None for a class with several ideal angles. ``soft``: an oxygen at a heavier
    atom (a siloxane's) or the nitrogen of an isocyanate, which bend anywhere up to straight, or a nitrogen with three
    neighbours, one of which takes part of its lone pair (a silazane's), which is anything from a pyramid to flat."""
    known = VSEPR_ANGLES.get(vsepr)
    if known is None:
        return None
    ideal, light, heavy = known
    low, high = light if element in FIRST_ROW else heavy
    return ideal, low, (VSEPR_ANGLES["AX3"][1][1] if vsepr == "AX3E" else 180.0) if soft else high
