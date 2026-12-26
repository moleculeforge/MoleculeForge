/** T16: all three themes are readable (WCAG AA), measured from themes.css itself. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { GAME_THEMES } from "@shared/api.ts";

const css = readFileSync(resolve(__dirname, "../../ui/src/game/themes/themes.css"), "utf8");
type Rgb = [number, number, number];

/** Every variable a theme ends up with: its own block and the ones it shares. */
function variables(theme: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of css.matchAll(/((?::root\[data-game-theme="[a-z-]+"\][,\s]*)+)\{([^}]*)\}/g)) {
    if (!m[1]!.includes(`"${theme}"`)) continue;
    for (const v of m[2]!.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/--([\w-]+):\s*([^;]+);/g)) out[v[1]!] = v[2]!.trim();
  }
  return out;
}
function rgb(value: string): Rgb {
  if (value.startsWith("#")) return [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16) / 255) as Rgb;
  const [h, s, l] = value.match(/[\d.]+/g)!.map(Number) as Rgb;
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  return [0, 8, 4].map((n) => {
    const k = (n + h / 30) % 12;
    return l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  }) as Rgb;
}
const luminance = (c: Rgb) => c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i]!, 0);
const contrast = (a: Rgb, b: Rgb) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
};

describe.each(GAME_THEMES)("%s", (theme) => {
  const v = variables(theme);
  const ratio = (a: string, b: string) => contrast(rgb(v[a]!), rgb(v[b]!));

  it("has the specification's variables", () => {
    for (const name of ["bg-stage-primary", "bg-stage-radial", "glass-panel-bg", "glass-panel-border", "glass-blur", "text-primary", "text-muted", "accent-primary", "accent-stability-ok", "accent-gentle-warn", "accent-prestige-gold"]) expect(v[name], name).toBeTruthy();
  });
  // Every one on every other, whether or not a screen pairs them today: a tile changes its colour under the pointer, and a row when it is the player's own.
  it.each(["ink", "ink-2", "ink-3", "accent", "success", "warning", "danger", "info", "gold"])("small text in %s can be read on every surface", (ink) => {
    for (const surface of ["bg", "surface-1", "surface-2", "surface-3", "accent-soft", "success-soft", "warning-soft", "danger-soft", "info-soft"]) expect(ratio(ink, surface), `on ${surface}`).toBeGreaterThanOrEqual(4.5);
  });
  it.each([["on-accent", "accent"], ["surface-1", "gold"], ["text-primary", "bg-stage-primary"], ["text-muted", "bg-stage-primary"]])("text %s on %s has a contrast of at least 4.5", (a, b) => expect(ratio(a, b)).toBeGreaterThanOrEqual(4.5));
  it("a dialog darkens the page behind it, and never lightens it", () => {
    // What `scrim` in the Tailwind configuration falls back to when a theme has no colour of its own.
    const [scrim, page] = [rgb(v.scrim ?? v.ink!), rgb(v.bg!)];
    expect(luminance(scrim)).toBeLessThan(luminance(page));
  });
  it("element letters can be read on the drawing board", () => {
    for (const el of ["c", "o", "n", "s", "p", "hal", "br", "i", "metal"]) expect(ratio(`el-${el}`, "viewport-bg"), el).toBeGreaterThanOrEqual(4.5);
  });
  it("has ten different band colours that stand out from a panel", () => {
    const bands = Array.from({ length: 10 }, (_x, i) => `band-${i + 1}`);
    expect(new Set(bands.map((b) => v[b])).size).toBe(10);
    for (const b of bands) expect(ratio(b, "surface-1"), b).toBeGreaterThanOrEqual(3);
  });
});
