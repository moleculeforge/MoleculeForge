// @vitest-environment node
/**
 * Audit loop 57, the web edition: several molecules in one text, such as the ions of a salt or a drug and its hydrochloride
 * (ui/src/lite/engine/packing.ts). The molecules are those of the desktop's test_reading_files.py.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Molecule } from "@/ipc/schema";
import { moleculesOf } from "@/lite/engine/generate";
import { quickRelax } from "@/lite/engine/geometry";
import { setApart } from "@/lite/engine/packing";
import { geometryIssues } from "@/lite/engine/validate";
import { centroid, cross, distance, dot, sub, type Vec3 } from "@/lite/engine/vectors";
import { FORMS, job, loadEngine, near, open, places } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
beforeAll(loadEngine);

const parts = (m: Molecule): number[][] => moleculesOf(m.atoms.map((_, i) => near(m, i).map((atom) => ({ atom }))));
/** How near the closest atoms of each molecule and of the others are. */
const gaps = (m: Molecule, at = places(m)): number[] =>
  parts(m).map((part, _, all) => Math.min(...part.flatMap((i) => all.filter((other) => other !== part).flat().map((j) => distance(at[i]!, at[j]!)))));

describe("separate molecules", () => {
  it.each(FORMS.separate.rows)("%s: they touch, side by side", (smiles, closest, furthest) => {
    const m = open(smiles);
    const found = gaps(m);
    expect(found).toHaveLength(smiles.split(".").length);
    expect(Math.min(...found)).toBeGreaterThanOrEqual(closest);
    expect(Math.max(...found)).toBeLessThanOrEqual(furthest);
    expect(geometryIssues(m)).toEqual([]);
  });

  it("have ions of the other kind between ions of one", () => {
    const m = open("[Na+].[Na+].[Cl-].[Cl-]");
    const at = places(m);
    for (const charge of [1, -1]) {
      const [a, b] = m.atoms.filter((x) => x.charge === charge).map((x) => at[x.i]!);
      expect(distance(a!, b!)).toBeGreaterThan(3);
    }
  });

  it("are moved whole, each with its own shape and handedness", () => {
    const m = open("C[C@H](N)C(=O)O.C[C@H](N)C(=O)O.OCC(F)Cl");
    const [groups, at] = [parts(m), places(m)];
    const middles = groups.map((g) => centroid(g.map((i) => at[i]!)));
    const piled = at.map((p, i) => sub(p, middles[groups.findIndex((g) => g.includes(i))]!)); // on top of each other, as they once were
    expect(Math.min(...gaps(m, piled))).toBeLessThan(1);
    const after = setApart(piled, groups, m.atoms.map((a, i) => ({ z: { H: 1, C: 6, N: 7, O: 8, F: 9, Cl: 17 }[a.el]!, charge: a.charge, partial: 0, neighbours: near(m, i) })));
    for (const g of groups) {
      for (const i of g) for (const j of g) expect(distance(after[i]!, after[j]!)).toBeCloseTo(distance(piled[i]!, piled[j]!), 6);
      const volume = (p: Vec3[]) => dot(sub(p[g[1]!]!, p[g[0]!]!), cross(sub(p[g[2]!]!, p[g[0]!]!), sub(p[g[3]!]!, p[g[0]!]!)));
      expect(volume(after)).toBeCloseTo(volume(piled), 6);
    }
    expect(Math.min(...gaps(m, after))).toBeGreaterThan(1.6);
  });

  it("stay together when live physics relaxes them", async () => {
    const m = open("CC(=O)[O-].[Na+]");
    const relaxed = await quickRelax(m, job(), 300, false);
    expect(Math.max(...gaps(relaxed))).toBeLessThan(3);
  });
});
