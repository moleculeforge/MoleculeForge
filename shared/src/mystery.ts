/** The Daily 3-Minute Mystery: one molecule a day, clues that unlock with time, and no answer in any response. */
import type { Catalog, CatalogEntry } from "./catalog.ts";

export interface Clue {
  /** Key of the clue's text (game:mystery.clue.<kind>). */
  readonly kind: "fact" | "size" | "mass" | "groups" | "rings" | "formula";
  readonly params: Readonly<Record<string, string | number>>;
  /** Free text, only for the opening fact. */
  readonly textEn?: string;
  readonly textTh?: string;
}

/** Seconds after the challenge begins at which each clue appears. */
export const CLUE_TIMES = [0, 25, 50, 80, 115, 150] as const;
export const MYSTERY_SECONDS = 180;

/** Molecules small enough to find and draw in three minutes. */
export const mysteryPool = (catalog: Catalog): CatalogEntry[] =>
  catalog.entries.filter((e) => e.heavy >= 3 && e.heavy <= 14 && e.stereo <= 1 && !e.groups.METAL_CHELATE).sort((a, b) => (a.key < b.key ? -1 : 1));

/** Turn a random-looking number (an HMAC of the date) into the day's molecule. */
export const mysteryTarget = (catalog: Catalog, random: number): CatalogEntry => {
  const pool = mysteryPool(catalog);
  return pool[Math.abs(Math.trunc(random)) % pool.length]!;
};

export function clueCount(elapsedMs: number): number {
  return CLUE_TIMES.filter((t) => elapsedMs >= t * 1000).length;
}

/** The clues of a molecule, weakest first. None contains its name, key or hash. */
export function cluesFor(entry: CatalogEntry): Clue[] {
  const groups = Object.keys(entry.groups).sort();
  return [
    { kind: "fact", params: {}, textEn: entry.factEn, textTh: entry.factTh },
    { kind: "size", params: { atoms: entry.atoms, heavy: entry.heavy } },
    { kind: "mass", params: { mass: Math.round(entry.mw * 10) / 10 } },
    { kind: "groups", params: { groups: groups.join(",") || "NONE" } },
    { kind: "rings", params: { rings: entry.rings, aromatic: entry.aromaticRings } },
    { kind: "formula", params: { formula: entry.formula } },
  ];
}
