/**
 * The Quantum workspace's set-up as it is saved between sessions (src/state/quantum.ts): what another
 * version of the app saved is read member by member, and anything the engine would refuse is dropped.
 * The store reads the saved set-up when its module loads, so each case loads a fresh copy.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QC_LIMITS, QC_SCAN_LIMITS, type QcCatalog, withinLimit } from "@/ipc/qc";

const KEY = "moleculeforge.quantumSetup";
const fixture = resolve(__dirname, "../../fixtures/qc-contract.json");
const catalog = (JSON.parse(readFileSync(fixture, "utf8")) as { catalog: QcCatalog }).catalog;

/** The store and the defaults of a fresh module load, after `saved` was stored (a string as is). */
async function load(saved?: unknown) {
  if (saved !== undefined) window.localStorage.setItem(KEY, typeof saved === "string" ? saved : JSON.stringify(saved));
  vi.resetModules();
  const qc = await import("@/ipc/qc");
  const before = structuredClone({ settings: qc.DEFAULT_SETTINGS, task: qc.DEFAULT_TASK });
  const { useQuantum } = await import("@/state/quantum");
  return { useQuantum, DEFAULT_SETTINGS: qc.DEFAULT_SETTINGS, DEFAULT_TASK: qc.DEFAULT_TASK, before };
}

beforeEach(() => window.localStorage.clear());
afterEach(() => window.localStorage.clear());

describe("the saved quantum set-up", () => {
  it("comes back member by member, without what no longer fits", async () => {
    const { useQuantum, DEFAULT_SETTINGS, DEFAULT_TASK, before } = await load({
      settings: {
        method: "PBE1PBE",
        basis: "def2-TZVP",
        charge: 2,
        multiplicity: 3,
        reference: "unrestricted",
        grid: "huge",
        scf: "verytight",
        dispersion: 3,
        solventModel: "smd",
        solvent: "ethanol",
        frozenCore: false,
        stable: "yes",
        maxMemoryMb: 8192.5,
        extra: "kept nowhere",
      },
      task: {
        type: "opt",
        frequencies: true,
        raman: true,
        nmr: "true",
        excitedStates: { states: 5, triplets: true, tda: "no", extra: 1 },
        population: ["chelpg", "mk", "chelpg"],
        polarizability: true,
        optimization: { convergence: "tight", maxSteps: 2001, calcfc: true, frozen: [{ type: "distance", atoms: [1, 2] }] },
        irc: { direction: "sideways", maxPoints: 40, stepSize: 0 },
        scan: { coordinate: { type: "distance", atoms: [1, 2] }, start: 1, stop: 2, steps: 5 },
        thermo: { temperature: 310, pressure: "1", scale: 0.97 },
        future: { member: true },
      },
    });
    const { settings, task } = useQuantum.getState();
    expect(settings).toStrictEqual({
      ...DEFAULT_SETTINGS,
      method: "PBE1PBE",
      basis: "def2-TZVP",
      reference: "unrestricted",
      scf: "verytight",
      solventModel: "smd",
      solvent: "ethanol",
      frozenCore: false,
    });
    expect(task).toStrictEqual({
      ...DEFAULT_TASK,
      type: "opt",
      frequencies: true,
      raman: true,
      excitedStates: { states: 5, triplets: true, tda: false },
      population: ["chelpg", "mk"],
      polarizability: true,
      optimization: { convergence: "tight", maxSteps: 100, calcfc: true, frozen: [] },
      irc: { ...DEFAULT_TASK.irc, maxPoints: 40 },
      thermo: { temperature: 310, pressure: 1, scale: 0.97 },
    });
    // Charge, spin, a scan and frozen coordinates belong to the molecule they were set for.
    expect(settings.charge).toBe(0);
    expect(task.scan).toBeNull();
    expect({ settings: DEFAULT_SETTINGS, task: DEFAULT_TASK }).toStrictEqual(before);
  });

  it("keeps the default analyses when the saved list names one this version lacks", async () => {
    const { useQuantum, DEFAULT_TASK } = await load({ task: { population: ["mulliken", "nbo"] } });
    expect(useQuantum.getState().task.population).toStrictEqual(DEFAULT_TASK.population);
  });

  it("drops excited states saved as something other than a set of options", async () => {
    for (const excitedStates of [true, [5], "10", 7]) {
      const { useQuantum } = await load({ task: { excitedStates } });
      expect(useQuantum.getState().task.excitedStates).toBeNull();
      window.localStorage.clear();
    }
  });

  it.each(["not json", "null", "[]", "42", '"text"', '{"settings": [], "task": "x"}', '{"__proto__": {"type": "ts"}}'])(
    "falls back to the defaults for %s",
    async (saved) => {
      const { useQuantum, DEFAULT_SETTINGS, DEFAULT_TASK, before } = await load(saved);
      expect(useQuantum.getState().settings).toStrictEqual(DEFAULT_SETTINGS);
      expect(useQuantum.getState().task).toStrictEqual(DEFAULT_TASK);
      expect({ settings: DEFAULT_SETTINGS, task: DEFAULT_TASK }).toStrictEqual(before);
    },
  );

  it("is saved again as it is set", async () => {
    const { useQuantum } = await load();
    useQuantum.getState().setSettings({ grid: "superfine" });
    useQuantum.getState().setTask({ type: "ts" });
    const { useQuantum: again } = await load();
    expect(again.getState().settings.grid).toBe("superfine");
    expect(again.getState().task.type).toBe("ts");
  });
});

describe("the set-up against the engine's catalogue", () => {
  it("spells a method, basis and solvent as the catalogue does, aliases included", async () => {
    const { useQuantum } = await load({ settings: { method: "pbe0", basis: "6-31g*", solvent: "N-OCTANOL" } });
    useQuantum.getState().setCatalog(catalog);
    expect(useQuantum.getState().settings).toMatchObject({ method: "PBE1PBE", basis: "6-31G(d)", solvent: "1-octanol" });
    // …and remembers it so.
    expect(JSON.parse(window.localStorage.getItem(KEY) ?? "{}").settings).toMatchObject({ method: "PBE1PBE", basis: "6-31G(d)", solvent: "1-octanol" });
  });

  it("replaces names the catalogue does not list with the defaults", async () => {
    const { useQuantum, DEFAULT_SETTINGS } = await load({ settings: { method: "XYZ-3000", basis: "cc-pV9Z", solvent: "unobtainium" } });
    useQuantum.getState().setCatalog(catalog);
    expect(useQuantum.getState().settings).toMatchObject({ method: DEFAULT_SETTINGS.method, basis: DEFAULT_SETTINGS.basis, solvent: DEFAULT_SETTINGS.solvent });
  });

  it("leaves a set-up the catalogue already lists as it is", async () => {
    const { useQuantum } = await load({ settings: { method: "M062X", basis: "def2-SVP", solvent: "acetonitrile" } });
    const settings = useQuantum.getState().settings;
    useQuantum.getState().setCatalog(catalog);
    expect(useQuantum.getState().settings).toBe(settings);
    expect(useQuantum.getState().catalog).toBe(catalog);
  });
});

describe("number ranges", () => {
  it("take whole numbers only where the engine does", () => {
    expect(withinLimit(QC_LIMITS.maxSteps, 100)).toBe(true);
    expect(withinLimit(QC_LIMITS.maxSteps, 100.5)).toBe(false);
    expect(withinLimit(QC_LIMITS.maxMemoryMb, 4096.25)).toBe(false);
    expect(withinLimit(QC_LIMITS.stepSize, 0.05)).toBe(true);
    expect(withinLimit(QC_LIMITS.temperature, 298.15)).toBe(true);
  });

  it("include both ends and nothing beyond them", () => {
    for (const limit of [...Object.values(QC_LIMITS), ...Object.values(QC_SCAN_LIMITS)]) {
      expect(withinLimit(limit, limit.min)).toBe(true);
      expect(withinLimit(limit, limit.max)).toBe(true);
      expect(withinLimit(limit, limit.min - 1)).toBe(false);
      expect(withinLimit(limit, limit.max + 1)).toBe(false);
      for (const bad of [Number.NaN, Infinity, -Infinity]) expect(withinLimit(limit, bad)).toBe(false);
    }
  });

  it("keep a scanned distance positive", () => {
    expect(withinLimit(QC_SCAN_LIMITS.distance, 0)).toBe(false);
    expect(withinLimit(QC_SCAN_LIMITS.distance, -1)).toBe(false);
    expect(withinLimit(QC_SCAN_LIMITS.dihedral, -180)).toBe(true);
  });
});
