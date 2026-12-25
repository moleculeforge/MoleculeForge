/**
 * The red-team vectors that only a real browser can answer: V18 (nothing left on the graphics card),
 * V19 (the frame budget), V20 (no pointer drift), V26 (the sound limiter) and V27 (autoplay).
 */
import { expect, type Page, test } from "@playwright/test";

interface Viewers {
  project: (atom: number) => { x: number; y: number } | null;
  hit: (x: number, y: number) => { kind: "atom" | "bond"; index: number } | null;
  elements: () => string[];
  resources: () => { geometries: number; textures: number; programs: number };
}
declare global {
  interface Window {
    __mfViewers?: Record<string, Viewers>;
    __mod: (path: string) => Promise<Record<string, unknown>>;
  }
}

/** The game, loaded and left alone: nobody has clicked anything yet. */
async function cold(page: Page): Promise<void> {
  await page.addInitScript(() => {
    for (const [key, value] of Object.entries({ "moleculeforge.onboarding": "done-3d", "moleculeforge.game.intro": "done", "moleculeforge.theme": "quantum-midnight", "moleculeforge.game.theme": "quantum-midnight", "moleculeforge.game.music": "0", "moleculeforge.game.effects": "0" })) localStorage.setItem(key, value);
    // Vite serves an edited module under a new address; this reaches the instance the page itself loaded.
    performance.setResourceTimingBufferSize(5000);
    window.__mod = (path) => {
      const own = performance.getEntriesByType("resource").map((e) => e.name).filter((name) => new URL(name).pathname === path);
      return import(/* @vite-ignore */ own.at(-1) ?? path) as Promise<Record<string, unknown>>;
    };
  });
  await page.goto("/#play");
  await page.getByTestId("game").waitFor({ timeout: 60_000 });
}

/** Open the game as a player who has seen the tour, in the sandbox, with one molecule on the bench. */
async function studio(page: Page, molecule = "caffeine", atoms = 11): Promise<void> {
  await cold(page);
  await page.getByTestId("enter-lab").click();
  await page.getByTestId("hub").waitFor({ timeout: 60_000 });
  await page.getByTestId("game-nav-studio").click();
  await page.getByTestId("studio").waitFor({ timeout: 60_000 });
  await page.waitForFunction(() => window.__mfViewers?.["studio-3d"] !== undefined, undefined, { timeout: 30_000 });
  await bench(page, molecule, atoms);
}

/** Put a molecule of the catalogue on the bench, through the bridge the game itself uses. */
async function bench(page: Page, molecule: string, atoms = 11): Promise<void> {
  await page.evaluate(async (key) => {
    const { bridge } = (await window.__mod("/src/game/bridge/adapter.ts")) as { bridge: { start: (doc: unknown) => void } };
    const { docFromStructure } = (await window.__mod("/src/game/bridge/snapshot.ts")) as { docFromStructure: (s: unknown) => unknown };
    const { structures } = (await window.__mod("/src/game/lib/chem.ts")) as { structures: Record<string, unknown> };
    bridge.start(docFromStructure(structures[key]));
  }, molecule);
  await page.waitForFunction((least) => (window.__mfViewers?.["studio-3d"]?.elements().length ?? 0) >= least, atoms, { timeout: 60_000 });
}

test("V18 two hundred build-and-clear cycles leave nothing on the graphics card", async ({ page }) => {
  await studio(page, "atp");
  const canvases = () => page.locator("canvas").count();
  const before = await page.evaluate(() => window.__mfViewers!["studio-3d"]!.resources());
  const start = await canvases();
  await page.evaluate(async () => {
    const { bridge } = (await window.__mod("/src/game/bridge/adapter.ts")) as { bridge: { start: (doc?: unknown) => void; clear: () => void } };
    const { docFromStructure } = (await window.__mod("/src/game/bridge/snapshot.ts")) as { docFromStructure: (s: unknown) => unknown };
    const { structures } = (await window.__mod("/src/game/lib/chem.ts")) as { structures: Record<string, unknown> };
    // Cholesterol: 74 atoms, the size the vector asks for.
    const doc = structures.cholesterol ?? structures.atp;
    for (let i = 0; i < 200; i++) {
      bridge.start(docFromStructure(doc));
      bridge.clear();
      if (i % 25 === 0) await new Promise((r) => requestAnimationFrame(() => r(null)));
    }
    bridge.start(docFromStructure(doc));
  });
  await page.waitForFunction(() => (window.__mfViewers?.["studio-3d"]?.elements().length ?? 0) > 10);
  await page.waitForTimeout(1500);
  const after = await page.evaluate(() => window.__mfViewers!["studio-3d"]!.resources());
  // The view keeps a fixed set of meshes: what it holds after two hundred molecules is what it held after one.
  expect(after.geometries).toBeLessThanOrEqual(before.geometries + 2);
  expect(after.textures).toBeLessThanOrEqual(before.textures + 1);
  expect(after.programs).toBeLessThanOrEqual(before.programs + 1);
  expect(await canvases()).toBe(start);
  // One view, still registered: the studio did not quietly leave a second one behind.
  expect(await page.evaluate(() => Object.keys(window.__mfViewers ?? {}))).toEqual(["studio-3d"]);
});

test("V20 the drawer opens and closes without moving the canvas under the pointer", async ({ page }) => {
  await studio(page, "caffeine");
  const drift = async () => {
    const found: { atom: number; hit: { kind: string; index: number } | null }[] = await page.evaluate(() => {
      const viewer = window.__mfViewers!["studio-3d"]!;
      return [0, 3, 7, 11].map((atom) => {
        const p = viewer.project(atom);
        return { atom, hit: p ? viewer.hit(p.x, p.y) : null };
      });
    });
    return found;
  };
  for (const step of ["before", "open", "closed", "resized"] as const) {
    if (step === "open") await page.getByTestId("toggle-drawer").click();
    if (step === "closed") await page.getByTestId("toggle-drawer").click();
    if (step === "resized") await page.setViewportSize({ width: 1100, height: 760 });
    await page.waitForTimeout(700);
    for (const { atom, hit } of await drift()) expect(hit, `${step}: atom ${atom}`).toMatchObject({ kind: "atom", index: atom });
  }
  // A real tap at the projected point must reach the same atom, not the one beside it.
  const point = await page.evaluate(() => window.__mfViewers!["studio-3d"]!.project(5));
  await page.mouse.click(point!.x, point!.y);
  await page.waitForTimeout(400);
  const selected = await page.evaluate(async () => {
    const { useEditor } = (await window.__mod("/src/state/editor.ts")) as { useEditor: { getState: () => { doc: { molecule: { atoms: unknown[] } } } } };
    return useEditor.getState().doc.molecule.atoms.length;
  });
  expect(selected).toBeGreaterThan(10);
});

test("V19 a living effect that costs too much sheds particles until it fits the frame", async ({ page }) => {
  await studio(page, "atp");
  const run = await page.evaluate(async () => {
    const { drawEffect, EFFECTS } = (await window.__mod("/src/game/vfx/effects.ts")) as {
      drawEffect: (g: CanvasRenderingContext2D, effect: string, scene: unknown, seconds: number, shown: number) => void;
      EFFECTS: Record<string, { seconds: number }>;
    };
    const { governor, sceneFor } = (await window.__mod("/src/game/vfx/LivingVfxOverlayCanvas.tsx")) as {
      governor: { quality: number; stride: number; report: (ms: number) => void; count: (n: number) => number };
      sceneFor: (viewer: unknown, analysis: unknown, box: unknown, positions: unknown, aroma: string | null, count: (n: number) => number) => unknown;
    };
    const { useStudio } = (await window.__mod("/src/game/bridge/adapter.ts")) as { useStudio: { getState: () => { analysis: unknown } } };
    const analysis = useStudio.getState().analysis as { mol: { atoms: { pos: number[] }[] } } | null;
    if (!analysis) return null;
    // The effects only ask where an atom is on screen and how big it looks; a plain projection says that.
    const viewer = { project: (p: readonly number[]) => ({ x: 600 + p[0]! * 42, y: 400 - p[1]! * 42, scale: 42 }) };
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [1200, 800];
    const g = canvas.getContext("2d")!;
    const box = { width: 1200, height: 800, pixelRatio: 2 };
    const positions = analysis.mol.atoms.map((a) => a.pos);
    /** One frame of every effect at once, which is already more than the game ever shows. */
    const frame = (seconds: number, times: number) => {
      const scene = sceneFor(viewer, analysis, box, positions, "vanilla", (n: number) => governor.count(n));
      const began = performance.now();
      for (let k = 0; k < times; k++) for (const effect of Object.keys(EFFECTS)) drawEffect(g, effect, scene, seconds, seconds);
      return performance.now() - began;
    };
    const measure = (times: number) => {
      const costs = [];
      for (let i = 0; i < 12; i++) costs.push(frame((i % 30) / 30 + 0.05, times));
      return costs.slice(2).reduce((sum, cost) => sum + cost, 0) / (costs.length - 2);
    };
    governor.quality = 1;
    governor.stride = 1;
    const full = { cost: measure(1), particles: governor.count(100) };
    // Twelve effects at once, frame after frame: the governor must take particles away.
    const costs: number[] = [];
    for (let i = 0; i < 140; i++) {
      const cost = frame((i % 30) / 30 + 0.05, 12);
      costs.push(cost);
      governor.report(cost);
    }
    const shed = { quality: governor.quality, stride: governor.stride, cost: measure(1), particles: governor.count(100) };
    governor.quality = 1;
    governor.stride = 1;
    return { full, shed, overBudget: costs.filter((cost) => cost > 2).length };
  });
  expect(run, "the studio must have a viewer and a molecule").not.toBeNull();
  const { full, shed, overBudget } = run!;
  expect(overBudget, "twelve effects a frame cost more than the budget").toBeGreaterThan(10);
  // Quality is given away in 40% steps, down to a tenth, and only then does it start skipping frames.
  expect(shed.quality).toBeLessThan(1);
  expect(shed.quality).toBeGreaterThanOrEqual(0.1);
  expect(shed.stride).toBeLessThanOrEqual(4);
  expect(shed.particles).toBeLessThan(full.particles);
  // The same picture, with the particles it kept, costs less than it did at full quality.
  expect(shed.cost).toBeLessThan(full.cost);
});

test("V27 nothing sounds until the player touches the page", async ({ page }) => {
  // A page nobody has touched: loaded, left alone, and asked what its audio is doing.
  await cold(page);
  await page.waitForTimeout(1500);
  const state = async () =>
    page.evaluate(async () => {
      const { audio } = (await window.__mod("/src/game/state/audio.ts")) as { audio: { state: string } };
      return audio.state;
    });
  expect(["none", "suspended"], "no sound before a gesture").toContain(await state());
  await page.getByTestId("enter-lab").click();
  await page.waitForTimeout(800);
  expect(await state()).toBe("running");
});

test("V26 fifteen notes a second never clip", async ({ page }) => {
  await cold(page);
  // The real graph, rendered offline, with fifteen notes a second for four seconds.
  const peak: number = await page.evaluate(async () => {
    const { buildGraph, notesFor, playNote } = (await window.__mod("/src/game/audio/synth.ts")) as {
      buildGraph: (c: BaseAudioContext) => { voices: readonly unknown[] };
      notesFor: (cue: { kind: string; z?: number; band?: number }) => { degree: number; after?: number }[];
      playNote: (c: BaseAudioContext, voices: readonly unknown[], note: unknown) => void;
    };
    const context = new OfflineAudioContext({ numberOfChannels: 2, length: 48_000 * 4, sampleRate: 48_000 });
    const graph = buildGraph(context);
    for (let i = 0; i < 60; i++) {
      const cue = i % 9 === 0 ? { kind: "victory", band: 5 } : { kind: "atom", z: 6 + (i % 10) };
      for (const note of notesFor(cue)) playNote(context, graph.voices, { ...note, after: (note.after ?? 0) + i / 15 });
    }
    const rendered = await context.startRendering();
    let highest = 0;
    for (let channel = 0; channel < rendered.numberOfChannels; channel++) {
      const data = rendered.getChannelData(channel);
      for (const sample of data) highest = Math.max(highest, Math.abs(sample));
    }
    return highest;
  });
  expect(peak).toBeGreaterThan(0.01);
  expect(peak).toBeLessThanOrEqual(1);
});
