"""Conjugated bonds that MMFF94 was never fitted for.

MMFF94 gives such a bond a V₂ by rule (Halgren, J. Comput. Chem. 17, 616, 1996), from the elements and the lone pairs of its two
atoms alone: 1.8 kcal/mol for each torsion about most of the single ones here, 3.6 beside the nitrogen of an amine. That is too
little to keep the parts of these molecules in one plane against the crowding of their atoms: azobenzene's rings came out 61° out
of it, that of phenyl azide 89°, nitrosamines 39°. Nor does a V₂ alone know which of the two flat forms is the lower one: nitrites,
sulfur diimides and the sulfines of cut onions came out the wrong way round, by up to 7 kcal/mol. Bonds MMFF94 was fitted for
(styrene's, thioanisole's) are left as they are.

A row is for a type of torsion and the MMFF94 types of its four atoms, the middle one with the lower type first and 0 for any
atom: V₁, V₂ and V₃ in kcal/mol. They were fitted to energies of the smallest such molecule turned about the bond in steps of 30°
(M06-2X/def2-TZVP, everything else relaxed with GFN2-xTB, methyl groups in the better of their two positions): with it, MMFF94's
own energies follow them. Both editions read the
rows here: ``mmff.py`` does, and scripts/gen_lite_tables.py hands them to the web edition.
"""

from __future__ import annotations

TORSIONS: dict[tuple[int, int, int, int, int], tuple[float, float, float]] = {
    (0, 2, 2, 15, 1): (-3.4, 5.0, -2.4),  # vinyl sulfides, C=C–S–C
    (0, 3, 9, 10, 1): (-3.0, 7.9, -0.6),  # hydrazones, C=N–N–C
    (1, 3, 9, 37, 0): (0.0, 3.4, 0.0),  # N-aryl imines, C=N–C(ar)
    (1, 4, 9, 37, 0): (0.0, 3.0, 0.0),  # aryl isocyanates, isothiocyanates and carbodiimides, C=N–C(ar)
    (1, 9, 9, 37, 0): (0.0, 5.8, 0.0),  # azo compounds, N=N–C(ar)
    (1, 42, 9, 37, 0): (0.0, 5.3, 0.0),  # aryl azides, N=N–C(ar)
    (0, 0, 9, 9, 0): (0.0, 45.0, 0.0),  # N=N itself, about which there is one torsion where there are four about C=C, at 12.0 each
    (0, 0, 37, 45, 0): (0.0, 2.5, 0.0),  # nitroarenes, C(ar)–NO₂
    (0, 0, 8, 45, 0): (0.0, 6.0, 0.0),  # nitramines, N–NO₂
    (0, 0, 9, 45, 0): (0.0, 5.5, 0.0),  # nitroguanidines, C=N–NO₂
    (0, 0, 8, 46, 0): (0.0, 16.0, 0.0),  # nitrosamines, N–N=O
    (0, 0, 40, 45, 0): (0.0, 5.2, 0.0),  # nitramines and
    (0, 0, 40, 46, 0): (0.0, 14.0, 0.0),  # nitrosamines whose nitrogen is bound to a C=C, a C=N or a benzene ring
    (0, 0, 37, 46, 0): (0.0, 6.8, 0.0),  # nitrosoarenes, C(ar)–N=O
    (0, 0, 6, 46, 0): (-4.0, 14.2, -2.2),  # alkyl nitrites, C–O–N=O, and
    (0, 21, 6, 46, 7): (3.2, 11.3, -0.8),  # nitrous acid
    (0, 0, 15, 46, 0): (-5.2, 13.9, -2.3),  # S-nitrosothiols, C–S–N=O, and
    (0, 71, 15, 46, 7): (0.9, 8.3, -0.1),  # thionitrous acid
    (0, 0, 48, 74, 0): (-2.6, 11.2, -1.3),  # N-sulfinylamines, C–N=S=O
    (0, 0, 15, 62, 0): (-14.5, 18.5, 0.7),  # sulfur diimides, C–N=S=N
    (0, 0, 62, 75, 0): (-6.1, 14.6, 0.1),  # iminophosphanes, C–P=N–C
    (0, 0, 75, 75, 0): (-2.6, 31.0, -0.1),  # diphosphenes, C–P=P–C; not fitted at 90°, where DFT with paired electrons is no guide
    # Sulfines, C–C=S=O: V₂ is MMFF94's own, for the same reason, and V₁ from the two flat forms
    (0, 0, 3, 74, 0): (-4.2, 19.0, 0.0),
    (0, 1, 3, 74, 7): (-3.4, 19.349, 0.0),
    (0, 37, 3, 74, 7): (-6.7, 19.0, 0.0),
    (0, 5, 3, 74, 7): (0.0, 19.0, 0.0),
}

#: What MMFF94 looks an outer atom up as where the row has a 0 for the other one, by its type (the third column of its table
#: MMFFDEF): a protonated or oxidized azo nitrogen as the azo group's, an azide's middle nitrogen as a nitrile's.
KIN = {53: 42, 54: 9, 67: 9}

#: The angles at the nitrogen of a nitrosamine, which is flat: type of angle and of its three atoms, force constant (mdyn·Å/rad²)
#: and angle at rest (°). MMFF94 has 111° there, as in an amine.
ANGLES: dict[tuple[int, int, int, int], tuple[float, float]] = {(0, 1, 8, 46): (1.265, 120.0)}
