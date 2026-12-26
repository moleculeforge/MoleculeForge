/**
 * Audit loop 57: the 3D view as the user meets it, with a stand-in for the graphics driver. Atoms further than about 1 Å
 * from the centre of the first frame could not be clicked; in a vibration the bonds and the marks stood still; after a
 * change of style the marks kept the old balls' size; the marks round problems pulsed for ever, reduced motion or not;
 * and a graphics driver that restarted left the view blank.
 */
import * as THREE from "three";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Every renderer made, the latest last. Drawing does what Three.js' own does to the meshes: it works out missing bounds. */
const { renderers } = vi.hoisted(() => ({ renderers: [] as { domElement: HTMLCanvasElement; frames: number; scene: unknown }[] }));
vi.mock("three", async (importOriginal) => {
  const three = await importOriginal<typeof import("three")>();
  class WebGLRenderer {
    domElement = document.createElement("canvas");
    frames = 0;
    scene: unknown = null;
    outputColorSpace = "";
    constructor() {
      renderers.push(this);
    }
    setPixelRatio() {}
    setSize() {}
    dispose() {}
    forceContextLoss() {}
    render(scene: THREE.Scene, camera: THREE.Camera) {
      scene.updateMatrixWorld();
      camera.updateMatrixWorld();
      scene.traverse((o) => {
        const mesh = o as THREE.InstancedMesh;
        if (mesh.isInstancedMesh && mesh.boundingSphere === null) mesh.computeBoundingSphere();
      });
      this.scene = scene;
      this.frames++;
    }
  }
  return { ...three, WebGLRenderer };
});

import { FACETS, swingOf } from "@/features/canvas/structureMeshes";
import { Viewer3D, type Viewer3DProps } from "@/features/canvas/Viewer3D";
import type { ElementData, Molecule } from "@/ipc/schema";
import { initI18n } from "@/lib/i18n";
import { emptyMolecule } from "@/lib/molecule";
import { useApp } from "@/state/app";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SIZE = 400;
const COLOURS = { "--viewport-bg": "0 0% 100%", "--danger": "0 100% 50%", "--accent": "240 100% 50%" };

function molecule(atoms: [string, number, number, number][], bonds: [number, number][] = [], id = "m"): Molecule {
  return {
    ...emptyMolecule(id),
    atoms: atoms.map(([el, x, y, z], i) => ({ i, el, x, y, z, charge: 0, isotope: null, hCount: null })),
    bonds: bonds.map(([a, b]) => ({ a, b, order: "single", stereo: "none" })),
  } as Molecule;
}

let root: Root;
let host: HTMLElement;
let restore: (() => void)[] = [];

beforeAll(async () => {
  await initI18n();
});

beforeEach(() => {
  vi.useFakeTimers();
  renderers.length = 0;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  for (const [name, value] of Object.entries(COLOURS)) document.documentElement.style.setProperty(name, value);
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const box = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, SIZE, SIZE));
  const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(SIZE);
  const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(SIZE);
  // jsdom knows no active pointer to capture.
  const capture = vi.spyOn(Element.prototype, "setPointerCapture").mockReturnValue(undefined);
  const release = vi.spyOn(Element.prototype, "releasePointerCapture").mockReturnValue(undefined);
  restore = [getContext, box, width, height, capture, release].map((spy) => () => spy.mockRestore());
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  for (const undo of restore) undo();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  useApp.setState({ elements: [] });
});

/** Draw the view, and let `ms` pass (the view draws on the next frame). */
function show(props: Viewer3DProps, ms = 40) {
  act(() => root.render(<Viewer3D {...props} />));
  pass(ms);
}
const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const latest = () => renderers.at(-1)!;

const hook = () =>
  (window as unknown as { __mfViewers: Record<string, { project: (i: number) => { x: number; y: number }; hit: (x: number, y: number) => { kind: string; index: number } | null }> }).__mfViewers["viewer-3d"]!;

function click(at: { x: number; y: number }) {
  for (const type of ["pointerdown", "pointerup"])
    latest().domElement.dispatchEvent(new MouseEvent(type, { clientX: at.x, clientY: at.y, button: 0, bubbles: true }));
}

/** What is drawn: the balls, the sticks, and the marks round problems and round the selection. */
function drawn() {
  const meshes: THREE.InstancedMesh[] = [];
  (latest().scene as THREE.Scene).traverse((o) => {
    if ((o as THREE.InstancedMesh).isInstancedMesh) meshes.push(o as THREE.InstancedMesh);
  });
  const material = (m: THREE.InstancedMesh) => m.material as THREE.MeshBasicMaterial;
  const lit = (m: THREE.InstancedMesh) => (m.material as THREE.Material).type === "MeshStandardMaterial";
  const one = (what: string, find: (m: THREE.InstancedMesh) => boolean) => {
    const found = meshes.filter(find);
    expect(found, what).toHaveLength(1);
    return found[0]!;
  };
  return {
    atoms: one("balls", (m) => lit(m) && m.geometry.type === "SphereGeometry"),
    bonds: one("sticks", (m) => lit(m) && m.geometry.type === "CylinderGeometry"),
    problems: one("problems", (m) => !lit(m) && material(m).color.r > 0.9),
    selection: one("selection", (m) => !lit(m) && material(m).color.b > 0.9),
  };
}

function instance(mesh: THREE.InstancedMesh, i: number) {
  const matrix = new THREE.Matrix4();
  mesh.getMatrixAt(i, matrix);
  return { x: matrix.elements[12]!, y: matrix.elements[13]!, z: matrix.elements[14]!, radius: Math.hypot(matrix.elements[0]!, matrix.elements[1]!, matrix.elements[2]!) };
}

const chain = molecule(Array.from({ length: 12 }, (_, i) => ["C", i * 1.27, i % 2 ? 0.8 : 0, 0] as [string, number, number, number]), Array.from({ length: 11 }, (_, i) => [i, i + 1] as [number, number]));

describe("clicking", () => {
  it("finds every atom and bond where it is drawn, also in a structure built up from an empty view", () => {
    const atom = vi.fn();
    const bond = vi.fn();
    const empty = vi.fn();
    const props = { onAtomClick: atom, onBondClick: bond, onBackgroundClick: empty };
    show({ molecule: molecule([]), ...props });
    expect(latest().frames).toBeGreaterThan(0);
    show({ molecule: molecule([["C", 0, 0, 0]]), ...props });
    show({ molecule: chain, ...props, fitKey: "all" });
    for (let i = 0; i < chain.atoms.length; i++) click(hook().project(i));
    expect(atom.mock.calls.map(([index]) => index)).toEqual(chain.atoms.map((a) => a.i));
    for (let i = 0; i + 1 < chain.atoms.length; i++) {
      const [a, b] = [hook().project(i), hook().project(i + 1)];
      click({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    }
    expect(bond.mock.calls.map(([index]) => index)).toEqual(chain.bonds.map((_, k) => k));
    expect(empty).not.toHaveBeenCalled();
    click({ x: 3, y: 3 });
    expect(empty).toHaveBeenCalledOnce();
  });

  it("finds an atom where it has moved to, and nothing where it was", () => {
    show({ molecule: chain, fitKey: "all" });
    const before = hook().project(11);
    expect(hook().hit(before.x, before.y)).toEqual({ kind: "atom", index: 11 });
    const moved = { ...chain, atoms: chain.atoms.map((a) => (a.i === 11 ? { ...a, y: a.y + 5 } : a)) };
    show({ molecule: moved, fitKey: "all" });
    expect(hook().hit(before.x, before.y)).toBeNull();
    const now = hook().project(11);
    expect(hook().hit(now.x, now.y)).toEqual({ kind: "atom", index: 11 });
  });
});

describe("a vibration", () => {
  const water = molecule([["O", 0, 0, 0], ["H", 0.76, 0.59, 0], ["H", -0.76, 0.59, 0]], [[0, 1], [0, 2]]);
  const stretch = [[0, -0.07, 0], [0.55, 0.43, 0], [-0.55, 0.43, 0]];

  it("takes the bonds and the marks along with the atoms, and puts everything back", () => {
    show({ molecule: water, selectedAtoms: [1], errorAtoms: new Set([2]) });
    const rest = [0, 1, 2].map((i) => instance(drawn().atoms, i));
    show({ molecule: water, selectedAtoms: [1], errorAtoms: new Set([2]), vibration: stretch });
    let furthest = 0;
    for (let step = 0; step < 60; step++) {
      pass(16);
      const { atoms, bonds, problems, selection } = drawn();
      const [o, h1, h2] = [0, 1, 2].map((i) => instance(atoms, i)) as [ReturnType<typeof instance>, ReturnType<typeof instance>, ReturnType<typeof instance>];
      furthest = Math.max(furthest, Math.hypot(h1.x - rest[1]!.x, h1.y - rest[1]!.y));
      for (const [k, end] of [h1, h2].entries())
        for (const half of [0, 1]) {
          const stick = instance(bonds, k * 2 + half);
          const part = half ? 0.75 : 0.25;
          expect(Math.hypot(stick.x - (o.x + part * (end.x - o.x)), stick.y - (o.y + part * (end.y - o.y)))).toBeLessThan(1e-5);
        }
      expect([instance(selection, 0).x, instance(selection, 0).y]).toEqual([h1.x, h1.y]);
      expect([instance(problems, 0).x, instance(problems, 0).y]).toEqual([h2.x, h2.y]);
    }
    expect(furthest).toBeCloseTo(swingOf(water, stretch) * Math.hypot(0.55, 0.43), 2);
    show({ molecule: water, selectedAtoms: [1], errorAtoms: new Set([2]), vibration: null });
    expect([0, 1, 2].map((i) => instance(drawn().atoms, i))).toEqual(rest);
    expect(instance(drawn().selection, 0).x).toBe(rest[1]!.x);
    expect(instance(drawn().problems, 0).x).toBe(rest[2]!.x);
    expect(instance(drawn().bonds, 0).x).toBeCloseTo(0.19, 6);
  });
});

describe("marks and styles", () => {
  const elements = [["C", 170], ["Se", 190]].map(([symbol, vdw]) => ({ symbol, cpkColorHex: "#888888", radiusVanDerWaals: { value: vdw } })) as unknown as ElementData[];
  const pair = molecule([["C", 0, 0, 0], ["Se", 1.94, 0, 0], ["Og", 0, 4, 0]], [[0, 1]]);

  it("space-filling balls take the element table's radii, and the marks stay outside the balls in every style", () => {
    useApp.setState({ elements });
    for (const style of ["ball-and-stick", "spacefill", "sticks", "ball-and-stick"] as const) {
      show({ molecule: pair, style, selectedAtoms: [0, 1], errorAtoms: new Set([1, 2]) });
      const { atoms, bonds, problems, selection } = drawn();
      const radius = [0, 1, 2].map((i) => instance(atoms, i).radius);
      if (style === "spacefill") expect(radius.map((r) => Number(r.toFixed(5)))).toEqual([1.7, 1.9, 2]);
      expect(bonds.count).toBe(style === "spacefill" ? 0 : 2);
      expect([selection.count, problems.count]).toEqual([2, 2]);
      expect(instance(selection, 0).radius).toBeCloseTo(radius[0]! * 1.45 + 0.12, 5);
      expect(instance(selection, 1).radius).toBeCloseTo(radius[1]! * 1.45 + 0.12, 5);
      expect(instance(problems, 0).radius).toBeCloseTo(radius[1]! * 1.9 + 0.25, 5);
      expect(instance(problems, 1).radius).toBeCloseTo(radius[2]! * 1.9 + 0.25, 5);
    }
  });

  it("a new problem pulses for a few seconds, then the view rests; with reduced motion it never moves", () => {
    const opacity = () => (drawn().problems.material as THREE.MeshBasicMaterial).opacity;
    show({ molecule: pair });
    show({ molecule: pair, errorAtoms: new Set([1]) });
    const seen = new Set<string>();
    for (let i = 0; i < 60; i++) {
      pass(40);
      seen.add(opacity().toFixed(3));
    }
    expect(seen.size).toBeGreaterThan(10);
    pass(5000 - 60 * 40);
    const rested = latest().frames;
    pass(3000);
    expect(latest().frames).toBe(rested);
    expect(opacity()).toBeCloseTo(0.32, 9);
    // The same problem on a structure drawn again is not new.
    show({ molecule: { ...pair }, errorAtoms: new Set([1]) });
    const again = latest().frames;
    pass(500);
    expect(latest().frames).toBe(again);

    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
    show({ molecule: pair, errorAtoms: new Set([0, 1]) });
    const still = latest().frames;
    pass(2000);
    expect(latest().frames).toBe(still);
    expect(opacity()).toBeCloseTo(0.32, 9);
  });
});

describe("the graphics driver", () => {
  const lose = () => latest().domElement.dispatchEvent(new Event("webglcontextlost"));

  it("a context that comes back is drawn again", () => {
    show({ molecule: chain });
    pass(1000);
    const before = latest().frames;
    lose();
    pass(500);
    latest().domElement.dispatchEvent(new Event("webglcontextrestored"));
    pass(5000);
    expect(renderers).toHaveLength(1);
    expect(latest().frames).toBeGreaterThan(before);
  });

  it("one that does not come back is replaced, three times at most", () => {
    show({ molecule: chain, selectedAtoms: [3] });
    for (let n = 1; n <= 5; n++) {
      lose();
      pass(1900);
      expect(renderers).toHaveLength(Math.min(n, 4));
      pass(200);
      expect(renderers).toHaveLength(Math.min(n + 1, 4));
      pass(40);
    }
    expect(host.querySelectorAll("canvas")).toHaveLength(1);
    expect([drawn().atoms.count, drawn().selection.count]).toEqual([12, 1]);
  });

  it("fewer facets where the processor draws", () => {
    const many = molecule(Array.from({ length: 200 }, (_, i) => ["C", (i % 15) * 2, Math.floor(i / 15) * 2, 0] as [string, number, number, number]));
    const round = () => (drawn().atoms.geometry as THREE.SphereGeometry).parameters.widthSegments;
    show({ molecule: many });
    expect(round()).toBe(FACETS[0].ball[0]);
    act(() => root.unmount());
    root = createRoot(host);
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ getExtension: () => null, getParameter: () => "Google SwiftShader", RENDERER: 1 } as never);
    show({ molecule: many });
    expect(round()).toBe(FACETS[1].ball[0]);
  });
});
