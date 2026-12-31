// @vitest-environment node
/**
 * Audit loops 57 and 59, the web edition: an isomer that the force field cannot hold is reported, and a generated structure of it is
 * given (ui/src/lite/engine/geometry.ts, generate.ts). Every crowded cis compound tried rests in MMFF94 as the engine has it, so
 * the P=P of this one goes back to MMFF94 as published, which has no minimum for it. The desktop's counterpart is in test_minima.py.
 */
import { beforeAll, expect, it, vi } from "vitest";
import { geometryIssues } from "@/lite/engine/validate";
import { canonical, FORMS, loadEngine, minimised, nameOf, open } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
vi.mock("@/lite/engine/tables.generated", async (original) => {
  const tables = await original<typeof import("@/lite/engine/tables.generated")>();
  const MMFF_TORSIONS = tables.MMFF_TORSIONS.filter((row) => !(row[2] === 75 && row[3] === 75));
  if (MMFF_TORSIONS.length !== tables.MMFF_TORSIONS.length - 1) throw new Error("no torsion about P=P in the table");
  return { ...tables, MMFF_TORSIONS };
});
beforeAll(loadEngine);

it("an isomer that MMFF94 cannot hold is reported", async () => {
  const cis = Object.fromEntries(FORMS.cis.rows) as Record<string, string>;
  const opened = open(cis["cis-di-tert-butyldiphosphene"]!);
  const lost = await minimised(opened);
  expect(lost.warningCodes.map((w) => w.code)).toEqual(["isomerLost"]);
  expect(lost.converged).toBe(false);
  expect(lost.warnings[0]).toMatch(/^MMFF94s? cannot hold this isomer/);
  for (const m of [opened, lost.geometry]) {
    expect(nameOf(m)).toBe(canonical(cis["cis-di-tert-butyldiphosphene"]!));
    expect(geometryIssues(m)).toEqual([]);
  }
  const ordinary = await minimised(open(cis["cis-stilbene"]!));
  expect(ordinary.warningCodes).toEqual([]);
  expect(ordinary.converged).toBe(true);
});
