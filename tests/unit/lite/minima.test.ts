// @vitest-environment node
/**
 * Audit loop 57, the web edition: flat sketches and old files end at a minimum (ui/src/lite/engine/geometry.ts, generate.ts,
 * shapes.ts). The desktop's counterparts, with the same molecules, are test_conformers.py and test_minima.py.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Molecule } from "@/ipc/schema";
import { turnBonds } from "@/lite/engine/conformers";
import { annotate, drawingOf } from "@/lite/engine/convert";
import { minimize, quickRelax } from "@/lite/engine/geometry";
import { misshapen } from "@/lite/engine/shapes";
import { geometryIssues } from "@/lite/engine/validate";
import { centroid, distance, dot, sub, type Vec3 } from "@/lite/engine/vectors";
import { angle, anglesAt, atomsOf, energy, FORMS, job, loadEngine, mean, minimised, near, open, places, relaxed, sketch, turn } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
beforeAll(loadEngine);

const faults = (m: Molecule) => geometryIssues(m).map((i) => i.code);

describe("sketches of fused rings", () => {
  it.each(FORMS.fused.rows)("%s becomes a possible molecule", async (name, smiles) => {
    const m = await relaxed(sketch(smiles));
    const at = places(m);
    expect(faults(m)).toEqual([]);
    for (const b of m.bonds) {
      const ends = [m.atoms[b.a]!.el, m.atoms[b.b]!.el];
      expect(distance(at[b.a]!, at[b.b]!), ends.join("–")).toBeLessThan(ends.includes("H") ? 1.15 : ends.includes("S") ? 1.92 : 1.62);
    }
    if (name !== "morphinan") expect(Math.abs(energy(m) - energy(open(smiles)))).toBeLessThan(2.5); // the only one with more than one possible isomer
  });
  it("a three-membered ring is joined cis", async () => {
    const m = await relaxed(sketch("C1CCC2OC2C1"));
    const at = places(m);
    const [a, b] = atomsOf(m, "C").filter((i) => near(m, i).some((n) => m.atoms[n]!.el === "O")) as [number, number];
    const [ha, hb] = [a, b].map((i) => near(m, i).find((n) => m.atoms[n]!.el === "H")!) as [number, number];
    expect(Math.abs(turn(at[ha]!, at[a]!, at[b]!, at[hb]!))).toBeLessThan(15);
  });
  it("cubane is a cube", async () => {
    const m = await relaxed(sketch("C12C3C4C1C5C2C3C45"));
    const at = places(m);
    const carbons = atomsOf(m, "C");
    expect(carbons).toHaveLength(8);
    for (const i of carbons) {
      const around = near(m, i).filter((n) => carbons.includes(n));
      expect(around).toHaveLength(3);
      around.forEach((a, k) => {
        expect(Math.abs(distance(at[a]!, at[i]!) - 1.57)).toBeLessThan(0.04);
        expect(Math.abs(angle(at[a]!, at[i]!, at[around[(k + 1) % 3]!]!) - 90)).toBeLessThan(3);
      });
    }
  });
  it("stays where it was drawn, and turned as it was", async () => {
    const drawn = sketch("C1CCC2OC2C1");
    const moved = { ...drawn, atoms: drawn.atoms.map((a) => ({ ...a, x: a.x + 20, y: a.y - 7 })) };
    const after = places(await quickRelax(moved, job()));
    const before = places(moved);
    expect(distance(centroid(after), centroid(before))).toBeLessThan(0.5);
    const centred = (points: Vec3[]) => points.map((p) => sub([p[0], p[1], 0], [centroid(points)[0], centroid(points)[1], 0]));
    const [p, q] = [centred(before), centred(after)];
    const size = (list: Vec3[]) => Math.sqrt(list.reduce((s, x) => s + dot(x, x), 0));
    expect(p.reduce((s, x, k) => s + dot(x, q[k]!), 0) / (size(p) * size(q))).toBeGreaterThan(0.8);
  });
});

describe("molecules few tries build", () => {
  it.each(FORMS.strained.rows)("%s opens in seconds", (_, smiles) => {
    const started = performance.now();
    const m = open(smiles);
    expect(performance.now() - started).toBeLessThan(30_000);
    expect(faults(m)).toEqual([]);
  });
  it("carbonyls have their carbon monoxide in line with the metal", () => {
    for (const [smiles, el, low] of [["O=C=[W](=C=O)(=C=O)(=C=O)(=C=O)=C=O", "W", 90], ["O=C=[Ni](=C=O)(=C=O)=C=O", "Ni", 109.5]] as const) {
      const m = open(smiles);
      const at = places(m);
      expect(Math.abs(anglesAt(m, el)[0]! - low), smiles).toBeLessThan(4);
      for (const c of atomsOf(m, "C")) expect(angle(at[near(m, c)[0]!]!, at[c]!, at[near(m, c)[1]!]!)).toBeGreaterThan(170);
    }
    expect(faults(open("O=C=[Mn](=C=O)(=C=O)(=C=O)(=C=O)[Mn](=C=O)(=C=O)(=C=O)(=C=O)=C=O"))).toEqual([]);
  });
});

describe("minima", () => {
  it("biphenyl held flat turns, an eclipsed ethane too", async () => {
    for (const [smiles, four, low, high] of [["c1ccccc1-c1ccccc1", [4, 5, 6, 7], 30, 60], ["CC", [2, 0, 1, 5], 55, 65]] as const) {
      const m = open(smiles);
      const at = places(m);
      const now = turn(at[four[0]]!, at[four[1]]!, at[four[2]]!, at[four[3]]!);
      const beyond = new Set<number>([four[2]]);
      for (const i of beyond) for (const n of near(m, i)) if (!(i === four[2] && n === four[1])) beyond.add(n);
      let flat = at;
      turnBonds([{ ends: [four[1]!, four[2]!], beyond: [...beyond].filter((i) => i !== four[2]), degrees: [-now] }], { at, energy: 0 }, (p) => ((flat = p), { at: p, energy: 1 }), 1);
      expect(Math.abs(turn(flat[four[0]]!, flat[four[1]]!, flat[four[2]]!, flat[four[3]]!))).toBeLessThan(0.01);
      const start = { ...m, atoms: m.atoms.map((a, i) => ({ ...a, x: flat[i]![0], y: flat[i]![1], z: flat[i]![2] })) };
      const end = places((await minimised(start)).geometry);
      const after = Math.abs(turn(end[four[0]]!, end[four[1]]!, end[four[2]]!, end[four[3]]!));
      expect(smiles === "CC" ? after : Math.min(after, 180 - after)).toBeGreaterThan(low);
      expect(smiles === "CC" ? after : Math.min(after, 180 - after)).toBeLessThan(high);
    }
  });
  it("a molecule at its minimum stays there", async () => {
    const once = (await minimised(open("CC(=O)Oc1ccccc1C(=O)O"))).geometry;
    const twice = (await minimised(once)).geometry;
    expect(Math.max(...places(twice).map((p, i) => distance(p, places(once)[i]!)))).toBeLessThan(0.02);
  });
  it.each(FORMS.old.rows)("%s of an old file gets its right shape in live physics", async (name, atoms, el, expected) => {
    const old = annotate({
      ...sketch("C"), id: "old",
      atoms: atoms.map(([symbol, x, y, z], i) => ({ i, el: symbol, x, y, z, charge: 0, isotope: null, hCount: null })),
      bonds: atoms.flatMap((_a, i) => (i === 1 ? [] : [{ a: 1, b: i, order: "single" as const, stereo: "none" as const }])),
    });
    expect(misshapen(drawingOf(old).drawing, places(old))).toBe(true);
    const m = await quickRelax(old, job());
    const found = anglesAt(m, el);
    expect(Math.max(...found.map((a, k) => Math.abs(a - expected[k]!))), found.map(Math.round).join()).toBeLessThan(name === "SF4" ? 22 : 6);
    expect(misshapen(drawingOf(m).drawing, places(m))).toBe(false);
  });
  it("the minimiser says how it ended", async () => {
    const m = open("CCO");
    const { drawing } = drawingOf(m);
    const result = await minimize(m, { atoms: drawing.z.map((z, i) => ({ z, charge: 0, isotope: 0, pos: places(m)[i]! })), bonds: drawing.bonds, parents: [], nOriginal: m.atoms.length }, places(m), "MMFF94s", job());
    expect([result.converged, result.isomerLost, result.stopCode]).toEqual([true, false, 0]);
    expect(result.energyFinal).toBeLessThanOrEqual(result.energyInitial + 1e-6);
    expect(mean(result.coords.map((p, i) => distance(p, places(m)[i]!)))).toBeLessThan(0.2);
  });
});
