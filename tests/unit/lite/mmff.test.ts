// @vitest-environment node
/**
 * Audit loop 57, the web edition: OpenChemLib's MMFF94 where its table or its idea of aromatic rings has gaps (ui/src/lite/
 * engine/ocl.ts). The desktop's counterpart, with the same molecules, is test_mmff.py.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Molecule } from "@/ipc/schema";
import { quickRelax, repair } from "@/lite/engine/geometry";
import { completeBonds } from "@/lite/engine/ocl";
import { MMFF_BONDS } from "@/lite/engine/tables.generated";
import { distance } from "@/lite/engine/vectors";
import { job, lengths, loadEngine, mean, minimised, open, places, readJson, relaxed, sketch } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
beforeAll(loadEngine);

const TABLES = readJson<{
  single: { rows: [smiles: string, a: string, b: string, length: number][] };
  rings: { rows: [name: string, smiles: string, bonds: [i: number, j: number, length: number][]][] };
  kept: { rows: [name: string, smiles: string][] };
}>("tests/fixtures/mmff.json");
/** OpenChemLib's own rows: two lines of heading, then the bond's type, its atoms' types, force constant and length. */
const own = readJson<Record<string, string>>("ui/node_modules/openchemlib/dist/resources.json")["/resources/forcefield/mmff94/bond.csv"]!;
const rowsOf = (csv: string) => csv.trim().split("\n").slice(2).map((line) => line.split(",").map(Number));
const key = (row: number[]) => [row[0], ...[row[1]!, row[2]!].sort((p, q) => p - q)].join();

const heavyBonds = (m: Molecule) => m.bonds.filter((b) => m.atoms[b.a]!.el !== "H" && m.atoms[b.b]!.el !== "H");
const between = (m: Molecule, i: number, j: number) => distance(places(m)[i]!, places(m)[j]!);
const repaired = async (m: Molecule) => ((await repair(m, "auto", "auto", job())) as { molecule: Molecule }).molecule;
const orders = (m: Molecule) => heavyBonds(m).map((b) => `${Math.min(b.a, b.b)}-${Math.max(b.a, b.b)} ${b.order}`).sort();

describe("bonds MMFF94 lacks", () => {
  it("are given only where it has none", () => {
    const known = new Set(rowsOf(own).map(key));
    expect(known.size).toBeGreaterThan(400);
    expect(MMFF_BONDS.filter((row) => known.has(key(row)))).toEqual([]);
    expect(new Set(MMFF_BONDS.map(key)).size).toBe(MMFF_BONDS.length);
  });
  it("stand in their place in its table", () => {
    const complete = completeBonds(own);
    const rows = rowsOf(complete);
    expect(Number(complete.split("\n")[0])).toBe(rows.length);
    expect(rows.length).toBe(rowsOf(own).length + MMFF_BONDS.length);
    // It looks a bond up by the lower type, the higher type, then the bond's own type.
    const order = rows.map((row) => row[1]! * 1e4 + row[2]! * 10 + row[0]!);
    expect(order).toEqual([...order].sort((p, q) => p - q));
  });
  it.each(TABLES.single.rows)("%s has its %s–%s bond as measured", async (smiles, a, b, length) => {
    const { geometry, converged } = await minimised(open(smiles));
    expect(converged).toBe(true);
    expect(Math.abs(mean(lengths(geometry, a, b, "single")) - length)).toBeLessThan(0.03);
  });
});

describe("rings", () => {
  it.each(TABLES.rings.rows)("%s has the bonds it has in truth", async (_, smiles, bonds) => {
    for (const m of [open(smiles), (await minimised(open(smiles))).geometry]) {
      for (const [i, j, length] of bonds) expect(Math.abs(between(m, i, j) - length), `${i}-${j}`).toBeLessThan(0.045);
    }
  });
  it.each(TABLES.kept.rows)("the bonds of %s stay as they are drawn", async (_, smiles) => {
    const drawn = orders(sketch(smiles));
    expect(drawn.join()).toContain("aromatic");
    const m = open(smiles);
    const results = [m, await relaxed(sketch(smiles)), (await minimised(m)).geometry, await repaired(m)];
    for (const result of results) expect(orders(result)).toEqual(drawn);
  });
  it.each([
    ["azulene", "c1ccc2cccc2cc1"], ["guaiazulene", "CC(C)c1ccc(C)c2ccc(C)c2c1"], ["2-azaazulene", "c1ccc2cncc2cc1"], ["benzotropylium", "c1ccc2c(c1)C=CC=C[CH+]2"],
  ])("%s has no bonds of 1.54 Å in its rings", (_, smiles) => {
    // Its bonds alternate here, where the desktop has them even: OpenChemLib takes parameters for types of atoms only.
    const m = open(smiles);
    const inRings = heavyBonds(m).filter((b) => b.order === "aromatic").map((b) => between(m, b.a, b.b));
    expect(inRings.length).toBeGreaterThan(9);
    expect(Math.max(...inRings)).toBeLessThan(1.49);
    // Of a double bond: 1.34 Å between carbons, 1.30 to nitrogen.
    expect(Math.min(...inRings)).toBeGreaterThan(1.29);
  });
  it("tropylium's bonds are alike", () => {
    const m = open("C1=CC=C[CH+]C=C1");
    const found = heavyBonds(m).map((b) => between(m, b.a, b.b));
    expect(Math.max(...found) - Math.min(...found)).toBeLessThan(0.005);
  });
});

describe("hydrogens that have lost their bonds", () => {
  it.each([["ethanol", "CCO"], ["caffeine", "Cn1c(=O)c2c(ncn2C)n(C)c1=O"], ["aspirin", "CC(=O)Oc1ccccc1C(=O)O"]])("do not tear %s apart", async (_, smiles) => {
    const whole = open(smiles);
    const loose: Molecule = { ...whole, bonds: heavyBonds(whole) };
    const longest = (m: Molecule) => Math.max(...heavyBonds(m).map((b) => between(m, b.a, b.b)));
    expect(longest(await quickRelax(loose, job(), 300, true))).toBeLessThan(1.6);
    expect(longest(await repaired(loose))).toBeLessThan(1.6);
    await expect(minimised(loose)).rejects.toMatchObject({ data: { code: "DESKTOP_ONLY" } });
  });
});
