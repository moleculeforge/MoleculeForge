/** T14: the eight living effects, drawn on a canvas that only writes down what it is asked to do. V19 measures their cost in a browser. */
import { describe, expect, it } from "vitest";
import { catalog } from "@/game/lib/chem";
import { AROMAS, drawEffect, EFFECTS, envelope, type EffectScene, type ScreenAtom } from "@/game/vfx/effects";
import { LodGovernor } from "@/game/vfx/governor";
import type { LivingEffect } from "@shared/catalog.ts";

const effects = Object.keys(EFFECTS) as LivingEffect[];

function recorder() {
  const calls: Record<string, number> = {};
  const values: Record<string, unknown[]> = {};
  const rectangles: number[][] = [];
  const wrong: string[] = [];
  const g = new Proxy({} as Record<string, unknown>, {
    get: (own, name: string) => name in own ? own[name] : (...args: unknown[]) => {
      calls[name] = (calls[name] ?? 0) + 1;
      if (name === "fillRect") rectangles.push(args as number[]);
      if (args.some((a) => typeof a === "number" && !Number.isFinite(a))) wrong.push(`${name}(${args.join(", ")})`);
      return name.startsWith("create") ? { addColorStop: () => undefined } : undefined;
    },
    set: (own, name: string, value: unknown) => {
      (values[name] ??= []).push(value);
      if (name === "globalAlpha" && !((value as number) >= 0 && (value as number) <= 1)) wrong.push(`globalAlpha = ${String(value)}`);
      own[name] = value;
      return true;
    },
  });
  return { g: g as unknown as CanvasRenderingContext2D, calls, values, rectangles, wrong };
}

const atom = (x: number, y: number, extra: Partial<ScreenAtom> = {}): ScreenAtom => ({ x, y, r: 14, color: "#334155", charge: 0, glows: false, ...extra });
const scene = (extra: Partial<EffectScene> = {}): EffectScene => ({
  width: 900, height: 600, aroma: null, count: (n) => n,
  atoms: [atom(400, 300), atom(450, 280, { glows: true }), atom(500, 300, { glows: true }), atom(550, 280)],
  bonds: [[0, 1], [1, 2], [2, 3]],
  centre: { x: 475, y: 290, r: 95 },
  ...extra,
});
const draw = (effect: LivingEffect, seconds: number, extra: Partial<EffectScene> = {}) => {
  const canvas = recorder();
  drawEffect(canvas.g, effect, scene(extra), seconds);
  return canvas;
};

describe("T14 the eight living effects", () => {
  it("are the eight of the specification, and every molecule of the catalogue has one", () => {
    expect([...effects].sort()).toEqual(["AQUA_RIPPLE", "AROMA_PASTEL_PLUME", "BIOLUMINESCENT_GLOW", "EFFERVESCENT_FIZZ", "ENERGETIC_SPARK", "FROST_BLOOM", "IONIC_CRYSTAL_LATTICE", "MEDICINAL_SHIELD"]);
    expect(new Set(catalog.entries.map((e) => e.effect))).toEqual(new Set(effects));
    const effectOf = (key: string) => catalog.byKey.get(key)?.effect;
    expect({
      water: effectOf("water"), caffeine: effectOf("caffeine"), menthol: effectOf("menthol"), vanillin: effectOf("vanillin"),
      soda: effectOf("carbon-dioxide"), heme: effectOf("heme-b"), aspirin: effectOf("aspirin"), salt: effectOf("sodium-chloride"),
    }).toEqual({
      water: "AQUA_RIPPLE", caffeine: "ENERGETIC_SPARK", menthol: "FROST_BLOOM", vanillin: "AROMA_PASTEL_PLUME",
      soda: "EFFERVESCENT_FIZZ", heme: "BIOLUMINESCENT_GLOW", aspirin: "MEDICINAL_SHIELD", salt: "IONIC_CRYSTAL_LATTICE",
    });
  });

  it("draw what the specification counts", () => {
    const water = draw("AQUA_RIPPLE", 2);
    expect(water.calls.ellipse, "four rings").toBe(4);
    expect(water.calls.arc, "28 bubbles, each a rim and a highlight").toBe(28 * 2);
    expect(draw("ENERGETIC_SPARK", 2).calls.fill, "45 sparks").toBe(45);
    expect(draw("EFFERVESCENT_FIZZ", 2).calls.arc, "60 bubbles").toBe(60 * 2);
    expect(draw("FROST_BLOOM", 2).calls.createRadialGradient, "frost from four corners").toBe(4);
    expect(draw("AROMA_PASTEL_PLUME", 2).calls.stroke, "three ribbons, each soft and bright").toBe(3 * 2);
    expect(draw("MEDICINAL_SHIELD", 2).calls.ellipse, "two halos, each soft and bright").toBe(2 * 2);
    expect(draw("IONIC_CRYSTAL_LATTICE", 2).calls.lineTo, "lattice lines").toBeGreaterThan(50);
  });

  it("dims the stage by 60% for two and a half seconds and lights only the conjugated bonds", () => {
    expect(EFFECTS.BIOLUMINESCENT_GLOW.seconds).toBe(2.5);
    const glow = draw("BIOLUMINESCENT_GLOW", 1.2);
    expect(glow.rectangles).toEqual([[0, 0, 900, 600]]);
    expect(glow.values.globalAlpha![0]).toBeCloseTo(0.6, 6);
    expect(glow.calls.lineTo, "one of the three bonds is conjugated, drawn in three widths").toBe(3);
  });

  it("shows which everyday thing a molecule smells of", () => {
    expect(new Set(Object.values(AROMAS))).toEqual(new Set(["banana", "orange", "apple", "pineapple", "vanilla", "cinnamon"]));
    for (const [key, aroma] of Object.entries(AROMAS)) {
      expect(catalog.byKey.get(key)?.effect, key).toBe("AROMA_PASTEL_PLUME");
      const [plain, badge] = [draw("AROMA_PASTEL_PLUME", 2), draw("AROMA_PASTEL_PLUME", 2, { aroma })];
      expect((badge.calls.fill ?? 0) + (badge.calls.stroke ?? 0) + (badge.calls.fillRect ?? 0), aroma).toBeGreaterThan(plain.calls.stroke! + 2);
      expect(badge.wrong, aroma).toEqual([]);
    }
  });

  it.each(effects)("%s fades in from nothing and out to nothing, and hands the canvas back", (effect) => {
    const { seconds } = EFFECTS[effect];
    expect([envelope(0, seconds), envelope(seconds / 2, seconds), envelope(seconds, seconds)]).toEqual([0, 1, 0]);
    for (const at of [0, seconds]) expect(new Set(draw(effect, at).values.globalAlpha), `${effect} at ${at} s`).toEqual(new Set([0]));
    for (let t = 0; t <= seconds; t += 0.1) {
      const { calls, wrong } = draw(effect, t);
      expect(wrong, `${effect} at ${t.toFixed(1)} s`).toEqual([]);
      expect(calls.save).toBe(calls.restore);
    }
  });

  it.each(effects)("%s copes with a lone atom and with nothing at all", (effect) => {
    for (const atoms of [[], [atom(450, 300)]]) expect(draw(effect, 1, { atoms, bonds: [] }).wrong).toEqual([]);
  });

  it.each(effects)("%s holds still for somebody who asked for less motion, and still fades in and out", (effect) => {
    const { seconds } = EFFECTS[effect];
    const still = (at: number) => {
      const canvas = recorder();
      drawEffect(canvas.g, effect, scene(), at, seconds / 2);
      return canvas;
    };
    for (const at of [0, seconds]) expect(new Set(still(at).values.globalAlpha), `${effect} at ${at} s`).toEqual(new Set([0]));
    const [early, late] = [still(seconds * 0.4), still(seconds * 0.6)];
    expect(late.calls).toEqual(early.calls);
    expect(late.rectangles).toEqual(early.rectangles);
    // A gradient is an object of the canvas; that there is one says enough here.
    const plain = (values: Record<string, unknown[]>) => Object.fromEntries(Object.entries(values).map(([name, list]) => [name, list.map((value) => (typeof value === "object" ? "a gradient" : value))]));
    expect(plain(late.values)).toEqual(plain(early.values));
  });

  it("draws fewer particles when the governor has taken some away", () => {
    const governor = new LodGovernor();
    const sparks = () => draw("ENERGETIC_SPARK", 2, { count: (n) => governor.count(n) }).calls.fill;
    expect(sparks()).toBe(45);
    for (let i = 0; i < 10; i++) governor.report(2.5);
    expect(sparks(), "40% fewer").toBe(27);
  });
});
