/**
 * Audit loop 57: the Quantum screen started every calculation at charge 0 and multiplicity 1, whatever was open, and kept a
 * charge set for one molecule for the next: sulfate was computed as neutral SO₄ and O₂ as a singlet. And a structure read from
 * an output file had single bonds only and no charges: benzene opened in Build with six unpaired electrons.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/ipc/api", () => ({ api: { validateBonds: vi.fn(), sanitize: vi.fn(), layout2d: vi.fn(), wedges: vi.fn(), relax: vi.fn() } }));
vi.mock("@/ipc/qc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/ipc/qc")>()),
  qcApi: { catalog: vi.fn(), exportInput: vi.fn(async () => ({ text: "", route: "# HF" })), importOutput: vi.fn(), run: vi.fn() },
}));
vi.mock("@/lib/files", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/files")>()), openTextFile: vi.fn() }));
vi.mock("@/features/canvas/Viewer3D", () => ({ Viewer3D: () => null }));

import { TooltipProvider } from "@/design-system/primitives";
import { QuantumResults } from "@/features/quantum/QuantumResults";
import { QuantumView } from "@/features/quantum/QuantumView";
import { api } from "@/ipc/api";
import { DEFAULT_SETTINGS, type QcCatalog, QcResultSchema, qcApi } from "@/ipc/qc";
import type { Molecule } from "@/ipc/schema";
import { openTextFile } from "@/lib/files";
import { initI18n } from "@/lib/i18n";
import { type Doc, electronsKey, emptyDoc } from "@/lib/molecule";
import { useApp } from "@/state/app";
import { useEditor } from "@/state/editor";
import { useQuantum } from "@/state/quantum";
import { useValidation } from "@/state/validation";

const contract = JSON.parse(readFileSync(resolve(__dirname, "../../fixtures/qc-contract.json"), "utf8")) as { catalog: QcCatalog };

type Order = "single" | "double" | "aromatic";

function mol(name: string, elements: string[], bonds: [number, number, Order][], charges: number[] = []): Molecule {
  return {
    id: `test-${name}`, name, formula: "",
    atoms: elements.map((el, i) => ({ i, el, x: i * 1.2, y: i % 2, z: 0.1 * i, charge: charges[i] ?? 0, isotope: null, hCount: 0 })),
    bonds: bonds.map(([a, b, order]) => ({ a, b, order, stereo: "none" as const })),
    props: {}, meta: { smiles: "", inchi: "", inchikey: "", category: "", source: "user", created: "2026-12-23T00:00:00Z", stereo: "" },
  };
}

const sulfate = mol("sulfate", ["S", "O", "O", "O", "O"], [[0, 1, "double"], [0, 2, "double"], [0, 3, "single"], [0, 4, "single"]], [0, 0, 0, -1, -1]);
const oxygen = mol("oxygen", ["O", "O"], [[0, 1, "double"]]);
const water = mol("water", ["O", "H", "H"], [[0, 1, "single"], [0, 2, "single"]]);
const formate = mol("formate", ["C", "O", "O", "H"], [[0, 1, "double"], [0, 2, "single"], [0, 3, "single"]], [0, 0, -1]);
const UNPAIRED: Record<string, number> = { oxygen: 2 };

const docOf = (molecule: Molecule): Doc => ({ molecule, layout: molecule.atoms.map((a) => [a.x, a.y] as [number, number]) });
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

let host: HTMLDivElement;
let root: Root;
beforeAll(async () => {
  await initI18n();
});
beforeEach(() => {
  vi.mocked(api.validateBonds).mockImplementation(async (m: Molecule) => ({ status: "valid", molecule: m, issues: [], fixes: [], atomMap: m.atoms.map((_a, i) => i), message: "" }) as never);
  vi.mocked(api.sanitize).mockImplementation(async (m: Molecule) => ({ atoms: m.atoms.map((_a, atom) => ({ atom, implicitH: 0, hybridization: "SP3" })), issues: [], unpaired: UNPAIRED[m.name] ?? 0 }) as never);
  vi.mocked(api.layout2d).mockImplementation(async (m: Molecule) => ({ layout2d: m.atoms.map((a) => [a.x, a.y]) }) as never);
  vi.mocked(api.wedges).mockResolvedValue({ wedges: [] } as never);
  useApp.setState({ toasts: [], sidecar: "ready" });
  useValidation.getState().set({ unpaired: null, livePhysics: false });
  useEditor.getState().load(emptyDoc());
  useQuantum.setState({ catalog: contract.catalog, settings: DEFAULT_SETTINGS, spinOf: null, result: null, resultMolecule: null });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const field = (id: string) => host.querySelector<HTMLInputElement>(`[data-testid="${id}"]`)!;
const shown = () => [field("qc-charge").value, field("qc-multiplicity").value];
const open = (molecule: Molecule, unpaired: number | null) =>
  act(async () => {
    useEditor.getState().load(docOf(molecule));
    useValidation.getState().set({ unpaired });
  });
async function type(id: string, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(id), value);
    field(id).dispatchEvent(new Event("input", { bubbles: true }));
    field(id).dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
}
const click = (id: string) => act(async () => host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click());

describe("the Quantum screen's charge and multiplicity", () => {
  it("are the open structure's own", async () => {
    await open(sulfate, 0);
    await act(async () => root.render(<TooltipProvider><QuantumView /></TooltipProvider>));
    expect(shown()).toEqual(["-2", "1"]);
    await open(oxygen, 2);
    expect(shown()).toEqual(["0", "3"]);
    expect(useQuantum.getState().settings).toMatchObject({ charge: 0, multiplicity: 3 });
    // Until the engine has counted the electrons of a new structure, those of the one before say nothing about it.
    await open(water, null);
    expect(shown()).toEqual(["0", "1"]);
  });

  it("stay as the user sets them for a structure, and no longer", async () => {
    await open(oxygen, 2);
    await act(async () => root.render(<TooltipProvider><QuantumView /></TooltipProvider>));
    await type("qc-multiplicity", "1");
    expect(shown()).toEqual(["0", "1"]);
    // The same molecule with its atoms elsewhere, checked again.
    await open({ ...oxygen, atoms: oxygen.atoms.map((a) => ({ ...a, x: a.x * 1.1 })) }, null);
    await open({ ...oxygen, atoms: oxygen.atoms.map((a) => ({ ...a, x: a.x * 1.1 })) }, 2);
    expect(shown()).toEqual(["0", "1"]);
    await open(sulfate, 0);
    expect(shown()).toEqual(["-2", "1"]);
    await open(oxygen, 2);
    expect(shown()).toEqual(["0", "3"]);
  });
});

describe("the dispersion corrections on offer", () => {
  const menu = () => host.querySelector<HTMLSelectElement>("#qc-disp");
  const pick = (method: string) => act(async () => useQuantum.getState().setSettings({ method }));

  it("are those the method has parameters for", async () => {
    useQuantum.setState({ settings: { ...DEFAULT_SETTINGS, method: "B3LYP", dispersion: "gd3bj" } });
    await open(water, 0);
    await act(async () => root.render(<TooltipProvider><QuantumView /></TooltipProvider>));
    expect([...menu()!.options].map((o) => o.value)).toEqual(["none", "gd3", "gd3bj"]);
    expect(menu()!.value).toBe("gd3bj");
    // M06-2X was fitted with zero damping alone: Becke-Johnson damping would stop the calculation.
    await pick("M062X");
    expect([...menu()!.options].map((o) => o.value)).toEqual(["none", "gd3"]);
    expect(useQuantum.getState().settings.dispersion).toBe("none");
    await act(async () => useQuantum.getState().setSettings({ dispersion: "gd3" }));
    await pick("PBE1PBE");
    expect(useQuantum.getState().settings.dispersion).toBe("gd3");
    // Methods without parameters, and those that bring a correction of their own, have no menu.
    for (const method of ["HF", "wB97XD"]) {
      await act(async () => useQuantum.getState().setSettings({ method: "PBE1PBE", dispersion: "gd3" }));
      await pick(method);
      expect([menu(), useQuantum.getState().settings.dispersion]).toEqual([null, "none"]);
    }
  });
});

describe("the charge and multiplicity of a structure", () => {
  const { follow, adopt, setSettings } = useQuantum.getState();
  const now = () => [useQuantum.getState().settings.charge, useQuantum.getState().settings.multiplicity];

  it("follow a count that comes later, but not over what the user chose", () => {
    follow(oxygen, null);
    setSettings({ method: "HF" });
    follow(oxygen, 2);
    expect(now()).toEqual([0, 3]);
    setSettings({ charge: 1 });
    follow(oxygen, 2);
    expect(now()).toEqual([1, 3]);
    expect(useQuantum.getState().settings.method).toBe("HF");
  });

  it("stay within what a calculation takes, with the right parity", () => {
    follow(oxygen, 14);
    expect(now()).toEqual([0, 11]);
    follow(water, 13);
    expect(now()).toEqual([0, 10]);
    follow({ ...sulfate, atoms: sulfate.atoms.map((a) => ({ ...a, charge: -9 })) }, 0);
    expect(now()).toEqual([-20, 1]);
    adopt(water, -2, 3);
    follow(water, 0);
    expect(now()).toEqual([-2, 3]);
  });

  it("belong to its elements, charges, hydrogens and bonds, not to where its atoms are", () => {
    const key = electronsKey(water);
    expect(electronsKey({ ...water, name: "x", atoms: water.atoms.map((a) => ({ ...a, x: 0 })), bonds: [{ a: 2, b: 0, order: "single", stereo: "none" }, water.bonds[0]!] })).toBe(key);
    const changed = [
      { ...water, atoms: water.atoms.map((a, i) => (i ? a : { ...a, el: "S" })) },
      { ...water, atoms: water.atoms.map((a, i) => (i ? a : { ...a, charge: 1 })) },
      { ...water, atoms: water.atoms.map((a, i) => (i ? a : { ...a, hCount: 1 })) },
      { ...water, bonds: water.bonds.slice(1) },
      { ...water, bonds: water.bonds.map((b, i) => (i ? b : { ...b, order: "double" as const })) },
    ];
    expect(new Set([key, ...changed.map(electronsKey)]).size).toBe(6);
  });
});

describe("the results of a single atom", () => {
  // Audit loop 60: what the engine sends for the frequencies of an oxygen atom.
  const none = { frequencies: [], reducedMasses: [], forceConstants: [], ir: [], displacements: [], lowFrequencies: [0, 0, 0], imaginary: 0 };
  const thermochemistry = {
    temperature: 298.15, pressure: 1, frequencyScale: 1, pointGroup: "Kh", symmetryNumber: 1, rotationalTemperatures: [], linear: false,
    zeroPointCorrection: 0, thermalEnergyCorrection: 0.001416, thermalEnthalpyCorrection: 0.00236, thermalGibbsCorrection: -0.014952,
  };
  async function tabs(vibrations: unknown) {
    const result = QcResultSchema.parse({
      level: "UB3LYP/6-31G(d)", symbols: ["O"], coordinates: [[0, 0, 0]], charge: 0, multiplicity: 3, pointGroup: "Kh",
      energy: { total: -75.060621 }, vibrations, thermochemistry,
    });
    const nothing = () => {};
    await act(async () => root.render(<TooltipProvider><QuantumResults result={result} onSurfaces={nothing} onAnimate={nothing} onGeometry={nothing} /></TooltipProvider>));
    return [...host.querySelectorAll('[role="tab"]')].map((tab) => tab.getAttribute("data-testid"));
  }

  it("have thermochemistry but no empty spectrum: an atom does not vibrate", async () => {
    expect(await tabs(none)).toEqual(["qc-tab-summary", "qc-tab-thermo"]);
    expect(await tabs({ ...none, frequencies: [1713], ir: [70] })).toContain("qc-tab-vibrations");
    expect(host.textContent).toContain("Kh");
  });
});

describe("a structure read from an output file", () => {
  const result = (multiplicity: number) =>
    QcResultSchema.parse({
      level: "HF/STO-3G", symbols: ["C", "O", "O", "H"], charge: -1, multiplicity, imported: true, energy: { total: -185.6 },
      coordinates: formate.atoms.map((a) => [a.x, a.y, a.z]), molecule: { ...formate, name: "" },
    });

  it("has the bonds and charges the engine read off it, and keeps the output's charge and spin state", async () => {
    vi.mocked(openTextFile).mockResolvedValue({ name: "formate.log", text: "…" });
    vi.mocked(qcApi.importOutput).mockResolvedValue(result(3));
    await act(async () => root.render(<TooltipProvider><QuantumView /></TooltipProvider>));
    await click("qc-import");
    await flush();
    const read = useQuantum.getState().resultMolecule!;
    expect([read.name, read.bonds.map((b) => b.order), read.atoms.map((a) => a.charge)]).toEqual(["formate", ["double", "single", "single"], [0, 0, -1, 0]]);
    await click("qc-open-imported");
    await flush();
    await flush();
    expect(useEditor.getState().doc.molecule.bonds.map((b) => b.order)).toEqual(["double", "single", "single"]);
    expect(useValidation.getState().unpaired).toBe(0);
    expect(shown()).toEqual(["-1", "3"]);
  });

  it("falls back on the distances between its atoms", async () => {
    vi.mocked(openTextFile).mockResolvedValue({ name: "odd one.v2.log", text: "…" });
    vi.mocked(qcApi.importOutput).mockResolvedValue({ ...result(1), molecule: undefined });
    await act(async () => root.render(<TooltipProvider><QuantumView /></TooltipProvider>));
    await click("qc-import");
    await flush();
    expect(useQuantum.getState().resultMolecule).toMatchObject({ name: "odd one.v2" });
    expect(useQuantum.getState().resultMolecule!.bonds.every((b) => b.order === "single")).toBe(true);
  });
});
