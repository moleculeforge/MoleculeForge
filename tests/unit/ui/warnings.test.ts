import { describe, expect, it } from "vitest";
import type { WarningCode } from "@/ipc/schema";

// What the quantum engine sends for a frequency job at an unoptimised geometry, and for an open-shell
// SCF (compute/mfcompute/qc/notes.py).
const notStationary = {
  text: "this geometry is not a stationary point (largest force 0.01234 hartree/bohr, Gaussian's limit 0.00045), so the frequencies and thermochemistry are approximate; optimise it first",
  code: { code: "notStationary", params: { force: 0.01234, limit: 0.00045 } },
};
const spin = { text: "spin contamination: <S²> = 0.7731, expected 0.75", code: { code: "spinContamination", params: { s2: 0.7731, exact: 0.75 } } };

const result = (...items: { text: string; code: WarningCode }[]) => ({ warnings: items.map((w) => w.text), warningCodes: items.map((w) => w.code) });

describe("result warnings", () => {
  it("are shown in the reader's language, with local number formats", async () => {
    const { initI18n } = await import("@/lib/i18n");
    const i18n = await initI18n();
    const { warningLines } = await import("@/lib/warnings");
    await i18n.changeLanguage("en");
    expect(warningLines("qcWarning", result(notStationary, spin))).toEqual([
      "This geometry is not a stationary point (largest force 0.01234 hartree/bohr; Gaussian's limit is 0.00045), so the frequencies and thermochemistry are approximate. Optimise it first.",
      "Spin contamination: ⟨S²⟩ = 0.7731, exact value 0.7500.",
    ]);
    await i18n.changeLanguage("de");
    expect(warningLines("qcWarning", result(spin))).toEqual(["Spinkontamination: ⟨S²⟩ = 0,7731, exakter Wert 0,7500."]);
    await i18n.changeLanguage("fr");
    expect(warningLines("qcWarning", result({ text: "", code: { code: "optNotConverged", params: { steps: 1 } } }))).toEqual([
      "L'optimisation n'a pas convergé en 1 pas ; la dernière géométrie est indiquée.",
    ]);
    await i18n.changeLanguage("ru");
    const steps = (n: number) => warningLines("qcWarning", result({ text: "", code: { code: "optNotConverged", params: { steps: n } } }))[0];
    expect([steps(1), steps(3), steps(100)]).toEqual([
      "Оптимизация не сошлась за 1 шаг; показана последняя геометрия.",
      "Оптимизация не сошлась за 3 шага; показана последняя геометрия.",
      "Оптимизация не сошлась за 100 шагов; показана последняя геометрия.",
    ]);
    await i18n.changeLanguage("th");
    expect(warningLines("qcWarning", result({ text: "", code: { code: "imaginaryFrequencies", params: { count: 2 } } }))).toEqual([
      "มีความถี่จินตภาพ 2 ค่า โครงสร้างนี้จึงไม่ใช่จุดต่ำสุด",
    ]);
    // Simulations use the same helper with their own family.
    await i18n.changeLanguage("ja");
    expect(warningLines("simWarning", result({ text: "", code: { code: "minimizeStepLimit", params: { steps: 500 } } }))).toEqual([
      "500ステップで停止しました。勾配の許容値には達していません。",
    ]);
  });

  it("fall back to the engine's English for a code this version does not know, or a result saved without codes", async () => {
    const { initI18n } = await import("@/lib/i18n");
    const i18n = await initI18n();
    const { warningLines } = await import("@/lib/warnings");
    await i18n.changeLanguage("de");
    expect(warningLines("qcWarning", result({ text: "a warning from a newer engine", code: { code: "future", params: {} } }))).toEqual([
      "a warning from a newer engine",
    ]);
    expect(warningLines("qcWarning", { warnings: ["saved by an earlier version"], warningCodes: [] })).toEqual(["saved by an earlier version"]);
  });

  it("parse from a quantum result, which may come without codes", async () => {
    const { QcResultSchema } = await import("@/ipc/qc");
    const minimal = { level: "HF/STO-3G", symbols: ["H"], charge: 0, multiplicity: 2, coordinates: [[0, 0, 0]], energy: { total: -0.4666 } };
    expect(QcResultSchema.parse(minimal)).toMatchObject({ warnings: [], warningCodes: [] });
    expect(QcResultSchema.parse({ ...minimal, ...result(spin) }).warningCodes).toEqual([spin.code]);
    expect(QcResultSchema.safeParse({ ...minimal, warnings: ["x"], warningCodes: [{ code: "x".repeat(65), params: {} }] }).success).toBe(false);
  });
});
