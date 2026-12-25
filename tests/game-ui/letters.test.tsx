/** T16, letters on atoms: nobody has to tell elements apart by colour alone. tests/e2e-game/journey.spec.ts sees them in a browser. */
import { act } from "react";
import { createRoot } from "react-dom/client";
import * as THREE from "three";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ViewerHandle } from "@/features/canvas/Viewer3D";
import { atomColor, contrast, type Ink, inkOn, swatch, VISIONS } from "@/game/lib/colors";
import { ElementLetters } from "@/game/vfx/ElementLetters";
import { type Ball, drawLetters, letterSize, lettered, seenBy, SMALLEST_LETTER } from "@/game/vfx/letters";
import { useApp } from "@/state/app";
import { useEditor } from "@/state/editor";
import { docFromStructure } from "@/game/bridge/snapshot";
import { structures } from "@/game/lib/chem";
import { ELEMENTS } from "@shared/chemistryConstants.ts";

beforeAll(() => {
  // The balls have the colours of the workbench's own table.
  useApp.setState({ elements: (JSON.parse(readFileSync(resolve(__dirname, "../../data/elements.json"), "utf8")) as { elements: ReturnType<typeof useApp.getState>["elements"] }).elements });
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const ball = (symbol: string, x: number, y: number, r: number, scale = 40): Ball => ({ symbol, x, y, r, scale });

describe("letters on atoms", () => {
  it("can be read on every one of the 28 elements, with every cone and without the red or the green ones", () => {
    expect(ELEMENTS).toHaveLength(28);
    const kinds = Object.keys(VISIONS) as (keyof typeof VISIONS)[];
    for (const { symbol } of ELEMENTS) {
      const color = atomColor(symbol);
      const worst = (ink: Ink) => Math.min(...kinds.map((vision) => contrast(ink, color, vision)));
      const ink = inkOn(color);
      // Large bold letters need 3 (WCAG 1.4.3), and these have an edge in the other ink besides.
      expect(worst(ink), `${symbol} on ${color}`).toBeGreaterThanOrEqual(3.6);
      expect(worst(ink), `${symbol} on ${color}: the better of the two inks`).toBeGreaterThanOrEqual(worst(ink === "#ffffff" ? "#000000" : "#ffffff"));
    }
    // Why the three are looked at: by the full-colour figure alone oxygen's letter would be black, which hardly shows without red cones.
    expect(contrast("#000000", atomColor("O"))).toBeGreaterThan(contrast("#ffffff", atomColor("O")));
    expect(contrast("#000000", atomColor("O"), "protan")).toBeLessThan(3);
    expect(inkOn(atomColor("O"))).toBe("#ffffff");
  });

  it("agree with the contrast WCAG defines", () => {
    expect(contrast("#ffffff", "#000000")).toBeCloseTo(21, 9);
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 9);
    expect(contrast("#ffffff", "#767676")).toBeCloseTo(4.54, 2); // the lightest grey that white text may stand on
    // Grey has no colour to lose: it looks the same to all three.
    for (const vision of Object.keys(VISIONS) as (keyof typeof VISIONS)[]) expect(contrast("#ffffff", "#767676", vision), vision).toBeCloseTo(4.54, 2);
  });

  it("small print on an element's colour has WCAG's 4.5, and the colour is the canvas's own but for a shade nobody can see", () => {
    for (const { symbol } of ELEMENTS) {
      const { color, ink } = swatch(symbol);
      expect(contrast(ink, color), symbol).toBeGreaterThanOrEqual(4.5);
      for (const i of [1, 3, 5]) expect(Math.abs(Number.parseInt(color.slice(i, i + 2), 16) - Number.parseInt(atomColor(symbol).slice(i, i + 2), 16)), symbol).toBeLessThanOrEqual(2);
    }
  });

  it("are left out where they would lie on a nearer atom, could not be read, or would be off the canvas", () => {
    const front = ball("O", 100, 100, 20, 50);
    const shown = lettered([
      front,
      ball("C", 112, 100, 18, 40), // right behind the oxygen
      ball("N", 150, 100, 18, 40), // beside it
      ball("H", 200, 100, 5, 40), // too small for a letter
      ball("S", -3, 100, 20, 40), // off the canvas
    ], 400, 300).map((b) => b.symbol);
    expect(shown).toEqual(["O", "N"]);
    expect(letterSize(ball("H", 0, 0, 5))).toBeLessThan(SMALLEST_LETTER);
    // The one in front keeps its letter, whichever comes first in the drawing.
    expect(lettered([ball("C", 112, 100, 18, 40), front], 400, 300).map((b) => b.symbol)).toEqual(["O"]);
  });

  it("are written in the middle of their ball, in the readable ink", () => {
    const written: { text: string; x: number; y: number; ink: string; size: number }[] = [];
    const g = {
      font: "", fillStyle: "", strokeText: vi.fn(),
      fillText(text: string, x: number, y: number) {
        written.push({ text, x, y, ink: this.fillStyle, size: Number.parseFloat(this.font.split(" ")[1]!) });
      },
    };
    drawLetters(g as unknown as CanvasRenderingContext2D, [ball("Cl", 60, 80, 20), ball("H", 10, 20, 10)], "sans-serif");
    expect(written.map((w) => [w.text, w.x, w.ink])).toEqual([["Cl", 60, inkOn(atomColor("Cl"))], ["H", 10, inkOn(atomColor("H"))]]);
    for (const [k, y] of [80, 20].entries()) expect(Math.abs(written[k]!.y - written[k]!.size * 0.36 - y)).toBeLessThan(1e-9);
  });

  it("see a point where the simulator's canvas shows it", () => {
    const camera = new THREE.PerspectiveCamera(40, 2, 0.1, 100);
    camera.position.set(0, 0, 10);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    expect(seenBy(camera, new THREE.Vector3(0, 0, 0), 800, 400)).toMatchObject({ x: 400, y: 200 });
    const [near, far] = [seenBy(camera, new THREE.Vector3(1, 0, 2), 800, 400)!, seenBy(camera, new THREE.Vector3(1, 0, -2), 800, 400)!];
    expect(near.scale).toBeGreaterThan(far.scale);
    expect(near.x - 400).toBeCloseTo(near.scale, 6);
    expect(seenBy(camera, new THREE.Vector3(0, 0, 20), 800, 400), "behind the camera").toBeNull();
  });

  it("follow every frame of the canvas, and leave it as they found it", async () => {
    const texts: string[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({ setTransform: vi.fn(), clearRect: vi.fn(() => texts.splice(0)), strokeText: vi.fn(), fillText: (text: string) => texts.push(text) })) as never);
    useEditor.getState().load(docFromStructure(structures.water!));
    const scene = new THREE.Scene();
    const before = vi.fn();
    scene.onAfterRender = before;
    const viewer = { scene, requestRender: vi.fn(), project: ([x, y]: readonly number[]) => ({ x: 200 + x! * 60, y: 150 + y! * 60, scale: 60 }) } as unknown as ViewerHandle;
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    await act(async () => root.render(<ElementLetters box={{ width: 400, height: 300, pixelRatio: 2 }} viewer={viewer} />));
    expect(viewer.requestRender).toHaveBeenCalled();
    const frame = () => (scene.onAfterRender as unknown as (...args: unknown[]) => void)({}, scene, {});
    frame();
    expect([...texts].sort()).toEqual(["H", "H", "O"]);
    expect(before, "whatever else listened still hears of the frame").toHaveBeenCalledTimes(1);
    useEditor.getState().load(docFromStructure(structures.methane!));
    frame();
    expect([...texts].sort()).toEqual(["C", "H", "H", "H", "H"]);
    await act(async () => root.unmount());
    expect(scene.onAfterRender).toBe(before);
  });
});
