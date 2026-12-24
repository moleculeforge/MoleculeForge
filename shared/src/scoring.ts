/** The hybrid 1–1,000 score. Every number a player sees comes from here, on the server and offline alike. */
import type { Analysis } from "./canonical.ts";
import { coordinateBonds, detectGroups, isolatedMultipleBonds } from "./functionalGroups.ts";
import { neighbors } from "./graph.ts";

export interface StructureMetrics {
  /** Heavy atoms that are not chain CH₂ groups. */
  readonly nonMethylene: number;
  readonly methylene: number;
  readonly elements: number;
  readonly distinctGroups: number;
  readonly totalGroups: number;
  readonly groupBonus: number;
  readonly rings: number;
  readonly aromaticRings: number;
  readonly stereo: number;
  readonly unsaturated: number;
}

export function measure(analysis: Analysis): StructureMetrics {
  const { mol, rings, aromatic, stereo } = analysis;
  let methylene = 0;
  let heavy = 0;
  mol.atoms.forEach((atom, i) => {
    if (atom.z === 1) return;
    heavy++;
    if (atom.z !== 6 || atom.covalent.length !== 4) return;
    if (neighbors(mol, i).filter((n) => mol.atoms[n]!.z === 1).length === 2) methylene++;
  });
  if (heavy === 0) heavy = mol.atoms.length; // H₂
  const { counts, bonus } = detectGroups(analysis);
  const groups = Object.values(counts);
  return {
    nonMethylene: heavy - methylene,
    methylene,
    elements: new Set(mol.atoms.map((a) => a.z)).size,
    distinctGroups: groups.length,
    totalGroups: groups.reduce((a, b) => a + b, 0),
    groupBonus: bonus,
    rings: rings.rings.length,
    aromaticRings: aromatic.filter(Boolean).length,
    stereo: [...stereo.centers.values()].length + stereo.doubles.size,
    unsaturated: isolatedMultipleBonds(analysis) + coordinateBonds(mol),
  };
}

const clamp = (lo: number, hi: number, v: number) => Math.min(hi, Math.max(lo, v));

/** Effective size: the first six CH₂ groups count, the rest only logarithmically, so chains cannot farm points. */
export const effectiveSize = (nonMethylene: number, methylene: number): number =>
  nonMethylene + Math.min(6, methylene) + 2.2 * Math.log(1 + Math.max(0, methylene - 6));

/** Base score of a molecule that is not in the catalogue. */
export function heuristicBase(m: StructureMetrics): number {
  const raw =
    14 * Math.sqrt(effectiveSize(m.nonMethylene, m.methylene)) * (1 + 0.14 * (m.elements - 1)) +
    32 * m.distinctGroups + 14 * m.totalGroups + m.groupBonus + 48 * m.rings + 36 * m.aromaticRings + 42 * m.stereo + 22 * m.unsaturated;
  return Number.isFinite(raw) ? clamp(5, 920, Math.round(raw)) : 5;
}

export const bandOf = (base: number): number => clamp(1, 10, Math.ceil(base / 100));

export type CalcOutcome = "VISUAL_PASSED" | "PRO_FIRST_TRY" | "OTHER";

export interface ScoreInput {
  readonly base: number;
  readonly invalidRetries: number;
  readonly hintsUsed: number;
  readonly calc: CalcOutcome;
}
export interface ScoreBreakdown {
  readonly base: number;
  readonly band: number;
  readonly precision: number;
  readonly calculation: number;
  readonly autonomy: number;
  readonly final: number;
}

/** A count a client reported: anything that is not a sensible non-negative number becomes a safe one. */
export function safeCount(value: unknown, max = 1000): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.min(max, Math.floor(value)) : 0;
}

export function finalScore(input: ScoreInput): ScoreBreakdown {
  const base = clamp(1, 1000, Math.round(Number.isFinite(input.base) ? input.base : 1));
  const band = bandOf(base);
  const precision = Math.max(0.88, 1 - 0.03 * safeCount(input.invalidRetries));
  const autonomy = Math.max(0.85, 1 - 0.05 * safeCount(input.hintsUsed));
  const calculation = input.calc === "VISUAL_PASSED" ? 1 : input.calc === "PRO_FIRST_TRY" ? 1.08 + (band >= 7 ? 0.04 : 0) : 0.94;
  return { base, band, precision, calculation, autonomy, final: clamp(1, 1000, Math.round(base * precision * calculation * autonomy)) };
}

/** Points a synthesis adds to the monthly ranking: only the improvement over this season's best for the molecule. */
export const rankedDelta = (final: number, seasonBest: number): number => Math.max(0, final - Math.max(0, seasonBest));

/** Stardust is never zero: practice is always worth something. */
export const stardustFor = (final: number, firstDiscovery: boolean): number => Math.max(1, Math.round(final / 20)) + (firstDiscovery ? 10 : 0);

/** Fastest believable build: a person cannot place atoms quicker than this. */
export const minimumBuildMs = (heavyAtoms: number): number => Math.max(1500, 320 * heavyAtoms);
