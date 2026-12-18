import { describe, expect, it } from "vitest";
import type { RepairReport } from "@/ipc/schema";

type Method = NonNullable<RepairReport["methods"]>[number];
type Energy = NonNullable<RepairReport["residualEnergy"]>;

const steps: Method = { stage: "minimize", method: "MMFF94s", details: "converged within 1234 steps", detailsKey: "steps", detailsParams: { count: 1234, converged: true } };
const xtb: Method = {
  stage: "refine", method: "GFN2-xTB (ANC optimiser, tight)", details: "1 cycle, not converged",
  methodKey: "xtbOpt", detailsKey: "cycles", detailsParams: { count: 1, converged: false },
};
const energy: Energy = { value: -5.07, unit: "Eh", method: "GFN2-xTB total energy", kind: "total", model: "GFN2-xTB" };

function failed(extra: Partial<RepairReport>): RepairReport {
  return { status: "failed", molecule: {} as RepairReport["molecule"], issuesFound: [], fixesApplied: [], ...extra } as RepairReport;
}

describe("repair report text", () => {
  it("shows the engines' methods, details and energy note in the reader's language", async () => {
    const { initI18n } = await import("@/lib/i18n");
    const i18n = await initI18n();
    const { energyMethod, methodDetails, methodName } = await import("@/features/canvas/repairText");
    await i18n.changeLanguage("en");
    expect([methodName(steps), methodDetails(steps)]).toEqual(["MMFF94s", "converged within 1,234 steps"]);
    expect([methodName(xtb), methodDetails(xtb), energyMethod(energy)]).toEqual(["GFN2-xTB (ANC optimiser, tight)", "1 cycle, not converged", "GFN2-xTB total energy"]);
    await i18n.changeLanguage("de");
    expect([methodDetails(steps), methodName(xtb), methodDetails(xtb), energyMethod(energy)]).toEqual([
      "konvergiert innerhalb von 1.234 Schritten", "GFN2-xTB (ANC-Optimierer, Stufe „tight“)", "1 Zyklus, nicht konvergiert", "Gesamtenergie mit GFN2-xTB",
    ]);
    await i18n.changeLanguage("ru");
    expect([1, 3, 5].map((count) => methodDetails({ ...xtb, detailsParams: { count, converged: true } }))).toEqual([
      "1 цикл, сходимость достигнута", "3 цикла, сходимость достигнута", "5 циклов, сходимость достигнута",
    ]);
    expect(methodDetails({ ...steps, detailsParams: { count: 5, converged: false } })).toBe("сходимость не достигнута за 5 шагов");
    await i18n.changeLanguage("ja");
    expect([methodDetails(steps), energyMethod({ ...energy, kind: "potential", model: "MMFF94s" })]).toEqual(["1,234ステップ以内に収束", "MMFF94sのポテンシャルエネルギー"]);
    // A key this version does not know falls back to the engine's English.
    expect(methodName({ ...xtb, methodKey: "future" })).toBe(xtb.method);
    expect(methodDetails({ ...steps, detailsKey: "future" })).toBe(steps.details);
    expect(energyMethod({ ...energy, kind: undefined })).toBe(energy.method);
    expect(methodDetails({ stage: "perceive", method: "x", details: "" })).toBe("");
    await i18n.changeLanguage("en");
  });

  it("explains a failed repair in the reader's language", async () => {
    const { initI18n } = await import("@/lib/i18n");
    const i18n = await initI18n();
    const { failureText } = await import("@/features/canvas/repairText");
    const params = { element: "C", atom: 1, valence: 5, charge: 0, allowed: 4 };
    const issue = { code: "VALENCE_EXCEEDED", severity: "error" as const, message: "C atom 1 has 5 bond(s); the maximum with charge 0 is 4.", atoms: [0], bonds: [], params };
    await i18n.changeLanguage("fr");
    expect(failureText(failed({ reason: "No force field…", reasonKey: "noEnergyModel" }))).toBe(i18n.t("repair.reason.noEnergyModel"));
    expect(failureText(failed({ reason: issue.message, remainingIssues: [issue] }))).toBe(i18n.t("issues:code.VALENCE_EXCEEDED", params));
    expect(failureText(failed({ reason: "Something new.", reasonKey: "future" }))).toBe("Something new.");
    expect(failureText(failed({ reason: "Plain." }))).toBe("Plain.");
    await i18n.changeLanguage("en");
  });

  it("the web edition's English is the English catalogue's", async () => {
    const { initI18n } = await import("@/lib/i18n");
    const en = (await initI18n()).getFixedT("en");
    const { DETAILS, METHOD_NAMES, REASONS } = await import("@/lite/engine/geometry");
    for (const [key, text] of Object.entries(METHOD_NAMES)) expect([key, en(`repair.methodName.${key}`)]).toEqual([key, text]);
    for (const [key, text] of Object.entries(REASONS)) expect([key, en(`repair.reason.${key}`)]).toEqual([key, text]);
    for (const [key, english] of Object.entries(DETAILS)) {
      for (const p of [{ count: 1, converged: true, seed: 24301 }, { count: 2, converged: false, seed: 7 }]) {
        expect([key, english(p)]).toEqual([key, en(`repair.details.${key}`, { ...p, converged: String(p.converged) })]);
      }
    }
  });
});
