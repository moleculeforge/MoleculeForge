// @vitest-environment node
/**
 * Audit loops 57 and 59, the web edition: isomers that MMFF94 turns over, crowded cis compounds among them, stay what they are or
 * the loss is reported (ui/src/lite/engine/geometry.ts, generate.ts). The desktop's counterpart, with the same molecules, is
 * test_minima.py.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Molecule } from "@/ipc/schema";
import { drawingOf, parse } from "@/lite/engine/convert";
import { quickRelax, repair } from "@/lite/engine/geometry";
import { canonical, FORMS, job, loadEngine, minimised, nameOf, open, places, relaxed, sketch, turn } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
beforeAll(loadEngine);

const CIS = Object.fromEntries(FORMS.cis.rows);

describe("a crowded cis compound", () => {
  it.each(FORMS.cis.rows)("%s stays cis", async (_, smiles) => {
    const wanted = canonical(smiles);
    const [opened, drawn] = [open(smiles), sketch(smiles)];
    expect(nameOf(opened)).toBe(wanted);
    expect(nameOf(await relaxed(drawn))).toBe(wanted);
    expect(nameOf(await quickRelax(opened, job()))).toBe(wanted);
    for (const start of [opened, drawn]) {
      expect(nameOf((await minimised(start)).geometry)).toBe(wanted);
      expect(nameOf((await repair(start, "auto", "auto", job()))["molecule"] as Molecule)).toBe(wanted);
    }
  });
  /** Its two groups met halfway round the double bond: 80°, 13 kcal/mol above the minimum, which the desktop found. */
  it("is not left halfway round its double bond", async () => {
    const opened = open(CIS["cis-di-tert-butyldiphosphene"]!);
    const at = places(opened);
    const [a, b] = opened.bonds.filter((x) => x.order === "double").flatMap((x) => [x.a, x.b]) as [number, number];
    const beside = (i: number, other: number) => opened.bonds.flatMap((x) => (x.a === i ? [x.b] : x.b === i ? [x.a] : [])).find((k) => k !== other)!;
    expect(Math.abs(turn(at[beside(a, b)]!, at[a]!, at[b]!, at[beside(b, a)]!))).toBeLessThan(5);
    const rested = await minimised(opened);
    expect(rested.warningCodes).toEqual([]);
    expect(rested.converged).toBe(true);
    expect(rested.properties["potentialEnergy"]!.value as number).toBeLessThan(59); // 57.9; the ridge between the isomers is at 71
  });
});

/** Si=Si, Si=C and Ge=Ge had no rule for their sides, which chance decided. */
it.each(FORMS.sides.rows)("%s is built on the side that is stated", (_, smiles) => {
  const opened = open(smiles);
  expect(nameOf(opened)).toBe(canonical(smiles));
  const { drawing } = drawingOf(opened);
  const at = places(opened);
  const labelled = drawing.bonds.filter((b) => b.cis);
  expect(labelled).toHaveLength(1);
  for (const { a, b, cis } of labelled) {
    const [p, q, together] = cis!;
    expect(Math.cos(((turn(at[p]!, at[a]!, at[b]!, at[q]!) - (together ? 0 : 180)) * Math.PI) / 180)).toBeGreaterThan(Math.SQRT1_2);
  }
});

it("an isomer that cannot be generated stays as it came", async () => {
  const [, smiles, molfile] = FORMS.unheld.rows[0]!;
  const molecule = parse("mol", molfile)[0]!;
  expect(nameOf(molecule)).toBe(canonical(smiles));
  const rounded = (m: Molecule) => places(m).map((at) => at.map((x) => Math.round(x * 1e4) / 1e4));
  const lost = await minimised(molecule);
  expect(lost.warningCodes.map((w) => w.code)).toEqual(["isomerLost"]);
  expect(lost.converged).toBe(false);
  expect(rounded(lost.geometry)).toEqual(rounded(molecule));
  const report = (await repair(molecule, "auto", "auto", job())) as { status: string; molecule: Molecule; methods: { stage: string; detailsKey?: string }[] };
  expect(report.status).toBe("repaired"); // not "already optimal"
  expect(report.methods.filter((m) => m.stage === "minimize").map((m) => m.detailsKey)).toEqual(["isomerLost"]);
  for (const kept of [report.molecule, await relaxed(molecule)]) expect(nameOf(kept)).toBe(nameOf(molecule));
});
