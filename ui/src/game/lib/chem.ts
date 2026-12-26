/** The bundled catalogue and structures. Only the game's own chunk imports them. */
import catalogData from "@shared-data/catalog.json";
import structureData from "@shared-data/structures.json";
import { Catalog, type CatalogEntry } from "@shared/catalog.ts";
import type { Snapshot } from "@shared/graph.ts";
import { type CompactStructure, decodeStructure } from "@shared/structure.ts";

export const catalog = new Catalog(catalogData as unknown as CatalogEntry[]);
export const structures = structureData as unknown as Readonly<Record<string, CompactStructure>>;

const decoded = new Map<string, Snapshot>();
/** A catalogue molecule in 3D, or undefined for an unknown key. */
export function structureOf(key: string): Snapshot | undefined {
  const known = decoded.get(key);
  if (known) return known;
  if (!Object.hasOwn(structures, key)) return undefined;
  const snapshot = decodeStructure(structures[key]!);
  decoded.set(key, snapshot);
  return snapshot;
}

/** Name of a catalogue molecule in the player's language. */
export const nameOf = (key: string, lang: string): string => {
  const entry = catalog.get(key);
  return entry ? (lang.startsWith("th") ? entry.th : entry.en) : key;
};
export const factOf = (entry: CatalogEntry, lang: string): string => (lang.startsWith("th") ? entry.factTh : entry.factEn);
