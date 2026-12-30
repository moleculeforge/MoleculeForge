/**
 * The flat sketch is drawn again when something in it changes, and only then. It stands beside the 3D view, which reports every
 * atom the pointer crosses to the view around them both, for the preview of the next atom. That view then rendered the sketch as
 * well: with 5,001 atoms most of a second each time, during which nothing moved. A slow CI machine showed it, turning the
 * molecule at 0.9 frames a second (tests/e2e/performance.spec.ts).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { Viewer3DProps } from "@/features/canvas/Viewer3D";

const shown = vi.hoisted(() => ({ viewer: null as Viewer3DProps | null }));
vi.mock("@/features/canvas/Viewer3D", () => ({
  Viewer3D: (props: Viewer3DProps) => {
    shown.viewer = props;
    return null;
  },
}));
vi.mock("@/lib/depict", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/depict")>();
  return { ...real, labelled: vi.fn(real.labelled) }; // asked for every atom that is drawn, here and in the palette
});
vi.mock("@/ipc/api", async (importOriginal) => {
  const pending = () => new Promise<never>(() => undefined);
  return { ...(await importOriginal<typeof import("@/ipc/api")>()), api: { validateBonds: vi.fn(pending), layout2d: vi.fn(pending), descriptors: vi.fn(pending), wedges: vi.fn(pending), relax: vi.fn(pending) } };
});

import { TooltipProvider } from "@/design-system/primitives";
import { CanvasView } from "@/features/canvas/CanvasView";
import { initI18n } from "@/lib/i18n";
import { labelled } from "@/lib/depict";
import { addAtom, addBondedAtom, type Doc, emptyDoc } from "@/lib/molecule";
import { writePreference } from "@/lib/preferences";
import { useEditor } from "@/state/editor";
import { useValidation } from "@/state/validation";

let root: Root | null = null;
let container: HTMLDivElement;
beforeAll(async () => {
  await initI18n();
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
beforeEach(() => {
  writePreference("canvasLayout", "split");
  container = document.createElement("div");
  document.body.append(container);
  act(() => {
    root = createRoot(container);
    root.render(<TooltipProvider><CanvasView /></TooltipProvider>);
  });
});
afterEach(() => {
  act(() => root?.unmount());
  container.remove();
  useEditor.getState().load(emptyDoc());
  useValidation.getState().set({ hideCarbonH: false });
});

/** Ethane, every hydrogen drawn. */
function ethane(): Doc {
  let { doc } = addAtom(emptyDoc(), "C", [0, 0]);
  doc = addBondedAtom(doc, 0, "C", "single", [1.5, 0]).doc;
  for (const [carbon, x] of [[0, -0.5], [1, 2]] as const) for (const y of [-1, 0, 1]) doc = addBondedAtom(doc, carbon, "H", "single", [x, y]).doc;
  return doc;
}
/** How many atoms of the open molecule the sketch has drawn since it was last asked. */
function drawn(): number {
  const { molecule } = useEditor.getState().doc;
  const atoms = vi.mocked(labelled).mock.calls.filter(([of]) => of === molecule).length;
  vi.mocked(labelled).mockClear();
  return atoms;
}
const letters = () => [...container.querySelectorAll('[data-testid="sketch-2d"] text')].map((text) => text.textContent);

it("rests while the pointer crosses the atoms of the 3D view beside it", () => {
  act(() => {
    useEditor.getState().load(ethane());
    useEditor.getState().setElement("C");
  });
  expect(drawn()).toBeGreaterThanOrEqual(8);
  for (const index of [0, 1, 0]) {
    const before = shown.viewer!.ghost;
    act(() => shown.viewer!.onHover!({ kind: "atom", index, pick: { point: [0, 0, 0], normal: [0, 0, 1] } }));
    expect(shown.viewer!.ghost, "the preview follows the pointer").not.toEqual(before);
  }
  expect(drawn(), "nothing in the sketch has changed").toBe(0);
  act(() => useEditor.getState().setSelection({ atoms: [0], bonds: [] }));
  expect(drawn(), "a selection is shown in both").toBe(8);
});

it("counts the bonds it shows at each atom, those to hidden hydrogens left out", () => {
  act(() => useEditor.getState().load(ethane()));
  expect(letters().sort()).toEqual(["H", "H", "H", "H", "H", "H"]); // a carbon with neighbours is a corner of the line
  act(() => useValidation.getState().set({ hideCarbonH: true }));
  expect(letters()).toEqual([]);
  let methane = addAtom(emptyDoc(), "C", [0, 0]).doc;
  for (const y of [-1, 1]) for (const x of [-1, 1]) methane = addBondedAtom(methane, 0, "H", "single", [x, y]).doc;
  act(() => useEditor.getState().load(methane));
  expect(letters(), "alone, it is written out").toEqual(["CH4"]);
});
