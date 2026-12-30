/**
 * Audit loop 60: the 2D sketch of a large molecule. It looked through all bonds for every atom, and drew all atoms and bonds again
 * with every movement of the pointer, turn of the wheel and answer of the engine. After a file of 5,001 atoms had been opened, the
 * whole app stood still for half a second ten times over, on a slow computer for one to three seconds each time.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/chemistry", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/chemistry")>();
  return { ...real, elementInk: vi.fn(real.elementInk) }; // asked once for each symbol that is drawn
});

import { TooltipProvider } from "@/design-system/primitives";
import { Sketch2D } from "@/features/canvas/Sketch2D";
import { MoleculeThumbnail } from "@/features/library/MoleculeThumbnail";
import type { Issue, Molecule } from "@/ipc/schema";
import { elementInk } from "@/lib/chemistry";
import { bondSegments, neighbours } from "@/lib/depict";
import { initI18n } from "@/lib/i18n";
import { emptyDoc, type Vec2 } from "@/lib/molecule";
import { useEditor } from "@/state/editor";
import { useValidation } from "@/state/validation";

const meta = { smiles: "", inchi: "", inchikey: "", category: "", source: "user" as const, created: "", stereo: "" as const };
/** A chain of N–O units in a zigzag, every third bond double. */
const chain = (count: number): Molecule => ({
  id: `chain-${count}`, name: "", formula: "", props: {}, meta,
  atoms: Array.from({ length: count }, (_, i) => ({ i, el: i % 2 ? "O" : "N", x: i, y: i % 2, z: 0, charge: 0, isotope: null, hCount: null })),
  bonds: Array.from({ length: count - 1 }, (_, i) => ({ a: i, b: i + 1, order: i % 3 ? "single" : "double", stereo: "none" })),
});
const flat = (m: Molecule): Vec2[] => m.atoms.map((a) => [a.x, a.y]);

/** The molecule with a list of bonds that counts how often it is gone through. */
function counting(m: Molecule): { molecule: Molecule; times: () => number } {
  let times = 0;
  const bonds = new Proxy(m.bonds, {
    get(list, key) {
      if (key === "0") times += 1;
      return Reflect.get(list, key) as unknown;
    },
  });
  return { molecule: { ...m, bonds }, times: () => times };
}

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
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
  useEditor.getState().load(emptyDoc());
  useValidation.getState().set({ issues: [], implicitH: [], wedges: [] });
});
function render(node: React.ReactNode): void {
  container = document.createElement("div");
  document.body.append(container);
  act(() => {
    root = createRoot(container);
    root.render(<TooltipProvider>{node}</TooltipProvider>);
  });
}

describe("the work a drawing takes", () => {
  it("goes through the bonds as often for a large molecule as for a small one", () => {
    const passes = (size: number) => {
      const { molecule, times } = counting(chain(size));
      bondSegments(molecule, flat(molecule), false);
      const lines = times();
      render(<MoleculeThumbnail molecule={molecule} layout={flat(molecule)} label="" />);
      act(() => root?.unmount());
      const thumbnail = times() - lines;
      useEditor.getState().load({ molecule, layout: flat(molecule) });
      render(<Sketch2D />);
      act(() => root?.unmount());
      return [lines, thumbnail, times() - lines - thumbnail];
    };
    expect(passes(200)).toEqual(passes(10));
  });

  it("knows every atom's neighbours", () => {
    expect(neighbours(chain(4))).toEqual([[1], [0, 2], [1, 3], [2]]);
    expect(neighbours({ ...chain(3), bonds: [] })).toEqual([[], [], []]);
  });
});

describe("the sketch draws again only what changed", () => {
  const drawnBy = (change: () => void) => {
    vi.mocked(elementInk).mockClear();
    act(change);
    return vi.mocked(elementInk).mock.calls.length;
  };
  const open = (size: number) => {
    const molecule = chain(size);
    useEditor.getState().load({ molecule, layout: flat(molecule) });
    render(<Sketch2D />);
    return { molecule, svg: container.querySelector("svg")! };
  };
  const issue = (atom: number): Issue => ({ code: "VALENCE", severity: "error", atoms: [atom], bonds: [], message: "", suggestion: "" }) as unknown as Issue;

  it("nothing for an answer that says the same, and one atom for an issue, a selection and another place", () => {
    const { molecule } = open(40);
    const state = useValidation.getState();
    expect(drawnBy(() => state.set({ issues: [], implicitH: [], wedges: [], status: "valid" }))).toBe(0);
    expect(drawnBy(() => state.set({ issues: [issue(7)] }))).toBe(1);
    expect(container.querySelectorAll('[data-testid="atom-2d-7"] .animate-halo-pulse')).toHaveLength(1);
    expect(drawnBy(() => useEditor.getState().setSelection({ atoms: [3], bonds: [] }))).toBe(1);
    const moved = flat(molecule).map(([x, y], i): Vec2 => (i === 5 ? [x, y + 0.5] : [x, y]));
    expect(drawnBy(() => useEditor.getState().preview({ molecule, layout: moved }))).toBe(1);
  });

  it("nothing for the wheel, and the atom under the pointer", () => {
    const { svg } = open(40);
    const { x, y, scale } = { x: 0, y: 0, scale: 46 }; // where the view starts
    expect(drawnBy(() => svg.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true, cancelable: true })))).toBe(0);
    expect(svg.getAttribute("viewBox")).toBeTruthy();
    const move = (clientX: number, clientY: number) => () => {
      svg.dispatchEvent(new MouseEvent("pointermove", { clientX, clientY, bubbles: true }));
    };
    const counts = [0, 1, 2, 3].map((step) => drawnBy(move(x + step * scale, y)));
    expect(Math.max(...counts)).toBeLessThanOrEqual(2); // the one left and the one reached
  });

  it("lets new atoms grow in, but not the thousands of a large molecule", () => {
    // What framer-motion animates: it writes the opacity on the group.
    const growing = (size: number) => {
      open(size);
      const groups = [...container.querySelectorAll<SVGGElement>('[data-testid^="atom-2d-"]')];
      act(() => root?.unmount());
      container.remove();
      return [groups.length, groups.filter((g) => g.hasAttribute("opacity") || g.hasAttribute("style")).length];
    };
    expect([growing(40), growing(400)]).toEqual([[40, 40], [400, 0]]);
  });
});
