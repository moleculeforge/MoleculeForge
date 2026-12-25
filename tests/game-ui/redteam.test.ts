/**
 * Red team, this device's side: V17 (a tab that was asleep), V19 (the frame budget), V23 (one source of
 * chemistry), V26 and V27 (sound), and what V32 asks of the screens. The rest run against the server
 * (tests/redteam/server) or in a real browser (tests/e2e-game).
 */
import { describe, expect, it } from "vitest";
import { buildGraph, LIMITER, notesFor, PentatonicAudioEngine, playNote, VOICES } from "@/game/audio/synth";
import { escapeXml } from "@/game/lib/svg";
import { catalog, structureOf } from "@/game/lib/chem";
import { liveFacts } from "@/game/studio/live";
import { FRAME_BUDGET_MS, LodGovernor, PATIENCE } from "@/game/vfx/governor";
import { analyze } from "@shared/canonical.ts";
import { calcFacts, molarMass } from "@shared/calculations.ts";
import { BOND_ENTHALPIES, ELEMENTS } from "@shared/chemistryConstants.ts";
import { MAX_DT, Relaxer } from "@shared/physics.ts";
import { fakeContext, withAudioContext } from "./fakeAudio";

describe("V17 a tab that was asleep", () => {
  it("steps the relaxer by at most 33 ms, however long the browser was away", () => {
    const analysis = analyze(structureOf("water")!);
    const relaxer = new Relaxer(analysis);
    const slow = relaxer.step(30);
    const normal = new Relaxer(analyze(structureOf("water")!)).step(MAX_DT);
    expect(slow).toBeCloseTo(normal, 10);
    for (const dt of [Number.NaN, Infinity, -5, 0]) expect(Number.isFinite(new Relaxer(analyze(structureOf("water")!)).step(dt))).toBe(true);
  });

  it("holds a molecule together through a long pause instead of throwing it off screen", () => {
    const analysis = analyze(structureOf("caffeine")!);
    const relaxer = new Relaxer(analysis);
    for (let i = 0; i < 40; i++) relaxer.step(30);
    const far = analysis.mol.atoms.map((a) => Math.hypot(...a.pos));
    expect(far.every((d) => Number.isFinite(d) && d < 40)).toBe(true);
  });
});

describe("V19 the frame budget", () => {
  it("sheds particles only after ten frames over two milliseconds, and never below a tenth", () => {
    const governor = new LodGovernor();
    expect(governor.count(1000)).toBe(1000);
    for (let i = 0; i < PATIENCE - 1; i++) governor.report(FRAME_BUDGET_MS + 1);
    expect(governor.quality).toBe(1);
    governor.report(FRAME_BUDGET_MS + 1);
    expect(governor.quality).toBeCloseTo(0.6, 5);
    expect(governor.count(1000)).toBe(600);
    for (let i = 0; i < PATIENCE * 20; i++) governor.report(99);
    expect(governor.quality).toBeGreaterThanOrEqual(0.1);
    expect(governor.stride).toBeLessThanOrEqual(4);
    expect(governor.count(3)).toBeGreaterThanOrEqual(1);
  });

  it("forgets the frames that were over budget as soon as one is inside it", () => {
    const governor = new LodGovernor();
    for (let i = 0; i < PATIENCE - 1; i++) governor.report(FRAME_BUDGET_MS + 1);
    governor.report(0.4);
    for (let i = 0; i < PATIENCE - 1; i++) governor.report(FRAME_BUDGET_MS + 1);
    expect(governor.quality).toBe(1);
  });
});

describe("V23 one source of chemistry", () => {
  it("weighs every catalogue molecule as the catalogue says, which the server scores by", () => {
    for (const entry of catalog.entries) {
      const snapshot = structureOf(entry.key);
      expect(snapshot, entry.key).toBeDefined();
      expect(molarMass(analyze(snapshot!).mol), entry.key).toBeCloseTo(entry.mw, 3);
    }
  });

  it("gives the drawer and the referee the same numbers, to the last digit", () => {
    for (const entry of catalog.entries) {
      const analysis = analyze(structureOf(entry.key)!);
      const live = liveFacts(analysis);
      const facts = calcFacts(analysis, { dipole: entry.dipole, ...(entry.measured === undefined ? {} : { measured: entry.measured }) });
      expect(facts.molarMass, entry.key).toBe(Math.round(live.mass * 1000) / 1000);
      expect(facts.unsaturation, entry.key).toBe(live.unsaturation);
      expect(facts.polar, entry.key).toBe(live.polar);
      expect(facts.ionic, entry.key).toBe(live.ionic);
    }
  });

  it("carries 28 elements and 25 bond enthalpies, each usable from either side", () => {
    expect(ELEMENTS).toHaveLength(28);
    expect(BOND_ENTHALPIES).toHaveLength(25);
    expect(ELEMENTS.every((e) => e.weight > 0 && e.z > 0 && e.symbol.length <= 2)).toBe(true);
    expect(new Set(ELEMENTS.map((e) => e.symbol)).size).toBe(28);
    expect(BOND_ENTHALPIES.every((b) => b.kj > 100 && b.kj < 1100 && b.key.length > 0 && b.label.length > 0)).toBe(true);
    expect(new Set(BOND_ENTHALPIES.map((b) => b.key)).size).toBe(25);
  });
});

describe("V26 many notes at once", () => {
  it("puts a limiter between every voice and the speakers", () => {
    const { context, made, connections } = fakeContext();
    const graph = buildGraph(context);
    expect(made.oscillator).toBe(VOICES);
    expect(connections).toContainEqual(["limiter", "destination"]);
    expect(connections.filter(([, to]) => to === "destination")).toHaveLength(1);
    expect(graph.limiter.threshold.value).toBe(LIMITER.threshold);
    expect(graph.limiter.ratio.value).toBe(LIMITER.ratio);
    expect(LIMITER.threshold).toBeLessThan(0);
    expect(LIMITER.ratio).toBeGreaterThanOrEqual(4);
  });

  it("shares twelve voices among fifteen notes a second instead of piling them up", () => {
    const { context } = fakeContext();
    const graph = buildGraph(context);
    const voices = graph.voices;
    for (let i = 0; i < 15; i++) playNote(context, voices, { degree: i, length: 0.5, level: 0.9 });
    expect(voices).toHaveLength(VOICES);
    // A note that finds every voice busy takes one over; it does not wait and sound late.
    expect(voices.every((v) => v.busyUntil <= 0.5)).toBe(true);
    // Even the loudest flourish, played by every voice at once, stays inside what the limiter can hold.
    const cues = [{ kind: "victory", band: 9 }, { kind: "ceremony" }, { kind: "correct" }, { kind: "atom", z: 1 }] as const;
    const loudest = cues.flatMap((cue) => notesFor(cue)).reduce((most, n) => Math.max(most, n.level ?? 0.2), 0);
    expect(loudest).toBeLessThanOrEqual(0.32);
    expect(loudest * VOICES).toBeLessThanOrEqual(4);
  });
});

describe("V27 a browser that starts silent", () => {
  const listeners = () => {
    const added: string[] = [];
    const removed: string[] = [];
    let fire: (() => void) | null = null;
    const target = {
      addEventListener: (type: string, handler: EventListenerOrEventListenerObject) => {
        added.push(type);
        fire ??= () => (handler as () => void)();
      },
      removeEventListener: (type: string) => void removed.push(type),
    };
    return { target: target as unknown as Window, added, removed, fire: () => fire?.() };
  };

  it("waits for the first tap, then starts the sound and stops waiting", () =>
    withAudioContext(true, async () => {
      const { context, clock } = fakeContext();
      clock.state = "suspended";
      clock.resume.mockImplementation(async () => {
        clock.state = "running";
      });
      const engine = new PentatonicAudioEngine(() => context as unknown as AudioContext);
      const window = listeners();
      engine.armUnlock(window.target);
      expect(window.added).toEqual(["pointerdown", "touchend", "keydown"]);
      expect(engine.state).toBe("none");
      window.fire();
      await new Promise((r) => setTimeout(r, 0));
      expect(engine.state).toBe("running");
      expect(window.removed).toEqual(["pointerdown", "touchend", "keydown"]);
      await engine.close();
    }));

  it("stays quiet, and says so, where there is no sound at all", () =>
    withAudioContext(false, async () => {
      const engine = new PentatonicAudioEngine(() => {
        throw new Error("no audio here");
      });
      await expect(engine.unlock()).resolves.toBe(false);
      expect(engine.state).toBe("none");
      expect(() => engine.play({ kind: "atom", z: 6 })).not.toThrow();
    }));
});

describe("V32 markup that people type", () => {
  it("escapes it everywhere a picture is drawn, and keeps the text readable", () => {
    const attack = '<img src=x onerror=alert(1)>';
    expect(escapeXml(attack)).toBe("&#60;img src&#61;x onerror&#61;alert(1)&#62;".replace(/&#61;/g, "="));
    expect(escapeXml(attack)).not.toContain("<");
    expect(escapeXml("\"'&")).toBe("&#34;&#39;&#38;");
    expect(escapeXml("น้ำฝน")).toBe("น้ำฝน");
  });
});
