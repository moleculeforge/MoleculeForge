import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** WCAG 2.1 contrast of the design tokens, computed from tokens.css itself. */
const css = readFileSync(resolve(__dirname, "../../../ui/src/design-system/tokens.css"), "utf8");

function block(selector: RegExp): Record<string, [number, number, number]> {
  const start = css.search(selector);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  const out: Record<string, [number, number, number]> = {};
  for (const m of body.matchAll(/--([a-z0-9-]+):\s*([\d.]+)\s+([\d.]+)%\s+([\d.]+)%/g)) out[m[1]!] = [Number(m[2]), Number(m[3]), Number(m[4])];
  return out;
}

function luminance([h, s, l]: [number, number, number]): number {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(0) + 0.7152 * f(8) + 0.0722 * f(4);
}

const contrast = (a: [number, number, number], b: [number, number, number]) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
};

describe.each([
  ["light", block(/:root\s*\{/)],
  ["dark", block(/\[data-theme="dark"\]/)],
])("%s theme tokens", (_name, t) => {
  it("defines every core token", () => {
    for (const key of ["bg", "surface-1", "ink", "ink-2", "ink-3", "accent", "success", "warning", "danger", "info"]) expect(t[key]).toBeDefined();
  });

  it("meets WCAG AA for body text and secondary text", () => {
    expect(contrast(t.ink!, t.bg!)).toBeGreaterThanOrEqual(7);
    expect(contrast(t["ink-2"]!, t["surface-1"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t["ink-3"]!, t.bg!)).toBeGreaterThanOrEqual(4.5);
  });

  // Status colours are used as small text (12 px notes, badges, active navigation) on every surface
  // and on their own soft colour (badges, notes), so each pair must meet AA for small text.
  it.each(["accent", "success", "warning", "danger", "info"])("keeps small %s text readable on every surface and on its soft colour", (key) => {
    const below = ["bg", "surface-1", "surface-2", "surface-3", `${key}-soft`]
      .map((back) => [back, contrast(t[key]!, t[back]!)] as const)
      .filter(([, ratio]) => ratio < 4.5)
      .map(([back, ratio]) => `${back} ${ratio.toFixed(2)}:1`);
    expect(below).toEqual([]);
  });
});

describe.each([
  ["light", /:root\s*\{/],
  ["dark", /\[data-theme="dark"\]/],
])("%s theme element-family tiles", (_name, selector) => {
  const start = css.search(selector);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  const root = css.slice(css.indexOf("{", css.search(/:root\s*\{/)) + 1, css.indexOf("}", css.search(/:root\s*\{/)));
  const pct = (name: string) => Number((body.match(new RegExp(`--${name}:\\s*([\\d.]+)%`)) ?? root.match(new RegExp(`--${name}:\\s*([\\d.]+)%`)))![1]);
  const hues = [...root.matchAll(/--fam-([a-z]+):\s*([\d.]+);/g)].map((m) => [m[1]!, Number(m[2])] as const);

  it("covers every family", () => expect(hues.length).toBe(11));

  it.each(hues)("%s ink meets AA as small text on its tile", (_family, hue) => {
    const tile: [number, number, number] = [hue, pct("tile-s"), pct("tile-l")];
    const ink: [number, number, number] = [hue, pct("tile-ink-s"), pct("tile-ink-l")];
    expect(contrast(ink, tile)).toBeGreaterThanOrEqual(4.5);
  });
});
