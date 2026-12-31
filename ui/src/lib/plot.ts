/** What every chart of the app shares: where an axis is marked, how the marks are written, and where labels go. */
import { formatNumber } from "./i18n";

export interface AxisTicks {
  /** Round values inside the range, in rising order. */
  values: number[];
  /** The decimals that tell one mark from the next: marks 0.00002 apart need five. */
  digits: number;
}

/**
 * Round marks for an axis from `min` to `max`, at most `count` steps apart. `whole` keeps them to whole numbers
 * (the steps of an optimisation, say: there is no step 1.5).
 */
export function axisTicks(min: number, max: number, count = 5, whole = false): AxisTicks {
  const lo = Math.min(min, max);
  const span = Math.abs(max - min) || 1;
  const power = Math.max(Math.floor(Math.log10(span / count)), whole ? 0 : -Infinity);
  const factor = (whole && power === 0 ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10]).find((f) => span / (f * 10 ** power) <= count + 1e-9) ?? 10;
  const step = factor * 10 ** power;
  const values: number[] = [];
  // Counted in steps, with a tolerance in steps: a sum of steps drifts, and a fixed tolerance outgrows a small axis.
  for (let k = Math.ceil(lo / step - 1e-6); k <= (lo + span) / step + 1e-6; k++) values.push(Number((k * step).toPrecision(12)) + 0);
  return { values, digits: Math.max(0, (factor === 2.5 ? 1 : factor === 10 ? -1 : 0) - power) };
}

/** The marks of an axis as the reader's language writes them, all with the same decimals. */
export function tickLabels({ values, digits }: AxisTicks, lng: string): string[] {
  return values.map((v) => formatNumber(v, lng, digits, true));
}

/** The width of a monospaced label, in the units its font size is given in. */
export const labelWidth = (text: string, fontSize: number): number => text.length * fontSize * 0.61;

/**
 * Positions for labels that belong at `at` (rising), moved apart just enough to be read: at least `gap` from one to
 * the next, and none beyond `end`.
 */
export function spreadLabels(at: readonly number[], gap: number, end: number): number[] {
  const out = [...at];
  for (let i = 1; i < out.length; i++) out[i] = Math.max(out[i]!, out[i - 1]! + gap);
  for (let i = out.length - 1, limit = end; i >= 0; i--) {
    out[i] = Math.min(out[i]!, limit);
    limit = out[i]! - gap;
  }
  return out;
}
