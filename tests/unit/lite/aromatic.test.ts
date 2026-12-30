// @vitest-environment node
/** Audit round 58: RDKit counts the lone pairs of a ring, and took white phosphorus, P₄S₃ and triaziridine for aromatic (the same
 * table as tests/unit/compute/test_lone_pair_rings.py).
 *
 * Audit round 59: it marks the triple bond of benzyne aromatic too, and the app kept that alone: saved in any format, benzyne came
 * back as benzene. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Molecule } from "@/ipc/schema";
import { parse, write } from "@/lite/engine/convert";
import { compute } from "@/lite/engine/descriptors";
import { sanitize } from "@/lite/engine/validate";
import { loadEngine, open, readJson, sketch } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
beforeAll(loadEngine);

const { aromatic: ROWS, arynes: ARYNES } = readJson<{
  aromatic: [name: string, smiles: string, canonical: string, bonds: number][];
  arynes: [name: string, smiles: string, canonical: string, formula: string][];
}>("tests/fixtures/drawings.json");
const aromatic = (m: Molecule) => m.bonds.filter((bond) => bond.order === "aromatic").length;
const value = (m: Molecule, key: string) => (compute(m)[key] as { value: number }).value;

describe("a ring of lone pairs is not aromatic", () => {
  it.each(ROWS)("%s", (_, smiles, canonical, bonds) => {
    const [flat, built] = [sketch(smiles), open(smiles)];
    const again = (["mol", "smiles"] as const).map((format) => parse(format, write(format, [built]))[0]!);
    for (const molecule of [flat, built, sanitize(built).molecule, ...again]) expect(aromatic(molecule)).toBe(bonds);
    expect([flat.meta.smiles, built.meta.smiles]).toEqual([canonical, canonical]);
    expect(value(built, "aromaticRingCount") > 0).toBe(bonds > 0);
  });

  it("in pentaphenylcyclopentaphosphane, whose logP was 12.7", () => {
    const molecule = sketch("P1(c2ccccc2)P(c2ccccc2)P(c2ccccc2)P(c2ccccc2)P1c1ccccc1");
    expect([aromatic(molecule), value(molecule, "logP")]).toEqual([30, 8.612]);
  });
});

describe("the triple bond of benzyne is kept", () => {
  it.each(ARYNES)("%s", (_, smiles, canonical, formula) => {
    const [flat, built] = [sketch(smiles), open(smiles)];
    expect([flat.meta.smiles, built.meta.smiles]).toEqual([canonical, canonical]);
    const again = (["mol", "sdf", "smiles"] as const).map((format) => parse(format, write(format, [built]))[0]!);
    for (const m of [flat, built, sanitize(built).molecule, ...again]) {
      expect([m.formula, m.meta.inchikey]).toEqual([formula, built.meta.inchikey]);
      expect(m.bonds.filter((bond) => bond.order === "triple")).toHaveLength(1);
    }
  });
});
