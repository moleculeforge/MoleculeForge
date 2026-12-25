import { describe, expect, it } from "vitest";
import type { Progress } from "@/ipc/schema";

const event = (stage: string, detail?: Progress["detail"], message = ""): Progress => ({ jobId: "j", percent: 50, stage, message, detail });

describe("live progress detail", () => {
  it("keeps the last detail through log lines and frames, and drops it when the stage changes", async () => {
    const { advance } = await import("@/lib/progress");
    const tolerance = { code: "gradientTolerance", params: { method: "MMFF94", tolerance: 0.01 } };
    let job = advance(null, event("minimize", tolerance, "MMFF94: gradient tolerance 0.01"));
    job = advance(job, { ...event("minimize"), percent: 70 });
    expect(job).toMatchObject({ percent: 70, stage: "minimize", detail: tolerance });
    job = advance(job, event("report"));
    expect(job.detail).toBeUndefined();
  });

  it("says what the job is doing in the reader's language, with local number formats", async () => {
    const { initI18n } = await import("@/lib/i18n");
    const i18n = await initI18n();
    const { progressText } = await import("@/lib/progress");
    const say = (code: string, params: Record<string, string | number> = {}) => progressText({ message: "", detail: { code, params } });
    await i18n.changeLanguage("en");
    expect(say("gradientTolerance", { method: "MMFF94", tolerance: 0.0001 })).toBe("MMFF94: gradient tolerance 0.0001");
    expect(say("mdTime", { time: 1234.5 })).toBe("1,234.50 ps");
    expect(say("hessianDisplacement", { done: 3, total: 1200 })).toBe("Hessian: displacement 3 of 1,200");
    expect(say("methodFiniteField", { method: "B3LYP/def2-SVPD (PySCF)", sign: "−", axis: "x" })).toBe("B3LYP/def2-SVPD (PySCF): SCF in a finite field along −x");
    await i18n.changeLanguage("de");
    expect(say("gradientTolerance", { method: "MMFF94", tolerance: 0.0001 })).toBe("MMFF94: Gradiententoleranz 0,0001");
    expect(say("mdTime", { time: 1234.5 })).toBe("1.234,50 ps");
    await i18n.changeLanguage("fr");
    expect(say("methodStep", { method: "MMFF94", step: 1500 })).toBe("MMFF94 : étape 1 500");
    await i18n.changeLanguage("ru");
    expect(say("propertiesMd", { ps: 10, kelvin: 300 })).toBe("Молекулярная динамика (10 пс, 300 К)");
    await i18n.changeLanguage("th");
    expect(say("scanStep", { point: 2, step: 7 })).toBe("การสแกน จุดที่ 2 ขั้นที่ 7");
    await i18n.changeLanguage("zh-Hans");
    expect(say("optimisationStep", { step: 12 })).toBe("优化：第 12 步");
    // Nothing said yet: no line, rather than a stale or English one.
    expect(progressText({ message: "", detail: undefined })).toBe("");
    // A code this version does not know falls back to the engine's English.
    expect(progressText({ message: "Something new", detail: { code: "future", params: {} } })).toBe("Something new");
  });
});
