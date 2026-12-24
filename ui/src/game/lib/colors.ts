/** The one colour of each element everywhere in the game: the colour it has on the simulator's canvas. */
import { CPK_FALLBACK } from "@/lib/chemistry";
import { useApp } from "@/state/app";
import { elementBySymbol } from "@shared/chemistryConstants.ts";

export function atomColor(symbol: string): string {
  const known = useApp.getState().elements.find((e) => e.symbol === symbol)?.cpkColorHex;
  return known ?? CPK_FALLBACK[symbol] ?? elementBySymbol(symbol)?.color ?? "#a0a0a0";
}

/** Dark or light text for a filled swatch (WCAG relative luminance). */
export function inkOn(hex: string): "#0b1120" | "#ffffff" {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (light + 0.05) > (light + 0.05) / 0.0565 ? "#ffffff" : "#0b1120";
}
