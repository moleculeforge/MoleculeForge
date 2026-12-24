/** Six sides of a chemist's experience, counted from the different molecules they have built. */
import type { CatalogEntry } from "./catalog.ts";
import { FUNCTIONAL_GROUPS } from "./functionalGroups.ts";

export const MASTERY_AXES = ["GROUPS", "RINGS", "STEREO", "IONS", "LIFE", "GIANTS"] as const;
export type MasteryAxis = (typeof MASTERY_AXES)[number];

export interface Mastery {
  readonly axis: MasteryAxis;
  readonly found: number;
  /** Where the axis is full: enough molecules to have met the idea in many forms. */
  readonly goal: number;
}

const LIFE_ALBUMS = new Set(["BUILDING_BLOCKS", "MOLECULES_OF_JOY", "LEGENDARY_MACROMOLECULES"]);
const COUNTS: Readonly<Record<Exclude<MasteryAxis, "GROUPS">, { goal: number; has: (e: CatalogEntry) => boolean }>> = {
  RINGS: { goal: 20, has: (e) => e.rings > 0 },
  STEREO: { goal: 20, has: (e) => e.stereo > 0 },
  // Ions are written as separate parts in SMILES.
  IONS: { goal: 10, has: (e) => e.smiles.includes(".") || e.groups.METAL_CHELATE !== undefined },
  LIFE: { goal: 20, has: (e) => e.album !== null && LIFE_ALBUMS.has(e.album) },
  GIANTS: { goal: 15, has: (e) => e.heavy >= 20 },
};

/** `built` holds each discovered catalogue molecule once. */
export function mastery(built: readonly CatalogEntry[]): Mastery[] {
  return MASTERY_AXES.map((axis) => {
    if (axis === "GROUPS") return { axis, found: new Set(built.flatMap((e) => Object.keys(e.groups))).size, goal: FUNCTIONAL_GROUPS.length };
    const { goal, has } = COUNTS[axis];
    return { axis, found: built.filter(has).length, goal };
  });
}
/** How full an axis is, from 0 to 1. */
export const masteryShare = (m: Mastery): number => Math.min(1, m.found / m.goal);
