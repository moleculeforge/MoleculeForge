/** Geometry of the six-sided mastery chart, shared by the page and the printed transcript. */
import { type Mastery, masteryShare } from "@shared/mastery.ts";

const round = (v: number) => Math.round(v * 100) / 100;
/** Corner `i` of a regular polygon with the first corner on top. */
export const corner = (i: number, n: number, r: number): readonly [x: number, y: number] => [round(r * Math.sin((2 * Math.PI * i) / n)), round(-r * Math.cos((2 * Math.PI * i) / n))];
export const ring = (n: number, r: number): string => Array.from({ length: n }, (_v, i) => corner(i, n, r).join(",")).join(" ");
/** Where the data sits. An empty axis keeps a small distance from the middle so that its dot can be told apart. */
export const dots = (values: readonly Mastery[], r: number): (readonly [number, number])[] => values.map((m, i) => corner(i, values.length, r * Math.max(0.03, masteryShare(m))));
/** Text alignment for a label outside corner `i`. */
export const anchorOf = (i: number, n: number): "start" | "middle" | "end" => {
  const [x] = corner(i, n, 1);
  return Math.abs(x) < 0.1 ? "middle" : x > 0 ? "start" : "end";
};
export const RINGS = [0.25, 0.5, 0.75, 1] as const;
