# Quantum chemistry engine

The Quantum workspace (**Quantum**, Ctrl+5) runs ab initio and density-functional calculations on the
molecule being built: Hartree–Fock, 35 functionals, MP2, CISD, CCSD and CCSD(T); single points,
optimisations, transition states, reaction paths and relaxed scans; vibrational, NMR, UV-Vis and
electrostatic properties. PySCF computes the integrals, wavefunctions, response properties and
gradients. MoleculeForge chooses every setting the way Gaussian 16 does by default, so that the same
level of theory gives the same numbers as Gaussian, and it can write the calculation as a Gaussian input
file and read Gaussian's output back in.

This document states what the engine computes, which of Gaussian's conventions it follows, how closely
its results agree with Gaussian's (measured, not assumed) and where they do not. The code is in
`compute/mfcompute/qc/`; the interface in `ui/src/features/quantum/`.

## Jobs

| Job | What it does | Gaussian equivalent |
|---|---|---|
| Energy | Wavefunction, energy and the chosen properties at the current geometry | (single point) |
| Optimise | Minimum nearest to the current geometry | `Opt` |
| TS | First-order saddle point; starts from the analytic Hessian when the method has one | `Opt=(TS,CalcFC,NoEigenTest)` |
| IRC | Steepest-descent path in mass-weighted coordinates from a transition state, forward, backward or both | `IRC=(CalcFC)`, with `Forward` or `Reverse` for one direction |
| Scan | Relaxed scan of one distance, angle or dihedral; every other coordinate is optimised at each point | `Opt=ModRedundant` with `S` |

Optimisations use geomeTRIC (translation-rotation internal coordinates). Convergence is tested with
Gaussian's four criteria (maximum and RMS force, maximum and RMS displacement) at Gaussian's thresholds,
plus geomeTRIC's energy-change test, so a structure converged here is at least as tight as Gaussian's:

| Convergence | Max force (Eh/bohr) | RMS force | Max displacement (bohr) | RMS displacement |
|---|---|---|---|---|
| Loose | 0.0025 | 0.0017 | 0.01 | 0.0067 |
| Normal (Gaussian's default) | 0.00045 | 0.0003 | 0.0018 | 0.0012 |
| Tight | 0.000015 | 0.00001 | 0.00006 | 0.00004 |
| Very tight | 0.000002 | 0.000001 | 0.000006 | 0.000004 |

Frequencies after an optimisation are computed only if it converged; a transition state is expected to
have exactly one imaginary frequency and the results say so when it does not. Frequencies describe a
stationary point: when they are asked for at a geometry that was not optimised and its largest force is
above Gaussian's default Max Force (0.00045 hartree/bohr), they are still computed, but the results warn
that they and the thermochemistry are approximate. Warnings, and the reasons a calculation is refused or
stops, appear in the interface's language; exports and the assistant keep them in English. An optimisation
that breaks a bond of the structure it started from ends in another molecule, and the results name the bond.
Without a solvent model that is what happens to the zwitterion of an amino acid, whose proton returns
to the carboxylate; with one (PCM, C-PCM or SMD in water) it stays as drawn. A scan starts from the
coordinate's present value in the structure being built (1 Å longer for a distance, 30° for an angle, a
full turn in 30° steps for a dihedral) and its result holds the last point's structure, as Gaussian's
checkpoint does. Each point's structure can be shown and applied to the molecule.

An IRC starts from the Hessian at the transition state (analytic when the method has one, otherwise by
finite differences of gradients) and follows its imaginary mode downhill. Its step is Gaussian's: a length in
mass-weighted Cartesian coordinates, 0.1 amu^½·bohr unless changed (`StepSize=10`), and each direction has at
most the chosen number of points after the transition state (`MaxPoints`). The reaction coordinate is the
path's own mass-weighted length from the transition state, negative in the backward direction. geomeTRIC
steps in internal coordinates and its frames drift and turn as a whole, so that overall motion is taken out
before the length is measured, and the frames are shown aligned the same way.

## Methods

✓ marks entries whose energies were checked against Gaussian 16 results published in NIST CCCBDB (see
[Agreement with Gaussian](#agreement-with-gaussian)). The others follow the published definition but have
no Gaussian reference value there; [below](#functionals-cccbdb-does-not-list) is what each of them was
compared with instead.

| Family | Methods |
|---|---|
| Hartree–Fock | HF ✓ (restricted for closed shells, unrestricted otherwise; restricted open-shell on request) |
| LDA | LSDA ✓ (Slater + VWN functional III, Gaussian's SVWN), SVWN5 |
| GGA | BLYP ✓, BP86, BPW91, PW91PW91, PBEPBE ✓, HCTH407, B97D (with D2), B97D3 ✓ |
| Meta-GGA | M06L, TPSSTPSS, MN15L |
| Hybrid | B3LYP ✓, B3PW91 ✓, B3P86, PBE1PBE ✓ (PBE0), mPW1PW91 ✓, X3LYP, O3LYP, BHandHLYP |
| Meta-hybrid | B1B95 ✓, TPSSh ✓, M06, M062X ✓, M06HF, MN15 |
| Range-separated hybrid | HSEh1PBE, CAM-B3LYP, LC-wPBE, wB97X, wB97, wB97XD ✓ |
| Double hybrid | B2PLYP ✓, B2PLYPD3 |
| Correlated wavefunction | MP2 ✓, CISD ✓, CCSD ✓, CCSD(T) ✓ (frozen core, as Gaussian) |

Analytic gradients exist for HF, every functional, MP2, CISD, CCSD and CCSD(T); double hybrids have none
here, so they run as single points (optimise with a hybrid such as B3LYP-D3BJ first). Analytic Hessians
exist for HF and the functionals; the correlated methods' frequencies come from finite differences of
analytic gradients.

"Restricted" with unpaired electrons is a restricted open-shell calculation (ROHF, ROB3LYP, ...), and its
label and the exported Gaussian input say so. With it, HF and the functionals can do everything but NMR
and excited states, their frequencies by finite differences of gradients; MP2, CISD, CCSD and CCSD(T) are
single points (as are Gaussian's ROMP2 and ROCCSD(T)). The triples of ROCCSD(T) are computed with the
canonical orbitals of each spin, as the method is defined.

Single atoms, and ions with one electron such as H₂⁺, are computed like any other molecule, as bond
energies need them: an atom's optimisation ends at once, and its thermochemistry is that of its translation
and its spin. A transition state search and an IRC need at least three atoms; for two, scan the distance.

## Basis sets

| Family | Basis sets |
|---|---|
| Minimal | STO-3G |
| Pople | 3-21G, 3-21G*, 6-31G, 6-31G(d) ✓, 6-31G(d,p), 6-31+G(d), 6-31+G(d,p) ✓, 6-31++G(d,p), 6-31G(2df,p), 6-311G, 6-311G(d), 6-311G(d,p), 6-311+G(d), 6-311+G(d,p), 6-311++G(d,p), 6-311+G(2d,p), 6-311++G(2d,2p), 6-311+G(2df,2p), 6-311+G(3df,2p) ✓, 6-311++G(3df,3pd) |
| Dunning | cc-pVDZ, cc-pVTZ ✓, cc-pVQZ, cc-pV5Z, aug-cc-pVDZ, aug-cc-pVTZ ✓, aug-cc-pVQZ, cc-pCVDZ, cc-pCVTZ, cc-pCVQZ |
| Karlsruhe | def2-SVP, def2-SVPD, def2-TZVP, def2-TZVPD, def2-TZVPP, def2-QZVP, def2-QZVPP (effective core potentials past Kr) |
| ECP | LANL2DZ |

Gaussian's names and its aliases (6-31G*, 6-31G**, ...) are accepted.

## Properties

* **Orbitals.** Energies and occupations (α and β separately for open shells), HOMO–LUMO gap, and
  isosurfaces of any orbital, the electron density and the electrostatic potential mapped onto the density
  surface (default isovalues 0.02 a.u. for orbitals and 0.0004 e/bohr³ for the density, as GaussView).
  Where each spin has its own orbitals, the HOMO is the highest occupied level of either spin and the LUMO
  the lowest empty one, each named with its spin. The grid of a surface reaches 4 Å beyond the atoms, and up
  to 16 Å where a diffuse orbital or an anion's density does, so that no surface on offer is cut off.
* **Vibrations.** Harmonic frequencies from the mass-weighted Hessian with translations and rotations
  projected out, reduced masses and force constants. Before that the Hessian is made to obey what holds
  for every molecule: shifting or turning all of it changes neither the energy nor the forces, which turn
  with it. An integration grid breaks this a little, and soft vibrations feel it most (see *Integration
  grid* below). Atoms have the most abundant isotope's mass, as in Gaussian, or the mass of the isotope
  they are labelled with (`[2H]` in SMILES, an isotope in a MOL or SDF file), as Gaussian's `Iso=`; the
  same masses weight the reaction path and the thermochemistry. IR intensities come from dipole
  derivatives and Raman activities from polarisability derivatives, both from analytic gradients in finite
  electric fields (±0.001 a.u.), so they include every term of the energy. Spectra are broadened as
  GaussView does: Lorentzian bands for IR and Raman, Gaussian bands in energy for UV-Vis. Raman
  intensities for a chosen laser line and temperature follow the usual (ν₀ − ν)⁴/ν Boltzmann-corrected
  conversion.
* **Thermochemistry.** Ideal gas, rigid rotor, harmonic oscillator, as in J. W. Ochterski,
  "Thermochemistry in Gaussian" (2000), at any temperature, pressure and frequency scale factor, with
  Gaussian's own row names; optionally Grimme's quasi-RRHO free energy (Chem. Eur. J. 18, 9955 (2012)).
  The point group, and with it the rotational symmetry number, counts atoms of different isotopes as
  different: HDO is Cs with σ = 1, where water is C2v with σ = 2. From a real Gaussian 16 frequency job's
  structure and frequencies it gives every value Gaussian printed to the last digit printed
  (`docs/VALIDATION_REPORT.md`); its E, Cv and S table is shown, as Gaussian prints it, in kcal/mol and
  cal/(mol K).
* **NMR.** GIAO shielding tensors (Gaussian's `NMR=GIAO`) for closed-shell HF and LDA, GGA and hybrid
  references in the gas phase. Chemical shifts are δ = σ(reference) − σ(nucleus) with the reference
  compound computed at the same level of theory: TMS for ¹H, ¹³C and ²⁹Si, CFCl₃ for ¹⁹F, NH₃ for ¹⁵N,
  PH₃ for ³¹P and H₂O for ¹⁷O. The last three are single molecules in the gas phase, whereas the
  experimental scales start at nitromethane or liquid ammonia, 85 % phosphoric acid and liquid water: such
  shifts are offset from measured ones by a constant. Spectra can average symmetry-equivalent nuclei. The
  shieldings do not depend on where the molecule lies (methane at B3LYP/6-311+G(2d,p): less than 10⁻⁴ ppm)
  and agree, in a large basis set, with those of a common gauge origin (H₂ with aug-cc-pVQZ: within 0.01 ppm
  for Hartree–Fock and for one functional of each kind; `tests/unit/compute/test_nmr.py`).
* **Excited states.** TD-DFT and TD-HF (Gaussian's `TD`), or their Tamm–Dancoff forms (TDA; CIS for
  Hartree–Fock); singlets and optionally triplets; oscillator strengths in the length gauge; the main
  orbital contributions normalised as Gaussian prints them. A state that lies below the one the calculation
  started from (methylene's triplet, computed from the singlet) has a negative energy, and the result says
  that the reference is not the ground state. Where the reference is unstable against an excitation, as closed
  shells often are against triplets (ozone, HNO, formaldehyde with Hartree–Fock), TD has no real energy for
  it; the states then come from the Tamm–Dancoff form, which does (Peach, Williamson and Tozer, *J. Chem.
  Theory Comput.* 7, 3578 (2011)), and the result says so. Gaussian prints a negative number for such an
  energy. In OH, NO and other radicals whose electron hole can lie in either of two equal orbitals, its move
  into the other one can appear as a state near 0 eV.
* **Charges and bonds.** Mulliken, Löwdin, natural (NPA), CHelpG and Merz–Kollman electrostatic-potential
  charges (with the number of fitting points and the fit's RMS), Hirshfeld and CM5 for imported results;
  Mayer bond orders.
* **Multipoles and polarisability.** Dipole and quadrupole moments; the static polarisability tensor by
  coupled-perturbed SCF for HF and functionals, by finite fields (second derivative of the energy) for
  the correlated methods and restricted open-shell references.

## Environment

* **Solvation.** IEF-PCM (Gaussian's default `SCRF`), C-PCM and SMD, with Gaussian's cavity (UFF radii
  scaled by 1.1) and the 179 solvents of the Minnesota solvent descriptor database, named as Gaussian
  names them where it has a keyword. NMR is gas-phase only, and correlated-wavefunction gradients have no
  solvent model here.
* **Dispersion.** Grimme's D3 with zero damping (`EmpiricalDispersion=GD3`) or Becke–Johnson damping
  (`GD3BJ`) for the functionals that have parameters; M06, M06L and M062X have them for zero damping
  only. B97D carries its own D2 term and ωB97X-D its own damped D2 term (Chai and Head-Gordon). Only
  two-body terms are included, as in Gaussian.

## Gaussian's conventions, one by one

Each of these changes total energies by more than the agreement reported below, so each was chosen to
match Gaussian 16 and is checked by a test:

* **Constants.** CODATA 2010 values, as Gaussian 16 uses (for example 1 Eh = 27.21138505 eV =
  627.509474 kcal/mol, 1 bohr = 0.52917721092 Å).
* **Basis functions.** Cartesian d functions (6D) with the 3-21G and 6-31G families, spherical harmonics
  (5D 7F) with every other basis. Gaussian combines Cartesian d with spherical f functions in the 6-31G
  family; PySCF applies one convention per calculation, so the two cases with f functions there,
  6-31G(2df,p) and 6-31G(d) for Sc–Zn, use 10F here, and the exported input says `6D 10F` so that Gaussian
  runs the same calculation.
* **Pople basis sets for K, Ca and Ga–Kr.** Gaussian's definitions differ from the Basis Set Exchange's
  (which PySCF's library follows): for Ga–Kr Gaussian uses the older Binning–Curtiss 6-31G basis (total
  energies differ by about 2 Eh between the two), with its own diffuse and 3-21G* polarisation exponents;
  for K and Ca its 6-31G(d) d exponents are 0.235 and 0.216 (not 0.2). The engine uses Gaussian's
  definitions; the exponents that are not published were identified from CCCBDB energies, each
  reproducing the reference to 1 × 10⁻⁶ Eh where a 0.1 % change does not.
* **6-311G with diffuse and several polarisation functions.** The library has no diffuse functions for Ga–Kr
  (its own 6-311++G(d,p) is silently without them), nor 6-311+G(2d,p), 6-311++G(2d,2p) and 6-311+G(2df,2p)
  past neon, nor 6-311+G(3df,2p) past argon. The engine completes them with Gaussian's exponents: two d functions
  at 2α and α/2 of the one in 6-311G(d), three at 4α, α and α/4 (up to Ar) or 3α, α and α/3 (K, Ca, Ga–Kr). With
  6-311+G(3df,2p), the HF and MP2 energies of HBr, Kr, AsH₃, GeH₄ and GaCl₃ and the HF energies of KF, KCl and CaF₂
  agree with Gaussian's within 6 × 10⁻⁷ Eh, those of H₂Se within 6 × 10⁻⁶.
* **What a set lacks is refused.** 6-31+G on Sc–Zn and 6-311+G on iodine, for which no diffuse functions are at
  hand, are refused; so is every element a set was not made for. The core-valence sets cc-pCVXZ exist only for atoms
  with a core: hydrogen and helium take cc-pVXZ in them, as everywhere.
* **Functionals.** By Gaussian's definitions: B3LYP with VWN functional III (not VWN5); LSDA as SVWN
  (functional III); PBE and PBE0 with the constants as printed in the PBE paper (μ = 0.21951,
  β = 0.066725, γ = 0.031091), not the exact-expression values most libraries use.
* **Integration grid.** (99, 590) atomic grids, as Gaussian 16's default UltraFine; Fine (75, 302) and
  SuperFine (150, 974) are offered. The points go along with their atoms, and their weights change as the
  atoms move. Forces and second derivatives have the terms for both (Johnson and Frisch, Chem. Phys. Lett.
  216, 133 (1993)): they are the exact derivatives of the energy on the grid, and the forces add up to
  zero. What turning the molecule in its grid would still change is taken out of the second derivatives
  (see *Vibrations*). PySCF's own leave all this out. For functionals as uneven as the M06 and ωB97
  families that makes 10⁻⁴ Eh/bohr in the forces and up to 20 cm⁻¹ in a soft vibration: the torsion of H₂O₂
  with ωB97X-D/6-31G(d) came out between 353 and 395 cm⁻¹, by how the molecule lay in the grid. It is 375.7
  in every position here, and 375.6 on a grid four times as large. Over the 27 frequencies of water,
  ammonia, hydrogen peroxide and methanol in three positions each, with the same method, the default grid
  is off by 0.04 cm⁻¹ on average and by 0.3 at most (with PySCF's own derivatives by 1.0 and 13). With
  functionals less sensitive to the grid, such as B3LYP, nothing visible changes.
* **Orientation.** The grid, a solvent's cavity and the points where charges are fitted lie along the
  molecule's own axes, the principal axes of its nuclear charge, as in Gaussian's standard orientation. A
  molecule therefore gives the same numbers however it lies in space. All that is reported (coordinates,
  dipole, vibrations, surfaces) stays the way the molecule was given. A job keeps the axes of the structure it
  starts from.
* **SCF.** Converged to 10⁻¹⁰ Eh in the energy and 10⁻⁶ in the orbital gradient (Tight) or 10⁻¹² and
  10⁻⁷ (Very tight); restricted for closed shells and unrestricted otherwise, as Gaussian; the
  wavefunction's stability is checked by default, as Gaussian's `Stable=(Opt,Int)`: at the starting
  structure, before every job, a lower solution of the same kind (RHF among RHF, UHF among UHF, ROHF among
  ROHF) is sought and followed, the job starts from it, and the result says how much lower it was.
  Gaussian tests only when asked; the stability switch turns the test off. In radicals such as OH, whose
  electron hole can lie in either of two equal orbitals, the hole turns towards a direction of the grid for
  hundreds of cycles, for a few 10⁻⁶ Eh at most: their SCF ends when the energy stands still (to 10⁻⁸ Eh) and
  the orbital gradient, below 10⁻⁵, no longer falls. Above that the second-order SCF finishes it, as it does
  where two orbitals keep taking turns.
* **Frozen core.** As Gaussian's `FC`: `FreezeG2` for the 6-31G and 6-311G families (which keeps, for
  example, Ca 3s3p correlated and freezes Br 3d), `FreezeNobleGasCore` otherwise.
* **Optimisation criteria, masses and thermochemistry** as described above.

## Agreement with Gaussian

### Parity tests

`tests/chem-validation/test_gaussian_parity.py` computes 41 total energies that NIST CCCBDB lists for
Gaussian calculations, at the geometries CCCBDB gives, with the production code, and requires each to
match within its tolerance. Together they cover every convention above. All pass:

| Molecule | Level | Tolerance (Eh) | Checks |
|---|---|---|---|
| H₂O | HF/6-31G(d) | 2 × 10⁻⁶ | Cartesian d functions of the 6-31G family |
| H₂O | B3LYP/6-31G(d) | 2 × 10⁻⁶ | VWN functional III, UltraFine grid |
| CH₄ | MP2/6-31G(d) | 2 × 10⁻⁶ | frozen-core MP2 |
| C₂H₂ | CISD/6-31G(d) | 2 × 10⁻⁶ | frozen-core CISD |
| H₂O | CCSD/6-31G(d) | 2 × 10⁻⁶ | frozen-core CCSD |
| BH₃ | CCSD(T)/cc-pVTZ | 2 × 10⁻⁶ | spherical functions with coupled cluster |
| C₂H₂ | PBEPBE, PBE1PBE/6-31G(d) | 5 × 10⁻⁶ | PBE's printed constants |
| BF₃ | B2PLYP/6-31G(d) | 2 × 10⁻⁶ | double hybrid |
| C₂H₄ | wB97XD/6-31G(d) | 1 × 10⁻⁵ | Chai–Head-Gordon dispersion |
| C₂H₄ | M062X/6-31G(d) | 3 × 10⁻⁵ | Minnesota functional (grid-sensitive) |
| AsH₃ | MP2/6-31G(d) | 2 × 10⁻⁶ | Binning–Curtiss basis, FreezeG2 core |
| HBr | CCSD(T)/cc-pVTZ | 2 × 10⁻⁶ | FreezeNobleGasCore |
| CaCl₂ | MP2/cc-pVTZ | 2 × 10⁻⁶ | Ca 3s3p frozen with cc-pVTZ |
| KCl, CaCl₂ | HF/6-31G(d) | 2 × 10⁻⁶ | Gaussian's K and Ca d exponents |
| GaCl₃ | HF/3-21G* | 5 × 10⁻⁶ | Gaussian's 3-21G* d shell on Ga |
| Kr | HF/6-31+G(d,p) | 3 × 10⁻⁶ | Gaussian's diffuse shell on Kr |
| CSe₂, GaH₃ | HF/6-31+G(d,p) | 2 × 10⁻⁶, 5 × 10⁻⁶ | Gaussian's diffuse shells on Se and Ga |
| KF, CaF₂ | HF/6-31+G(d,p) | 2 × 10⁻⁶ | K's and Ca's d exponents beside the diffuse shell |
| HBr, GaCl₃, KF, CaF₂ | HF/6-311+G(3df,2p) | 2 × 10⁻⁶ | three d functions, f and diffuse shell on Br, Ga, K and Ca |
| HBr, GeH₄, AsH₃, H₂Se | MP2/6-311+G(3df,2p) | 2 × 10⁻⁶ (H₂Se 1 × 10⁻⁵) | the same with MP2, which is more sensitive to them |
| H₂O | B3LYP/6-311+G(3df,2p), B3LYP/aug-cc-pVTZ, HF/6-31+G(d,p), MP2/cc-pVTZ | 2 × 10⁻⁶ | larger and diffuse basis sets |
| H₂O | LSDA, BLYP, B3PW91 | 5 × 10⁻⁶ | LDA, GGA and hybrid definitions |
| H₂O | mPW1PW91, B1B95 | 1 × 10⁻⁵ | further hybrids |
| H₂O | TPSSh, B97D3 | 2 × 10⁻⁵ | meta-GGA hybrid, D3(BJ) |

`tests/integration/compute/test_quantum.py` runs whole calculations through the sidecar: water's
B3LYP/6-31G(d) optimisation reaches Gaussian's minimum energy (−76.408954 Eh), its harmonic frequencies
match Gaussian's to CCCBDB's rounding (1 cm⁻¹), its IR intensities to 0.002 km/mol and its Raman
activities to 0.01 Å⁴/amu.

### Frequencies

`tests/chem-validation/test_gaussian_frequencies.py` runs whole jobs at the structures CCCBDB lists and
compares every harmonic frequency and IR intensity with the one it lists there for Gaussian: ammonia with
MP2, water with CCSD, TPSSh, HSEh1PBE and M06-2X, and hydrogen peroxide with ωB97X-D, all with 6-31G(d).
CCCBDB gives frequencies as whole numbers and structures to four decimals. All agree within 1 cm⁻¹ and 0.1
km/mol, but for hydrogen peroxide's O–H stretches (3 cm⁻¹). The validation report has the numbers.

The same comparison was made once with each of the 18 methods that have forces here and for which CCCBDB
lists frequencies (HF, LSDA, BLYP, PBE, B97-D3, B3LYP, B3PW91, mPW1PW91, PBE0, B1B95, TPSSh, HSEh1PBE,
M06-2X, ωB97X-D, MP2, CISD, CCSD and CCSD(T)), for water and ammonia at the minima this engine finds. The
differences are 0.1 to 3.1 cm⁻¹ (root mean square) and never exceed 5. Most of that is the structures:
where CCCBDB's O–H bond is 0.0002 Å shorter than the minimum, its O–H stretches lie 2 to 3 cm⁻¹ higher, and
at CCCBDB's own structures the difference is gone.

### Functionals CCCBDB does not list

A functional's name does not settle its definition. These are the ones used here:

| Functional | Correlation | Compared with |
|---|---|---|
| BP86 | Perdew and Zunger's 1981 local part with P86's gradient correction | Gaussian 03: BrO₄F |
| B3P86 | VWN's functional III in full, and 0.81 of P86's gradient correction | Gaussian 03: BrO₄F |
| BHandHLYP | LYP (exchange: half Hartree–Fock, half Becke 1988) | Gaussian 03: BrO₄F |
| M06L | its own | Gaussian 09: five molecules |
| B97D | the same functional as B97D3, with D2 instead of D3(BJ) | B97D3 above |
| B2PLYPD3 | the same functional as B2PLYP, with D3(BJ) | B2PLYP above |
| TPSSTPSS | the functional TPSSh mixes with 10 % of Hartree–Fock exchange | TPSSh above |
| BPW91, PW91PW91 | the correlation of B3PW91 and mPW1PW91 | those two above |
| X3LYP | 0.871 LYP and 0.129 VWN functional III | the published definition only |
| O3LYP | 0.81 LYP and 0.19 VWN functional V | the published definition only |
| CAM-B3LYP | 0.81 LYP and 0.19 VWN functional V | the published definition only |
| SVWN5, HCTH407, M06, M06HF, MN15, MN15L, LC-wPBE (ω = 0.4), wB97, wB97X | their own | the published definition only |

For one isomer of BrO₄F, total energies computed with Gaussian 03 have been published for several
functionals ([Int. J. Mol. Sci. 10, 3128 (2009)](https://doi.org/10.3390/ijms10073128), Table 5). How far
two functionals lie apart is set by what they are made of, and hardly by the structure or the basis set,
so `test_gaussian_parity.py` compares those differences with the ones it finds for BrF and two O₂:

| Difference | Gaussian 03 | Here |
|---|---|---|
| B3P86 − B3LYP | −1.517 Eh | −1.513 Eh |
| BP86 − BLYP | −0.279 Eh | −0.279 Eh |
| BHandHLYP − B3LYP | +0.271 Eh | +0.247 Eh |

libxc, whose functionals this engine uses, has a B3P86 of its own that takes 0.81 of P86 together with its
local part and only 0.19 of functional III. It lies 1.3 Eh higher for these atoms and is not used. For
M06-L, energies computed with Gaussian 09 and density fitting have been published for H₂, H₂O, CO₂,
CH₃OH and tetrahydrofuran ([arXiv:2007.14460](https://arxiv.org/abs/2007.14460), Table I of its
supplement). They are 0.01 to 1.2 mEh below the ones found here, which is the size and the direction of
density fitting's own error.

### Wider comparisons

Beyond the fixed tests, the engine was compared with every CCCBDB Gaussian energy available for a set of
50 small molecules (H to Br), each at CCCBDB's own geometry for that level of theory. The findings:

* **ωB97X-D/6-31G(d)**, 46 molecules: median |ΔE| = 9.9 × 10⁻⁶ Eh, half of them within 1 × 10⁻⁵ Eh.
  Molecules with almost no dispersion energy (N₂, CO, HF, F₂, O₂) differ by −4 to −7 × 10⁻⁶ Eh, a small
  offset in the functional itself. The dispersion term was checked against alternatives (other damping
  parameters, unscaled radii, scaled C₆ coefficients, none): each fits Gaussian's energies worse.
* **Fourth-row atoms.** For HBr, Hartree–Fock agrees to 2 × 10⁻⁸ Eh (6-31G(d)) and 3 × 10⁻⁷ Eh
  (6-311G(d)), so the basis set is Gaussian's; MP2/6-31G(d) differs by +1.3 × 10⁻⁵ Eh. DFT differs by
  −3 × 10⁻⁵ (B3LYP), −4 × 10⁻⁵ (PBE) and −1.2 × 10⁻⁴ Eh (M06-2X, ωB97X-D), while this engine's energies
  change by less than 3 × 10⁻⁶ Eh between the (99, 590) grid and far larger unpruned ones: the difference
  most likely comes from the coarseness of Gaussian's UltraFine grid around fourth-row atoms, not from this
  engine.
* **Reference-data problems** found on the way, so that their apparent disagreements are not read as
  errors of either program: CCCBDB's MP2 and ωB97X-D geometries of PF₃ have P–F 1.677 Å and F–P–F 103°
  (experiment: 1.561 Å, 97.8°), while the energies listed belong to the proper minimum; for acetic acid,
  the MP2 and ωB97X-D energies and geometries belong to different rotamers (HF and B3LYP agree to
  1 × 10⁻⁷ Eh).
* **Polarisabilities** from coupled-perturbed SCF agree with finite-field second derivatives of the energy
  to 1 × 10⁻⁴ bohr³ or better for closed-shell molecules and for open-shell radicals with a
  non-degenerate ground state (NH₂, CH₃, triplet O₂; HF, LDA, GGA, hybrid and range-separated
  functionals). For a degenerate ground state (such as OH, ²Π) a finite field changes which orbital the
  unpaired electron occupies, so neither number is meaningful there.

### Known differences

* **HSEh1PBE**: the screened exchange differs from Gaussian's by about 2 × 10⁻⁴ Eh.
* **O3LYP**: Cohen and Handy's functional has VWN's functional V in its correlation, and so it is computed
  here. Gaussian's description names VWN without saying which one it uses. With functional III the energy
  would be lower by 0.04 Eh for water; energy differences between molecules change far less.
* **BP86** (and only it): Perdew and Zunger's local correlation has, as published, a step of 3 × 10⁻⁵ Eh
  per electron at the density where its two formulas meet. Forces do not contain that step, so they differ
  from finite differences of the energy by up to 2.6 × 10⁻⁵ Eh/bohr (water).
* **f functions with 6-31G(2df,p), and 6-31G(d) for Sc–Zn**: 10F here, 7F in Gaussian's default (the
  exported input states 6D 10F, so a Gaussian run of it agrees).
* **Pople basis sets past Ar that were not compared with Gaussian** (3-21G* for K and Ca; 6-31G(d) and larger for
  Sc–Zn): the result carries a warning that the energy may differ from Gaussian's by 1 × 10⁻⁴ to 1 × 10⁻² Eh. So it does
  for 6-311+G(2d,p), 6-311++G(2d,2p) and 6-311+G(2df,2p) on K, Ca and Ga–Kr, for which CCCBDB has no energies: their
  two d functions follow the rule that holds in lighter atoms and in 6-31G(2df,p).
* **Grid sensitivity**: meta-GGA functionals (M06-2X, TPSSh, Minnesota functionals) are sensitive to the
  integration grid at the 10⁻⁵ Eh level, and fourth-row atoms more so (see above). Soft vibrations feel it
  as well: CCCBDB lists the methyl torsion of methanethiol with M06-2X/6-31G(d) at 132 cm⁻¹ and with
  HSEh1PBE at 255; here it is 251 and 254.

## Exchanging files with Gaussian

* **Export (.gjf).** The route states every setting that decides the numbers (method, basis, basis-function
  type, grid, SCF convergence, dispersion, frozen core, cavity and solvent), so Gaussian 16 reproduces the
  energy. The route is shown live in the set-up panel. An atom labelled with an isotope is written with its
  mass number (`H(Iso=2)`), so Gaussian weights it as the workspace does. Gaussian fits one set of charges
  per job step, so each charge scheme after the first is a further step (`--Link1--`) that reads the first
  step's density (`Geom=AllCheck Guess=Only Density=Check`). Gaussian's relaxed scan steps from the value the
  structure has, so a scan's structure is written with its coordinate at the scan's first value, moved as
  GaussView moves it (the atoms on the far side of the coordinate's last bond, a whole molecule when the
  coordinate joins two, the last atom alone in a ring). A scan or reaction path asks for no properties, as
  none are computed along it. A basis set that Gaussian has not built in (cc-pCVXZ, def2-SVPD, def2-TZVPD; 6-311G on
  iodine) is written out in full (`Gen`). The Tamm–Dancoff form of TD-HF is written as `CIS`, and a solvent Gaussian has
  no keyword for is written out (`Solvent=Generic,Read`, with `Eps` and `EpsInf`, and for SMD the other five
  descriptors). When the workspace tests the SCF's stability (the default), the input does too: a first step
  `Stable=(Opt,Int)` on the SCF the method stands on (Hartree–Fock for a correlated method), then the job with
  `Guess=Read`. Gaussian has no stability analysis for restricted open-shell wavefunctions, so no such step
  is written for them.
* **Import.** Output files of Gaussian and other programs (ORCA, Q-Chem, NWChem, Psi4, GAMESS and others)
  and Gaussian's formatted checkpoints (`.fchk`) are read with cclib: energies, geometry, orbitals,
  frequencies with IR and Raman intensities, excited states, charges, the polarisability and
  thermochemistry, as far as the file has them. What a Gaussian output states that cclib does not read is
  taken from the file itself (`qc/gaussian_log.py`): the level of theory as Gaussian names it in its archive
  entry or checkpoint header (`RCCSD(T)-FC/STO-3G`, `RB3LYP TD-FC/6-31G(d)`), and the job's energy at that
  level, to the digits the output printed it with: CCSD(T) rather than the MP4(SDQ) a coupled-cluster run
  prints on its way, a double hybrid's total from its E2 line, a composite method's 0 K energy (zero-point
  energy included, as Gaussian reports it), a checkpoint's Total Energy (the ground state's, for an
  excited-state job). For another program a coupled-cluster energy likewise wins over the MP2 printed before
  it. An output of several job steps, as an input this workspace exports, is read step by step: the energy
  and level from the step that computed them, an optimisation's structures each with its own energy at the
  method's level, a relaxed scan of one coordinate as a scan, and ESP charges (CHelpG or Merz–Kollman, as the
  radii Gaussian used say) with their fit's RMS, RRMS and number of points from the step that fitted them.
  NMR shielding tensors (isotropic values, Gaussian's anisotropies and eigenvalues; no shifts, as no
  reference compound was computed with them) and Gaussian's thermochemistry section are read as printed. A
  file that ends before the program's normal end (a failed or unfinished job) says so, as does a profile
  whose method's energy the file gives only for the final structure (it then shows each step's SCF energy).
  An output file carries no wavefunction, so surfaces cannot be drawn for imported results. The structure
  can be opened in Build, and atoms the output weighted with another isotope's mass (Gaussian lists each
  atom's mass) keep that label, so a calculation run on it again weights them the same way.

## Limits

* No QM/MM or ONIOM, no periodic systems, no NBO analysis beyond natural population charges, no
  relativistic Hamiltonians beyond the effective core potentials of the def2 and LANL2DZ basis sets.
* Excited states come from TD-HF and TD-DFT only (no EOM-CCSD), NMR from closed-shell HF and DFT in the
  gas phase only.
* At most 500 atoms; the set-up panel says so before a larger structure can be run. Cost grows steeply with size and basis: as rough orders, HF and DFT scale as N³–N⁴,
  MP2 as N⁵, CCSD as N⁶ and CCSD(T) as N⁷ in the number of basis functions N. On the same computer Gaussian
  is usually faster for large molecules; the numbers are the same, the wait is longer.
* A calculation runs in its own process and can be cancelled at any time. Memory is limited per
  calculation (set-up panel, Advanced); a calculation that runs out of memory stops with a message.
* An imported IRC is read as its last structure and energy (its path is not drawn), and a scan of a
  Z-matrix variable, which names no atoms, is not drawn either. ADF reports bonding energies relative to
  its fragments rather than total energies, and an imported ADF output shows them as ADF does; some outputs
  (GAMESS-UK, ADF) name no level of theory cclib can read.

## Reproducing the checks

```bash
cd compute && uv run pytest ../tests/chem-validation/test_gaussian_parity.py \
  ../tests/chem-validation/test_gaussian_thermo.py ../tests/integration/compute/test_quantum.py
```

The contract between the engine and the interface (the exact shape of every answer) is recorded in
`tests/fixtures/qc-contract.json` by `scripts/gen_qc_contract.py` and checked from both sides
(`tests/unit/ui/qc-contract.test.ts`, `tests/integration/compute/test_quantum.py`).

## References

* Gaussian 16 documentation: the `FC` keyword (frozen core), physical constants, `SCRF`, `Int`, `Opt`,
  `Freq`, `NMR`, `TD`, `Pop`.
* NIST Computational Chemistry Comparison and Benchmark Database (CCCBDB), NIST Standard Reference
  Database 101, Release 22 (May 2022), ed. R. D. Johnson III, https://cccbdb.nist.gov/.
* Q. Sun et al., "Recent developments in the PySCF program package", J. Chem. Phys. 153, 024109 (2020).
* L.-P. Wang and C. Song, "Geometry optimization made simple with translation and rotation coordinates",
  J. Chem. Phys. 144, 214108 (2016).
* J. W. Ochterski, "Thermochemistry in Gaussian", Gaussian, Inc. (2000).
* J.-D. Chai and M. Head-Gordon, Phys. Chem. Chem. Phys. 10, 6615 (2008); S. Grimme et al., J. Chem. Phys.
  132, 154104 (2010); S. Grimme, S. Ehrlich and L. Goerigk, J. Comput. Chem. 32, 1456 (2011).
* K. Wolinski, J. F. Hinton and P. Pulay, J. Am. Chem. Soc. 112, 8251 (1990); J. R. Cheeseman et al.,
  J. Chem. Phys. 104, 5497 (1996) (GIAO NMR).
* R. C. Binning Jr. and L. A. Curtiss, J. Comput. Chem. 11, 1206 (1990) (6-31G for Ga–Kr).
* N. M. O'Boyle, A. L. Tenderholt and K. M. Langner, "cclib", J. Comput. Chem. 29, 839 (2008).
