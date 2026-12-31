// @vitest-environment node
/**
 * The Quantum workspace's schemas against real answers of the sidecar (tests/fixtures/qc-contract.json,
 * recorded by scripts/gen_qc_contract.py). A field renamed or retyped on one side alone would otherwise
 * leave the screen without data: the catalogue would never load, a result or a surface would be refused.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { decodeVolume, QcCatalogSchema, QcResultSchema, QcVolumeSchema } from "@/ipc/qc";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const recorded = JSON.parse(readFileSync(`${ROOT}tests/fixtures/qc-contract.json`, "utf8")) as {
  catalog: unknown;
  results: Record<string, unknown>;
  volume: unknown;
  export: { text: string; route: string };
  imported: unknown;
};

/** zod's issues as readable lines, so a failure names the field. */
function check<T>(schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } }, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n"));
  return parsed.data;
}

describe("qc.* answers fit the interface's schemas", () => {
  it("the catalogue", () => {
    const catalog = check(QcCatalogSchema, recorded.catalog);
    expect(catalog.available).toBe(true);
    expect(catalog.methods.find((m) => m.keyword === "B3LYP")?.validated).toBe(true);
    expect(catalog.bases.find((b) => b.keyword === "def2-TZVP")?.ecp).toBeTruthy();
    expect(catalog.bases.find((b) => b.keyword === "6-31G(2df,p)")?.gaussianExtra).toBe("6D 10F");
  });

  it.each(Object.keys(recorded.results))("a %s result", (name) => {
    const result = check(QcResultSchema, recorded.results[name]);
    expect(result.symbols.length).toBeGreaterThan(0);
    expect(Number.isFinite(result.energy.total)).toBe(true);
  });

  it("every property of the closed-shell result arrives", () => {
    const r = check(QcResultSchema, recorded.results.energy);
    expect(r.vibrations?.frequencies).toHaveLength(3);
    expect(r.vibrations?.raman).toHaveLength(3);
    expect(r.thermochemistry?.zeroPointCorrection).toBeGreaterThan(0);
    expect(r.nmr?.atoms).toHaveLength(3);
    expect(r.nmr?.reference?.compounds.H).toBe("TMS");
    expect(r.excitedStates?.length).toBe(3);
    expect(r.polarizability?.isotropic).toBeGreaterThan(0);
    expect(Object.keys(r.charges ?? {}).sort()).toEqual(["chelpg", "lowdin", "mk", "mulliken", "npa"]);
    expect(r.orbitals?.unrestricted).toBe(false);
    expect(r.checkpoint).toMatch(/^[0-9a-f]{32}$/);
  });

  it("open-shell orbitals come per spin", () => {
    const r = check(QcResultSchema, recorded.results.openShell);
    expect(r.orbitals?.unrestricted).toBe(true);
  });

  it("an optimisation, a scan, a transition state and a reaction path carry their paths", () => {
    expect(check(QcResultSchema, recorded.results.opt).optimization?.converged).toBe(true);
    const scan = check(QcResultSchema, recorded.results.scan);
    expect(scan.scan?.points).toHaveLength(3);
    expect(scan.coordinates).toEqual(scan.scan?.points[2]?.coordinates);
    const ts = check(QcResultSchema, recorded.results.ts);
    expect(ts.optimization?.kind).toBe("ts");
    expect(ts.vibrations?.imaginary).toBe(1);
    const irc = check(QcResultSchema, recorded.results.irc);
    expect(irc.irc?.energies.length).toBe(irc.irc?.coordinates.length);
    expect(irc.irc?.reactionCoordinate[irc.irc.transitionStateIndex]).toBe(0);
  });

  it("an orbital grid decodes to its stated size", () => {
    const volume = check(QcVolumeSchema, recorded.volume);
    const values = decodeVolume(volume);
    expect(values.length).toBe(volume.counts[0] * volume.counts[1] * volume.counts[2]);
    expect(Math.max(...values)).toBeCloseTo(volume.range[1], 5);
  });

  it("the Gaussian input states its route", () => {
    // The route of a job of several steps holds a line for each (handlers.py joins the input's "#" lines).
    const lines = recorded.export.text.split("\n");
    const route = recorded.export.route.split("\n");
    expect(route.length).toBeGreaterThan(0);
    for (const line of route) expect(lines).toContain(line);
    expect(route[0]!.startsWith("#P B3LYP/STO-3G")).toBe(true);
  });

  it("results read from a Gaussian output file arrive as printed there", () => {
    const r = check(QcResultSchema, recorded.imported);
    expect(r.imported).toBe(true);
    expect(r.jobType).toBe("imported");
    expect(r.energy?.total).toBe(-74.9629466565);
    expect(r.excitedStates?.map((s) => s.energyEv)).toEqual([7.8215, 9.4518]);
    expect(r.excitedStates?.[0]?.transitions?.[0]?.coefficient).toBeCloseTo(0.70711, 12);
  });
});
