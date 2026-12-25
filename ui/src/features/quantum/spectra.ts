/**
 * Spectra from computed line positions and strengths, with the conventions Gaussian and GaussView
 * use, so plots read the same as theirs:
 *
 * - IR: Lorentzian bands whose areas are the intensities. A_i (km/mol) is the integrated napierian
 *   absorption, so the molar decadic absorption coefficient is
 *   ε(ν̃) = 100 / ln 10 · Σ A_i · L(ν̃ − ν̃_i), in L mol⁻¹ cm⁻¹ (1 km/mol = 100 L mol⁻¹ cm⁻²).
 * - Raman: Lorentzian bands as high as the activities S_i (Å⁴/amu), or as the scattered intensities
 *   I_i ∝ (ν̃₀ − ν̃_i)⁴ S_i / (ν̃_i (1 − exp(−hcν̃_i / kT))) for a laser at ν̃₀, the strongest being 100.
 * - UV-Vis: Gaussian bands in wavenumber, ε(ν̃) = 1.3062974 × 10⁸ · f_i / σ · exp(−((ν̃ − ν̃_i)/σ)²),
 *   σ the half-width at 1/e (Gaussian's "UV/Visible Plotting" note; 0.4 eV by default).
 * - NMR: Lorentzian lines at the chemical shifts, as high as the number of equivalent nuclei each stands for.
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

/** Lorentzian of height 1: a line on its own then rises to its strength, which the axis reads. */
export function unitLorentzian(x: number, x0: number, hwhm: number): number {
  return (hwhm * hwhm) / ((x - x0) ** 2 + hwhm * hwhm);
}

/** Σ y_i · shape(x − x_i) on `grid`. */
export function broaden(lines: readonly Line[], grid: readonly number[], shape: (x: number, x0: number) => number): number[] {
  return grid.map((x) => lines.reduce((sum, l) => sum + l.y * shape(x, l.x), 0));
}

export function linspace(start: number, stop: number, count: number): number[] {
  if (count < 2) return [start];
  const step = (stop - start) / (count - 1);
  return Array.from({ length: count }, (_, i) => start + i * step);
}

/** Where a line's shape is followed closely: distances from its centre in units of its width. */
const AROUND = [-6, -4, -3, -2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2, 3, 4, 6];

/** Points at and around each of `centres`, for curveGrid. */
export function aroundLines(centres: readonly number[], width: number): number[] {
  return centres.flatMap((c) => AROUND.map((k) => c + k * width));
}

/**
 * Where a curve is worked out: evenly from `min` to `max`, and at `points` inside that range. With each line's centre
 * among them (aroundLines) a line keeps its height however narrow it is beside the even spacing.
 */
export function curveGrid(min: number, max: number, points: readonly number[], count = 1200): number[] {
  const inside = points.filter((x) => x > min && x < max);
  return [...new Set([...linspace(min, max, count), ...inside])].sort((a, b) => a - b);
}

/**
 * The wavenumbers a vibrational spectrum shows: from 0 to 4000 cm⁻¹, and on to the next 500 beyond the highest band
 * when there is one above that (O–H and H–F stretches of Hartree–Fock, H₂).
 */
export function vibrationalRange(wavenumbers: readonly number[], hwhm: number): [number, number] {
  const highest = Math.max(0, ...wavenumbers);
  return [0, Math.max(4000, Math.ceil((highest + 4 * hwhm) / 500) * 500)];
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

/** Raman intensity of each mode for a laser at `laserNm` and temperature `temperature`, the strongest being 100. */
export function ramanIntensities(lines: readonly Line[], laserNm = 532, temperature = 298.15): Line[] {
  const nu0 = 1e7 / laserNm;
  const scattered = lines.map((l) => {
    const boltzmann = 1 - Math.exp((-HC_OVER_K * l.x) / temperature);
    const nu = nu0 - l.x;
    return nu > 0 ? (nu ** 4 * l.y) / (l.x * boltzmann) : 0;
  });
  const strongest = Math.max(...scattered, 0) || 1;
  return lines.map((l, i) => ({ ...l, y: (100 * scattered[i]!) / strongest }));
}

/** UV-Vis ε (L mol⁻¹ cm⁻¹) on a wavenumber grid from oscillator strengths; σ in eV (half-width at 1/e). */
export function uvVisSpectrum(lines: readonly Line[], gridCm: readonly number[], sigmaEv = 0.4): number[] {
  const sigma = sigmaEv * EV_CM;
  return gridCm.map((x) => lines.reduce((sum, l) => sum + ((1.3062974e8 * l.y) / sigma) * Math.exp(-(((x - l.x) / sigma) ** 2)), 0));
}

/**
 * The UV-Vis curve over every state in `lines` (cm⁻¹), against wavelength (nm) or excitation energy (eV). Wavelengths
 * start a little below the highest state's and end well beyond the lowest one's (at 280 nm at the least).
 */
export function uvVisCurve(lines: readonly Line[], sigmaEv: number, axis: "nm" | "ev"): { x: number[]; y: number[] } {
  if (lines.length === 0) return { x: [], y: [] };
  const width = sigmaEv * EV_CM;
  const centres = lines.map((l) => l.x);
  const highest = Math.max(...centres);
  const lowest = Math.min(...centres);
  if (axis === "ev") {
    const cm = curveGrid(Math.max(0, lowest - 4 * width), highest + 4 * width, aroundLines(centres, width), 600);
    return { x: cm.map((v) => v / EV_CM), y: uvVisSpectrum(lines, cm, sigmaEv) };
  }
  const near = aroundLines(centres, width).filter((v) => v > 0).map((v) => 1e7 / v);
  const nm = curveGrid(0.7 * (1e7 / highest), 1.4 * Math.max(1e7 / lowest, 200), near, 600);
  return { x: nm, y: uvVisSpectrum(lines, nm.map((v) => 1e7 / v), sigmaEv) };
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
