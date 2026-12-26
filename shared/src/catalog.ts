/** The precomputed molecule catalogue and lookup by canonical hash. */
import type { CanonicalHash } from "./canonical.ts";
import type { Topic } from "./calculations.ts";
import type { FunctionalGroup } from "./functionalGroups.ts";

export const LIVING_EFFECTS = [
  "AQUA_RIPPLE", "ENERGETIC_SPARK", "FROST_BLOOM", "AROMA_PASTEL_PLUME",
  "EFFERVESCENT_FIZZ", "BIOLUMINESCENT_GLOW", "MEDICINAL_SHIELD", "IONIC_CRYSTAL_LATTICE",
] as const;
export type LivingEffect = (typeof LIVING_EFFECTS)[number];

export interface CatalogEntry {
  readonly key: string;
  readonly hash: string;
  /** Other drawings of the same substance: zwitterions, tautomers, anomers and open chains. */
  readonly aliases: readonly string[];
  readonly en: string;
  readonly th: string;
  readonly iupac: string;
  readonly factEn: string;
  readonly factTh: string;
  readonly formula: string;
  readonly mw: number;
  readonly smiles: string;
  readonly inchikey: string;
  readonly score: number;
  readonly band: number;
  /** One of the 100 calibrated benchmarks (its score is fixed by the specification). */
  readonly benchmark: boolean;
  readonly effect: LivingEffect;
  readonly album: string | null;
  readonly atoms: number;
  readonly heavy: number;
  readonly rings: number;
  readonly aromaticRings: number;
  readonly stereo: number;
  readonly groups: Partial<Record<FunctionalGroup, number>>;
  readonly dipole: number;
  /** Measured gas-phase dipole, D, where bond arrows alone mislead. */
  readonly measured?: number;
  readonly topic: Topic;
}

/** What a hash turned out to be. `near` is a catalogue molecule with the same bonds but other stereochemistry. */
export interface CatalogMatch {
  readonly exact: CatalogEntry | null;
  readonly near: CatalogEntry | null;
}

export class Catalog {
  readonly entries: readonly CatalogEntry[];
  private readonly byHash = new Map<string, CatalogEntry>();
  private readonly byConstitution = new Map<string, CatalogEntry>();
  private readonly byKey = new Map<string, CatalogEntry>();

  constructor(entries: readonly CatalogEntry[]) {
    this.entries = entries;
    for (const e of entries) {
      this.byKey.set(e.key, e);
      for (const h of [e.hash, ...e.aliases]) {
        this.byHash.set(h, e);
        const constitution = h.slice(0, h.lastIndexOf("."));
        if (!this.byConstitution.has(constitution)) this.byConstitution.set(constitution, e);
      }
    }
  }
  get(key: string): CatalogEntry | undefined {
    return this.byKey.get(key);
  }
  /** The entry whose main hash or alias this is. */
  byAnyHash(hash: string): CatalogEntry | undefined {
    return this.byHash.get(hash);
  }
  match(hash: CanonicalHash): CatalogMatch {
    const exact = this.byHash.get(hash.full) ?? null;
    return { exact, near: exact ? null : (this.byConstitution.get(hash.constitution) ?? null) };
  }
}
