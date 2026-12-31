"""Bonds MMFF94 has no parameters for.

MMFF94 fills a gap in its table with a rule (Halgren, J. Comput. Chem. 17, 616, 1996): the sum of the atoms' radii, shortened
by the difference of their electronegativities, by the order of the bond and by how unsaturated the atoms are. RDKit and
OpenChemLib leave the last two out. A missing double bond then gets the length of a single one (1.41 Å for the 1.16 Å of CO₂),
and the middle bond of a diyne that of ethane (1.54 Å for 1.38). In both editions the rows here take the place of the rule:
``mmff.py`` reads them, and scripts/gen_lite_tables.py hands them to the web edition.

A row is for a type of bond and the MMFF94 types of its two atoms, the lower first: force constant (mdyn/Å) and length at
rest (Å). The bond is of type 1 if it is a single one between two unsaturated atoms that could have a double one as well, and
of type 0 otherwise. As in MMFF94 itself, a row counts for every bond it fits: where real molecules have both single and
double bonds between the same types, the length is one between the two. The force constants are the rule's, which go with r⁻⁶
(16.2 for CO₂, where 15.5 is measured).
"""

from __future__ import annotations

BONDS: dict[tuple[int, int, int], tuple[float, float]] = {
    # Double and triple bonds: measured lengths.
    (0, 4, 8): (14.95, 1.180),  # the N=C of cyanate and thiocyanate ions drawn [N−]=C=X
    (0, 4, 16): (6.73, 1.570),  # OCS (1.561), isothiocyanates, thioketenes
    (0, 4, 32): (16.19, 1.160),  # CO₂
    (0, 4, 60): (12.49, 1.240),  # acetylide ion
    (0, 4, 61): (17.44, 1.150),  # nitrile oxides, nitrilium ions
    (0, 4, 72): (7.17, 1.553),  # CS₂
    (0, 4, 75): (5.59, 1.630),  # phosphaallenes
    (0, 7, 8): (8.27, 1.260),  # NO⁻
    (0, 7, 18): (10.76, 1.450),  # sulfoxonium ylides
    (0, 7, 53): (12.02, 1.184),  # the N=O of N₂O
    (0, 7, 67): (11.09, 1.200),  # protonated nitroso compounds
    (0, 7, 72): (9.48, 1.481),  # SO
    (0, 8, 53): (11.57, 1.150),  # the N=N of N₂O (1.128) and azide ion (1.188)
    (0, 8, 74): (7.84, 1.480),  # thionitrite ion
    (0, 15, 42): (8.86, 1.450),  # NSF, NSCl
    (0, 15, 62): (5.30, 1.580),  # sulfur diimides (1.53), but S–N⁻ (1.62)
    (0, 17, 32): (8.27, 1.515),  # sulfite ion
    (0, 17, 62): (4.73, 1.610),  # sulfilimines (1.58 with N–H, 1.63 with N–SO₂R)
    (0, 17, 72): (4.23, 1.880),  # thiosulfoxides
    (0, 18, 42): (10.22, 1.416),  # NSF₃
    (0, 18, 72): (2.83, 2.010),  # thiosulfate
    (0, 25, 38): (5.36, 1.620),  # cyclic phosphazenes, whose rings relax to 1.58 with it, as measured
    (0, 25, 62): (6.23, 1.580),  # iminophosphoranes
    (0, 26, 32): (8.62, 1.500),  # metaphosphate ion
    (0, 32, 53): (14.31, 1.150),  # NO₂⁺
    (0, 32, 62): (9.11, 1.240),  # nitrite
    (0, 32, 74): (11.21, 1.440),  # SO₂ (1.431), S₂O, sulfinylamines
    (0, 32, 75): (8.97, 1.490),  # HPO, phosphinidene oxides
    (0, 37, 75): (3.91, 1.730),  # phosphinine
    (0, 42, 42): (15.27, 1.098),  # N₂
    (0, 42, 60): (15.18, 1.177),  # cyanide
    (0, 42, 75): (8.86, 1.490),  # P≡N
    (0, 48, 74): (6.95, 1.510),  # the N=S of sulfinylamines
    (0, 62, 72): (5.50, 1.570),  # thionitroso compounds
    (0, 62, 75): (6.47, 1.570),  # iminophosphines
    (0, 72, 72): (4.11, 1.889),  # S₂
    (0, 72, 74): (4.17, 1.884),  # the S=S of S₂O
    (0, 72, 75): (3.74, 1.950),  # thioxophosphines
    (0, 75, 75): (3.49, 1.960),  # P₂ (1.893), diphosphenes (2.03)
    # The same in molecules too rare to go by: the sum of Pyykkö's radii for the bond's order.
    (0, 3, 8): (9.62, 1.270), (0, 4, 53): (9.62, 1.270), (0, 4, 54): (9.62, 1.270), (0, 4, 67): (9.62, 1.270),
    (0, 4, 74): (5.78, 1.610), (0, 8, 57): (9.62, 1.270), (0, 9, 47): (8.96, 1.200), (0, 10, 75): (5.36, 1.620),
    (0, 15, 53): (6.18, 1.540), (0, 15, 60): (7.27, 1.550), (0, 17, 42): (7.53, 1.490), (0, 17, 53): (6.18, 1.540),
    (0, 17, 60): (7.27, 1.550), (0, 17, 75): (3.63, 1.960), (0, 18, 61): (7.53, 1.490), (0, 26, 42): (9.22, 1.480),
    (0, 26, 53): (5.36, 1.620), (0, 26, 60): (7.85, 1.540), (0, 26, 74): (3.63, 1.960), (0, 40, 75): (5.36, 1.620),
    (0, 43, 75): (5.36, 1.620), (0, 53, 72): (6.18, 1.540), (0, 53, 73): (6.18, 1.540), (0, 53, 74): (6.18, 1.540),
    (0, 53, 75): (5.36, 1.620), (0, 57, 67): (9.62, 1.270), (0, 60, 75): (7.85, 1.540), (0, 67, 74): (6.18, 1.540),
    (0, 67, 75): (5.36, 1.620), (0, 74, 75): (3.63, 1.960),
    # Single bonds: the length at rest with which the molecules named relax to the measured ones.
    (0, 1, 49): (4.06, 1.461),  # trimethyloxonium
    (0, 2, 61): (6.00, 1.374),  # vinyl isocyanides
    (0, 3, 13): (2.35, 1.973),  # acyl bromides
    (0, 3, 14): (1.23, 2.207),  # acyl iodides
    (0, 3, 19): (2.24, 1.907),  # acylsilanes
    (0, 3, 72): (4.33, 1.690),  # thiocarboxylates
    (0, 4, 11): (9.02, 1.271),  # fluoroacetylene, cyanogen fluoride
    (0, 4, 12): (4.61, 1.634),  # chloroacetylene, cyanogen chloride
    (0, 4, 13): (4.20, 1.791),  # bromoacetylene, cyanogen bromide
    (0, 4, 14): (2.28, 1.991),  # iodoacetylene, cyanogen iodide
    (0, 4, 18): (3.43, 1.757),  # sulfonyl cyanides
    (0, 4, 19): (2.97, 1.819),  # silylacetylenes
    (0, 4, 26): (3.35, 1.775),  # ethynylphosphines
    (0, 4, 35): (11.62, 1.226),  # cyanate ion drawn [O−]C≡N, ynolates
    (0, 4, 46): (5.41, 1.398),  # nitrosyl cyanide
    (0, 6, 14): (1.91, 1.991),  # hypoiodites
    (0, 6, 62): (5.64, 1.343),  # sydnones drawn with [n−]
    (0, 6, 77): (4.89, 1.651),  # perchloric acid
    (0, 8, 35): (7.65, 1.277),  # nitroxide radicals (TEMPO)
    (0, 11, 11): (8.14, 1.412),  # F₂
    (0, 11, 14): (6.48, 1.910),  # IF
    (0, 11, 18): (6.87, 1.551),  # sulfonyl fluorides
    (0, 11, 43): (4.55, 1.420),  # N-fluorosulfonamides
    (0, 11, 45): (3.76, 1.466),  # NO₂F
    (0, 11, 46): (3.12, 1.512),  # FNO
    (0, 11, 58): (6.39, 1.342),  # N-fluoropyridinium
    (0, 12, 17): (2.63, 2.074),  # SOCl₂
    (0, 12, 45): (2.62, 1.837),  # NO₂Cl
    (0, 12, 46): (1.69, 1.975),  # ClNO
    (0, 12, 80): (3.79, 1.688),  # 2-chloroimidazolium
    (0, 13, 17): (1.83, 2.254),  # SOBr₂
    (0, 13, 45): (2.08, 2.008),  # NO₂Br
    (0, 13, 46): (1.42, 2.140),  # BrNO
    (0, 13, 63): (3.34, 1.861),  # 2-bromothiophene
    (0, 15, 17): (2.15, 2.104),  # thiosulfinates
    (0, 15, 46): (2.71, 1.767),  # S-nitrosothiols
    (0, 15, 78): (3.39, 1.760),  # 4-(methylthio)imidazolium
    (0, 15, 80): (3.50, 1.751),  # 2-(methylthio)imidazolium
    (0, 18, 18): (6.00, 2.120),  # disulfones (2.19) and dithionate (2.14), whose charges would tear a weaker bond to 2.5 Å
    (0, 22, 61): (5.53, 1.393),  # cyclopropyl isocyanides
    (0, 35, 40): (7.26, 1.288),  # cupferron
    (0, 35, 55): (7.81, 1.272),  # nitronyl nitroxides drawn as ions
    (0, 35, 61): (10.14, 1.218),  # nitrile oxides
    (0, 37, 51): (7.26, 1.326),  # pyrylium, flavylium
    (0, 37, 72): (4.09, 1.706),  # thiophenolates, pyridinethiones drawn as ions
    (0, 45, 45): (4.00, 1.738),  # N₂O₄
    (0, 45, 46): (4.00, 1.855),  # N₂O₃
    (0, 54, 62): (5.81, 1.290),  # sydnones drawn with [n−]
    (0, 57, 72): (3.51, 1.750),  # thioureas drawn as ions
    (0, 72, 80): (4.12, 1.704),  # imidazole-2-thiones drawn as ions
    (0, 73, 73): (1.10, 2.351),  # dithionite ion
    (1, 4, 4): (6.57, 1.380),  # diynes, cyanogen
    # The same to those by B3LYP/def2-SVP, which are within 0.01 Å of measured ones between C, N and O.
    (0, 1, 30): (4.18, 1.488),  # alkylcyclobutenes
    (0, 1, 51): (4.18, 1.454),  # O-alkyl oxocarbenium ions
    (0, 2, 48): (5.43, 1.397),  # vinylsulfoximines
    (0, 3, 34): (3.20, 1.526),  # N-acylammonium
    (0, 4, 40): (6.85, 1.344),  # ynamines
    (0, 4, 45): (5.34, 1.401),  # nitroacetylene
    (0, 4, 48): (7.01, 1.339),  # N-cyanosulfoximines
    (0, 4, 56): (6.19, 1.367),  # cyanoguanidinium
    (0, 4, 62): (7.43, 1.326),  # N-cyanosulfilimines
    (0, 6, 80): (7.53, 1.318),  # 2-alkoxyimidazolium
    (0, 6, 81): (5.47, 1.350),  # N-alkoxyimidazolium
    (0, 8, 58): (4.05, 1.370),  # N-aminopyridinium
    (0, 8, 81): (3.74, 1.388),  # N-aminoimidazolium
    (0, 9, 22): (4.76, 1.428),  # cyclopropyl azides and imines
    (0, 9, 43): (4.16, 1.364),  # sulfonylhydrazones
    (0, 9, 46): (4.27, 1.358),  # nitrosimines
    (0, 10, 43): (4.14, 1.365),  # N-acyl-N′-sulfonylhydrazines
    (0, 10, 46): (4.62, 1.340),  # N-nitrosoureas and -amides
    (0, 10, 54): (4.60, 1.341),  # N-acylhydrazonium
    (0, 10, 56): (4.58, 1.342),  # N-acylaminoguanidinium
    (0, 10, 58): (4.50, 1.346),  # N-acylaminopyridinium
    (0, 10, 81): (4.30, 1.356),  # N-acylaminoimidazolium
    (0, 13, 80): (3.60, 1.838),  # 2-bromoimidazolium
    (0, 20, 57): (4.50, 1.470),  # cyclobutylamidinium
    (0, 20, 63): (4.46, 1.472),  # 2-cyclobutylfuran
    (0, 20, 64): (4.15, 1.490),  # 3-cyclobutylfuran
    (0, 22, 39): (4.80, 1.426),  # N-cyclopropylazoles
    (0, 22, 46): (4.74, 1.429),  # nitrosocyclopropane
    (0, 22, 57): (4.48, 1.471),  # cyclopropylamidinium
    (0, 22, 62): (5.25, 1.405),  # N-cyclopropylsulfonamide ions
    (0, 22, 63): (4.65, 1.462),  # 2-cyclopropylfuran and -thiazole
    (0, 22, 64): (4.34, 1.479),  # 3-cyclopropylfuran and -pyrazole
    (0, 22, 80): (4.48, 1.471),  # 2-cyclopropylimidazolium
    (0, 34, 62): (3.60, 1.397),  # aminimides
    (0, 35, 64): (9.67, 1.264),  # 3-furanolate
    (0, 35, 80): (11.56, 1.227),  # imidazol-2-ones drawn as ions
    (0, 37, 48): (5.32, 1.402),  # N-arylsulfoximines
    (0, 38, 58): (5.83, 1.289),  # pyridazinium
    (0, 39, 43): (3.45, 1.407),  # N-sulfonylaminopyrroles
    (0, 39, 46): (4.12, 1.366),  # N-nitrosoazoles
    (0, 39, 56): (3.33, 1.415),  # N-azolylguanidinium
    (0, 39, 82): (3.91, 1.378),  # pyrazole N-oxides
    (0, 40, 43): (3.71, 1.390),  # N-vinyl-N′-sulfonylhydrazines
    (0, 40, 56): (3.96, 1.375),  # N-vinylaminoguanidinium
    (0, 40, 61): (6.20, 1.276),  # protonated azides
    (0, 41, 63): (4.71, 1.459),  # 2-furoate
    (0, 41, 64): (4.32, 1.480),  # 3-furoate
    (0, 43, 46): (4.44, 1.349),  # N-nitrososulfonamides
    (0, 43, 56): (4.79, 1.332),  # N-sulfonylaminoguanidinium
    (0, 43, 58): (4.08, 1.368),  # N-sulfonylaminopyridinium
    (0, 43, 63): (5.41, 1.398),  # sulfathiazole, sulfisoxazole
    (0, 43, 81): (4.30, 1.356),  # N-sulfonylaminoimidazolium
    (0, 45, 48): (3.48, 1.405),  # N-nitrosulfoximines
    (0, 45, 62): (4.79, 1.332),  # dinitramide, nitramine ions
    (0, 46, 63): (5.75, 1.384),  # 2-nitrosofuran
    (0, 46, 64): (5.23, 1.406),  # 4-nitrosoimidazole
    (0, 48, 63): (5.98, 1.375),  # sulfoximines on a thiazole
    (0, 48, 64): (5.23, 1.406),  # sulfoximines on a pyrazole
    (0, 56, 64): (4.97, 1.418),  # 3-furylguanidinium
    (0, 58, 62): (4.58, 1.342),  # N-acyliminopyridinium
    (0, 59, 81): (5.23, 1.360),  # isoxazolium
    (0, 63, 63): (6.46, 1.384),  # the bond between two thiophene or thiazole rings that is part of a benzene ring as well
    (0, 64, 79): (7.64, 1.320),  # tetrazolium salts (MTT, TTC)
    (0, 66, 79): (6.41, 1.269),  # tetrazolium salts
    (0, 81, 81): (5.44, 1.304),  # pyrazolium
    (1, 2, 30): (5.03, 1.443),  # vinylcyclobutenes, squaraine dyes
    (1, 2, 57): (4.79, 1.455),  # acrylamidinium
    (1, 2, 58): (5.23, 1.406),  # N-vinylpyridinium
    (1, 2, 78): (5.11, 1.439),  # 4-vinylimidazolium
    (1, 2, 80): (5.18, 1.436),  # 2-vinylimidazolium
    (1, 4, 39): (7.07, 1.337),  # N-cyano- and N-ethynylazoles
    (1, 4, 57): (5.47, 1.423),  # propiolamidinium
    (1, 4, 58): (6.30, 1.363),  # N-cyano- and N-ethynylpyridinium
    (1, 4, 80): (5.98, 1.402),  # 2-ethynylimidazolium
    (1, 4, 81): (6.25, 1.365),  # N-ethynylimidazolium
    (1, 9, 58): (3.82, 1.383),  # N-iminopyridinium
    (1, 9, 80): (6.22, 1.366),  # 2-azidoimidazolium
    (1, 30, 37): (4.89, 1.450),  # arylcyclobutenes
    (1, 37, 54): (5.08, 1.413),  # N-aryl iminium ions, 3H-indolium dyes (Cy3, Cy5, indocyanine green)
    (1, 37, 78): (5.18, 1.436),  # 4-phenylimidazolium
    (1, 37, 80): (5.14, 1.438),  # 2-phenylimidazolium
    (1, 39, 39): (4.38, 1.352),  # N,N′-biazoles
    (1, 39, 57): (7.27, 1.331),  # N-amidinopyrazoles
    (1, 39, 58): (4.97, 1.324),  # N-pyrrolylpyridinium
    (1, 39, 81): (4.32, 1.355),  # N-pyrrolylimidazolium
    (1, 58, 63): (5.80, 1.382),  # N-furylpyridinium
    (1, 63, 64): (5.11, 1.439),  # 2,3′-bifuran and other biaryls of five-membered rings
    (1, 63, 80): (5.70, 1.413),  # 2-(2-furyl)imidazolium
    (1, 63, 81): (5.32, 1.402),  # N-furylimidazolium
}
