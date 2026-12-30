// @vitest-environment node
/**
 * Audit loops 57 and 59, the web edition: isomers that MMFF94 turns over, crowded cis compounds among them, stay what they are or
 * the loss is reported (ui/src/lite/engine/geometry.ts, generate.ts). The desktop's counterpart, with the same molecules, is
 * test_minima.py.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Molecule } from "@/ipc/schema";
import { parse } from "@/lite/engine/convert";
import { quickRelax, repair } from "@/lite/engine/geometry";
import { geometryIssues } from "@/lite/engine/validate";
import { canonical, FORMS, job, loadEngine, minimised, nameOf, open, relaxed, sketch } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
beforeAll(loadEngine);

const CIS = Object.fromEntries(FORMS.cis.rows);
const faults = (m: Molecule) => geometryIssues(m).map((i) => i.code);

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
  it("one that MMFF94 cannot hold is reported", async () => {
    const lost = await minimised(open(CIS["cis-di-tert-butyldiphosphene"]!));
    expect(lost.warningCodes.map((w) => w.code)).toEqual(["isomerLost"]);
    expect(lost.converged).toBe(false);
    expect(lost.warnings[0]).toMatch(/^MMFF94s? cannot hold this isomer/);
    expect(faults(lost.geometry)).toEqual([]);
    const ordinary = await minimised(open(CIS["cis-stilbene"]!));
    expect(ordinary.warningCodes).toEqual([]);
    expect(ordinary.converged).toBe(true);
  });
});

it("an isomer that cannot be generated stays as it came", async () => {
  const [, smiles, molfile] = FORMS.unheld.rows[0]!;
  const molecule = parse("mol", molfile)[0]!;
  expect(nameOf(molecule)).toBe(canonical(smiles));
  const places = (m: Molecule) => m.atoms.map((a) => [a.x, a.y, a.z].map((x) => Math.round(x * 1e4) / 1e4));
  const lost = await minimised(molecule);
  expect(lost.warningCodes.map((w) => w.code)).toEqual(["isomerLost"]);
  expect(lost.converged).toBe(false);
  expect(places(lost.geometry)).toEqual(places(molecule));
  const report = (await repair(molecule, "auto", "auto", job())) as { status: string; molecule: Molecule; methods: { stage: string; detailsKey?: string }[] };
  expect(report.status).toBe("repaired"); // not "already optimal"
  expect(report.methods.filter((m) => m.stage === "minimize").map((m) => m.detailsKey)).toEqual(["isomerLost"]);
  for (const kept of [report.molecule, await relaxed(molecule)]) expect(nameOf(kept)).toBe(nameOf(molecule));
});
