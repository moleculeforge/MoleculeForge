/** The verified molecule catalogue, in memory and in the molecules_catalog table. */
import { readFileSync } from "node:fs";
import { Catalog, type CatalogEntry } from "../../shared/src/catalog.ts";
import { type CompactStructure, decodeStructure } from "../../shared/src/structure.ts";
import type { Snapshot } from "../../shared/src/graph.ts";
import type { Database } from "./adapters/db.ts";

const data = (name: string) => readFileSync(new URL(`../../shared/data/${name}`, import.meta.url), "utf8");
export const catalog = new Catalog(JSON.parse(data("catalog.json")) as CatalogEntry[]);
let structures: Record<string, CompactStructure> | undefined;
export const structureOf = (key: string): Snapshot => decodeStructure((structures ??= JSON.parse(data("structures.json")) as Record<string, CompactStructure>)[key]!);

/** Write the catalogue into the database. Tips written by champions stay. */
export async function seedCatalog(db: Database): Promise<void> {
  await db.tx(async (sql) => {
    for (const e of catalog.entries) {
      await sql.run(
        `INSERT INTO molecules_catalog (canonical_hash, canonical_aliases_json, molecular_formula, common_name_th, common_name_en, iupac_name,
           difficulty_band, base_max_score, living_reaction_type, album_code, benchmark_metrics_json, codex_content_json)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (canonical_hash) DO UPDATE SET canonical_aliases_json = EXCLUDED.canonical_aliases_json, molecular_formula = EXCLUDED.molecular_formula,
           common_name_th = EXCLUDED.common_name_th, common_name_en = EXCLUDED.common_name_en, iupac_name = EXCLUDED.iupac_name,
           difficulty_band = EXCLUDED.difficulty_band, base_max_score = EXCLUDED.base_max_score, living_reaction_type = EXCLUDED.living_reaction_type,
           album_code = EXCLUDED.album_code, benchmark_metrics_json = EXCLUDED.benchmark_metrics_json, codex_content_json = EXCLUDED.codex_content_json`,
        [
          e.hash, JSON.stringify(e.aliases), e.formula, e.th, e.en, e.iupac, e.band, e.score, e.effect, e.album,
          JSON.stringify({ molarMass: e.mw, atoms: e.atoms, heavyAtoms: e.heavy, rings: e.rings, aromaticRings: e.aromaticRings, stereo: e.stereo, groups: e.groups, benchmark: e.benchmark }),
          JSON.stringify({ key: e.key, factTh: e.factTh, factEn: e.factEn, smiles: e.smiles, inchikey: e.inchikey }),
        ],
      );
    }
  });
}
