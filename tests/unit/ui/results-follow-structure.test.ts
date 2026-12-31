/**
 * Audit loop 43: what the engine computes for a structure reaches only that structure. A check, a set of
 * hydrogens, a library save, a calculation's geometry or a simulation's result that answers after the structure
 * changed (an edit, an undo, a new document, another file opened) is dropped or kept apart, and jobs left running
 * while another view is open can still be cancelled.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/ipc/api", () => ({
  api: {
    validateBonds: vi.fn(),
    sanitize: vi.fn(),
    relax: vi.fn(),
    wedges: vi.fn(),
    librarySave: vi.fn(),
    layout2d: vi.fn(),
  },
}));

import { api } from "@/ipc/api";
import { RpcError } from "@/ipc/client";
import type { Molecule, SimulationResult, ValidationResult } from "@/ipc/schema";
import { commit, redoEdit, undoEdit } from "@/features/canvas/actions";
import { addHydrogens, newDocument, saveToLibrary } from "@/features/canvas/io";
import { type Doc, emptyDoc, geometryOffered, sameStructure } from "@/lib/molecule";
import { useEditor } from "@/state/editor";
import { useApp } from "@/state/app";
import { useQuantum } from "@/state/quantum";
import { useSimulation } from "@/state/simulation";
import { useValidation } from "@/state/validation";

type BondSpec = [number, number, "single" | "double" | "triple" | "aromatic"];

function mol(elements: string[], bonds: BondSpec[], { charges = [], coords = [] }: { charges?: number[]; coords?: number[][] } = {}): Molecule {
  return {
    id: "user-test",
    name: "",
    formula: "",
    atoms: elements.map((el, i) => ({ i, el, x: coords[i]?.[0] ?? i * 1.5, y: coords[i]?.[1] ?? 0, z: coords[i]?.[2] ?? 0, charge: charges[i] ?? 0, isotope: null, hCount: null })),
    bonds: bonds.map(([a, b, order]) => ({ a, b, order, stereo: "none" as const })),
    props: {},
    meta: { smiles: "", inchi: "", inchikey: "", category: "", source: "user", created: "2026-12-15T00:00:00Z", stereo: "" },
  };
}

const docOf = (molecule: Molecule): Doc => ({ molecule, layout: molecule.atoms.map((a) => [a.x, a.y] as [number, number]) });

/** A promise settled from outside, as an engine answer that arrives later. */
function later<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

const valid = (molecule: Molecule): ValidationResult => ({ status: "valid", molecule, issues: [], fixes: [], atomMap: molecule.atoms.map((_a, i) => i), message: "" }) as unknown as ValidationResult;
const sanitized = (implicitH: number[]) => ({ atoms: implicitH.map((h, atom) => ({ atom, implicitH: h, hybridization: "SP3" })), issues: [] });

// Ammonia: one nitrogen with three implicit hydrogens; ammonium: the nitrogen charged +1, four.
const ammonia = mol(["N"], []);
const ammonium = mol(["N"], [], { charges: [1] });
// Propan-1-ol and propan-2-ol, heavy atoms in the same order (C C C O): their atoms read the same, their bonds do not.
const propan1ol = mol(["C", "C", "C", "O"], [[0, 1, "single"], [1, 2, "single"], [2, 3, "single"]]);
const propan2ol = mol(["C", "C", "C", "O"], [[0, 1, "single"], [1, 2, "single"], [1, 3, "single"]]);

beforeEach(() => {
  useApp.setState({ toasts: [] });
  useEditor.getState().load(emptyDoc());
  useValidation.getState().set({ status: "idle", issues: [], implicitH: [], hybridization: [], livePhysics: false });
  vi.mocked(api.sanitize).mockImplementation(async (m: Molecule) => sanitized(m.atoms.map((a) => (a.charge === 1 ? 4 : 3))) as never);
});

afterEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.validateBonds).mockReset();
  vi.mocked(api.sanitize).mockReset();
  vi.mocked(api.relax).mockReset();
});

describe("the same structure", () => {
  it("is the same atoms joined by the same bonds, wherever the atoms are", () => {
    const moved = mol(["C", "C", "C", "O"], [[2, 3, "single"], [1, 0, "single"], [2, 1, "single"]], { coords: [[9, 9, 9]] });
    expect(sameStructure(propan1ol, moved)).toBe(true);
    expect(sameStructure(propan1ol, propan2ol)).toBe(false);
    expect(sameStructure(ammonia, ammonium)).toBe(false);
    expect(sameStructure(propan1ol, mol(["C", "C", "C", "N"], [[0, 1, "single"], [1, 2, "single"], [2, 3, "single"]]))).toBe(false);
    expect(sameStructure(propan1ol, mol(["C", "C", "C", "O"], [[0, 1, "single"], [1, 2, "single"], [2, 3, "double"]]))).toBe(false);
    expect(sameStructure(propan1ol, mol(["C", "C", "C", "O"], [[0, 1, "single"], [1, 2, "single"]]))).toBe(false);
    expect(sameStructure(propan1ol, { ...propan1ol, atoms: propan1ol.atoms.map((a, i) => (i === 3 ? { ...a, isotope: 18 } : a)) })).toBe(false);
    expect(sameStructure(propan1ol, { ...propan1ol, bonds: propan1ol.bonds.map((b, k) => (k === 0 ? { ...b, stereo: "wedge" as const } : b)) })).toBe(false);
  });

  it("is what a calculation's geometry is offered to, and only when it moves the atoms", () => {
    const optimised = propan1ol.atoms.map((a) => [a.x + 0.1, a.y, a.z]);
    expect(geometryOffered(propan1ol, optimised, propan1ol)).toBe(optimised);
    // Another molecule whose atoms read the same: before loop 43 the button applied propan-1-ol's geometry to it.
    expect(geometryOffered(propan1ol, optimised, propan2ol)).toBeNull();
    expect(geometryOffered(propan1ol, propan1ol.atoms.map((a) => [a.x, a.y, a.z]), propan1ol)).toBeNull();
    expect(geometryOffered(null, optimised, propan1ol)).toBeNull();
    // A chosen point of a profile is offered even when the result's own geometry is the one the structure has.
    const applied = { ...propan1ol, atoms: propan1ol.atoms.map((a, i) => ({ ...a, x: optimised[i]![0]! })) };
    expect(geometryOffered(propan1ol, optimised, applied)).toBeNull();
    const point = propan1ol.atoms.map((a) => [a.x - 0.2, a.y, a.z]);
    expect(geometryOffered(propan1ol, point, applied)).toBe(point);
  });
});

describe("checks of the structure", () => {
  it("count the unpaired electrons, which are unknown until the check has ended", async () => {
    vi.mocked(api.validateBonds).mockImplementation(async (m: Molecule) => valid(m));
    vi.mocked(api.sanitize).mockImplementation(async (m: Molecule) => ({ ...sanitized(m.atoms.map(() => 0)), unpaired: m.atoms[0]!.charge === 1 ? 2 : 0 }) as never);
    useEditor.getState().load(docOf(ammonia));
    commit("charge", docOf(ammonium), { atoms: [0], bonds: [] });
    expect(useValidation.getState().unpaired).toBeNull();
    await flush();
    expect(useValidation.getState().unpaired).toBe(2);
    vi.mocked(api.validateBonds).mockRejectedValueOnce(new RpcError(-32603, "no engine"));
    commit("charge", docOf(ammonia), { atoms: [0], bonds: [] });
    await flush();
    expect(useValidation.getState()).toMatchObject({ status: "invalid", unpaired: null });
  });

  it("undo and redo show the hydrogens of the structure they bring back, and fix nothing", async () => {
    vi.mocked(api.validateBonds).mockImplementation(async (m: Molecule) => valid(m));
    useEditor.getState().load(docOf(ammonia));
    commit("charge", docOf(ammonium), { atoms: [0], bonds: [] });
    await flush();
    expect(useValidation.getState().implicitH).toEqual([4]);

    undoEdit();
    expect(useEditor.getState().doc.molecule.atoms[0]!.charge).toBe(0);
    await flush();
    // Before loop 43 the sketch drew ammonia's nitrogen with ammonium's hydrogens (or none) until the next edit.
    expect(useValidation.getState().implicitH).toEqual([3]);
    expect(vi.mocked(api.validateBonds).mock.calls.at(-1)?.[3]).toBe(false);

    redoEdit();
    await flush();
    expect(useValidation.getState().implicitH).toEqual([4]);
    expect(vi.mocked(api.validateBonds).mock.calls.at(-1)?.[3]).toBe(false);
  });

  it("a check that answers after an undo is dropped: its fix would bring the undone edit back", async () => {
    const answer = later<ValidationResult>();
    vi.mocked(api.validateBonds).mockReturnValueOnce(answer.promise).mockImplementation(async (m: Molecule) => valid(m));
    useEditor.getState().load(docOf(ammonia));
    commit("charge", docOf(ammonium), { atoms: [0], bonds: [] });
    undoEdit();
    await flush();
    answer.resolve({ ...valid(ammonium), status: "fixed", fixes: [] } as unknown as ValidationResult);
    await flush();
    expect(useEditor.getState().doc.molecule.atoms[0]!.charge).toBe(0);
    expect(useEditor.getState().past).toHaveLength(0);
    expect(useEditor.getState().future).toHaveLength(1);
    expect(useValidation.getState().implicitH).toEqual([3]);
  });

  it("a check that answers after a new document is dropped: the old molecule does not reappear in it", async () => {
    const answer = later<ValidationResult>();
    vi.mocked(api.validateBonds).mockReturnValueOnce(answer.promise);
    commit("draw", docOf(propan1ol), { atoms: [3], bonds: [2] });
    newDocument();
    answer.resolve({ ...valid(propan1ol), status: "fixed", fixes: [] } as unknown as ValidationResult);
    await flush();
    await flush();
    expect(useEditor.getState().doc.molecule.atoms).toHaveLength(0);
    // The drawing, then the new document (undoable since loop 44); no automatic fix after it.
    expect(useEditor.getState().past).toHaveLength(2);
    expect(useEditor.getState().past[1]!.after.molecule.atoms).toHaveLength(0);
    expect(useValidation.getState().status).toBe("idle");
    expect(useValidation.getState().implicitH).toEqual([]);
  });

  it("hydrogens that arrive after a new document are not drawn on it", async () => {
    const hydrogens = later<ReturnType<typeof sanitized>>();
    vi.mocked(api.validateBonds).mockImplementation(async (m: Molecule) => valid(m));
    vi.mocked(api.sanitize).mockReturnValueOnce(hydrogens.promise as never);
    commit("draw", docOf(propan1ol), { atoms: [3], bonds: [2] });
    await flush();
    newDocument();
    hydrogens.resolve(sanitized([3, 2, 2, 1]));
    await flush();
    expect(useValidation.getState()).toMatchObject({ status: "idle", implicitH: [] });
  });

  it("a check that fails after a new document leaves the new document's state alone", async () => {
    let fail!: (err: unknown) => void;
    vi.mocked(api.validateBonds).mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)));
    commit("draw", docOf(propan1ol), { atoms: [3], bonds: [2] });
    newDocument();
    fail(new RpcError(-32603, "engine failed"));
    await flush();
    await flush();
    expect(useValidation.getState().status).toBe("idle");
    // Only the notice of the new document (which offers the molecule back), no error.
    expect(useApp.getState().toasts.map((toast) => toast.tone)).toEqual(["info"]);
  });

  it("undoing an auto-fix keeps the structure the user went back to, and the redo", async () => {
    vi.mocked(api.validateBonds).mockImplementation(async (m: Molecule, _a: number[], _b: number[], autoFix?: boolean) =>
      autoFix === false
        ? ({ ...valid(m), status: "invalid", issues: [{ code: "VALENCE", severity: "error", message: "", params: {}, atoms: [0], bonds: [] }] } as unknown as ValidationResult)
        : ({ ...valid(ammonia), status: "fixed", fixes: [] } as unknown as ValidationResult),
    );
    useEditor.getState().load(docOf(ammonia));
    commit("charge", docOf(ammonium), { atoms: [0], bonds: [] });
    await flush();
    await flush();
    expect(useEditor.getState().past.map((c) => c.label)).toHaveLength(2); // the edit, then its auto-fix
    undoEdit();
    await flush();
    await flush();
    expect(useEditor.getState().doc.molecule.atoms[0]!.charge).toBe(1);
    expect(useEditor.getState().past).toHaveLength(1);
    expect(useEditor.getState().future).toHaveLength(1);
    expect(useValidation.getState().status).toBe("invalid");
    // The structure is the one the user asked for: it is shown as invalid, without an alert.
    expect(useApp.getState().toasts.filter((t) => t.tone === "danger")).toEqual([]);
  });
});

describe("the family of a library entry or file", () => {
  const alcohol: Molecule = { ...propan1ol, meta: { ...propan1ol.meta, category: "alcohol" } };
  const family = () => useEditor.getState().doc.molecule.meta.category;
  const edited = (change: (m: Molecule) => Molecule): Doc => docOf(change(alcohol));

  beforeEach(() => {
    vi.mocked(api.validateBonds).mockImplementation(async (m: Molecule) => valid(m));
    useEditor.getState().load(docOf(alcohol));
  });

  it("goes with an edit that makes another compound, and comes back with its undo", async () => {
    // Loop 57: propan-1-ol from the library, made an amine, was saved under the alcohols again.
    commit("edit", edited((m) => ({ ...m, atoms: m.atoms.map((a, i) => (i === 3 ? { ...a, el: "N" } : a)) })), { atoms: [3], bonds: [] });
    await flush();
    expect(family()).toBe("");
    undoEdit();
    await flush();
    expect(family()).toBe("alcohol");
  });

  it("stays while only the geometry changes, or the hydrogens it had are written out", async () => {
    commit("move", edited((m) => ({ ...m, atoms: m.atoms.map((a) => ({ ...a, x: a.x + 0.2 })) })), { atoms: [], bonds: [] }, false, { relax: false });
    await flush();
    expect(family()).toBe("alcohol");
    const withHydrogen = edited((m) => ({
      ...m,
      atoms: [...m.atoms, { ...m.atoms[3]!, i: 4, el: "H", x: m.atoms[3]!.x + 0.96 }],
      bonds: [...m.bonds, { a: 3, b: 4, order: "single" as const, stereo: "none" as const }],
    }));
    commit("hydrogens", withHydrogen, { atoms: [], bonds: [] }, false, { sameCompound: true });
    await flush();
    expect(family()).toBe("alcohol");
  });

  it("goes with what a check corrects", async () => {
    const fixed: Molecule = { ...alcohol, bonds: alcohol.bonds.map((b, k) => (k === 0 ? { ...b, order: "double" as const } : b)) };
    vi.mocked(api.validateBonds).mockResolvedValueOnce({
      ...valid(fixed), status: "fixed", fixes: [{ fix: { op: "setBondOrder", params: { a: 0, b: 1 }, description: "x" }, reason: "x", reasonParams: {}, before: {}, after: {} }],
    } as unknown as ValidationResult);
    commit("move", edited((m) => m), { atoms: [], bonds: [] });
    await flush();
    expect(useEditor.getState().doc.molecule.bonds[0]!.order).toBe("double");
    expect(family()).toBe("");
  });
});

describe("hydrogens added while the structure is edited", () => {
  it("are computed again for the edited structure, and the edit is kept", async () => {
    const first = later<{ molecule: Molecule }>();
    const withH = mol(["C", "C", "C", "O", "H"], [[0, 1, "single"], [1, 2, "single"], [2, 3, "single"], [3, 4, "single"]]);
    vi.mocked(api.relax).mockReturnValueOnce(first.promise as never).mockResolvedValueOnce({ molecule: withH } as never);
    vi.mocked(api.validateBonds).mockImplementation(async (m: Molecule) => valid(m));
    useEditor.getState().load(docOf(mol(["C", "C", "C"], [[0, 1, "single"], [1, 2, "single"]])));
    const adding = addHydrogens();
    useEditor.getState().execute("add O", docOf(propan1ol));
    first.resolve({ molecule: mol(["C", "C", "C", "H"], [[0, 1, "single"], [1, 2, "single"], [2, 3, "single"]]) });
    await adding;
    expect(api.relax).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.relax).mock.calls[1]![0]).toBe(propan1ol);
    expect(useEditor.getState().doc.molecule.atoms.map((a) => a.el)).toEqual(["C", "C", "C", "O", "H"]);
    expect(useEditor.getState().past.map((c) => c.label)).toEqual(["add O", expect.any(String)]);
  });
});

describe("a library save while the structure is edited", () => {
  it("keeps the edit, unsaved, and takes the library id for the next save", async () => {
    const saved = later<unknown>();
    vi.mocked(api.wedges).mockResolvedValue({ wedges: [] } as never);
    vi.mocked(api.librarySave).mockReturnValueOnce(saved.promise as never);
    useEditor.getState().load(docOf({ ...propan1ol, id: "user-draft" }));
    const saving = saveToLibrary();
    useEditor.getState().execute("add N", docOf({ ...propan2ol, id: "user-draft" }));
    saved.resolve({ saved: true, id: "user-lib-1", category: "alcohols", molecule: { ...propan1ol, id: "user-lib-1" } });
    await saving;
    const { doc, dirty } = useEditor.getState();
    expect(sameStructure(doc.molecule, propan2ol)).toBe(true);
    expect(doc.molecule.id).toBe("user-lib-1");
    expect(dirty).toBe(true);
  });

  it("replaces the open molecule with the saved one when nothing changed meanwhile", async () => {
    vi.mocked(api.wedges).mockResolvedValue({ wedges: [] } as never);
    vi.mocked(api.librarySave).mockResolvedValueOnce({ saved: true, id: "user-lib-2", category: "alcohols", molecule: { ...propan1ol, id: "user-lib-2", formula: "C3H8O" } } as never);
    useEditor.getState().load(docOf({ ...propan1ol, id: "user-draft" }));
    useEditor.getState().execute("rename", docOf({ ...propan1ol, id: "user-draft", name: "propanol" }));
    await saveToLibrary();
    expect(useEditor.getState().doc.molecule).toMatchObject({ id: "user-lib-2", formula: "C3H8O" });
    expect(useEditor.getState().dirty).toBe(false);
  });
});

describe("jobs left running while another view is open", () => {
  it("a quantum calculation can still be cancelled, and its frames are of the structure computed", () => {
    const controller = new AbortController();
    useQuantum.getState().start(propan1ol, controller);
    // The view that started it is gone (another view was opened); the one that comes back cancels it.
    useQuantum.getState().cancel();
    expect(controller.signal.aborted).toBe(true);
    expect(useQuantum.getState().runningMolecule).toBe(propan1ol);
    useQuantum.getState().finish(null, null);
    expect(useQuantum.getState()).toMatchObject({ running: null, controller: null, runningMolecule: null });
  });

  it("a simulation can still be cancelled, streams its own structure and keeps the structure its result is for", () => {
    const controller = new AbortController();
    const store = useSimulation.getState();
    store.start(propan1ol, controller, { job: "md" });
    store.progress({ jobId: "j", percent: 10, stage: "md", message: "", data: { frame: propan1ol.atoms.map((a) => [a.x, a.y + 1, a.z]) } });
    expect(useSimulation.getState().preview?.atoms[0]!.y).toBe(1);
    expect(sameStructure(useSimulation.getState().preview!, propan1ol)).toBe(true);
    store.progress({ jobId: "j", percent: 20, stage: "md", message: "", data: { frame: [[0, 0, 0]] } }); // not this structure's
    expect(useSimulation.getState().preview?.atoms[0]!.y).toBe(1);
    useSimulation.getState().cancel();
    expect(controller.signal.aborted).toBe(true);
    useSimulation.getState().finish({ method: "md" } as unknown as SimulationResult);
    expect(useSimulation.getState()).toMatchObject({ running: null, controller: null, preview: null, resultMolecule: propan1ol, resultJob: { job: "md" } });
  });
});

describe("the source", () => {
  it("undoes and redoes edits only through undoEdit and redoEdit, which check the structure brought back", () => {
    const root = join(__dirname, "../../../ui/src");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|tsx)$/.test(name)) files.push(path);
      }
    };
    walk(root);
    const direct = files.filter((f) => !f.endsWith(join("canvas", "actions.ts")) && /\.(undo|redo)\(\)/.test(readFileSync(f, "utf8")));
    expect(direct.map((f) => f.slice(root.length + 1))).toEqual([]);
  });
});
