"""Reviewed values that ``build_elements.py`` puts in place of the ``mendeleev`` package's.

mendeleev 1.4.0 has gaps and mistakes that a comparison with independent tables brought to light: potassium's heat of
fusion, heat of vaporisation and thermal conductivity stand in each other's columns, cadmium has mercury's heat of
vaporisation, carbon has the conductivity of its amorphous form and the crystal of diamond, some electron affinities are
energies of resonances (helium, -19.7 eV) or measurements that newer ones have refuted (neodymium, 1.916 eV), and the
names of many discoverers are misspelt. Each table below names where its values come from.
"""

from __future__ import annotations

# --- Atomic weights ---------------------------------------------------------------------------------------------------
# IUPAC's Commission on Isotopic Abundances and Atomic Weights, table of 2024 (https://ciaaw.org/atomic-weights.htm):
# standard value and uncertainty; for the 14 elements with a range, the abridged value. As text, to keep the last zeros.
STANDARD_ATOMIC_WEIGHT = {
    "H": ("1.0080", "0.0002"), "He": ("4.002602", "0.000002"), "Li": ("6.94", "0.06"),
    "Be": ("9.0121831", "0.0000005"), "B": ("10.81", "0.02"), "C": ("12.011", "0.002"), "N": ("14.007", "0.001"),
    "O": ("15.999", "0.001"), "F": ("18.998403162", "0.000000005"), "Ne": ("20.1797", "0.0006"),
    "Na": ("22.98976928", "0.00000002"), "Mg": ("24.305", "0.002"), "Al": ("26.9815384", "0.0000003"),
    "Si": ("28.085", "0.001"), "P": ("30.973761998", "0.000000005"), "S": ("32.06", "0.02"), "Cl": ("35.45", "0.01"),
    "Ar": ("39.95", "0.16"), "K": ("39.0983", "0.0001"), "Ca": ("40.078", "0.004"), "Sc": ("44.955907", "0.000004"),
    "Ti": ("47.867", "0.001"), "V": ("50.9415", "0.0001"), "Cr": ("51.9961", "0.0006"),
    "Mn": ("54.938043", "0.000002"), "Fe": ("55.845", "0.002"), "Co": ("58.933194", "0.000003"),
    "Ni": ("58.6934", "0.0004"), "Cu": ("63.546", "0.003"), "Zn": ("65.38", "0.02"), "Ga": ("69.723", "0.001"),
    "Ge": ("72.630", "0.008"), "As": ("74.921595", "0.000006"), "Se": ("78.971", "0.008"), "Br": ("79.904", "0.003"),
    "Kr": ("83.798", "0.002"), "Rb": ("85.4678", "0.0003"), "Sr": ("87.62", "0.01"), "Y": ("88.905838", "0.000002"),
    "Zr": ("91.222", "0.003"), "Nb": ("92.90637", "0.00001"), "Mo": ("95.95", "0.01"), "Ru": ("101.07", "0.02"),
    "Rh": ("102.90549", "0.00002"), "Pd": ("106.42", "0.01"), "Ag": ("107.8682", "0.0002"),
    "Cd": ("112.414", "0.004"), "In": ("114.818", "0.001"), "Sn": ("118.710", "0.007"), "Sb": ("121.760", "0.001"),
    "Te": ("127.60", "0.03"), "I": ("126.90447", "0.00003"), "Xe": ("131.293", "0.006"),
    "Cs": ("132.90545196", "0.00000006"), "Ba": ("137.327", "0.007"), "La": ("138.90547", "0.00007"),
    "Ce": ("140.116", "0.001"), "Pr": ("140.90766", "0.00001"), "Nd": ("144.242", "0.003"), "Sm": ("150.36", "0.02"),
    "Eu": ("151.964", "0.001"), "Gd": ("157.249", "0.002"), "Tb": ("158.925354", "0.000007"),
    "Dy": ("162.500", "0.001"), "Ho": ("164.930329", "0.000005"), "Er": ("167.259", "0.003"),
    "Tm": ("168.934219", "0.000005"), "Yb": ("173.045", "0.010"), "Lu": ("174.96669", "0.00005"),
    "Hf": ("178.486", "0.006"), "Ta": ("180.94788", "0.00002"), "W": ("183.84", "0.01"), "Re": ("186.207", "0.001"),
    "Os": ("190.23", "0.03"), "Ir": ("192.217", "0.002"), "Pt": ("195.084", "0.009"),
    "Au": ("196.966570", "0.000004"), "Hg": ("200.592", "0.003"), "Tl": ("204.38", "0.01"), "Pb": ("207.2", "1.1"),
    "Bi": ("208.98040", "0.00001"), "Th": ("232.0377", "0.0004"), "Pa": ("231.03588", "0.00001"),
    "U": ("238.02891", "0.00003"),
}

# --- Electron affinities, eV ----------------------------------------------------------------------------------------
# The measurement Wikipedia's "Electron affinity (data page)" of December 2026 lists for each element. The review of
# S. Yan et al., Chin. J. Chem. Phys. 36 (2023), doi 10.1063/1674-0068/cjcp2307071, Table I, which updates C. Ning and
# Y. Lu, J. Phys. Chem. Ref. Data 51, 021502 (2022), agrees within 0.0003 eV. It leaves out H (Lykke et al. 1991),
# Eu (Cheng and Castleman 2015), Dy (Nadeau et al. 1997) and Tm (Davis and Thompson 2001).
ELECTRON_AFFINITY_SOURCE = "Ning & Lu 2022; Yan, Lu, Zhang & Ning 2023"
ELECTRON_AFFINITY_EV = {
    "H": 0.754195, "Li": 0.618049, "B": 0.279723, "C": 1.2621226, "O": 1.461112972, "F": 3.4011898, "Na": 0.547926,
    "Al": 0.43283, "Si": 1.3895212, "P": 0.746609, "S": 2.0771042, "Cl": 3.612725, "K": 0.501459, "Ca": 0.02455,
    "Sc": 0.17938, "Ti": 0.07554, "V": 0.52766, "Cr": 0.675928, "Fe": 0.153236, "Co": 0.662255, "Ni": 1.15716,
    "Cu": 1.23578, "Ga": 0.301166, "Ge": 1.2326764, "As": 0.804486, "Se": 2.020667, "Br": 3.363588, "Rb": 0.485916,
    "Sr": 0.05206, "Y": 0.31129, "Zr": 0.43328, "Nb": 0.9174, "Mo": 0.74723, "Ru": 1.04627, "Rh": 1.14289,
    "Pd": 0.56214, "Ag": 1.30447, "In": 0.38392, "Sn": 1.11207, "Sb": 1.047401, "Te": 1.970875, "I": 3.0590465,
    "Cs": 0.4715983, "Ba": 0.14462, "La": 0.557546, "Ce": 0.60016, "Pr": 0.10923, "Nd": 0.09749, "Eu": 0.116,
    "Gd": 0.212, "Tb": 0.13131, "Dy": 0.015, "Tm": 1.029, "Lu": 0.2388, "Hf": 0.178, "Ta": 0.328859, "W": 0.8165,
    "Re": 0.060396, "Os": 1.077661, "Ir": 1.564057, "Pt": 2.1251, "Au": 2.30861, "Tl": 0.320053, "Pb": 0.356721,
    "Bi": 0.942362, "At": 2.41578, "Th": 0.60769, "U": 0.31497,
}
# Never measured: calculated or estimated (CRC Handbook; Po: Li, Zhao, Andersson et al. 2012; Og: Kaygorodov et al. 2021).
ELECTRON_AFFINITY_CALCULATED_EV = {"Tc": 0.55, "Po": 1.40, "Fr": 0.486, "Ra": 0.10, "Ac": 0.35, "Og": 0.080}
# The atom does not hold an extra electron, so there is no affinity to give (CRC Handbook: "not stable").
NO_STABLE_ANION = {"He", "Be", "N", "Ne", "Mg", "Ar", "Mn", "Zn", "Kr", "Cd", "Xe", "Yb", "Hg", "Rn"}

# --- Heats, kJ/mol, and thermal conductivities, W/(m·K) -------------------------------------------------------------
# The elements whose stable form is a molecule of two atoms: their molar quantities are per mole of these molecules.
DIATOMIC = {"H": "H₂", "N": "N₂", "O": "O₂", "F": "F₂", "Cl": "Cl₂", "Br": "Br₂", "I": "I₂"}
# All others are per mole of atoms, whatever the molecules of their vapour or melt.
HEAT_SOURCE = "CRC Handbook of Chemistry and Physics; Lange's Handbook of Chemistry"
# CRC Handbook, "Enthalpy of Fusion"; H, He, P (white), Pm and Rn: Lange's Handbook.
HEAT_OF_FUSION = {
    "H": 0.117, "He": 0.0138, "Li": 3.0, "Be": 7.895, "B": 50.2, "N": 0.71, "O": 0.44, "F": 0.51, "Ne": 0.328,
    "Na": 2.6, "Mg": 8.48, "Al": 10.71, "Si": 50.21, "P": 0.66, "S": 1.721, "Cl": 6.4, "Ar": 1.18, "K": 2.335,
    "Ca": 8.54, "Sc": 14.1, "Ti": 14.15, "V": 21.5, "Cr": 21.0, "Mn": 12.91, "Fe": 13.81, "Co": 16.2, "Ni": 17.48,
    "Cu": 13.26, "Zn": 7.068, "Ga": 5.585, "Ge": 36.94, "As": 24.44, "Se": 6.69, "Br": 10.57, "Kr": 1.64, "Rb": 2.19,
    "Sr": 7.43, "Y": 11.39, "Zr": 21.0, "Nb": 30.0, "Mo": 37.48, "Tc": 33.29, "Ru": 38.59, "Rh": 26.59, "Pd": 16.74,
    "Ag": 11.3, "Cd": 6.21, "In": 3.291, "Sn": 7.15, "Sb": 19.79, "Te": 17.38, "I": 15.52, "Xe": 2.27, "Cs": 2.09,
    "Ba": 7.12, "La": 6.2, "Ce": 5.46, "Pr": 6.89, "Nd": 7.14, "Pm": 7.13, "Sm": 8.62, "Eu": 9.21, "Gd": 9.67,
    "Tb": 10.15, "Dy": 11.35, "Ho": 11.76, "Er": 19.9, "Tm": 16.84, "Yb": 7.66, "Lu": 18.65, "Hf": 27.2, "Ta": 36.57,
    "W": 52.31, "Re": 34.08, "Os": 57.85, "Ir": 41.12, "Pt": 22.175, "Au": 12.55, "Hg": 2.295, "Tl": 4.142,
    "Pb": 4.774, "Bi": 11.106, "Po": 10.0, "Rn": 3.247, "Ra": 7.7, "Ac": 12.0, "Th": 13.81, "Pa": 12.34, "U": 9.14,
    "Np": 3.2, "Pu": 2.824, "Am": 14.39, "Cm": 14.64, "Es": 9.41,
}
# At the normal boiling point: Zhang, Evans and Yang, J. Chem. Eng. Data 56, 328 (2011), the CRC Handbook and Lange's
# Handbook, as chosen by Wikipedia's "Heats of vaporization of the elements (data page)". The handbooks count sulfur,
# selenium, antimony and tellurium by the mole of vapour, a mixture of molecules; the values here are per mole of atoms
# (WebElements). As: heat of sublimation.
VAPORISATION_SOURCE = "Zhang, Evans & Yang 2011; CRC Handbook; Lange's Handbook; WebElements"
HEAT_OF_VAPORISATION = {
    "H": 0.904, "He": 0.0829, "Li": 136.0, "Be": 292.0, "B": 508.0, "N": 5.57, "O": 6.82, "F": 6.62, "Ne": 1.71,
    "Na": 97.42, "Mg": 128.0, "Al": 284.0, "Si": 359.0, "P": 12.4, "S": 9.8, "Cl": 20.41, "Ar": 6.53, "K": 76.9,
    "Ca": 154.7, "Sc": 332.7, "Ti": 425.0, "V": 444.0, "Cr": 339.5, "Mn": 221.0, "Fe": 340.0, "Co": 377.0,
    "Ni": 379.0, "Cu": 300.4, "Zn": 115.0, "Ga": 256.0, "Ge": 334.0, "As": 32.4, "Se": 26.0, "Br": 29.96,
    "Kr": 9.08, "Rb": 75.77, "Sr": 141.0, "Y": 390.0, "Zr": 573.0, "Nb": 689.9, "Mo": 617.0, "Tc": 585.2,
    "Ru": 619.0, "Rh": 494.0, "Pd": 358.0, "Ag": 254.0, "Cd": 99.87, "In": 231.8, "Sn": 296.1, "Sb": 68.0,
    "Te": 48.0, "I": 41.57, "Xe": 12.64, "Cs": 63.9, "Ba": 140.3, "La": 400.0, "Ce": 398.0, "Pr": 331.0,
    "Nd": 289.0, "Pm": 289.0, "Sm": 192.0, "Eu": 176.0, "Gd": 301.3, "Tb": 391.0, "Dy": 280.0, "Ho": 251.0,
    "Er": 280.0, "Tm": 191.0, "Yb": 129.0, "Lu": 414.0, "Hf": 648.0, "Ta": 732.8, "W": 806.7, "Re": 704.0,
    "Os": 678.0, "Ir": 564.0, "Pt": 510.0, "Au": 342.0, "Hg": 59.11, "Tl": 165.0, "Pb": 179.5, "Bi": 179.0,
    "Po": 102.91, "Rn": 18.1, "Ra": 113.0, "Ac": 400.0, "Th": 514.0, "Pa": 481.0, "U": 417.1, "Np": 336.0,
    "Pu": 333.5,
}
# At 300 K, where mendeleev has none or another form's: CRC Handbook and Ho, Powell and Liley, J. Phys. Chem. Ref. Data 3, Suppl. 1 (1974). C: graphite, by its
# grade 119 to 165. P: white. Te: mean over the directions of its crystal (1.97, 1.97 and 3.38).
THERMAL_CONDUCTIVITY = {
    "C": 140.0, "Ne": 0.0491, "P": 0.236, "K": 102.5, "Ca": 201.0, "Mn": 7.81, "Ga": 40.6, "As": 50.2, "Br": 0.122,
    "Sr": 35.4, "Y": 17.2, "Mo": 138.0, "Te": 2.4, "I": 0.449, "Ba": 18.4, "Nd": 16.5, "Sm": 13.3, "Gd": 10.6,
    "Ho": 16.2, "Er": 14.5, "Tm": 16.9, "Yb": 38.5, "Lu": 16.4, "Os": 87.6, "Ra": 18.6, "Ac": 12.0, "Th": 54.0,
    "Pa": 47.0, "Np": 6.3, "Pu": 6.74, "Am": 10.0,
}
CONDUCTIVITY_SOURCE = "CRC Handbook; Ho, Powell & Liley 1974"
# J/(mol·K) at 298.15 K, where mendeleev has none: Lange's Handbook.
MOLAR_HEAT_CAPACITY = {"Tc": 24.27, "Po": 26.4, "Np": 29.46, "Pu": 35.5}
# The form whose melting and boiling points are given, where an element has several; the notes on the elements say so.
TRANSITION_FORM = {"P": "white", "S": "monoclinic", "Se": "gray", "Sn": "white"}
# K, where mendeleev has none. He: at about 2.5 MPa. Pm, Am and Cm: CRC Handbook; Ra: Lange's Handbook.
MELTING_POINT = {"He": 0.95}
BOILING_POINT = {"Pm": 3273.15, "Ra": 2010.15, "Am": 2284.15, "Cm": 3373.15}

# --- Densities, g/cm³ -------------------------------------------------------------------------------------------------
# The cell of a crystal gives its density without a balance. Compared in this way, the handbook's densities of 50 metals and
# semiconductors were right within 1 %, and those of these eleven off by 1 to 13 %: rounded (radium 5, technetium 11,
# vanadium 6.0) or from old samples and cells (potassium 0.89, americium 12). So these are computed: atoms in the cell, its
# edges a and c in pm near 20 °C, hexagonal unless c is None, the mass of an atom where the samples are of another isotope
# than the table's (technetium-99, americium-241), and who measured or evaluated the cell: J. W. Arblaster, Selected Values
# of the Crystallographic Properties of Elements (ASM International 2018); J. B. Nelson and D. P. Riley, Proc. Phys. Soc. 57,
# 477 (graphite); F. Weigel and A. Trinkl, Radiochim. Acta 10, 78; D. B. McWhan et al., J. Inorg. Nucl. Chem. 24, 1025.
CELLS: dict[str, tuple[int, float, float | None, float | None, str]] = {
    "C": (4, 246.12, 670.79, None, "Nelson & Riley 1945"),
    "K": (2, 532.69, None, None, "Arblaster 2018"), "V": (2, 302.72, None, None, "Arblaster 2018"),
    "Mn": (58, 891.16, None, None, "Arblaster 2018"), "Sr": (4, 608.6, None, None, "Arblaster 2018"),
    "Tc": (2, 274.12, 439.9, 98.9063, "Arblaster 2018"), "Ru": (2, 270.58, 428.16, None, "Arblaster 2018"),
    "Ta": (2, 330.29, None, None, "Arblaster 2018"), "Re": (2, 276.1, 445.84, None, "Arblaster 2018"),
    "Ra": (2, 514.8, None, None, "Weigel & Trinkl 1968"),
    "Am": (4, 346.81, 1124.1, 241.0568, "McWhan, Cunningham & Wallmann 1962"),
}
# Extrapolations of the 1970s gave the 6d metals up to 41 g/cm³ (hassium), density functional calculations a third less:
# J. Gyanchandani and S. K. Sikka, Phys. Rev. B 83, 172101, and A. Östlin and L. Vitos, Phys. Rev. B 84, 113104 (both
# 2011), here the middle of their results; flerovium: E. Florez et al., J. Chem. Phys. 157, 064304 (2022).
SIX_D = "Gyanchandani & Sikka 2011; Östlin & Vitos 2011"
DENSITY_CALCULATED = {
    "Lr": (14.4, SIX_D), "Rf": (17.0, SIX_D), "Db": (21.6, SIX_D), "Sg": (23.5, SIX_D), "Bh": (26.5, SIX_D), "Hs": (28.0, SIX_D),
    "Mt": (27.5, SIX_D), "Ds": (26.5, SIX_D), "Rg": (23.0, SIX_D), "Fl": (11.4, "Florez et al. 2022"),
    "At": (8.91, "Arblaster 2018"), "Fr": (2.46, "Arblaster 2018"),
}

# --- Isotopes ---------------------------------------------------------------------------------------------------------
# For the elements whose composition varies in nature IUPAC gives ranges, and mendeleev the middles of these ranges,
# which are the composition of no material (lithium: 4.85 % of Li-6, and a mean mass of 6.97). These are IUPAC's
# representative compositions: M. Berglund and M. E. Wieser, Pure Appl. Chem. 83, 397 (2011), Table 1, in percent.
REPRESENTATIVE_ABUNDANCES = {
    "H": {1: 99.9885, 2: 0.0115}, "Li": {6: 7.59, 7: 92.41}, "B": {10: 19.9, 11: 80.1}, "C": {12: 98.93, 13: 1.07},
    "N": {14: 99.636, 15: 0.364}, "O": {16: 99.757, 17: 0.038, 18: 0.205}, "Mg": {24: 78.99, 25: 10.0, 26: 11.01},
    "Si": {28: 92.223, 29: 4.685, 30: 3.092}, "S": {32: 94.99, 33: 0.75, 34: 4.25, 36: 0.01},
    "Cl": {35: 75.76, 37: 24.24}, "Br": {79: 50.69, 81: 49.31}, "Tl": {203: 29.52, 205: 70.48},
    "Ta": {181: 99.98799},
}
# The rest of natural tantalum is an excited nucleus nobody has ever seen decay, while tantalum-180 itself is gone within
# hours. mendeleev lists nuclei in their ground states only. Mass: 76.8 keV above the ground state's (Nesterenko 2022).
NATURAL_ISOMERS = {"Ta": {"massNumber": 180, "mass": 179.94755, "massUncertainty": 0.000003, "abundance": 0.01201, "spin": "9"}}
# Mass number of the longest-lived isotope of the elements without a standard atomic weight, as IUPAC's periodic table
# of 4 May 2022 gives it (NUBASE's extrapolated half-lives would choose isotopes nobody has made, such as Og-295).
LONGEST_LIVED = {
    "Tc": 97, "Pm": 145, "Po": 209, "At": 210, "Rn": 222, "Fr": 223, "Ra": 226, "Ac": 227, "Np": 237, "Pu": 244,
    "Am": 243, "Cm": 247, "Bk": 247, "Cf": 251, "Es": 252, "Fm": 257, "Md": 258, "No": 259, "Lr": 262, "Rf": 267,
    "Db": 268, "Sg": 269, "Bh": 270, "Hs": 269, "Mt": 277, "Ds": 281, "Rg": 282, "Cn": 285, "Nh": 286, "Fl": 290,
    "Mc": 290, "Lv": 293, "Ts": 294, "Og": 294,
}

# --- Structure of the atom and of the solid ---------------------------------------------------------------------------
# They stand in the rows of the lanthanoids and actinoids, and IUPAC's collective names include them.
CATEGORY = {"Lu": "lanthanide", "Lr": "actinide"}
# Relativistic calculations keep two electrons in 7s: E. Eliav et al., Phys. Rev. Lett. 73, 3203 (1994) for Rg, and
# V. A. Dzuba et al. (2019), arXiv:1910.01414, for both. 6d9 7s1 and 6d10 7s1 were guesses from platinum and gold.
OUTER_CONFIGURATION = {"Ds": "5f14 6d8 7s2", "Rg": "5f14 6d9 7s2"}
CONFIGURATION_CALCULATED_FROM = 104
# The solid at room temperature (CRC Handbook, "Crystal structures and lattice parameters of allotropes of the
# elements"): beta-rhombohedral boron, graphite, and the double hexagonal packing of Pm, Am, Cm, Bk and Cf.
CRYSTAL_STRUCTURE = {"B": "RHL", "C": "HEX", "Pm": "HEX", "Ra": "BCC", "Am": "HEX", "Cm": "HEX", "Bk": "HEX", "Cf": "HEX", "Es": "FCC"}
CRYSTAL_STRUCTURE_CALCULATED = {"Fr", "Rn"}
# N. N. Greenwood and A. Earnshaw, Chemistry of the Elements, 2nd ed., as in Wikipedia's "Oxidation state": mendeleev
# left out copper(I), gold(I), chromium(II), titanium(III) ... and gave nobelium, which keeps to +2 in water, only +3.
OXIDATION_STATES = {
    "C": [-4, 2, 4], "Ti": [2, 3, 4], "V": [2, 3, 4, 5], "Cr": [2, 3, 6], "Mn": [2, 3, 4, 6, 7], "Cu": [1, 2],
    "Re": [3, 4, 7], "Os": [2, 3, 4, 8], "Ir": [1, 3, 4], "Au": [1, 3], "U": [4, 6], "No": [2, 3], "Db": [5], "Sg": [6],
    "Bh": [7],
}

# --- Ionic radii, pm --------------------------------------------------------------------------------------------------
IONIC_RADIUS_SOURCE = "Shannon 1976"
# (ionic, crystal) of the two rows of Shannon's table mendeleev copied wrongly (60 for 68, 97 for 107). The rest was compared with
# the copy of the table in pymatgen. The crystal radius of a cation is its ionic radius and 14 pm, that of an anion 14 pm less.
IONIC_RADIUS = {("Cu", 3, "VI"): (54.0, 68.0), ("Ce", 4, "X"): (107.0, 121.0)}
IONIC_RADIUS_AS_PRINTED = {("N", 5, "III")}  # 4.4 and -10.4 pm in Shannon's own table, 14.8 apart
# Shannon has none of these ions with nine neighbours.
ACTINIDES = frozenset(["Ac", "Th", "Pa", "U", "Np", "Pu", "Am", "Cm", "Bk", "Cf", "Es", "Fm", "Md", "No", "Lr"])
ACTINIDE_RADIUS_SOURCE = "Lundberg & Persson 2016"  # those with nine neighbours

# --- Discovery --------------------------------------------------------------------------------------------------------
# Who found the element and when it was published or first made: the Royal Society of Chemistry's periodic table and
# Wikipedia's "Timeline of chemical element discoveries"; from nobelium on the laboratories the IUPAC/IUPAP working
# groups give the credit (Pure Appl. Chem. 65, 1757 (1993), and the later reports).
JINR, LLNL, LBNL, ORNL = ("Joint Institute for Nuclear Research (Dubna)", "Lawrence Livermore National Laboratory",
                          "Lawrence Berkeley National Laboratory", "Oak Ridge National Laboratory")
GSI = "GSI Helmholtzzentrum für Schwerionenforschung (Darmstadt)"
BOISBAUDRAN, MARIGNAC, WELSBACH = "Paul-Émile Lecoq de Boisbaudran", "Jean Charles Galissard de Marignac", "Carl Auer von Welsbach"
BERZELIUS, KLAPROTH, MOSANDER = "Jöns Jacob Berzelius", "Martin Heinrich Klaproth", "Carl Gustaf Mosander"
ANCIENT = {"C", "S", "Fe", "Cu", "Zn", "As", "Ag", "Sn", "Sb", "Au", "Hg", "Pb"}
DISCOVERY = {
    "H": ("Henry Cavendish", 1766), "He": ("William Ramsay, Per Teodor Cleve, Nils Abraham Langlet", 1895),
    "Li": ("Johan August Arfwedson", 1817), "Be": ("Louis-Nicolas Vauquelin", 1798),
    "B": ("Joseph Louis Gay-Lussac, Louis Jacques Thénard, Humphry Davy", 1808), "N": ("Daniel Rutherford", 1772),
    "O": ("Carl Wilhelm Scheele, Joseph Priestley", 1774), "F": ("Henri Moissan", 1886),
    "Ne": ("William Ramsay, Morris Travers", 1898), "Na": ("Humphry Davy", 1807), "Mg": ("Humphry Davy", 1808),
    "Al": ("Hans Christian Ørsted", 1825), "Si": (BERZELIUS, 1824), "P": ("Hennig Brand", 1669),
    "Cl": ("Carl Wilhelm Scheele", 1774), "Ar": ("Lord Rayleigh, William Ramsay", 1894), "K": ("Humphry Davy", 1807),
    "Ca": ("Humphry Davy", 1808), "Sc": ("Lars Fredrik Nilson", 1879), "Ti": ("William Gregor", 1791),
    "V": ("Andrés Manuel del Río", 1801), "Cr": ("Louis-Nicolas Vauquelin", 1797), "Mn": ("Johan Gottlieb Gahn", 1774),
    "Co": ("Georg Brandt", 1735), "Ni": ("Axel Fredrik Cronstedt", 1751), "Ga": (BOISBAUDRAN, 1875),
    "Ge": ("Clemens Winkler", 1886), "Se": (f"{BERZELIUS}, Johan Gottlieb Gahn", 1817),
    "Br": ("Antoine-Jérôme Balard, Carl Jacob Löwig", 1825), "Kr": ("William Ramsay, Morris Travers", 1898),
    "Rb": ("Robert Bunsen, Gustav Kirchhoff", 1861), "Sr": ("Adair Crawford", 1790), "Y": ("Johan Gadolin", 1794),
    "Zr": (KLAPROTH, 1789), "Nb": ("Charles Hatchett", 1801), "Mo": ("Carl Wilhelm Scheele", 1778),
    "Tc": ("Carlo Perrier, Emilio Segrè", 1937), "Ru": ("Karl Ernst Claus", 1844), "Rh": ("William Hyde Wollaston", 1804),
    "Pd": ("William Hyde Wollaston", 1802), "Cd": ("Friedrich Stromeyer, Karl Samuel Leberecht Hermann", 1817),
    "In": ("Ferdinand Reich, Hieronymus Theodor Richter", 1863), "Te": ("Franz-Joseph Müller von Reichenstein", 1782),
    "I": ("Bernard Courtois", 1811), "Xe": ("William Ramsay, Morris Travers", 1898),
    "Cs": ("Robert Bunsen, Gustav Kirchhoff", 1860), "Ba": ("Humphry Davy", 1808), "La": (MOSANDER, 1839),
    "Ce": (f"{BERZELIUS}, Wilhelm Hisinger, {KLAPROTH}", 1803), "Pr": (WELSBACH, 1885), "Nd": (WELSBACH, 1885),
    "Pm": ("Jacob A. Marinsky, Lawrence E. Glendenin, Charles D. Coryell", 1945), "Sm": (BOISBAUDRAN, 1879),
    "Eu": ("Eugène-Anatole Demarçay", 1901), "Gd": (MARIGNAC, 1880), "Tb": (MOSANDER, 1843), "Dy": (BOISBAUDRAN, 1886),
    "Ho": ("Jacques-Louis Soret, Marc Delafontaine, Per Teodor Cleve", 1878), "Er": (MOSANDER, 1843),
    "Tm": ("Per Teodor Cleve", 1879), "Yb": (MARIGNAC, 1878), "Lu": (f"Georges Urbain, {WELSBACH}, Charles James", 1907),
    "Hf": ("Dirk Coster, George de Hevesy", 1923), "Ta": ("Anders Gustaf Ekeberg", 1802),
    "W": ("Juan José Elhuyar, Fausto Elhuyar", 1783), "Re": ("Walter Noddack, Ida Tacke, Otto Berg", 1925),
    "Os": ("Smithson Tennant", 1803), "Ir": ("Smithson Tennant", 1803), "Pt": ("Antonio de Ulloa", 1735),
    "Tl": ("William Crookes", 1861), "Bi": ("Claude François Geoffroy", 1753), "Po": ("Marie Curie, Pierre Curie", 1898),
    "At": ("Dale R. Corson, Kenneth R. MacKenzie, Emilio Segrè", 1940), "Rn": ("Ernest Rutherford, Robert B. Owens", 1899),
    "Fr": ("Marguerite Perey", 1939), "Ra": ("Marie Curie, Pierre Curie", 1898), "Ac": ("André-Louis Debierne", 1899),
    "Th": (BERZELIUS, 1829), "Pa": ("Kasimir Fajans, Oswald Helmuth Göhring", 1913), "U": (KLAPROTH, 1789),
    "Np": ("Edwin McMillan, Philip H. Abelson", 1940),
    "Pu": ("Glenn T. Seaborg, Arthur C. Wahl, Joseph W. Kennedy, Edwin McMillan", 1940),
    "Am": ("Glenn T. Seaborg, Ralph A. James, Leon O. Morgan, Albert Ghiorso", 1944),
    "Cm": ("Glenn T. Seaborg, Ralph A. James, Albert Ghiorso", 1944),
    "Bk": ("Stanley G. Thompson, Albert Ghiorso, Glenn T. Seaborg", 1949),
    "Cf": ("Stanley G. Thompson, Kenneth Street Jr., Albert Ghiorso, Glenn T. Seaborg", 1950),
    "Es": ("Albert Ghiorso et al.", 1952), "Fm": ("Albert Ghiorso et al.", 1953),
    "Md": ("Albert Ghiorso, Bernard G. Harvey, Gregory R. Choppin, Stanley G. Thompson, Glenn T. Seaborg", 1955),
    "No": (JINR, 1966), "Lr": ("Albert Ghiorso, Torbjørn Sikkeland, Almon E. Larsh, Robert M. Latimer", 1961),
    "Rf": (f"{JINR}, {LBNL}", 1969), "Db": (f"{JINR}, {LBNL}", 1970), "Sg": (LBNL, 1974), "Bh": (GSI, 1981),
    "Hs": (GSI, 1984), "Mt": (GSI, 1982), "Ds": (GSI, 1994), "Rg": (GSI, 1994), "Cn": (GSI, 1996), "Nh": ("RIKEN", 2004),
    "Fl": (f"{JINR}, {LLNL}", 1999), "Mc": (f"{JINR}, {LLNL}", 2003), "Lv": (f"{JINR}, {LLNL}", 2000),
    "Ts": (f"{JINR}, {LLNL}, {ORNL}", 2010), "Og": (f"{JINR}, {LLNL}", 2002),
}

# --- Uses -------------------------------------------------------------------------------------------------------------
# The main uses, in the words ui/src/locales/*/elements.json has for them. Made by hand: read out of mendeleev's sentences
# by keyword they gave scandium medical imaging ("scan") and aluminium, tungsten and neodymium's magnets no use at all.
USE_TAGS = frozenset({
    "aerospace", "agriculture", "alloys", "atomic-clocks", "batteries", "biological-role", "catalysts", "coatings-plating",
    "construction", "cryogenics", "dating", "electronics", "fertilisers", "food", "fuels-energy", "glass-ceramics",
    "industrial-chemicals", "jewellery-coinage", "lasers", "lighting", "magnets", "medical-imaging", "medicine",
    "nuclear-power", "optics", "photography", "pigments", "plastics-polymers", "pyrotechnics", "radiation-sources",
    "research", "semiconductors", "solders", "steelmaking", "superconductors", "water-treatment", "welding",
})
COMMON_USES = {
    "H": "industrial-chemicals fertilisers fuels-energy", "He": "cryogenics medical-imaging welding",
    "Li": "batteries glass-ceramics medicine", "Be": "aerospace alloys nuclear-power",
    "B": "glass-ceramics industrial-chemicals agriculture", "C": "steelmaking batteries pigments dating",
    "N": "fertilisers industrial-chemicals cryogenics pyrotechnics", "O": "steelmaking medicine welding",
    "F": "plastics-polymers cryogenics nuclear-power", "Ne": "lighting lasers",
    "Na": "industrial-chemicals food glass-ceramics", "Mg": "alloys aerospace steelmaking",
    "Al": "alloys aerospace construction", "Si": "semiconductors glass-ceramics construction",
    "P": "fertilisers industrial-chemicals pyrotechnics", "S": "industrial-chemicals fertilisers plastics-polymers pyrotechnics",
    "Cl": "industrial-chemicals plastics-polymers water-treatment", "Ar": "welding lighting semiconductors",
    "K": "fertilisers glass-ceramics pyrotechnics", "Ca": "construction steelmaking biological-role",
    "Sc": "alloys aerospace lighting", "Ti": "alloys aerospace pigments medicine", "V": "steelmaking alloys catalysts",
    "Cr": "steelmaking coatings-plating pigments", "Mn": "steelmaking batteries alloys",
    "Fe": "steelmaking construction magnets biological-role", "Co": "batteries alloys magnets medicine",
    "Ni": "steelmaking alloys batteries jewellery-coinage", "Cu": "electronics alloys construction jewellery-coinage",
    "Zn": "coatings-plating alloys batteries biological-role", "Ga": "semiconductors lighting lasers",
    "Ge": "semiconductors optics", "As": "semiconductors alloys", "Se": "glass-ceramics semiconductors biological-role",
    "Br": "plastics-polymers industrial-chemicals photography", "Kr": "lighting lasers", "Rb": "atomic-clocks research",
    "Sr": "pyrotechnics magnets", "Y": "lighting lasers superconductors", "Zr": "nuclear-power glass-ceramics alloys",
    "Nb": "steelmaking alloys superconductors", "Mo": "steelmaking alloys catalysts", "Tc": "medical-imaging",
    "Ru": "electronics catalysts alloys", "Rh": "catalysts coatings-plating", "Pd": "catalysts electronics jewellery-coinage",
    "Ag": "jewellery-coinage electronics photography", "Cd": "batteries coatings-plating pigments",
    "In": "electronics semiconductors solders", "Sn": "solders coatings-plating alloys",
    "Sb": "plastics-polymers batteries alloys", "Te": "alloys fuels-energy semiconductors",
    "I": "medicine medical-imaging biological-role", "Xe": "lighting aerospace medicine", "Cs": "atomic-clocks research",
    "Ba": "medical-imaging pyrotechnics", "La": "catalysts batteries optics", "Ce": "catalysts glass-ceramics alloys",
    "Pr": "magnets alloys glass-ceramics", "Nd": "magnets lasers glass-ceramics", "Pm": "radiation-sources",
    "Sm": "magnets nuclear-power", "Eu": "lighting electronics", "Gd": "medical-imaging nuclear-power magnets",
    "Tb": "lighting magnets", "Dy": "magnets nuclear-power", "Ho": "lasers magnets", "Er": "optics lasers glass-ceramics",
    "Tm": "lasers medical-imaging", "Yb": "lasers atomic-clocks alloys", "Lu": "medical-imaging catalysts",
    "Hf": "nuclear-power semiconductors alloys", "Ta": "electronics alloys medicine", "W": "alloys steelmaking lighting",
    "Re": "alloys aerospace catalysts", "Os": "alloys", "Ir": "alloys electronics catalysts",
    "Pt": "catalysts jewellery-coinage medicine", "Au": "jewellery-coinage electronics optics",
    "Hg": "lighting industrial-chemicals", "Tl": "optics electronics", "Pb": "batteries solders radiation-sources",
    "Bi": "medicine alloys solders", "Po": "radiation-sources", "Ra": "medicine", "Ac": "medicine research",
    "Th": "nuclear-power alloys optics", "U": "nuclear-power fuels-energy", "Pu": "nuclear-power aerospace",
    "Am": "radiation-sources", "Cf": "radiation-sources",
}
