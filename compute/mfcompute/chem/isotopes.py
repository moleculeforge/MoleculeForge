"""Isotope labels: the mass of each labelled atom, and refusing a label no nuclide has.

An atom may carry a mass number (``Atom.isotope``: an isotope line of a MOL or SDF file, or SMILES such as
``[2H]``). Vibrational frequencies, IR and Raman intensities, the reaction path and the thermochemistry depend on
the atoms' masses, so a labelled atom takes its isotope's mass: in the Quantum workspace in place of the most
abundant isotope's, Gaussian's default, and in Simulate in place of the standard atomic weight, GFN2-xTB's. Masses
come from RDKit's table of nuclides (the atomic mass evaluation as NIST lists it).
"""

from __future__ import annotations

from typing import Any

from rdkit import Chem

from ..data import elements
from ..rpc import CHEMISTRY_ERROR, RpcError


def isotope_mass(element: str, mass_number: int) -> float:
    """Mass (u) of the nuclide ``element``-``mass_number``, or 0.0 when there is no such nuclide."""
    known = elements.known_symbol(element)
    if known is None or mass_number <= 0:
        return 0.0
    table = Chem.GetPeriodicTable()
    return float(table.GetMassForIsotope(table.GetAtomicNumber(known), int(mass_number)))


def labelled(molecule: Any) -> bool:
    """True when any atom of ``molecule`` (a Molecule) carries an isotope label."""
    return any(a.isotope for a in molecule.atoms)


def check(molecule: Any) -> None:
    """Refuse a molecule with an isotope label whose mass is unknown (``[99C]``): its mass would be a guess."""
    for index, atom in enumerate(molecule.atoms):
        if atom.isotope and isotope_mass(atom.el, atom.isotope) <= 0.0:
            raise RpcError(CHEMISTRY_ERROR, f"Atom {index + 1} is labelled {atom.el}-{atom.isotope}, an isotope with no known mass",
                           {"code": "UNKNOWN_ISOTOPE", "atom": index + 1, "element": atom.el, "isotope": int(atom.isotope)})
