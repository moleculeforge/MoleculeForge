// @vitest-environment node
/**
 * Audit loop 57, the web edition: OpenChemLib's MMFF94 where its table or its idea of aromatic rings has gaps (ui/src/lite/
 * engine/ocl.ts). The desktop's counterpart, with the same molecules, is test_mmff.py.
 *
 * Audit loop 59: nothing held the ends of an allene, a carbodiimide or a butatriene (engine/torsions.ts).
 * Audit loop 60: rings of three with silicon, phosphorus or sulfur atoms that have four neighbours were torn or lopsided.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Molecule } from "@/ipc/schema";
import { quickRelax, repair } from "@/lite/engine/geometry";
import { build, completeBonds, ForceField } from "@/lite/engine/ocl";
import { atomicNumber } from "@/lite/engine/rdkit";
import { MMFF_BONDS } from "@/lite/engine/tables.generated";
import { chainsOf, turnedTo, twistEnergy, type Chain } from "@/lite/engine/torsions";
import { geometryIssues } from "@/lite/engine/validate";
import { distance, type Vec3 } from "@/lite/engine/vectors";
import { atomsOf, job, lengths, loadEngine, mean, minimised, near, open, places, readJson, relaxed, sketch, turn } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
beforeAll(loadEngine);

const TABLES = readJson<{
  single: { rows: [smiles: string, a: string, b: string, length: number][] };
  rings: { rows: [name: string, smiles: string, bonds: [i: number, j: number, length: number][]][] };
  kept: { rows: [name: string, smiles: string][] };
  threes: { rows: [name: string, smiles: string][] };
  heavyThrees: { rows: [name: string, smiles: string, bonds: [i: number, j: number, length: number][]][] };
  chains: { rows: [name: string, smiles: string, turn: number][] };
  chainsBesideOthers: { rows: [name: string, smiles: string, turn: number][] };
  chainsInRings: { rows: [name: string, smiles: string, turns: number[]][] };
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

/** How far (°) what is bound to the double bonds between carbon atoms lies out of their planes, at the worst of them. */
function folded(m: Molecule): number {
  const at = places(m);
  let worst = 0;
  for (const { a, b, order } of m.bonds) {
    if (order !== "double" || m.atoms[a]!.el !== "C" || m.atoms[b]!.el !== "C") continue;
    for (const x of near(m, a)) for (const y of near(m, b)) {
      if (x === b || y === a || x === y) continue;
      const found = Math.abs(turn(at[x]!, at[a]!, at[b]!, at[y]!));
      worst = Math.max(worst, Math.min(found, 180 - found));
    }
  }
  return worst;
}

describe("rings of three with a double bond", () => {
  it.each(TABLES.threes.rows)("what is bound to %s lies in its plane", async (_, smiles) => {
    const m = open(smiles);
    expect(folded(m)).toBeLessThan(6);
    // Live physics, which leaves alone what MMFF94 would fold.
    expect(folded(await relaxed(m))).toBeLessThan(6);
  });
  it("those that MMFF94 folds are not given to it", async () => {
    for (const smiles of ["FC1=CC1", "COC1=CC1", "CN1C=C1"]) await expect(minimised(open(smiles)), smiles).rejects.toMatchObject({ data: { code: "DESKTOP_ONLY" } });
    for (const smiles of ["CC1=CC1", "OC(=O)C1=CC1", "C1=CCC1", "FC1CC1"]) expect((await minimised(open(smiles))).converged, smiles).toBe(true);
  });
});

describe("rings of three with a crowded silicon, phosphorus or sulfur atom", () => {
  it.each(TABLES.heavyThrees.rows)("that of %s stays whole", async (_, smiles, expected) => {
    // Opened, and relaxed from a drawing: MMFF94 had P–C bonds of 2.27 and 1.73 Å.
    for (const m of [open(smiles), await relaxed(sketch(smiles))]) {
      const found = expected.map(([i, j]) => between(m, i, j));
      found.forEach((length, k) => expect(Math.abs(length - expected[k]![2]), `${length} Å for ${expected[k]![2]}`).toBeLessThan(0.14));
      found.forEach((one, k) => found.forEach((two, l) => expected[k]![2] === expected[l]![2] && expect(Math.abs(one - two)).toBeLessThan(0.01)));
    }
  });
  it("and is not given to MMFF94", async () => {
    for (const smiles of ["CP1(=O)CC1", "C[Si]1(C)CC1", "O=S1(=O)CC1"]) await expect(minimised(open(smiles)), smiles).rejects.toMatchObject({ data: { code: "DESKTOP_ONLY" } });
    for (const smiles of ["CP1CC1", "C1CS1", "O=S1CC1", "CP1(=O)CCC1", "C[Si](C)(C)C1CC1"]) expect((await minimised(open(smiles))).converged, smiles).toBe(true);
  });
});

describe("double bonds one after the other", () => {
  const VALUE: Record<string, number> = { single: 1, double: 2, triple: 3 };
  /** The molecule as the force field has it (none of these has an aromatic bond but in a benzene ring, where no chain is). */
  const built = (m: Molecule, at = places(m)) => build(m.atoms.map((a, i) => ({ z: atomicNumber(a.el)!, charge: a.charge, isotope: 0, pos: at[i]! })),
    m.bonds.map(({ a, b, order }) => ({ a, b, order: VALUE[order] ?? 1 })));
  const chains = (m: Molecule) => chainsOf(built(m).graph);
  const turnsOf = (chain: Chain, at: Vec3[]) => chain.pairs.map(([p, q]) => turn(at[p]!, at[chain.first]!, at[chain.last]!, at[q]!));
  /** The turns between the groups at the ends, folded to 0 (in one plane) … 90° (at right angles). */
  const betweenEnds = (m: Molecule) => chains(m).flatMap((chain) => turnsOf(chain, places(m))).map((t) => Math.min(Math.abs(t), 180 - Math.abs(t)));

  it.each(TABLES.chains.rows)("the groups at the ends of %s are where its π electrons hold them", async (_, smiles, expected) => {
    // Opened, minimised, and relaxed from a drawing, in which they lie flat.
    const opened = open(smiles);
    const flat = await relaxed(sketch(smiles));
    for (const m of [opened, (await minimised(opened)).geometry, flat, (await minimised(flat)).geometry, await repaired(opened)]) {
      const found = betweenEnds(m);
      expect(found.length).toBeGreaterThan(0);
      for (const t of found) expect(Math.abs(t - expected), `${t}°`).toBeLessThan(4);
      expect(geometryIssues(m)).toEqual([]);
    }
  });
  it.each(TABLES.chainsBesideOthers.rows)("and of %s, which MMFF94 has no types for", async (_, smiles, expected) => {
    for (const m of [open(smiles), await relaxed(sketch(smiles))]) {
      const found = betweenEnds(m);
      expect(found.length).toBeGreaterThan(0);
      for (const t of found) expect(Math.abs(t - expected), `${t}°`).toBeLessThan(4);
      expect(geometryIssues(m)).toEqual([]);
    }
  });
  it.each(TABLES.chainsInRings.rows)("%s holds them as far as its ring lets it", async (_, smiles, expected) => {
    for (const m of [open(smiles), (await minimised(open(smiles))).geometry]) {
      const found = betweenEnds(m).sort((p, q) => p - q);
      expect(found).toHaveLength(expected.length);
      found.forEach((t, k) => expect(Math.abs(t - expected[k]!), `${t}° for ${expected[k]}°`).toBeLessThan(12));
      expect(geometryIssues(m)).toEqual([]);
    }
  });
  it.each(["CC=C=CC", "ClC=C=CCl", "CC=C=C=C=CC", "C1=C=CCCCCCC1"])("%s keeps its hand", async (smiles) => {
    const opened = open(smiles);
    const mirrored: Molecule = { ...opened, atoms: opened.atoms.map((a) => ({ ...a, x: -a.x })) };
    const first = (m: Molecule) => turnsOf(chains(m)[0]!, places(m))[0]!;
    expect(first(mirrored)).toBeCloseTo(-first(opened), 6);
    for (const m of [opened, mirrored]) {
      expect(Math.abs(first((await minimised(m)).geometry) - first(m))).toBeLessThan(6);
      expect(Math.abs(first(await relaxed(m)) - first(m))).toBeLessThan(6);
    }
  });
  it("either isomer of a butatriene stays itself", async () => {
    const [chain] = chains(open("CC=C=C=CC"));
    const one = open("CC=C=C=CC");
    const other: Molecule = { ...one, atoms: turnedTo(chain!, places(one), Math.abs(turnsOf(chain!, places(one))[0]!) < 90 ? 180 : 0).map(([x, y, z], i) => ({ ...one.atoms[i]!, x, y, z })) };
    const first = (m: Molecule) => Math.abs(turnsOf(chain!, places(m))[0]!);
    expect(Math.abs(first(one) - first(other))).toBeCloseTo(180, 0);
    for (const m of [one, other]) expect(Math.abs(first((await minimised(m)).geometry) - first(m))).toBeLessThan(4);
  });
  it.each<[string, [number, boolean][]]>([
    ["C=C=C", [[7, false]]], ["CC=C=C=CC", [[5.6, true]]], ["CN=C=NC", [[7, false]]], ["CC=C=C=C=CC", [[4.48, false]]], ["C=C=CC=C=C", [[7, false], [7, false]]],
    ["O=C=O", []], ["CN=[N+]=[N-]", []], ["C=[N+]=[N-]", []], ["O=S=O", []], ["CN=S=NC", []], ["C=CC=C", []], ["CC#CC", []], ["C=C", []],
    ["C[Ru](C)=C=C(C)C", []], ["CC(C)=C=[Ru](C)C", []],
  ])("%s has these chains", (smiles, expected) => {
    // The web edition does not build the complexes in 3D: their drawing has the same bonds.
    expect(chains((smiles.includes("Ru") ? sketch : open)(smiles)).map(({ strength, flat }) => [Math.round(strength * 100) / 100, flat])).toEqual(expected);
  });
  it.each(["CC=C=CCCC", "CCCC=C=CC", "CC=C=C=CCCC", "CCCC=C=C=CC"])("the smaller end of %s turns to any angle", (smiles) => {
    const m = open(smiles);
    const [chain] = chains(m) as [Chain];
    for (const degrees of [-150, -90, -30, 0, 60, 120, 180]) {
      const at = turnedTo(chain, places(m), degrees);
      expect(Math.cos(((turnsOf(chain, at)[0]! - degrees) * Math.PI) / 180), `${degrees}°`).toBeCloseTo(1, 9);
      // What moves is the methyl group's end: its four atoms and the hydrogen beside it.
      expect(at.filter((p, i) => distance(p, places(m)[i]!) > 1e-9).length).toBeLessThanOrEqual(5);
    }
  });
  it("the energy has what turning an end costs", async () => {
    const m = (await minimised(open("CC=C=CC"))).geometry;
    const [chain] = chains(m) as [Chain];
    const at = places(m);
    const now = turnsOf(chain, at)[0]!;
    expect(chain.pairs).toHaveLength(4);
    expect(twistEnergy([chain], at)).toBeCloseTo(0, 1);
    // V₂/2 · (1 + cos 2φ) for each of the four pairs: all of it when they lie flat, a quarter 30° from rest.
    expect(twistEnergy([chain], turnedTo(chain, at, 0))).toBeCloseTo(4 * 7, 1);
    expect(twistEnergy([chain], turnedTo(chain, at, now - 30))).toBeCloseTo(7, 1);
    // Turning is a turn: no distance within either end changes.
    const flat = turnedTo(chain, at, 0);
    for (const b of m.bonds) expect(distance(flat[b.a]!, flat[b.b]!)).toBeCloseTo(distance(at[b.a]!, at[b.b]!), 9);
    // The force field's own energy has it: flat, 2,3-pentadiene is well above its minimum.
    const energyAt = (p: Vec3[]) => new ForceField(built(m, p), "MMFF94").energy();
    expect(energyAt(flat) - energyAt(at)).toBeGreaterThan(25);
  });
});

describe("radicals", () => {
  // OpenChemLib fills an open valence with a hydrogen of its own, and then has no energy for a molecule in which that is missing.
  it.each([["ethyl", "C[CH2]"], ["benzyl", "[CH2]c1ccccc1"], ["phenyl", "c1cc[c]cc1"], ["methoxyl", "C[O]"], ["dimethyl nitroxide", "CN(C)[O]"]])("%s has a force field as it is", async (_, smiles) => {
    const m = open(smiles);
    const { converged, geometry, properties } = await minimised(m);
    expect(converged).toBe(true);
    expect(Object.keys(properties)).toContain("potentialEnergy");
    expect(atomsOf(geometry, "H")).toHaveLength(atomsOf(m, "H").length);
    expect(geometryIssues(geometry)).toEqual([]);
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
