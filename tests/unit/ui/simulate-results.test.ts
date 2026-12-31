/**
 * Audit round 60, AT: a simulation's results are read in the reader's language, and belong to the job that
 * produced them. Before this, Minimise, Dynamics and Docking labelled their values with the engine's internal
 * keys ("averageRadiusOfGyration") in every language, titled the panel with the engine's English method name,
 * and chose which values to show from the job selected in the panel at that moment — so switching the selector
 * after a run showed another job's leftovers (an object as "[object Object]") or hid the result's own values.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { cardable, overviewExtras, type RanJob, resultMethodName } from "@/features/simulate/labels";
import type { PropertyValue, SimulationResult } from "@/ipc/schema";
import { initI18n } from "@/lib/i18n";
import { useSimulation } from "@/state/simulation";
import de from "@/locales/de/common.json";
import en from "@/locales/en/common.json";
import th from "@/locales/th/common.json";

let i18n: Awaited<ReturnType<typeof initI18n>>;

beforeAll(async () => {
  i18n = await initI18n();
});

const ROOT = join(__dirname, "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

/** The properties each engine file returns, as the i18n gate reads them (check-i18n.mjs, rule 4). */
function engineProperties(): Map<string, string> {
  const found = new Map<string, string>();
  const python = /(?:props|properties|result)\["(\w+)"\] = |"(\w+)":\s*(?:_pv\(|\{\s*"value")/g;
  const web = /props\["(\w+)"\] = pv\(|(?:^|[{,]\s*)(\w+): pv\(/gm;
  for (const file of ["compute/mfcompute/sim/minimize.py", "compute/mfcompute/sim/md.py", "compute/mfcompute/sim/dock.py",
    "compute/mfcompute/sim/properties.py", "compute/mfcompute/sim/xtb.py", "compute/mfcompute/sim/mopac.py",
    "compute/mfcompute/chem/descriptors.py", "ui/src/lite/engine/properties.ts", "ui/src/lite/engine/descriptors.ts"]) {
    for (const m of read(file).matchAll(file.endsWith(".ts") ? web : python)) found.set(m[1] ?? m[2]!, file);
  }
  return found;
}

const pv = (value: unknown, unit = ""): PropertyValue => ({ value, unit, method: "test" }) as PropertyValue;
const result = (method: string, properties: Record<string, PropertyValue>) => ({ method, properties }) as unknown as SimulationResult;
const GROUPED = new Set(["potentialEnergy", "homo", "lumo", "molecularWeight"]);

/** A translator for one language, with the catalogues as the app loads them. */
async function translator(lng: "en" | "de" | "th") {
  await i18n.changeLanguage(lng);
  return i18n.t.bind(i18n) as unknown as Parameters<typeof resultMethodName>[2];
}

describe("the name of a simulation result (audit round 60)", () => {
  it("names each job in the reader's language, with the accuracy level of a property battery", async () => {
    const t = await translator("de");
    const names = (["properties", "minimize", "md", "dock"] as const).map((job) =>
      resultMethodName({ job, level: "thorough" }, result("engine's own words", {}), t));
    expect(names).toEqual(["Eigenschaftspaket (Gründlich)", "Energieminimierung", "Molekulardynamik", "Molekulares Docking"]);
    expect(resultMethodName({ job: "properties", level: "fast" }, result("x", {}), t)).toBe("Eigenschaftspaket (Schnell)");
    expect(resultMethodName({ job: "minimize" }, result("x", {}), await translator("th"))).toBe("การลดพลังงาน");
    // No language shows the engine's English method name, which only stands in where the job is unknown.
    for (const lng of ["en", "de", "th"] as const) {
      expect(resultMethodName({ job: "md" }, result("Langevin molecular dynamics", {}), await translator(lng))).not.toBe("Langevin molecular dynamics");
    }
    expect(resultMethodName(null, result("Langevin molecular dynamics", {}), t)).toBe("Langevin molecular dynamics");
  });

  it("every value an engine returns has a name, and no name is left over", () => {
    const labels = new Set(Object.keys(en.prop));
    const missing = [...engineProperties()].filter(([key]) => !labels.has(key));
    expect(missing).toEqual([]);
    expect([...labels].filter((key) => !engineProperties().has(key))).toEqual([]);
    // The ones this round added, with the engine that returns them.
    expect(engineProperties().get("averageRadiusOfGyration")).toBe("compute/mfcompute/sim/md.py");
    expect(engineProperties().get("bestAffinity")).toBe("compute/mfcompute/sim/dock.py");
    expect(engineProperties().get("rmsdFromInput")).toBe("ui/src/lite/engine/properties.ts");
    for (const lng of [en, de, th]) {
      for (const key of ["iterations", "heatCapacityCv", "poseCount", "chargeProduct", "rmsdFromInput"]) {
        expect((lng.prop as Record<string, string>)[key]).toBeTruthy();
      }
    }
  });

  it("counts the minimiser's steps as an upper bound, as the engine reports them in whole batches", () => {
    // forcefield.minimize checks convergence once a batch of 25 (10 from 200 atoms) is done, so the count is rounded up.
    expect(read("compute/mfcompute/sim/forcefield.py")).toContain("chunk = 25 if mol.GetNumAtoms() < 200 else 10");
    expect(en.prop.iterations).toBe("Steps (at most)");
  });
});

describe("which values a result shows", () => {
  it("shows the job's own values, whatever the panel's selector says now", () => {
    const dock = { bestAffinity: pv(-7.1, "kcal/mol"), poseCount: pv(9), potentialEnergy: pv(-12.5, "kcal/mol") };
    expect(overviewExtras(dock, { job: "dock" }, GROUPED)).toEqual(["bestAffinity", "poseCount"]);
    // A property battery's values all belong to its groups and its tabs; nothing is listed beneath them.
    expect(overviewExtras(dock, { job: "properties", level: "standard" }, GROUPED)).toEqual([]);
    expect(overviewExtras(dock, null, GROUPED)).toEqual([]);
    // A short MD run inside a property battery keeps its own section (keys prefixed "md.").
    expect(overviewExtras({ "md.averageTemperature": pv(300, "K"), iterations: pv(25) }, { job: "minimize" }, GROUPED)).toEqual(["iterations"]);
  });

  it("leaves tables and per-atom lists to the tabs that draw them, and never prints an object", () => {
    expect(cardable(pv(-7.1, "kcal/mol"))).toBe(true);
    expect(cardable(pv("C2H6O"))).toBe(true);
    expect(cardable(pv(null))).toBe(true);
    expect(cardable(pv([0.5, 1.5, -0.6], "D"))).toBe(true); // a dipole vector
    expect(cardable(pv([0.1, -0.2, 0.3, 0.4, -0.5], "e"))).toBe(false); // charges, one per atom
    expect(cardable(pv({ checks: { "logP≤5": true }, passes: true }))).toBe(false); // Lipinski's table
    const props = { partialChargesXtb: pv([0.1, -0.2, 0.3, 0.4], "e"), lipinski: pv({ passes: true }), optimizationCycles: pv(6) };
    expect(overviewExtras(props, { job: "minimize" }, GROUPED)).toEqual(["optimizationCycles"]);
  });

  it("the store keeps the job of the result it holds, and drops it with the result", () => {
    const molecule = { id: "m", atoms: [], bonds: [] } as never;
    const store = useSimulation.getState();
    const job: RanJob = { job: "md" };
    store.start(molecule, new AbortController(), job);
    expect(useSimulation.getState()).toMatchObject({ runningJob: job, resultJob: null });
    useSimulation.getState().finish(result("Langevin molecular dynamics", {}));
    expect(useSimulation.getState()).toMatchObject({ runningJob: null, resultJob: job });
    store.start(molecule, new AbortController(), { job: "dock" });
    useSimulation.getState().finish(null); // cancelled or failed: no result, no job
    expect(useSimulation.getState()).toMatchObject({ result: null, resultJob: null });
  });

  it("the view takes the job from the result, not from the selector", () => {
    const view = read("ui/src/features/simulate/SimulateView.tsx");
    expect(view).toContain("const ranJob = result ? storedJob : null;");
    expect(view).toContain("resultMethodName(ranJob, result, t)");
    expect(view).toContain("overviewExtras(props, ranJob, GROUPED)");
    expect(view).not.toContain('job !== "properties" &&');
  });
});
