/** The one colour of each element everywhere in the game: the colour it has on the simulator's canvas. */
import { CPK_FALLBACK } from "@/lib/chemistry";
import { useApp } from "@/state/app";
import { elementBySymbol } from "@shared/chemistryConstants.ts";

export function atomColor(symbol: string): string {
  const known = useApp.getState().elements.find((e) => e.symbol === symbol)?.cpkColorHex;
  return known ?? CPK_FALLBACK[symbol] ?? elementBySymbol(symbol)?.color ?? "#a0a0a0";
}

export type Ink = "#000000" | "#ffffff";

type Rgb = readonly [number, number, number];
const channels = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const linear = (hex: string) => channels(hex).map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4)) as unknown as Rgb;

/** Linear red, green and blue as they look with every cone, without the red ones and without the green ones (Viénot, Brettel and Mollon, 1999). */
export const VISIONS: Readonly<Record<"full" | "protan" | "deutan", (c: Rgb) => Rgb>> = {
  full: (c) => c,
  protan: ([r, g, b]) => [0.11238 * r + 0.88762 * g, 0.11238 * r + 0.88762 * g, 0.00401 * r - 0.00401 * g + b],
  deutan: ([r, g, b]) => [0.29275 * r + 0.70725 * g, 0.29275 * r + 0.70725 * g, -0.02234 * r + 0.02234 * g + b],
};
/** WCAG's contrast of an ink on a colour, for one kind of vision. */
export function contrast(ink: Ink, hex: string, vision: keyof typeof VISIONS = "full"): number {
  const [r, g, b] = VISIONS[vision](linear(hex));
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
  return ink === "#ffffff" ? 1.05 / light : light / 0.05;
}

/** Black or white for a letter on a colour: the one that everybody can read. Red is nearly black to eyes without red cones, so black on it would vanish. */
export function inkOn(hex: string): Ink {
  const worst = (ink: Ink) => Math.min(contrast(ink, hex), contrast(ink, hex, "protan"), contrast(ink, hex, "deutan"));
  return worst("#ffffff") >= worst("#000000") ? "#ffffff" : "#000000";
}

/** An element's colour as the ground for small print. Where the ink falls just short of WCAG's 4.5, the colour gives way by a step or two of 255. */
export function swatch(symbol: string): { readonly color: string; readonly ink: Ink } {
  let color = atomColor(symbol);
  const ink = inkOn(color);
  const step = ink === "#ffffff" ? -1 : 1;
  while (contrast(ink, color) < 4.5) color = `#${channels(color).map((c) => Math.max(0, Math.min(255, c + step)).toString(16).padStart(2, "0")).join("")}`;
  return { color, ink };
}
