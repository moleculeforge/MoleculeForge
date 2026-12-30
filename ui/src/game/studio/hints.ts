/** Three hints towards a molecule: what kinds of atoms sit together, what shape it has, and a drawing. */
import { displayFormula } from "@shared/canonical.ts";
import type { CatalogEntry } from "@shared/catalog.ts";
import { elementGap } from "@shared/compare.ts";
import type { Snapshot } from "@shared/graph.ts";
import { catalog, structureOf } from "../lib/chem";

export const HINT_LEVELS = 3;

export type Hint =
  | { readonly kind: "groups"; readonly target: string; readonly groups: readonly (readonly [string, number])[] }
  | { readonly kind: "shape"; readonly target: string; readonly formula: string; readonly rings: number; readonly aromatic: number; readonly stereo: number }
  | { readonly kind: "blueprint"; readonly target: string };

export function hintFor(entry: CatalogEntry, level: number): Hint {
  if (level <= 1) return { kind: "groups", target: entry.key, groups: Object.entries(entry.groups).map(([g, n]) => [g, n as number] as const) };
  if (level === 2) return { kind: "shape", target: entry.key, formula: displayFormula(entry.formula), rings: entry.rings, aromatic: entry.aromaticRings, stereo: entry.stereo };
  return { kind: "blueprint", target: entry.key };
}

/**
 * The catalogue molecule a free drawing is closest to: it must still have room for every heavy atom
 * drawn so far, and the fewer atoms are missing the better. New molecules come before known ones.
 */
export function suggestion(drawn: Snapshot, known: ReadonlySet<string>): CatalogEntry {
  let best: CatalogEntry | null = null;
  let bestCost = Infinity;
  for (const entry of catalog.entries) {
    const target = structureOf(entry.key);
    if (!target) continue;
    const gap = Object.entries(elementGap(drawn, target)).filter(([el]) => el !== "H");
    if (gap.some(([, n]) => n < 0)) continue;
    const missing = gap.reduce((s, [, n]) => s + n, 0);
    // An empty board gets something small to begin with, a finished molecule gets the next step up.
    const cost = missing + (missing === 0 && drawn.atoms.length > 0 ? 3 : 0) + (known.has(entry.key) ? 6 : 0) + entry.score / 400;
    if (cost < bestCost) [best, bestCost] = [entry, cost];
  }
  return best ?? catalog.get("water")!;
}
