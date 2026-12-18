/**
 * Spectra from computed line positions and strengths, with the conventions Gaussian and GaussView
 * use, so plots read the same as theirs:
 *
 * - IR: Lorentzian bands whose areas are the intensities. A_i (km/mol) is the integrated napierian
 *   absorption, so the molar decadic absorption coefficient is
 *   ε(ν̃) = 100 / ln 10 · Σ A_i · L(ν̃ − ν̃_i), in L mol⁻¹ cm⁻¹ (1 km/mol = 100 L mol⁻¹ cm⁻²).
 * - Raman: Lorentzian bands of the activities S_i (Å⁴/amu), or of the scattered intensities
 *   I_i ∝ (ν̃₀ − ν̃_i)⁴ S_i / (ν̃_i (1 − exp(−hcν̃_i / kT))) for a laser at ν̃₀.
 * - UV-Vis: Gaussian bands in wavenumber, ε(ν̃) = 1.3062974 × 10⁸ · f_i / σ · exp(−((ν̃ − ν̃_i)/σ)²),
 *   σ the half-width at 1/e (Gaussian's "UV/Visible Plotting" note; 0.4 eV by default).
 * - NMR: Lorentzian lines at the chemical shifts, one per nucleus, with equivalent nuclei grouped.
 */

export const HARTREE_EV = 27.21138505; // CODATA 2010, as Gaussian 16
export const HARTREE_KCAL = 627.509474;
export const HARTREE_KJ = 2625.499639;
/** J per thermochemical calorie: Gaussian prints thermochemistry in kcal/mol and cal/(mol K), the engine gives SI. */
export const CAL_J = 4.184;

/** A part of the thermochemistry table as Gaussian prints it: kJ/mol in kcal/mol, J/(mol K) in cal/(mol K). */
export const toCalories = (v: number | undefined): number | undefined => (v === undefined ? undefined : v / CAL_J);
export const EV_CM = 8065.54429; // cm⁻¹ per eV (CODATA 2010)
const HC_OVER_K = 1.4387770; // cm·K (second radiation constant, CODATA 2010)

export interface Line {
  x: number;
  y: number;
  /** Index of the mode, state or atom group the line comes from. */
  index: number;
}

/** Area-normalised Lorentzian of half-width γ at half maximum. */
export function lorentzian(x: number, x0: number, hwhm: number): number {
  return hwhm / Math.PI / ((x - x0) ** 2 + hwhm * hwhm);
}

/** Σ y_i · shape(x − x_i) on `grid`. `shape` is area-normalised. */
export function broaden(lines: readonly Line[], grid: readonly number[], shape: (x: number, x0: number) => number): number[] {
  return grid.map((x) => lines.reduce((sum, l) => sum + l.y * shape(x, l.x), 0));
}

export function linspace(start: number, stop: number, count: number): number[] {
  if (count < 2) return [start];
  const step = (stop - start) / (count - 1);
  return Array.from({ length: count }, (_, i) => start + i * step);
}

/** Real vibrational modes as lines (imaginary ones dropped), with an optional frequency scale. */
export function modeLines(frequencies: readonly number[], strengths: readonly number[] | undefined, scale = 1): Line[] {
  if (!strengths) return [];
  return frequencies
    .map((f, index) => ({ x: f * scale, y: strengths[index] ?? 0, index }))
    .filter((l) => l.x > 0 && Number.isFinite(l.y));
}

/** IR molar absorption coefficient ε (L mol⁻¹ cm⁻¹) on a wavenumber grid. */
export function irSpectrum(lines: readonly Line[], grid: readonly number[], hwhm = 10): number[] {
  const k = 100 / Math.LN10;
  return broaden(lines, grid, (x, x0) => k * lorentzian(x, x0, hwhm));
}

/** Raman intensity of each mode for a laser at `laserNm` and temperature `temperature` (relative units). */
export function ramanIntensities(lines: readonly Line[], laserNm = 532, temperature = 298.15): Line[] {
  const nu0 = 1e7 / laserNm;
  return lines.map((l) => {
    const boltzmann = 1 - Math.exp((-HC_OVER_K * l.x) / temperature);
    const scattered = nu0 - l.x;
    return { ...l, y: scattered > 0 ? (scattered ** 4 * l.y) / (l.x * boltzmann) : 0 };
  });
}

/** UV-Vis ε (L mol⁻¹ cm⁻¹) on a wavenumber grid from oscillator strengths; σ in eV (half-width at 1/e). */
export function uvVisSpectrum(lines: readonly Line[], gridCm: readonly number[], sigmaEv = 0.4): number[] {
  const sigma = sigmaEv * EV_CM;
  return gridCm.map((x) => lines.reduce((sum, l) => sum + ((1.3062974e8 * l.y) / sigma) * Math.exp(-(((x - l.x) / sigma) ** 2)), 0));
}

/** Excited states as lines in wavenumber (cm⁻¹) with their oscillator strengths. */
export function stateLines(states: readonly { energyEv: number; oscillator: number }[]): Line[] {
  return states.map((s, index) => ({ x: s.energyEv * EV_CM, y: s.oscillator, index })).filter((l) => l.x > 0);
}

export interface NmrPeak {
  shift: number;
  /** 0-based atom indices in the peak. */
  atoms: number[];
}

/**
 * Chemical shifts of one element grouped into peaks: nuclei whose shifts differ by less than
 * `tolerance` ppm (from the peak's running mean) count as equivalent, as GaussView's
 * "average degenerate peaks" does. Sorted by decreasing shift (downfield first).
 */
export function nmrPeaks(atoms: readonly { atom: number; symbol: string; shift: number | null }[], element: string, tolerance: number): NmrPeak[] {
  const shifts = atoms
    .filter((a) => a.symbol === element && a.shift !== null && Number.isFinite(a.shift))
    .map((a) => ({ atom: a.atom, shift: a.shift as number }))
    .sort((a, b) => b.shift - a.shift);
  const peaks: { sum: number; atoms: number[] }[] = [];
  for (const s of shifts) {
    const last = peaks[peaks.length - 1];
    if (last && Math.abs(last.sum / last.atoms.length - s.shift) <= tolerance) {
      last.sum += s.shift;
      last.atoms.push(s.atom);
    } else {
      peaks.push({ sum: s.shift, atoms: [s.atom] });
    }
  }
  return peaks.map((p) => ({ shift: p.sum / p.atoms.length, atoms: p.atoms }));
}

/** Default grouping tolerance and line width (ppm) by nucleus. */
export function nmrDefaults(element: string): { tolerance: number; hwhm: number } {
  if (element === "H") return { tolerance: 0.05, hwhm: 0.01 };
  if (element === "C" || element === "N" || element === "Si") return { tolerance: 0.5, hwhm: 0.3 };
  return { tolerance: 1, hwhm: 0.5 };
}

export interface EnergyUnit {
  id: "hartree" | "kcal" | "kj" | "ev";
  factor: number;
  label: string;
  digits: number;
}

export const ENERGY_UNITS: EnergyUnit[] = [
  { id: "hartree", factor: 1, label: "Eh", digits: 6 },
  { id: "kcal", factor: HARTREE_KCAL, label: "kcal/mol", digits: 2 },
  { id: "kj", factor: HARTREE_KJ, label: "kJ/mol", digits: 2 },
  { id: "ev", factor: HARTREE_EV, label: "eV", digits: 3 },
];

/** Energies relative to the lowest, in a unit (for optimisation, scan and IRC profiles). */
export function relativeEnergies(energies: readonly number[], factor: number): number[] {
  if (energies.length === 0) return [];
  const min = Math.min(...energies);
  return energies.map((e) => (e - min) * factor);
}
