/**
 * Audit loop 43: a repair is for the structure it was started on. The app's shortcuts still work while its
 * dialog is open (Ctrl+O, the command palette's New and Undo), and a repair that answered after another
 * structure was opened used to put the old molecule, repaired, in place of the one just opened.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/ipc/api", () => ({
  api: { repairGeometry: vi.fn(), validateBonds: vi.fn(), sanitize: vi.fn(), relax: vi.fn() },
}));

import { RepairDialog } from "@/features/canvas/RepairDialog";
import { api } from "@/ipc/api";
import type { Molecule, Progress, RepairReport } from "@/ipc/schema";
import { type Doc, emptyDoc, sameStructure } from "@/lib/molecule";
import { useEditor } from "@/state/editor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mol(elements: string[], bonds: [number, number][], shift = 0): Molecule {
  return {
    id: "user-test",
    name: "",
    formula: "",
    atoms: elements.map((el, i) => ({ i, el, x: i * 1.5 + shift, y: 0, z: 0, charge: 0, isotope: null, hCount: null })),
    bonds: bonds.map(([a, b]) => ({ a, b, order: "single" as const, stereo: "none" as const })),
    props: {},
    meta: { smiles: "", inchi: "", inchikey: "", category: "", source: "user", created: "2026-12-15T00:00:00Z", stereo: "" },
  };
}
const docOf = (molecule: Molecule): Doc => ({ molecule, layout: molecule.atoms.map((a) => [a.x, a.y] as [number, number]) });
const propan1ol = mol(["C", "C", "C", "O"], [[0, 1], [1, 2], [2, 3]]);
const propan2ol = mol(["C", "C", "C", "O"], [[0, 1], [1, 2], [1, 3]]);
const report = (molecule: Molecule): RepairReport =>
  ({ status: "repaired", molecule, issuesFound: [], fixesApplied: [], atomMap: molecule.atoms.map((_a, i) => i) }) as unknown as RepairReport;

let root: Root;
let container: HTMLDivElement;
let answer: (r: RepairReport) => void;
let progress: (p: Progress) => void;
let signal: AbortSignal;

beforeEach(() => {
  useEditor.getState().load(docOf(propan1ol));
  vi.mocked(api.validateBonds).mockImplementation(async (m: Molecule) => ({ status: "valid", molecule: m, issues: [], fixes: [], atomMap: [], message: "" }) as never);
  vi.mocked(api.sanitize).mockResolvedValue({ atoms: [], issues: [] } as never);
  vi.mocked(api.repairGeometry).mockImplementation((_m, options) => {
    progress = options!.onProgress!;
    signal = options!.signal!;
    return new Promise((resolve, reject) => {
      answer = resolve;
      signal.addEventListener("abort", () => reject(Object.assign(new Error("cancelled"), { cancelled: true })));
    });
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
  useEditor.getState().load(emptyDoc());
});

async function openDialog(onOpenChange: (open: boolean) => void) {
  await act(async () => root.render(<RepairDialog open onOpenChange={onOpenChange} />));
}

describe("a repair", () => {
  it("is applied to the structure it repaired", async () => {
    const onOpenChange = vi.fn();
    await openDialog(onOpenChange);
    await act(async () => answer(report(mol(["C", "C", "C", "O"], [[0, 1], [1, 2], [2, 3]], 0.3))));
    expect(useEditor.getState().doc.molecule.atoms[0]!.x).toBeCloseTo(0.3);
    expect(useEditor.getState().past).toHaveLength(1);
  });

  it("that answers after another structure was opened leaves that structure alone and closes", async () => {
    const onOpenChange = vi.fn();
    await openDialog(onOpenChange);
    act(() => useEditor.getState().load(docOf(propan2ol)));
    await act(async () => answer(report(mol(["C", "C", "C", "O"], [[0, 1], [1, 2], [2, 3]], 0.3))));
    expect(sameStructure(useEditor.getState().doc.molecule, propan2ol)).toBe(true);
    expect(useEditor.getState().doc.molecule.atoms[0]!.x).toBe(0);
    expect(useEditor.getState().past).toHaveLength(0);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("stops at its next step once another structure is open, and draws nothing on it", async () => {
    const onOpenChange = vi.fn();
    await openDialog(onOpenChange);
    act(() => useEditor.getState().load(docOf(propan2ol)));
    await act(async () => progress({ jobId: "r", percent: 40, stage: "optimize", message: "", data: { frame: [[9, 9, 9], [9, 9, 9], [9, 9, 9], [9, 9, 9]] } }));
    expect(signal.aborted).toBe(true);
    expect(useEditor.getState().doc.molecule.atoms[0]!.x).toBe(0);
    expect(sameStructure(useEditor.getState().doc.molecule, propan2ol)).toBe(true);
  });
});
