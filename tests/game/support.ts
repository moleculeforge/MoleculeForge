/** Small helpers for building molecules in tests. */
import { readFileSync } from "node:fs";
import { analyze, canonicalHash } from "../../shared/src/canonical.ts";
import { elementBySymbol } from "../../shared/src/chemistryConstants.ts";
import type { BondOrder, Snapshot, Vec3 } from "../../shared/src/graph.ts";
import { fillHydrogens, relaxSnapshot } from "../../shared/src/physics.ts";
import { type CompactStructure, decodeStructure } from "../../shared/src/structure.ts";
import { Catalog, type CatalogEntry } from "../../shared/src/catalog.ts";

const data = (name: string): string => readFileSync(new URL(`../../shared/data/${name}`, import.meta.url), "utf8");
export const structures = JSON.parse(data("structures.json")) as Record<string, CompactStructure>;
export const catalog = new Catalog(JSON.parse(data("catalog.json")) as CatalogEntry[]);
export const known = (key: string): Snapshot => decodeStructure(structures[key]!);

export interface Draft {
  /** "C C O", with charges as "N+" or "O-". */
  atoms: string;
  /** "0-1 1=2 2#3 0:1" (single, double, triple, aromatic). */
  bonds?: string;
  at?: Vec3[];
}

/** A drawing exactly as given: no hydrogens added, atoms on a loose helix unless placed. */
export function draw({ atoms, bonds = "", at }: Draft): Snapshot {
  const order: Record<string, BondOrder> = { "-": 1, "=": 2, "#": 3, ":": 1.5 };
  return {
    atoms: atoms.trim().split(/\s+/).map((token, i) => {
      const [, symbol, sign] = token.match(/^([A-Z][a-z]?)([+-]*)$/)!;
      const charge = [...sign!].reduce((s, c) => s + (c === "+" ? 1 : -1), 0);
      return { z: elementBySymbol(symbol!)!.z, charge, pos: at?.[i] ?? [1.4 * i, Math.sin(i * 1.9), Math.cos(i * 2.3)] };
    }),
    bonds: bonds.trim() === "" ? [] : bonds.trim().split(/\s+/).map((token) => {
      const [, a, mark, b] = token.match(/^(\d+)([-=#:])(\d+)$/)!;
      return { a: Number(a), b: Number(b), order: order[mark!]! };
    }),
  };
}

/** Draw the skeleton, add the missing hydrogens and relax it, as a player does with the studio's tools. */
export const build = (draft: Draft): Snapshot => relaxSnapshot(fillHydrogens(draw(draft)));

export const hashOf = (s: Snapshot): string => canonicalHash(analyze(s)).full;
export const constitutionOf = (s: Snapshot): string => canonicalHash(analyze(s)).constitution;

/** The same molecule with its atoms and bonds listed in another order. */
export function shuffle(s: Snapshot, seed: number): Snapshot {
  let state = seed;
  const random = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
  const order = s.atoms.map((_a, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  const to = new Map(order.map((old, now) => [old, now]));
  const bonds = s.bonds.map((b) => (random() < 0.5 ? { a: to.get(b.a)!, b: to.get(b.b)!, order: b.order } : { a: to.get(b.b)!, b: to.get(b.a)!, order: b.order }));
  return { atoms: order.map((i) => s.atoms[i]!), bonds: bonds.sort(() => random() - 0.5) };
}

export const mirror = (s: Snapshot): Snapshot => ({ atoms: s.atoms.map((a) => ({ ...a, pos: [-a.pos[0], a.pos[1], a.pos[2]] as Vec3 })), bonds: s.bonds });
