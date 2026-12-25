/**
 * Second half of scripts/build_game_catalog.py: read RDKit's records on stdin and write
 * shared/data/catalog.json with everything the game computes itself (canonical hashes of each
 * molecule and its aliases, functional groups, score, band, polarity and calculation topic).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { albumOf, ALBUMS } from "../shared/src/albums.ts";
import { calcFacts } from "../shared/src/calculations.ts";
import { canonicalHash, hillFormula } from "../shared/src/canonical.ts";
import type { CatalogEntry } from "../shared/src/catalog.ts";
import { detectGroups } from "../shared/src/functionalGroups.ts";
import { dipoleMagnitude, validateMolecule } from "../shared/src/precision.ts";
import { bandOf, heuristicBase, measure } from "../shared/src/scoring.ts";
import { type CompactStructure, decodeStructure } from "../shared/src/structure.ts";

interface Row {
  key: string; score: number | null; effect: CatalogEntry["effect"]; en: string; th: string; iupac: string; factEn: string; factTh: string;
  smiles: string; formula: string; mw: number; inchikey: string; aliases: CompactStructure[];
}
const data = new URL("../shared/data/", import.meta.url);
const rows = JSON.parse(readFileSync(0, "utf8")) as Row[];
const structures = JSON.parse(readFileSync(new URL("structures.json", data), "utf8")) as Record<string, CompactStructure>;

/**
 * Lone pairs, not bond arrows, decide these: gas-phase dipoles in debye from the CRC Handbook of Chemistry and Physics. The
 * tables of NSRDS-NBS 10 (1967) agree to 0.01 D, but for pyrrole, of which they have an older 1.84, and indole, which they lack.
 */
const MEASURED: Record<string, number> = {
  pyrrole: 1.77, indole: 2.11, phosphine: 0.57, thiophene: 0.55, "nitric-oxide": 0.16, "carbon-monoxide": 0.11, "nitrous-oxide": 0.16,
};
/** The Story Clinic asks these about a particular idea. */
const TOPIC: Record<string, CatalogEntry["topic"]> = {
  water: "POLARITY", "acetic-acid": "UNSATURATION", "isoamyl-acetate": "MOLAR_MASS", "ethyl-acetate": "MOLAR_MASS", menthol: "UNSATURATION",
  vanillin: "UNSATURATION", caffeine: "UNSATURATION", aspirin: "UNSATURATION", "vitamin-c": "UNSATURATION", dopamine: "MOLAR_MASS",
  serotonin: "UNSATURATION", atp: "FORMAL_CHARGE", "chlorophyll-core": "MOLAR_MASS",
};

const problems: string[] = [];
const owner = new Map<string, string>();
const entries = rows.map((row): CatalogEntry => {
  const analysed = [structures[row.key]!, ...row.aliases].map((s, k) => {
    const v = validateMolecule(decodeStructure(s));
    if (!v.ok || !v.analysis) throw new Error(`${row.key} (form ${k}): ${JSON.stringify(v.issues)}`);
    return v.analysis;
  });
  const main = analysed[0]!;
  const hashes = [...new Set(analysed.map((a) => canonicalHash(a).full))];
  for (const h of hashes) {
    const taken = owner.get(h);
    if (taken) problems.push(`${row.key} has the same hash as ${taken}`);
    owner.set(h, row.key);
  }
  const base = row.score ?? heuristicBase(measure(main));
  const facts = calcFacts(main, { dipole: dipoleMagnitude(main.mol), measured: MEASURED[row.key], topic: TOPIC[row.key] });
  const groups = detectGroups(main).counts;
  return {
    key: row.key, hash: hashes[0]!, aliases: hashes.slice(1),
    en: row.en, th: row.th, iupac: row.iupac, factEn: row.factEn, factTh: row.factTh,
    formula: hillFormula(main.mol.atoms), mw: facts.molarMass, smiles: row.smiles, inchikey: row.inchikey,
    score: base, band: bandOf(base), benchmark: row.score !== null, effect: row.effect, album: albumOf(row.key),
    atoms: main.mol.atoms.length, heavy: main.mol.atoms.filter((a) => a.z > 1).length,
    rings: main.rings.rings.length, aromaticRings: main.aromatic.filter(Boolean).length,
    stereo: [...main.stereo.centers.values()].filter((s) => s === "R" || s === "S").length,
    groups, dipole: facts.dipole, ...(facts.measured === null ? {} : { measured: facts.measured }), topic: facts.topic,
  };
});
for (const album of ALBUMS) for (const key of album.molecules) if (!structures[key]) problems.push(`album ${album.code} names unknown molecule ${key}`);
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
writeFileSync(new URL("catalog.json", data), `[\n${entries.map((e) => JSON.stringify(e)).join(",\n")}\n]\n`);
console.log(`${entries.length} molecules, ${owner.size} hashes, ${entries.filter((e) => e.benchmark).length} benchmarks`);
