// @vitest-environment node
/**
 * Audit loop 57, the web edition: a stereoisomer stays what it is when it is opened, relaxed, minimised and repaired, from its
 * text and from a drawing, and one that cannot exist is refused (ui/src/lite/engine/convert.ts, embed.ts, generate.ts,
 * geometry.ts). The desktop's counterpart, with the same molecules, is test_minima.py.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Molecule } from "@/ipc/schema";
import { drawingOf } from "@/lite/engine/convert";
import { asDrawn, rules, shapesOf } from "@/lite/engine/embed";
import { repair } from "@/lite/engine/geometry";
import { geometryIssues } from "@/lite/engine/validate";
import { add, centroid, scale, sub, type Vec3 } from "@/lite/engine/vectors";
import { canonical, FORMS, GLUCOSE, job, loadEngine, minimised, nameOf, near, open, places, relaxed, wedged } from "./helpers";

const generator = vi.hoisted(() => ({ off: false }));
vi.mock("@/lite/engine/generate", async (original) => {
  const real = await original<typeof import("@/lite/engine/generate")>();
  return { ...real, generate: (...what: Parameters<typeof real.generate>) => (generator.off ? null : real.generate(...what)) };
});

vi.setConfig({ testTimeout: 60_000 });
beforeAll(loadEngine);

const faults = (m: Molecule) => geometryIssues(m).map((i) => i.code);

describe("the isomer that came in", () => {
  it.each(FORMS.impossible.rows)("%s is refused, and the reason given", (_, smiles) => {
    expect(() => open(smiles)).toThrow(expect.objectContaining({ data: { code: "EMBED_STEREO_FAILED" } }));
  });
  it.each(["C[C@H](N)C(=O)O", "C/C=C/C", "CCO"])("%s is refused without a word on its stereochemistry if it cannot be built without either", (smiles) => {
    generator.off = true;
    try {
      expect(() => open(smiles)).toThrow(expect.objectContaining({ data: { code: "EMBED_FAILED" } }));
    } finally {
      generator.off = false;
    }
  });
  it("a stereocentre pressed flat, or out of its neighbours' midst, is none", () => {
    const m = open("C[C@H](N)C(=O)O");
    const { drawing } = drawingOf(m);
    const [r, at, around] = [rules(drawing, shapesOf(drawing)), places(m), near(m, 1)];
    expect(asDrawn(drawing, r, at)).toBe(true);
    for (const apart of around) {
      const middle = centroid(around.filter((i) => i !== apart).map((i) => at[i]!));
      for (const by of [1, 1.3]) {
        const pressed = at.map((p, i): Vec3 => (i === 1 ? add(p, scale(sub(middle, p), by)) : p));
        expect(asDrawn(drawing, r, pressed), `${apart} ${by}`).toBe(false);
      }
    }
  });
  it.each(FORMS.isomers.rows)("%s stays what it is", async (_, smiles) => {
    const wanted = canonical(smiles);
    const [opened, drawn] = [open(smiles), wedged(smiles)];
    expect([opened.meta.smiles, nameOf(opened), nameOf(drawn)]).toEqual([wanted, wanted, wanted]);
    expect(faults(opened)).toEqual([]);
    expect(nameOf(open(opened.meta.smiles))).toBe(wanted);
    for (const start of [opened, drawn]) {
      expect(nameOf(await relaxed(start))).toBe(wanted);
      expect(nameOf((await minimised(start)).geometry)).toBe(wanted);
      expect(nameOf((await repair(start, "auto", "auto", job()))["molecule"] as Molecule)).toBe(wanted);
    }
  });
  it.each(["C[C@H](N)C(=O)O", "C[C@@H](O)[C@@H](O)CC", "C[C@H]1CCCC[C@H]1C", GLUCOSE])("the wedges of a drawing of %s decide", async (smiles) => {
    const drawn = wedged(smiles);
    const wanted = canonical(smiles);
    expect(nameOf(drawn)).toBe(wanted);
    expect(nameOf(await relaxed(drawn))).toBe(wanted);
    expect(nameOf((await minimised(drawn)).geometry)).toBe(wanted);
    expect(nameOf((await repair(drawn, "auto", "auto", job()))["molecule"] as Molecule)).toBe(wanted);
  });
});
