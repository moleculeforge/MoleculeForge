// @vitest-environment node
/**
 * Audit loop 57, the web edition: saturated rings are chairs, and chains and groups have their best form (ui/src/lite/engine/
 * conformers.ts, generate.ts). The desktop's counterpart, with the same molecules, is test_conformers.py.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Molecule } from "@/ipc/schema";
import { isChair, placeHydrogens, saturatedRings, toChairs, turnBonds, undecided, type Form, type Turn } from "@/lite/engine/conformers";
import { drawingOf } from "@/lite/engine/convert";
import { quickRelax } from "@/lite/engine/geometry";
import { settleBy } from "@/lite/engine/generate";
import { geometryIssues } from "@/lite/engine/validate";
import { distance, type Vec3 } from "@/lite/engine/vectors";
import { angle, atomsOf, energy, FORMS, GLUCOSE, job, loadEngine, minimised, near, open, places, relaxed, sketch, turn } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
beforeAll(loadEngine);

const faults = (m: Molecule) => geometryIssues(m).map((i) => i.code);
const rings = (m: Molecule) => saturatedRings(drawingOf(m).drawing);
const turnsIn = (m: Molecule, ring: number[]) => ring.map((_, k) => turn(...([0, 1, 2, 3].map((step) => places(m)[ring[(k + step) % 6]!]!) as [Vec3, Vec3, Vec3, Vec3])));

function expectChairs(m: Molecule) {
  const found = rings(m);
  expect(found.length).toBeGreaterThan(0);
  for (const ring of found) expect(isChair(places(m), ring), turnsIn(m, ring).map(Math.round).join()).toBe(true);
}

describe("saturated six-membered rings", () => {
  it.each(FORMS.chairs.rows)("%s opens with chairs", (_, smiles) => {
    expectChairs(open(smiles));
  });
  it.each(FORMS.chairs.rows.filter(([name]) => !name.startsWith("gold")))("the flat sketch of %s relaxes to them", async (_, smiles) => {
    expectChairs(await relaxed(sketch(smiles)));
    const result = await minimised(sketch(smiles));
    expect(result.converged).toBe(true);
    expectChairs(result.geometry);
  });
  it.each([["bicyclooctane", "C1CC2CCC1CC2"], ["quinuclidine", "C1CN2CCC1CC2"]])("a bridge holds those of %s as boats", async (_, smiles) => {
    for (const m of [open(smiles), await relaxed(sketch(smiles))]) {
      expect(rings(m).length).toBeGreaterThanOrEqual(2);
      expect(rings(m).filter((ring) => isChair(places(m), ring))).toEqual([]);
      expect(faults(m)).toEqual([]);
    }
  });

  /** Cyclohexane as a twist-boat, at rest. */
  function boat(): Molecule {
    const m = open("C1CCCCC1");
    const { drawing: d } = drawingOf(m);
    const ring = saturatedRings(d)[0]!;
    const twist = [30, 30, -63, 30, 30, -63].map((degrees, k): Turn => [ring[k]!, ring[(k + 1) % 6]!, ring[(k + 2) % 6]!, ring[(k + 3) % 6]!, degrees]);
    const { at } = settleBy(d, "MMFF94s")(places(m), twist);
    return { ...m, atoms: m.atoms.map((a, i) => ({ ...a, x: at[i]![0], y: at[i]![1], z: at[i]![2] })) };
  }
  it("a boat that was built is left alone", async () => {
    const start = boat();
    const ring = rings(start)[0]!;
    expect(turnsIn(start, ring).map((t) => Math.round(Math.abs(t) / 10) * 10).sort()).toEqual([30, 30, 30, 30, 60, 60]);
    expect(undecided(places(start), [ring])).toEqual([]);
    expect(isChair(places(await quickRelax(start, job())), ring)).toBe(false);
    expect(isChair(places((await minimised(start)).geometry), ring)).toBe(false);
  });
  it("a chair a little higher is taken if asked for", () => {
    const start = boat();
    const { drawing: d } = drawingOf(start);
    const ring = saturatedRings(d)[0]!;
    const run = (costs: number, favour: number) => {
      const settle = settleBy(d, "MMFF94s");
      return isChair(toChairs([ring], { at: places(start), energy: 0 }, (at, turns) => {
        const now = settle(at, turns);
        return { at: now.at, energy: isChair(now.at, ring) ? costs : 0 };
      }, favour).at, ring);
    };
    expect([run(-1, 0), run(3, 0), run(3, 5), run(7, 5)]).toEqual([true, false, true, false]);
  });
  it.each(FORMS.sites.rows)("the groups of %s sit where they should", (_, smiles, expected) => {
    const m = open(smiles);
    const at = places(m);
    const ring = rings(m)[0]!;
    const found = Object.keys(expected).map(Number).map((group) => {
      const k = ring.findIndex((a) => near(m, group).includes(a));
      const away = [1, 5].map((step) => Math.abs(turn(at[group]!, at[ring[k]!]!, at[ring[(k + step) % 6]!]!, at[ring[(k + 2 * step) % 6]!]!)));
      return [String(group), Math.min(...away) > 150 ? "equatorial" : Math.max(...away) < 100 ? "axial" : `neither ${away.join()}`];
    });
    expect(Object.fromEntries(found)).toEqual(expected);
  });
});

describe("chains and groups", () => {
  it.each(FORMS.turns.rows)("%s has its best known form", (smiles, four, expected) => {
    const at = places(open(smiles));
    expect(Math.abs(Math.abs(turn(at[four[0]]!, at[four[1]]!, at[four[2]]!, at[four[3]]!)) - expected)).toBeLessThan(20);
  });
  it.each(FORMS.lowest.rows)("%s opens in its lowest form", (_, smiles, lowest) => {
    expect(energy(open(smiles))).toBeLessThan(lowest + 0.4);
  });
  it("hydrogens of neighbouring hydroxyl groups do not point at each other", () => {
    const m = open("Oc1ccccc1O"); // catechol: 17 kcal/mol too high with both turned in
    const at = places(m);
    const [a, b] = atomsOf(m, "H").filter((h) => m.atoms[near(m, h)[0]!]!.el === "O") as [number, number];
    expect(distance(at[a]!, at[b]!)).toBeGreaterThan(2.1);
  });
  it("a group's hydrogens go where the energy is lowest", () => {
    const m = open("CCO");
    const { drawing: d } = drawingOf(m);
    const [oxygen, hydrogen] = [atomsOf(m, "O")[0]!, atomsOf(m, "H").find((h) => m.atoms[near(m, h)[0]!]!.el === "O")!];
    const toMethyl = (at: Vec3[]) => distance(at[hydrogen]!, at[0]!);
    const best = placeHydrogens(d, places(m), toMethyl); // the closer to the methyl group, the lower
    expect(toMethyl(best)).toBeLessThan(toMethyl(places(m)) + 1e-9);
    expect(Math.abs(turn(best[0]!, best[1]!, best[oxygen]!, best[hydrogen]!))).toBeLessThan(75);
    best.forEach((p, i) => i !== hydrogen && expect(distance(p, places(m)[i]!)).toBe(0));
    expect(distance(best[hydrogen]!, best[oxygen]!)).toBeCloseTo(distance(places(m)[hydrogen]!, places(m)[oxygen]!), 6);
  });
  it("opens the same way every time", () => {
    for (const smiles of ["CC(C)Cc1ccc(cc1)C(C)C(=O)O", GLUCOSE, "[Cl][Pd-2]([Cl])([P+](C)(C)C)[P+](C)(C)C"]) expect(places(open(smiles)), smiles).toEqual(places(open(smiles)));
  });
  it("a turned bond keeps every length and angle", () => {
    const m = open("CCCC");
    const bond = { ends: [1, 2] as [number, number], beyond: [3, ...near(m, 2).filter((i) => i !== 1 && i !== 3), ...near(m, 3).filter((i) => i !== 2)], degrees: [120] };
    const seen: Vec3[][] = [];
    turnBonds([bond], { at: places(m), energy: 0 }, (at): Form => (seen.push(at), { at, energy: 1 }), 5);
    expect(seen).toHaveLength(1);
    const at = seen[0]!;
    expect(Math.abs(Math.abs(turn(at[0]!, at[1]!, at[2]!, at[3]!)) - 60)).toBeLessThan(3);
    for (const b of m.bonds) expect(distance(at[b.a]!, at[b.b]!)).toBeCloseTo(distance(places(m)[b.a]!, places(m)[b.b]!), 6);
    for (let i = 0; i < at.length; i++) for (const a of near(m, i)) for (const b of near(m, i)) if (a < b) expect(angle(at[a]!, at[i]!, at[b]!)).toBeCloseTo(angle(places(m)[a]!, places(m)[i]!, places(m)[b]!), 4);
  });
});
