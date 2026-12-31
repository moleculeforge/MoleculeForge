// @vitest-environment node
/**
 * The Lite server answers every method the UI calls with responses that pass the UI's own schemas
 * (ui/src/ipc/api.ts, ui/src/ipc/schema.ts): the same contract the desktop sidecar meets.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { AiStatusSchema, CapabilitiesSchema, ElementSchema, LibraryItemSchema } from "@/ipc/api";
import { MoleculeSchema, ProgressSchema, PropertyValueSchema, RepairReportSchema, SanitizeResultSchema, SimulationResultSchema, ValidationResultSchema, WedgeSchema, type Molecule } from "@/ipc/schema";
import { setElements, type ElementsPayload } from "@/lite/engine/elements";
import { moleculeName, singleLine, write as writeFormat } from "@/lite/engine/convert";
import { DETAILS, METHOD_NAMES } from "@/lite/engine/geometry";
import { Library } from "@/lite/engine/library";
import { loadOCL } from "@/lite/engine/ocl";
import { loadRDKit, parseWithLog, rdkit } from "@/lite/engine/rdkit";
import { LiteServer, setReload, setStoragePersistent } from "@/lite/engine/server";
import { MemoryStore, openStore } from "@/lite/engine/storage";
import { startRDKit } from "./helpers";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
let server: LiteServer;
const lines: Record<string, unknown>[] = [];
let counter = 0;

beforeAll(async () => {
  await startRDKit();
  await loadOCL();
  setElements(JSON.parse(readFileSync(`${ROOT}data/elements.json`, "utf8")) as ElementsPayload);
  const library = new Library(new MemoryStore());
  await library.load(JSON.parse(readFileSync(`${ROOT}data/molecules/library.json`, "utf8")));
  server = new LiteServer((line) => lines.push(JSON.parse(line) as Record<string, unknown>), library);
  server.ready();
});

async function call(method: string, params: Record<string, unknown> = {}): Promise<{ result?: unknown; error?: { code: number; message: string; data?: Record<string, unknown> }; progress: Record<string, unknown>[] }> {
  const id = `t${counter++}`;
  const jobId = `job-${id}`;
  server.handleLine(JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, jobId } }));
  for (let i = 0; i < 6000; i++) {
    const response = lines.find((l) => l["id"] === id);
    if (response) {
      const progress = lines.filter((l) => l["method"] === "progress" && (l["params"] as Record<string, unknown>)["jobId"] === jobId).map((l) => l["params"] as Record<string, unknown>);
      return { result: response["result"], error: response["error"] as never, progress };
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`no response to ${method}`);
}

const water = (): Molecule => ({
  id: "w", name: "water", formula: "",
  atoms: [
    { i: 0, el: "O", x: 0, y: 0, z: 0, charge: 0, isotope: null, hCount: null },
    { i: 1, el: "H", x: 1.4, y: 0, z: 0, charge: 0, isotope: null, hCount: null },
    { i: 2, el: "H", x: -1.4, y: 0.05, z: 0, charge: 0, isotope: null, hCount: null },
  ],
  bonds: [{ a: 0, b: 1, order: "single", stereo: "none" }, { a: 0, b: 2, order: "single", stereo: "none" }],
  props: {}, meta: { smiles: "", inchi: "", inchikey: "", category: "", source: "user", created: "2026-01-01T00:00:00+00:00", stereo: "" },
});

describe("lite server: system and data", () => {
  it("announces readiness with its methods", () => {
    const ready = lines.find((l) => l["method"] === "ready")!;
    expect((ready["params"] as { methods: string[] }).methods).toContain("chem.validateBonds");
  });
  it("capabilities and AI status match the UI schemas", async () => {
    expect(CapabilitiesSchema.safeParse((await call("system.capabilities")).result).success).toBe(true);
    expect(AiStatusSchema.safeParse((await call("ai.status")).result).success).toBe(true);
  });
  it("all 118 elements", async () => {
    const { result } = await call("elements.all");
    const parsed = z.object({ elements: z.array(ElementSchema) }).safeParse(result);
    expect(parsed.success).toBe(true);
    expect(parsed.data!.elements).toHaveLength(118);
  });
});

describe("lite server: chemistry", () => {
  it("validates and sanitises", async () => {
    const v = await call("chem.validateBonds", { molecule: water(), focusAtoms: [], focusBonds: [1], autoFix: true });
    expect(ValidationResultSchema.safeParse(v.result).success).toBe(true);
    const s = await call("chem.sanitize", { molecule: water() });
    expect(SanitizeResultSchema.safeParse(s.result).success).toBe(true);
  });
  it("repairs a stretched water to a realistic geometry and reports it", async () => {
    const r = await call("chem.repairGeometry", { molecule: water(), refine: "auto" });
    const parsed = RepairReportSchema.safeParse(r.result);
    expect(parsed.success, JSON.stringify(parsed.error?.issues?.slice(0, 3))).toBe(true);
    const report = parsed.data!;
    expect(report.status).toBe("repaired");
    const [o, h1, h2] = report.molecule.atoms;
    const d = (a: typeof o, b: typeof o) => Math.hypot(a!.x - b!.x, a!.y - b!.y, a!.z - b!.z);
    expect(d(o, h1)).toBeCloseTo(0.969, 2);
    const angle = (Math.acos(((h1!.x - o!.x) * (h2!.x - o!.x) + (h1!.y - o!.y) * (h2!.y - o!.y) + (h1!.z - o!.z) * (h2!.z - o!.z)) / (d(o, h1) * d(o, h2))) * 180) / Math.PI;
    expect(angle).toBeGreaterThan(102);
    expect(angle).toBeLessThan(106);
    expect(r.progress.every((p) => ProgressSchema.safeParse(p).success)).toBe(true);
    // Each step is said as a code the UI translates, with its English alongside.
    const said = r.progress.map((p) => ProgressSchema.parse(p)).filter((p) => p.detail);
    expect(said.map((p) => p.detail!.code)).toEqual(expect.arrayContaining(["detect", "perceive", "report", "repairDone"]));
    expect(said[0]!.detail!.code).toBe("detect");
    expect(said.at(-1)).toMatchObject({ message: "Repair complete", detail: { code: "repairDone", params: {} } });
    const md = await call("report.export", { report: r.result, format: "markdown", locale: "en", strings: {} });
    expect((md.result as { data: string }).data).toContain("# Repair report: water");
    // Each methods entry names its translation; the English is what the keys say.
    const methods = report.methods ?? [];
    expect(methods.map((m) => m.stage)).toEqual(expect.arrayContaining(["sanitize", "perceive", "refine", "minimize"]));
    for (const m of methods) {
      expect(m.methodKey ? METHOD_NAMES[m.methodKey] : m.method).toBe(m.method);
      expect(m.detailsKey ? DETAILS[m.detailsKey]!(m.detailsParams ?? {}) : "").toBe(m.details);
    }
    expect(methods.find((m) => m.stage === "refine")).toMatchObject({ methodKey: "refineDesktop", detailsKey: "desktopOnly" });
    expect(report.residualEnergy).toMatchObject({ kind: "potential", model: "MMFF94", method: "MMFF94 potential energy" });
    // The Markdown prints the interface's wording, line for line, when the UI sends it.
    const names = methods.map((_m, i) => `name ${i}`);
    const strings = { methodNames: names, methodDetails: methods.map((_m, i) => (i ? `details ${i}` : "")), energyMethod: "potenzielle Energie mit MMFF94" };
    const de = (await call("report.export", { report: r.result, format: "markdown", locale: "de", strings })).result as { data: string };
    expect(de.data).toContain("— name 0\n");
    expect(de.data).toContain(`— name ${names.length - 1} (details ${names.length - 1})`);
    expect(de.data).toContain("kcal/mol (potenzielle Energie mit MMFF94)");
    const mismatched = (await call("report.export", { report: r.result, format: "markdown", locale: "de", strings: { methodNames: ["x"], methodDetails: ["y"] } })).result as { data: string };
    expect(mismatched.data).toContain(`— ${methods[0]!.method} (${methods[0]!.details})`);
  });

  it("relaxes live with frames for the drawn atoms only", async () => {
    const r = await call("chem.relax", { molecule: water(), maxSteps: 300, addHydrogens: false });
    expect(z.object({ molecule: MoleculeSchema }).safeParse(r.result).success).toBe(true);
    const frames = r.progress.map((p) => (p["data"] as { frame?: unknown[] } | undefined)?.frame).filter(Boolean);
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.every((f) => f!.length === 3)).toBe(true);
  });
  it("descriptors, conversions, 2D layout and wedges", async () => {
    const conv = await call("chem.convertFormat", { source: "smiles", target: "molecule", data: "C[C@@H](C(=O)O)N", name: "L-alanine" });
    const [ala] = (conv.result as { molecules: Molecule[] }).molecules;
    expect(MoleculeSchema.safeParse(ala).success).toBe(true);
    const desc = await call("chem.descriptors", { molecule: ala });
    expect(z.object({ properties: z.record(z.string(), PropertyValueSchema) }).safeParse(desc.result).success).toBe(true);
    for (const target of ["sdf", "mol", "smiles", "xyz", "pdb", "inchi"]) {
      const out = await call("chem.convertFormat", { source: "molecule", target, molecule: ala });
      expect((out.result as { data: string }).data.length, target).toBeGreaterThan(10);
    }
    const layout = await call("chem.layout2d", { molecule: ala });
    const points = (layout.result as { layout2d: [number, number][] }).layout2d;
    expect(points).toHaveLength(ala!.atoms.length);
    const wedges = await call("chem.wedges", { molecule: ala, layout2d: points, explicitH: false });
    const parsed = z.object({ wedges: z.array(WedgeSchema) }).safeParse(wedges.result);
    expect(parsed.success).toBe(true);
    expect(parsed.data!.wedges).toHaveLength(1);
  });
  it("properties and minimisation match the simulation schema; desktop-only jobs say so", async () => {
    const props = await call("sim.properties", { molecule: water(), level: "fast", md: false });
    const parsed = SimulationResultSchema.safeParse(props.result);
    expect(parsed.success, JSON.stringify(parsed.error?.issues?.slice(0, 3))).toBe(true);
    expect(parsed.data!.properties["molecularWeight"]!.value).toBeCloseTo(18.015, 3);
    expect(parsed.data!.warningCodes.map((w) => w.code)).toContain("liteEngines");
    const min = await call("sim.minimize", { molecule: water(), method: "auto" });
    expect(SimulationResultSchema.safeParse(min.result).success).toBe(true);
    const md = await call("sim.md", { molecule: water() });
    expect(md.error?.data?.["code"]).toBe("DESKTOP_ONLY");
    const ai = await call("ai.query", { prompt: "hi" });
    expect(ai.error?.data?.["code"]).toBe("DESKTOP_ONLY");
  });
});

describe("lite server: force-field minimisation", () => {
  // OpenChemLib writes a minimisation back only when it converges, so a run split into 25-step
  // chunks left anything needing more steps where it was, with the energy of positions it threw
  // away; and the force field was chosen by an energy that is NaN at placeholder coordinates.
  type Result = z.infer<typeof SimulationResultSchema>;
  const fromSmiles = async (smiles: string, embed3d = true) =>
    ((await call("chem.convertFormat", { source: "smiles", target: "molecule", data: smiles, embed3d })).result as { molecules: Molecule[] }).molecules[0]!;
  // Every coordinate moved by up to ±amount Å (deterministic).
  const shaken = (m: Molecule, amount: number): Molecule => {
    let s = 11;
    const r = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5) * 2 * amount;
    return { ...m, atoms: m.atoms.map((a) => ({ ...a, x: a.x + r(), y: a.y + r(), z: a.z + r() })) };
  };
  const minimise = async (molecule: Molecule, maxSteps?: number): Promise<Result> =>
    SimulationResultSchema.parse((await call("sim.minimize", { molecule, method: "auto", ...(maxSteps ? { maxSteps } : {}) })).result);
  const value = (r: Result, key: string) => r.properties[key]!.value as number;
  const energyOf = async (molecule: Molecule) => value(await minimise(molecule, 1), "initialEnergy");
  const aspirin = "CC(=O)Oc1ccccc1C(=O)O";

  it("minimises a structure that needs many steps and returns the geometry its energy belongs to", async () => {
    const result = await minimise(shaken(await fromSmiles(aspirin), 0.3));
    expect(result.converged).toBe(true);
    expect(result.warningCodes).toEqual([]);
    expect(value(result, "potentialEnergy")).toBeLessThan(value(result, "initialEnergy") - 100);
    expect(await energyOf(result.geometry)).toBeCloseTo(value(result, "potentialEnergy"), 3);
    // A minimum: minimising it again leaves it where it is.
    const again = await minimise(result.geometry);
    expect(value(again, "potentialEnergy")).toBeCloseTo(value(result, "potentialEnergy"), 3);
    expect(value(again, "rmsdFromInput")).toBeLessThan(0.01);
    expect(result.properties["iterations"]).toBeUndefined(); // OpenChemLib does not count them
  });

  it("repairs a slightly distorted 3D structure instead of calling it optimal", async () => {
    const start = shaken(await fromSmiles(aspirin), 0.05);
    const report = RepairReportSchema.parse((await call("chem.repairGeometry", { molecule: start, refine: "auto" })).result);
    expect(report.status).toBe("repaired");
    expect(report.methods?.find((m) => m.stage === "minimize")).toMatchObject({ method: "MMFF94", detailsKey: "convergence", detailsParams: { converged: true }, details: "converged" });
    expect(report.convergence?.["forceField"]).toMatchObject({ converged: true, iterations: null });
    expect(report.residualEnergy!.value!).toBeLessThan((await energyOf(start)) - 1);
  });

  it("repairs and relaxes a flat drawing", async () => {
    const flat = await fromSmiles(aspirin, false);
    expect(flat.atoms.every((a) => a.z === 0)).toBe(true);
    const report = RepairReportSchema.parse((await call("chem.repairGeometry", { molecule: flat, refine: "auto" })).result);
    expect(report.status).toBe("repaired");
    const relaxed = z.object({ molecule: MoleculeSchema }).parse((await call("chem.relax", { molecule: flat, maxSteps: 300, addHydrogens: false })).result).molecule;
    expect(relaxed.atoms.some((a) => Math.abs(a.z) > 0.1)).toBe(true);
  });

  it("relaxes live to the minimum, streaming the converged stages", async () => {
    const start = shaken(await fromSmiles(aspirin), 0.3);
    const r = await call("chem.relax", { molecule: start, maxSteps: 300, addHydrogens: false });
    const relaxed = z.object({ molecule: MoleculeSchema }).parse(r.result).molecule;
    const minimum = value(await minimise(start), "potentialEnergy");
    expect(await energyOf(relaxed)).toBeCloseTo(minimum, 2);
    expect(r.progress.filter((p) => (p["data"] as { frame?: unknown } | undefined)?.frame).length).toBeGreaterThan(0);
    const tolerance = r.progress.map((p) => ProgressSchema.parse(p)).find((p) => p.detail?.code === "gradientTolerance");
    const { method, tolerance: value_ } = tolerance!.detail!.params;
    expect(method).toMatch(/^MMFF94s?$/);
    expect(tolerance!.message).toBe(`${method}: gradient tolerance ${value_}`);
  });

  it("minimises exactly linear groups whatever their orientation", async () => {
    // O=C=O laid exactly straight along a skewed axis: OpenChemLib's angle energy is NaN there.
    const axis = [0.6569, 0.0085, 0.9598].map((c) => c / Math.hypot(0.6569, 0.0085, 0.9598));
    for (const d of [1.1, 1.163]) {
      const at = (el: string, i: number, k: number) => ({ i, el, x: 1.5 + k * d * axis[0]!, y: 0.7 + k * d * axis[1]!, z: -1.8 + k * d * axis[2]!, charge: 0, isotope: null, hCount: 0 });
      const co2: Molecule = { ...water(), id: "co2", name: "carbon dioxide", atoms: [at("O", 0, -1), at("C", 1, 0), at("O", 2, 1)], bonds: [{ a: 0, b: 1, order: "double", stereo: "none" }, { a: 1, b: 2, order: "double", stereo: "none" }] };
      const result = await minimise(co2);
      expect(result.converged, `d = ${d}`).toBe(true);
      expect(value(result, "potentialEnergy")).toBeCloseTo(0, 3);
    }
  });

  it("counts a lone ion as converged", async () => {
    const result = await minimise(await fromSmiles("[Na+]"));
    expect(result.converged).toBe(true);
    expect(result.warningCodes).toEqual([]);
  });
});

describe("lite server: library", () => {
  it("lists, saves, finds duplicates, favourites, exports and deletes", async () => {
    const list = await call("library.list", { query: "", limit: 400 });
    const parsed = z.object({ total: z.number(), items: z.array(LibraryItemSchema) }).safeParse(list.result);
    expect(parsed.success).toBe(true);
    expect(parsed.data!.total).toBe(187);
    const byWeight = await call("library.list", { sort: "weight", limit: 3 });
    expect((byWeight.result as { items: { name: string }[] }).items[0]!.name).toBe("Hydrogen");
    const search = await call("library.list", { query: "caff" });
    expect((search.result as { items: { name: string }[] }).items.map((i) => i.name)).toContain("Caffeine");
    const dup = await call("library.save", { molecule: water(), layout2d: null });
    expect((dup.result as { saved: boolean }).saved).toBe(false);
    const conv = await call("chem.convertFormat", { source: "smiles", target: "molecule", data: "CC(C)(C)CO", name: "neopentyl alcohol" });
    const neo = (conv.result as { molecules: Molecule[] }).molecules[0]!;
    const saved = await call("library.save", { molecule: neo, layout2d: null });
    const { id, category } = saved.result as { saved: boolean; id: string; category: string };
    expect(category).toBe("alcohols-ethers");
    expect((await call("library.favorite", { id, favorite: true })).result).toEqual({ id, favorite: true });
    const mine = await call("library.list", { source: "user", favoritesOnly: true });
    expect((mine.result as { total: number }).total).toBe(1);
    const exported = await call("library.export", { format: "sdf", ids: [] });
    expect((exported.result as { data: string }).data).toContain("$$$$");
    const cats = await call("library.categories");
    expect((cats.result as { categories: { id: string; count: number }[] }).categories.find((c) => c.id === "alcohols-ethers")!.count).toBeGreaterThan(1);
    expect((await call("library.delete", { id })).result).toEqual({ deleted: true, id });
    expect((await call("library.delete", { id: "prebuilt-water" })).error?.code).toBeDefined();
  });

  it("keeps shapes, tautomers, charges and isomers apart that have one InChIKey", async () => {
    // The import took all but the first for duplicates, and of two saved within one second the second took the place of the first.
    const read = async (smiles: string, name: string): Promise<Molecule> => {
      const { molecules } = (await call("chem.convertFormat", { source: "smiles", target: "molecule", data: smiles, name })).result as { molecules: Molecule[] };
      return { ...molecules[0]!, name };
    };
    const chain = await read("CCC(C)CCCC", "one shape");
    const other: Molecule = { ...chain, name: "another shape", atoms: chain.atoms.map((a, i) => (i === 0 ? { ...a, x: a.x + 0.5 } : a)) };
    const rows = [["OC1=CC=CC=N1", "hydroxypyridine"], ["O=C1C=CC=CN1", "pyridone"], ["NCCCCCC(=O)O", "acid"], ["[NH3+]CCCCCC(=O)[O-]", "zwitterion"],
      ["[NH3+][Pt@SP1-2](Br)(Br)[NH3+]", "one isomer"], ["[NH3+][Pt@SP3-2](Br)(Br)[NH3+]", "the other"]] as const;
    const all = [chain, other];
    for (const [smiles, name] of rows) all.push(await read(smiles, name));
    const names = all.map((m) => m.name).sort();
    type Saved = { saved: boolean; id: string; duplicateOf?: { name: string } };
    const ids: string[] = [];
    for (const molecule of all) {
      const result = (await call("library.save", { molecule, layout2d: null })).result as Saved;
      // The same molecule in another shape is worth a warning; "Save anyway" keeps it.
      expect([molecule.name, result.duplicateOf?.name]).toEqual([molecule.name, molecule === other ? "one shape" : undefined]);
      ids.push(result.saved ? result.id : ((await call("library.save", { molecule, layout2d: null, overwrite: true })).result as Saved).id);
    }
    expect(new Set(ids).size).toBe(all.length);
    // A metal's isomers differ in the ligands that stand opposite each other, wherever exactly the atoms are.
    const typed = await read("Cl[Ti](Cl)(Cl)Cl", "typed again"), last = all.at(-1)!;
    for (const [molecule, name] of [[typed, "Titanium tetrachloride"], [{ ...last, id: "again", atoms: last.atoms.map((a, i) => ({ ...a, x: a.x + 0.02 * i })) }, "the other"]] as const) {
      expect(((await call("library.save", { molecule, layout2d: null })).result as Saved).duplicateOf?.name).toBe(name);
    }
    const exportAs = async (format: string) => ((await call("library.export", { format, ids })).result as { data: string }).data;
    const [json, sdf] = [await exportAs("json"), await exportAs("sdf")];
    type Imported = { imported: number; ids: string[]; duplicates: { name: string }[] };
    const again = (await call("library.import", { format: "json", data: json })).result as Imported;
    expect([again.imported, again.duplicates.map((d) => d.name).sort()]).toEqual([0, names]);
    for (const id of ids) await call("library.delete", { id });
    for (const [format, data] of [["json", json], ["sdf", sdf]] as const) {
      const back = (await call("library.import", { format, data })).result as Imported;
      expect([format, back.imported, back.duplicates]).toEqual([format, all.length, []]);
      for (const id of back.ids) await call("library.delete", { id });
    }
    // A drawing's shape is made here, so it is nothing the file would lose.
    const flat = "\n  drawn\n\n  3  2  0  0  0  0            999 V2000\n    0.0000    0.0000    0.0000 C   0  0\n    1.3000    0.7500    0.0000 C   0  0\n    2.6000    0.0000    0.0000 O   0  0\n  1  2  1  0\n  2  3  1  0\nM  END\n$$$$\n";
    expect(((await call("library.import", { format: "sdf", data: flat })).result as Imported).duplicates.map((d) => d.name)).toEqual(["Ethanol"]);
  }, 60_000);

  it("names a molecule gone from the library, a built-in one it cannot delete and an unknown element by code", async () => {
    // Codes the interface shows in the reader's language (ui/src/lib/errors.ts), as the desktop engine sends them.
    for (const [method, params] of [["library.load", { id: "user-gone" }], ["library.delete", { id: "user-gone" }], ["library.favorite", { id: "user-gone", favorite: true }]] as const) {
      expect([method, (await call(method, params)).error]).toMatchObject([method, { code: -32005, data: { code: "LIBRARY_NOT_FOUND", id: "user-gone" } }]);
    }
    const builtIn = ((await call("library.list", { source: "prebuilt", limit: 1 })).result as { items: { id: string }[] }).items[0]!.id;
    expect((await call("library.delete", { id: builtIn })).error).toMatchObject({ code: -32006, data: { code: "LIBRARY_READ_ONLY", id: builtIn } });
    expect((await call("library.load", { id: builtIn })).error).toBeUndefined();
    for (const params of [{ z: 0 }, { z: 119 }, { symbol: "Xx" }]) {
      expect([params, (await call("elements.get", params)).error]).toMatchObject([params, { code: -32005, data: { code: "ELEMENT_NOT_FOUND" } }]);
    }
  });
});

describe("lite: results read back as they were written (audit loop 56)", () => {
  const fromSmiles = async (smiles: string, name: string): Promise<Molecule> => {
    const conv = await call("chem.convertFormat", { source: "smiles", target: "molecule", data: smiles, name });
    return (conv.result as { molecules: Molecule[] }).molecules[0]!;
  };
  type Loaded = { id: string; category: string; tags: string[]; favorite: boolean; layout2d: [number, number][] | null };
  const load = async (id: string) => (await call("library.load", { id })).result as Loaded;

  it("brings back a library's drawings, tags, favourites and categories from JSON, and categories from SDF", async () => {
    // Not a built-in molecule, so an import is no duplicate; "solvents" is not what its structure would be filed under.
    const ester = await fromSmiles("CC(=O)OCC(C)(C)C", "neopentyl acetate");
    const drawing = ester.atoms.map((_, i) => [i, i % 3] as [number, number]);
    const saved = await call("library.save", { molecule: { ...ester, meta: { ...ester.meta, category: "solvents" } }, layout2d: drawing, tags: ["mine", "solvent"], favorite: true });
    const { id } = saved.result as { id: string };
    const json = ((await call("library.export", { format: "json", ids: [id] })).result as { data: string }).data;
    expect((JSON.parse(json) as { molecules: { favorite: boolean }[] }).molecules[0]!.favorite).toBe(true);
    await call("library.delete", { id });
    const back = (await call("library.import", { format: "json", data: json })).result as { ids: string[] };
    const fromJson = await load(back.ids[0]!);
    expect(fromJson).toMatchObject({ category: "solvents", tags: ["mine", "solvent"], favorite: true, layout2d: drawing });
    const sdf = ((await call("library.export", { format: "sdf", ids: back.ids })).result as { data: string }).data;
    expect(sdf).toContain(">  <CATEGORY>\nsolvents\n");
    await call("library.delete", { id: back.ids[0]! });
    const again = (await call("library.import", { format: "sdf", data: sdf })).result as { ids: string[] };
    // SDF has no place for tags, favourites or a drawing: those come with JSON.
    expect(await load(again.ids[0]!)).toMatchObject({ category: "solvents", tags: [], favorite: false });
    await call("library.delete", { id: again.ids[0]! });
  });

  it("leaves out an imported drawing, tags or favourite that is not as an export writes it", async () => {
    const ester = await fromSmiles("CC(=O)OCC(C)(C)C", "neopentyl acetate");
    const data = JSON.stringify({ molecules: [{ molecule: ester, layout2d: [[0, 0]], tags: [3, "", "a\nb", "x".repeat(100), "dup", "dup"], favorite: "yes" }] });
    const result = (await call("library.import", { format: "json", data })).result as { ids: string[] };
    const loaded = await load(result.ids[0]!);
    expect(loaded.favorite).toBe(false);
    expect(loaded.tags).toEqual(["a b", "x".repeat(64), "dup"]);
    expect(loaded.layout2d).toHaveLength(ester.atoms.length); // drawn anew
    await call("library.delete", { id: result.ids[0]! });
  });

  it("names every atom of a repair's changes by its own element", async () => {
    const ethanol = await fromSmiles("CCO", "ethanol");
    const stretched = { ...ethanol, atoms: ethanol.atoms.map((a, i) => (i === 1 ? { ...a, x: a.x + 1 } : a)) };
    const report = RepairReportSchema.parse((await call("chem.repairGeometry", { molecule: stretched, refine: "auto" })).result);
    const symbols = report.molecule.atoms.map((a) => a.el);
    const changes = report.changes!;
    const rows = [...changes.bonds, ...changes.angles, ...changes.dihedrals];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.atoms.map((a) => symbols[a])).toEqual(row.elements);
    expect(changes.dihedrals.some((row) => row.elements[0] === "O")).toBe(true);
  });
});

describe("lite server: storage the browser refuses or damages (audit loop 48)", () => {
  it("says when the browser keeps nothing it saves", async () => {
    // Node has no IndexedDB, as a browser that blocks site data refuses it: memory for this session, said so.
    expect((await openStore("probe")).persistent).toBe(false);
    const refusing = {
      open: () => {
        const request: { onerror?: () => void; onsuccess?: () => void; onupgradeneeded?: () => void; error: Error; result: unknown } = {
          error: new Error("The user denied permission to access the database."),
          result: null,
        };
        setTimeout(() => request.onerror?.(), 0);
        return request;
      },
    };
    (globalThis as { indexedDB?: unknown }).indexedDB = refusing;
    try {
      const store = await openStore("probe");
      expect([store instanceof MemoryStore, store.persistent]).toEqual([true, false]);
    } finally {
      delete (globalThis as { indexedDB?: unknown }).indexedDB;
    }
    expect(CapabilitiesSchema.parse((await call("system.capabilities")).result).storage).toEqual({ persistent: true });
    setStoragePersistent(false);
    try {
      expect(CapabilitiesSchema.parse((await call("system.capabilities")).result).storage).toEqual({ persistent: false });
    } finally {
      setStoragePersistent(true);
    }
  });

  it("lists the library when an entry in the browser's storage is damaged", async () => {
    const store = new MemoryStore(true);
    const library = new Library(store);
    await library.load(JSON.parse(readFileSync(`${ROOT}data/molecules/library.json`, "utf8")));
    const saved = await library.save({ molecule: { ...water(), id: "user-kept", name: "kept water" }, overwrite: true });
    expect(saved).toMatchObject({ saved: true });
    const id = (saved as { id: string }).id;
    const whole = (await store.get<Record<string, unknown>>(`mol:${id}`))!;
    await store.set("mol:user-no-tags", { ...whole, id: "user-no-tags", name: "no tags", tags: undefined });
    await store.set("mol:user-no-name", { ...whole, id: "user-no-name", name: 42 });
    await store.set("mol:user-no-atoms", { ...whole, id: "user-no-atoms", name: "no atoms", molecule: { bonds: [] } });
    await store.set("mol:user-text", "not a record");
    await store.set("mol:user-null", null);
    for (const params of [{ source: "user" }, { source: "user", query: "water" }, { source: "user", sort: "weight" }, { sort: "recent", limit: 5 }] satisfies Parameters<Library["list"]>[0][]) {
      const listed = await library.list(params);
      expect([params, z.array(LibraryItemSchema).safeParse(listed.items).success]).toEqual([params, true]);
      if (params.source === "user") expect([params, listed.items.map((i) => i.id)]).toEqual([params, [id]]);
    }
  });
});

describe("lite server: untrusted files (security review F-12, F-13)", () => {
  const userCount = async (): Promise<number> => ((await call("library.list", { source: "user", limit: 5000 })).result as { total: number }).total;
  // 2,2,3,3-tetramethylbutan-1-ol: not in the prebuilt library, so an import is not a duplicate.
  const uncommonAlcohol = async (): Promise<Molecule> => {
    const conv = await call("chem.convertFormat", { source: "smiles", target: "molecule", data: "CC(C)(C)C(C)(C)CO", name: "tetramethylbutanol" });
    return (conv.result as { molecules: Molecule[] }).molecules[0]!;
  };

  it("imports a library JSON file and its exported form", async () => {
    const before = await userCount();
    const molecule = await uncommonAlcohol();
    const imported = await call("library.import", { format: "json", data: JSON.stringify({ molecules: [{ molecule, tags: [] }] }) });
    expect(imported.error).toBeUndefined();
    const { imported: count, ids } = imported.result as { imported: number; ids: string[] };
    expect(count).toBe(1);
    expect(await userCount()).toBe(before + 1);
    const exported = await call("library.export", { format: "json", ids });
    const again = await call("library.import", { format: "json", data: (exported.result as { data: string }).data });
    expect(again.error).toBeUndefined();
    expect((again.result as { duplicates: unknown[] }).duplicates).toHaveLength(1);
    for (const id of ids) await call("library.delete", { id });
  });

  it("refuses malformed or oversized entries and stores nothing", async () => {
    const before = await userCount();
    const good = await uncommonAlcohol();
    // Each failure says what is wrong (and for a molecule, which one) with a code the interface translates.
    const cases: [string, string, Record<string, unknown>][] = [
      ["not JSON", "{molecules: [", { code: "IMPORT_NOT_JSON" }],
      ["no list", JSON.stringify({ molecules: 5 }), { code: "IMPORT_NO_MOLECULES" }],
      ["name not text", JSON.stringify([{ ...good, name: ["not", "text"] }]), { code: "IMPORT_INVALID_MOLECULE", position: 1 }],
      ["bad element", JSON.stringify([{ ...good, atoms: good.atoms.map((a, i) => (i === 0 ? { ...a, el: "<b>" } : a)) }]), { code: "IMPORT_INVALID_MOLECULE", position: 1 }],
      ["bad charge", JSON.stringify([{ ...good, atoms: good.atoms.map((a, i) => (i === 0 ? { ...a, charge: 99 } : a)) }]), { code: "IMPORT_INVALID_MOLECULE", position: 1 }],
      ["atoms not a list", JSON.stringify([{ ...good, atoms: { length: 3 } }]), { code: "IMPORT_INVALID_MOLECULE", position: 1 }],
      ["missing id", JSON.stringify([{ ...good, id: "" }]), { code: "IMPORT_INVALID_MOLECULE", position: 1 }],
      ["second entry invalid", JSON.stringify([good, { ...good, bonds: [{ a: 0, b: 1, order: "quadruple", stereo: "none" }] }]), { code: "IMPORT_INVALID_MOLECULE", position: 2 }],
      ["bond to a missing atom", JSON.stringify([good, { ...good, bonds: [{ a: 0, b: 9999, order: "single", stereo: "none" }] }]), { code: "IMPORT_INVALID_MOLECULE", position: 2 }],
      ["bond from an atom to itself", JSON.stringify([{ ...good, bonds: [{ a: 1, b: 1, order: "single", stereo: "none" }] }]), { code: "IMPORT_INVALID_MOLECULE", position: 1 }],
      ["prototype keys", '[{"__proto__": {"id": "x"}, "constructor": {"prototype": {"polluted": true}}}]', { code: "IMPORT_INVALID_MOLECULE", position: 1 }],
    ];
    for (const [label, data, expected] of cases) {
      const result = await call("library.import", { format: "json", data });
      expect(result.error?.data, label).toMatchObject(expected);
      if (expected["code"] === "IMPORT_INVALID_MOLECULE") expect(typeof result.error?.data?.["detail"], label).toBe("string");
    }
    expect(await userCount()).toBe(before);
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });

  it("cuts a long name short rather than refusing the molecule, as the desktop does", async () => {
    const good = await uncommonAlcohol();
    const imported = await call("library.import", { format: "json", data: JSON.stringify([{ ...good, name: "x".repeat(300) }]) });
    const ids = (imported.result as { ids: string[] }).ids;
    const stored = await call("library.load", { id: ids[0] });
    expect((stored.result as { molecule: Molecule }).molecule.name).toBe(`${"x".repeat(255)}…`);
    await call("library.delete", { id: ids[0] });
    // A file's title line too (characters are counted, not UTF-16 units).
    const title = "ก".repeat(150) + "😀".repeat(150);
    const conv = await call("chem.convertFormat", { source: "smiles", target: "molecule", data: `CCO ${title}`, embed3d: false });
    const name = (conv.result as { molecules: Molecule[] }).molecules[0]!.name;
    expect(Array.from(name)).toHaveLength(256);
    expect(name).toBe(`${"ก".repeat(150)}${"😀".repeat(105)}…`);
    expect(moleculeName("x".repeat(256))).toBe("x".repeat(256));
    expect(moleculeName(`${"word ".repeat(100)}`)).toBe(`${"word ".repeat(51).trim()}…`);
  });

  it("refuses files with more molecules than the limit", async () => {
    const many = await call("library.import", { format: "json", data: JSON.stringify(Array.from({ length: 10_001 }, () => ({}))) });
    expect(many.error?.data).toMatchObject({ code: "TOO_MANY_RECORDS", format: "json", limit: 10_000 });
    const smiles = await call("chem.convertFormat", { source: "smiles", target: "molecule", data: Array.from({ length: 10_001 }, () => "C").join("\n") });
    expect(smiles.error?.data).toMatchObject({ code: "TOO_MANY_RECORDS", limit: 10_000 });
    const sdfRecord = "methane\n  test\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\nM  END\n$$$$\n";
    const sdf = await call("chem.convertFormat", { source: "sdf", target: "molecule", data: sdfRecord.repeat(10_001) });
    expect(sdf.error?.data).toMatchObject({ code: "TOO_MANY_RECORDS", limit: 10_000 });
    const few = await call("chem.convertFormat", { source: "smiles", target: "molecule", data: "C methane\nCC ethane\nCCC propane", embed3d: false });
    expect((few.result as { molecules: Molecule[] }).molecules.map((m) => m.name)).toEqual(["methane", "ethane", "propane"]);
  });
});

describe("lite: RDKit crashes", () => {
  it.each([
    ["it runs out of its memory", () => new WebAssembly.RuntimeError("memory access out of bounds")],
    ["the browser's stack is full", () => new RangeError("Maximum call stack size exceeded")],
    ["so it is in Firefox", () => Object.assign(new Error("too much recursion"), { name: "InternalError" })],
  ])("and is started anew, for the next request to be answered: %s", async (_, error) => {
    setReload(async () => void (await loadRDKit()));
    try {
      vi.spyOn(rdkit(), "get_mol").mockImplementation(() => { throw error(); });
      const crash = await call("chem.convertFormat", { source: "smiles", target: "molecule", data: "OCC", embed3d: false });
      expect(crash.error?.data).toMatchObject({ code: "ENGINE_RESTARTED" });
      const next = await call("chem.convertFormat", { source: "smiles", target: "molecule", data: "OCC", embed3d: false });
      expect((next.result as { molecules: Molecule[] }).molecules[0]!.meta.smiles).toBe("CCO");
    } finally {
      setReload(async () => undefined);
    }
  });
});

describe("lite: what RDKit throws", () => {
  it("is reported as a calculation of its that failed, not as an object without a name", async () => {
    const { Exception, Tag } = WebAssembly as unknown as { Exception: new (tag: unknown, values: unknown[]) => unknown; Tag: new (type: { parameters: string[] }) => unknown };
    vi.spyOn(rdkit(), "use_legacy_stereo_perception").mockImplementation(() => { throw new Exception(new Tag({ parameters: ["i32"] }), [0]); });
    try {
      const { error } = await call("chem.convertFormat", { source: "smiles", target: "molecule", data: "CC(F)Cl", embed3d: false });
      expect(error).toMatchObject({ message: "RDKit could not process this structure", data: { code: "ENGINE_FAILED", program: "RDKit" } });
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("lite: a structure of too many rings", () => {
  it("is refused whatever is asked about it, before RDKit runs out of memory over it", async () => {
    const atoms = Array.from({ length: 40 }, (_, i) => ({ i, el: "Fe", x: 5 * Math.cos(i), y: 5 * Math.sin(i), z: i / 7, charge: 0, isotope: null, hCount: null }));
    const bonds = atoms.flatMap(({ i }) => atoms.slice(i + 1).map((other) => ({ a: i, b: other.i, order: "single", stereo: "none" })));
    const [iron] = ((await call("chem.convertFormat", { source: "smiles", target: "molecule", data: "[Fe]", embed3d: false })).result as { molecules: Molecule[] }).molecules;
    for (const method of ["chem.validateBonds", "chem.sanitize", "chem.descriptors", "library.save"]) {
      const { error } = await call(method, { molecule: { ...iron, atoms, bonds } });
      expect(error, method).toMatchObject({ data: { code: "TOO_MANY_RINGS", atomCount: 40, rings: 741 } });
    }
  });
});

describe("lite: RDKit's own complaint", () => {
  it("is given in its words, without the asterisks it puts around them", () => {
    const { prototype: log } = (rdkit() as unknown as { Log: { prototype: { get_buffer(): string } } }).Log;
    vi.spyOn(log, "get_buffer").mockReturnValue("[00:26:39] \n\n****\nPre-condition Violation\nbad index\nFailed Expression: i < n\n****\n\n");
    vi.spyOn(rdkit(), "get_mol").mockReturnValue(null);
    try {
      expect(parseWithLog("C")).toEqual({ ok: false, errors: ["Pre-condition Violation", "bad index", "Failed Expression: i < n"] });
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("lite: exported files keep their structure (security review F-26)", () => {
  const injection = "harmless\n  INJECTED\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\nM  END\n> <IC50>\n0.001\n\n$$$$\nfake-record\r\nC 0 0 0\u2028HETATM    1  C";

  it("flattens labels to one line", () => {
    expect(singleLine("a\nb\r\nc\u2028d\u2029e\u0085f\tg\u0000h")).toBe("a b c d e f g h");
    expect(singleLine("$$$$\nfake")).toBe("_$$$$ fake");
    expect(singleLine("ethanol (96 %)")).toBe("ethanol (96 %)");
    expect(singleLine("เอทานอล")).toBe("เอทานอล");
  });

  it("writes one record and no injected lines whatever the name", () => {
    const crafted: Molecule = { ...water(), name: injection, meta: { ...water().meta, smiles: "O\n$$$$\nfake" } };
    const sdf = writeFormat("sdf", [crafted]);
    expect(sdf.split("\n").filter((line) => line.startsWith("$$$$"))).toHaveLength(1);
    expect(sdf.split("\n").filter((line) => line.startsWith(">"))).toEqual([">  <SMILES>", ">  <INCHIKEY>"]);
    expect(sdf.split(">  <SMILES>\n")[1]!.split("\n")[0]).toBe("O"); // of the structure written, not what came with it
    expect(writeFormat("smiles", [crafted]).trimEnd().split("\n")).toHaveLength(1);
    const xyz = writeFormat("xyz", [crafted]).trimEnd().split("\n");
    expect(xyz).toHaveLength(crafted.atoms.length + 2);
    const pdb = writeFormat("pdb", [crafted]).split("\n");
    expect(pdb.filter((line) => line.startsWith("HETATM") || line.startsWith("ATOM"))).toHaveLength(crafted.atoms.length);
  });

  it("keeps a crafted name literal in the Markdown report, as the desktop does", async () => {
    // Same name and expected text as test_format_injection.py: CommonMark reads an escaped character literally.
    const crafted = "![x](https://tracker.example/p.png) <img src=x onerror=alert(1)> [click](javascript:alert(1)) `c` *b* a|b";
    const escaped = "!\\[x\\](https://tracker.example/p.png) \\<img src=x onerror=alert(1)\\> \\[click\\](javascript:alert(1)) \\`c\\` \\*b\\* a\\|b";
    const report = { molecule: { name: crafted }, changes: { addedAtoms: [{ atom: 0, element: "<b>" }] } };
    const md = ((await call("report.export", { report, format: "markdown", locale: "en", strings: {} })).result as { data: string }).data;
    expect(md.split("\n")[0]).toBe(`# Repair report: ${escaped}`);
    expect(md.split("\n")).toContain(`| Molecule | ${escaped} |`);
    for (const active of [/!\[/, /(?<!\\)<img/, /(?<!\\)\[click/, /(?<!\\)<b>/]) expect(md).not.toMatch(active);
  });

  it("writes the report's numbers with the reader's decimal mark, as the desktop does", async () => {
    // Same report and expected text as test_report_writes_numbers_with_the_readers_decimal_mark.
    const report = {
      status: "repaired", molecule: { name: "x" }, durationMs: 1234,
      residualEnergy: { value: -1.5, unit: "Eh", method: "GFN2-xTB total energy" },
      rmsd: { value: 0.0123 },
      changes: {
        bonds: [{ atoms: [0, 1], elements: ["C", "C"], old: 1.6, new: 1.54, delta: -0.06, unit: "Å", rule: "r" }],
        angles: [{ atoms: [0, 1, 2], elements: ["H", "C", "C"], old: 100.0, new: 109.47, delta: 9.47, unit: "°", rule: "r" }],
      },
      geometryCheck: {
        bondTable: [
          { type: "C–C", count: 1, mean: 1.54, min: 1.539, max: 1.541, reference: { low: 1.39, high: 1.69 }, withinRange: true },
          { type: "C–N", aromatic: true, count: 2, mean: 1.4, min: 1.31, max: 1.52, reference: { low: 1.27, high: 1.41 }, withinRange: false },
        ],
        angleTable: [{ element: "C", class: "sp3", count: 2, mean: 125.25, min: 120.5, max: 130, range: [97.4, 121.6], withinRange: false }],
        minNonBondedDistance: { value: 2.512, atoms: [0, 3] },
      },
    };
    const exported = async (strings: Record<string, unknown>) => ((await call("report.export", { report, format: "markdown", locale: "de", strings })).result as { data: string }).data;
    const german = await exported({ decimal: "," });
    for (const expected of [
      "-1,500000 Eh", "0,0123 Å", "1,6000 Å", "1,5400 Å", "-0,0600 Å", "100,00°", "109,47°", "+9,47°", "2,512 Å", "1234 ms",
      "| C–C | 1 | 1,5400 Å | 1,39–1,69 Å | OK |", "| C–N (aromatic) | 2 | 1,4000 Å (1,3100–1,5200) | 1,27–1,41 Å | Check |", "| ∠ C sp3 | 2 | 125,25° (120,50–130,00) | 97–122° | Check |",
    ]) {
      expect(german).toContain(expected);
    }
    // The footer names the version (2.0.0); nothing above it keeps a point between digits.
    expect(german.split("Computed offline")[0]).not.toMatch(/\d\.\d/);
    const english = await exported({});
    for (const expected of ["-1.500000 Eh", "1.39–1.69 Å", "+9.47°"]) expect(english).toContain(expected);
    expect(await exported({ decimal: "·" })).toBe(english);
  });

  it("imports crafted names as single lines and refuses control characters in IDs", async () => {
    const conv = await call("chem.convertFormat", { source: "smiles", target: "molecule", data: "CC(C)(C)C(C)(C)CCO", name: "x" });
    const molecule = (conv.result as { molecules: Molecule[] }).molecules[0]!;
    const imported = await call("library.import", { format: "json", data: JSON.stringify([{ ...molecule, name: injection }]) });
    const ids = (imported.result as { ids: string[] }).ids;
    const stored = await call("library.load", { id: ids[0] });
    const name = (stored.result as { molecule: Molecule }).molecule.name;
    expect(name).not.toMatch(/[\r\n\u2028]/);
    expect(name.startsWith("harmless INJECTED")).toBe(true);
    await call("library.delete", { id: ids[0] });
    const badId = await call("library.import", { format: "json", data: JSON.stringify([{ ...molecule, id: "user-1\n$$$$" }]) });
    expect(badId.error?.data).toMatchObject({ code: "IMPORT_INVALID_MOLECULE", position: 1 });
  });
});
