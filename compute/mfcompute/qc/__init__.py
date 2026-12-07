"""Quantum chemistry with Gaussian's conventions (the Quantum workspace).

PySCF computes the integrals, SCF, correlated energies, response properties and gradients. This package
chooses every setting the way Gaussian 16 does by default, so the same route gives the same numbers:

* functionals by Gaussian's definitions (B3LYP with VWN functional III, LSDA as SVWN, ...);
* Cartesian d functions (6D) for the 3-21G and 6-31G families, spherical (5D 7F) elsewhere;
* the UltraFine integration grid (99 radial, 590 angular points) and tight SCF convergence;
* Gaussian's frozen core for MP2 and coupled cluster;
* empirical dispersion GD2, GD3 and GD3BJ with Grimme's parameters, two-body terms only, and
  ωB97X-D's own damped D2 term;
* Gaussian's optimisation convergence criteria, masses, constants and thermochemistry.

tests/chem-validation/test_gaussian_parity.py checks these choices against Gaussian results published in
the NIST Computational Chemistry Comparison and Benchmark Database (CCCBDB).
"""
