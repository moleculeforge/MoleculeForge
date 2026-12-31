"""Measured lengths of the bonds of molecules of two atoms.

What a bond's length goes by elsewhere, the elements, the order and the neighbours, says little of these: calcium oxide as a molecule
has 1.822 Å, where a double bond between the radii would have 2.04, aluminium nitride 1.786 and not 1.65, lithium fluoride 1.564 and
not 1.70. So each has its own, whatever bond order it is drawn with.

From spectra (r_e, or r_0 where that is all there is): NIST's Computational Chemistry Comparison and Benchmark Database, release 22
(cccbdb.nist.gov, "Diatomic bond lengths"), and for the heavier ones the constants of diatomic molecules in the NIST WebBook.
"""

from __future__ import annotations

from rdkit import Chem


def _read(table: str) -> dict[tuple[str, str], float]:
    lengths = {}
    for line in table.strip().splitlines():
        first, others = line.split(": ")
        words = others.split()
        lengths.update({(first, second): float(length) for second, length in zip(words[::2], words[1::2], strict=True)})
    return lengths


#: Å, by the two elements in alphabetical order.
LENGTHS = _read("""
Ag: Br 2.393  Cl 2.281  F 1.983  H 1.618  I 2.545
Al: Al 2.701  Br 2.295  C 1.955  Cl 2.130  F 1.654  H 1.648  I 2.537  N 1.786  O 1.618  P 2.400  S 2.029
As: As 2.103  F 1.736  Ga 2.530  H 1.535  N 1.618
Au: H 1.524
B: B 1.590  Br 1.888  C 1.491  Cl 1.719  F 1.267  H 1.232  N 1.325  O 1.205  S 1.609
Ba: F 2.163  O 1.940
Be: Be 2.460  Cl 1.797  F 1.361  H 1.343  O 1.331  S 1.742
Br: Br 2.281  C 1.821  Ca 2.594  Cl 2.136  Cs 3.072  F 1.759  Ga 2.352  H 1.414  I 2.469  In 2.543  K 2.821  Li 2.170  N 1.765  Na 2.502
Br: O 1.718  P 2.171  Rb 2.945  Si 2.209  Tl 2.618
C: C 1.243  Ca 2.302  Cl 1.649  F 1.276  H 1.120  N 1.172  O 1.128  P 1.562  S 1.535  Se 1.676  Si 1.722
Ca: Cl 2.437  F 1.967  H 2.003  O 1.822  S 2.318
Cl: Cl 1.988  Cs 2.906  Cu 2.051  F 1.628  Ga 2.202  Ge 2.164  H 1.275  I 2.321  In 2.401  K 2.667  Li 2.021  Mg 2.199  N 1.611  Na 2.361
Cl: O 1.596  P 2.018  Rb 2.787  S 1.975  Sb 2.335  Si 2.061  Ti 2.265  Tl 2.485
Cr: H 1.655
Cs: F 2.345  I 3.315
Cu: Cu 2.220  F 1.745  H 1.463  O 1.724
F: F 1.412  Ga 1.774  Ge 1.745  H 0.917  I 1.910  In 1.985  K 2.171  Li 1.564  Mg 1.750  N 1.317  Na 1.926  O 1.354  P 1.593  Rb 2.270
F: S 1.599  Sb 1.918  Sc 1.788  Si 1.604  Sr 2.075  Tl 2.084
Ga: H 1.663  O 1.743  P 2.450
Ge: H 1.588  O 1.625  S 2.012  Se 2.135
H: H 0.741  I 1.609  K 2.243  Li 1.595  Mg 1.730  N 1.036  Na 1.887  O 0.970  P 1.422  Rb 2.367  S 1.341  Sc 1.775  Se 1.475  Si 1.520
H: Te 1.656  Ti 1.785  Zn 1.595
I: I 2.665  In 2.754  K 3.048  Li 2.392  Na 2.711  O 1.868  Rb 3.177  Tl 2.814
K: K 3.905  Li 3.270  Na 3.589
Li: Li 2.673  Na 2.889  O 1.688  S 2.150
Mg: Mg 3.891  O 1.749  S 2.143
N: N 1.098  O 1.154  P 1.491  S 1.497  Sb 1.835  Se 1.652  Si 1.575  Ti 1.583
Na: Na 3.079  O 2.052  S 2.489
Nb: O 1.691
O: O 1.208  P 1.476  Pb 1.922  S 1.481  Sc 1.668  Se 1.639  Si 1.510  Sn 1.833  Sr 1.920  Ta 1.686  Te 1.825  Ti 1.620  V 1.589  Y 1.790
O: Zr 1.712
P: P 1.893  S 1.900  Si 2.078
Pb: S 2.287  Se 2.402  Te 2.595
S: S 1.889  Se 2.037  Si 1.929  Sn 2.209  Sr 2.441  Zn 2.046
Se: Se 2.166  Si 2.058  Sn 2.326
Si: Si 2.246
Sn: Te 2.523
Te: Te 2.557
""")


def length(bond: Chem.Bond) -> float | None:
    """The length (Å) of the bond of a molecule that is these two atoms and no more, where it is known; None for an ion."""
    ends = bond.GetBeginAtom(), bond.GetEndAtom()
    if any(atom.GetTotalDegree() != 1 for atom in ends) or sum(int(atom.GetFormalCharge()) for atom in ends) != 0:
        return None
    first, second = sorted(str(atom.GetSymbol()) for atom in ends)
    return LENGTHS.get((first, second))
