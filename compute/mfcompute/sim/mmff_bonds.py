"""Double and triple bonds that MMFF94's table lacks: those of CO₂, N₂, SO₂, CS₂, cyanide, isothiocyanates, phosphazenes.

MMFF94 fills a gap in its table of bonds with a rule (Halgren, J. Comput. Chem. 17, 616, 1996) that takes the atoms' radii
and shortens them with the bond's order. RDKit and OpenChemLib leave that second part out, so a missing double or triple
bond gets a single bond's length: 1.41 Å for the 1.16 Å of CO₂. The rows here take the place of that rule in both engines
(scripts/gen_lite_tables.py hands them to the web edition).

A row counts for every bond between two atoms of its MMFF94 types, whatever its order, as in MMFF94 itself. Where real
molecules have both single and double bonds between the same types, the length is one between the two.
"""

from __future__ import annotations

from typing import Any

from rdkit import Chem
from rdkit.Chem import rdForceFieldHelpers

#: MMFF94 types of the two atoms, the lower first: force constant (mdyn/Å) and length (Å). The force constant is the rule's,
#: which goes with r⁻⁶: 16.2 for CO₂, where 15.5 is measured.
BONDS: dict[tuple[int, int], tuple[float, float]] = {
    (4, 8): (14.95, 1.180),  # the N=C of cyanate and thiocyanate ions drawn [N−]=C=X
    (4, 16): (6.73, 1.570),  # OCS (1.561), isothiocyanates, thioketenes
    (4, 32): (16.19, 1.160),  # CO₂
    (4, 60): (12.49, 1.240),  # acetylide ion
    (4, 61): (17.44, 1.150),  # nitrile oxides, nitrilium ions
    (4, 72): (6.24, 1.590),  # CS₂ (1.553), but thiocyanate's C–S⁻ (1.65)
    (4, 75): (5.59, 1.630),  # phosphaallenes
    (7, 8): (8.27, 1.260),  # NO⁻
    (7, 18): (10.76, 1.450),  # sulfoxonium ylides
    (7, 53): (12.02, 1.184),  # the N=O of N₂O
    (7, 67): (11.09, 1.200),  # protonated nitroso compounds
    (7, 72): (9.48, 1.481),  # SO
    (8, 53): (11.57, 1.150),  # the N=N of N₂O (1.128) and azide ion (1.188)
    (8, 74): (7.84, 1.480),  # thionitrite ion
    (15, 42): (8.86, 1.450),  # NSF, NSCl
    (15, 62): (5.30, 1.580),  # sulfur diimides (1.53), but S–N⁻ (1.62)
    (17, 32): (10.32, 1.460),  # SO₃ (1.418), but sulfite ion (1.52)
    (17, 62): (4.73, 1.610),  # sulfilimines (1.58 with N–H, 1.63 with N–SO₂R)
    (17, 72): (4.23, 1.880),  # thiosulfoxides
    (18, 42): (10.22, 1.416),  # NSF₃
    (18, 72): (2.83, 2.010),  # thiosulfate
    (25, 38): (6.23, 1.580),  # cyclic phosphazenes
    (25, 62): (6.23, 1.580),  # iminophosphoranes
    (26, 32): (8.62, 1.500),  # metaphosphate ion
    (32, 53): (14.31, 1.150),  # NO₂⁺
    (32, 62): (9.11, 1.240),  # nitrite
    (32, 74): (11.21, 1.440),  # SO₂ (1.431), S₂O, sulfinylamines
    (32, 75): (8.97, 1.490),  # HPO, phosphinidene oxides
    (37, 75): (3.91, 1.730),  # phosphinine
    (42, 42): (15.27, 1.098),  # N₂
    (42, 60): (15.18, 1.177),  # cyanide
    (42, 75): (8.86, 1.490),  # P≡N
    (48, 74): (6.95, 1.510),  # the N=S of sulfinylamines
    (62, 72): (5.50, 1.570),  # thionitroso compounds
    (62, 75): (6.47, 1.570),  # iminophosphines
    (72, 72): (4.11, 1.889),  # S₂
    (72, 74): (4.17, 1.884),  # the S=S of S₂O
    (72, 75): (3.74, 1.950),  # thioxophosphines
    (75, 75): (3.49, 1.960),  # P₂ (1.893), diphosphenes (2.03)
    # In molecules too rare to go by, the sum of Pyykkö's radii for the bond's order.
    (3, 8): (9.62, 1.270), (4, 53): (9.62, 1.270), (4, 54): (9.62, 1.270), (4, 67): (9.62, 1.270),
    (4, 74): (5.78, 1.610), (8, 57): (9.62, 1.270), (9, 47): (8.96, 1.200), (10, 75): (5.36, 1.620),
    (15, 53): (6.18, 1.540), (15, 60): (7.27, 1.550), (17, 42): (7.53, 1.490), (17, 53): (6.18, 1.540),
    (17, 60): (7.27, 1.550), (17, 75): (3.63, 1.960), (18, 61): (7.53, 1.490), (26, 42): (9.22, 1.480),
    (26, 53): (5.36, 1.620), (26, 60): (7.85, 1.540), (26, 74): (3.63, 1.960), (40, 75): (5.36, 1.620),
    (43, 75): (5.36, 1.620), (53, 72): (6.18, 1.540), (53, 73): (6.18, 1.540), (53, 74): (6.18, 1.540),
    (53, 75): (5.36, 1.620), (57, 67): (9.62, 1.270), (60, 75): (7.85, 1.540), (67, 74): (6.18, 1.540),
    (67, 75): (5.36, 1.620), (74, 75): (3.63, 1.960),
}


def stretch(mol: Chem.Mol, properties: Any, a: int, b: int) -> tuple[int, float, float] | None:
    """MMFF94's (type, force constant, length) of a bond: RDKit's, or the one here."""
    found: tuple[int, float, float] | None = properties.GetMMFFBondStretchParams(mol, a, b)
    types = sorted((properties.GetMMFFAtomType(a), properties.GetMMFFAtomType(b)))
    own = BONDS.get((types[0], types[1]))
    return found if found is None or found[0] != 0 or own is None else (0, *own)


def missing(mol: Chem.Mol, properties: Any = None) -> bool:
    """Whether RDKit's MMFF94 lacks a bond of the molecule that is here."""
    properties = properties or rdForceFieldHelpers.MMFFGetMoleculeProperties(mol)
    if properties is None:
        return False
    ends = ((b.GetBeginAtomIdx(), b.GetEndAtomIdx()) for b in mol.GetBonds())
    return any(stretch(mol, properties, a, b) != properties.GetMMFFBondStretchParams(mol, a, b) for a, b in ends)
