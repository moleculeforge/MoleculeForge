/** The five special ribbons: a pleated rosette with the emblem of what was achieved. */
export const RIBBON_IDS = ["calculator", "pioneer", "rookie", "streak", "helper"] as const;
export type RibbonId = (typeof RIBBON_IDS)[number];

const LOOK: Readonly<Record<RibbonId, { outer: string; inner: string; tail: string; glyph: string }>> = {
  // a pair of scales
  calculator: { outer: "#e3a51d", inner: "#fff4d1", tail: "#b67c0c", glyph: '<path d="M50 27v31M39 60h22M30 34h40M30 34l-7 15h14zM70 34l-7 15h14z"/><path d="M23 49a7 5 0 0 0 14 0zM63 49a7 5 0 0 0 14 0z" fill="#7a4b06"/>' },
  // a compass whose needle points off the map
  pioneer: { outer: "#1f9aa8", inner: "#dcf8fa", tail: "#12707b", glyph: '<circle cx="50" cy="44" r="17"/><path d="M58 32l-4.5 15.5L42 56l4.5-15.5z" fill="#0b4a52"/>' },
  // a star on its way up
  rookie: { outer: "#ec7458", inner: "#ffe9e1", tail: "#bb4a33", glyph: '<path d="M50 24l5 10.6 11.6 1.5-8.5 8 2.1 11.5L50 50l-10.2 5.6 2.1-11.5-8.5-8L45 34.6z" fill="#8c2f1d"/><path d="M40 63h20"/>' },
  // a warm mug, day after day
  streak: { outer: "#8465d6", inner: "#eee8ff", tail: "#5f43ab", glyph: '<path d="M36 40h24v11a9 9 0 0 1-9 9h-6a9 9 0 0 1-9-9z" fill="#432b86"/><path d="M60 43h4a5 5 0 0 1 0 10h-4M42 34c-3-3 3-5 0-9M51 34c-3-3 3-5 0-9"/>' },
  // a heart with a helping hand's plus
  helper: { outer: "#3f9f66", inner: "#e2f7e9", tail: "#28744a", glyph: '<path d="M50 61C37 52 31 45 31 37a9 9 0 0 1 19-4 9 9 0 0 1 19 4c0 8-6 15-19 24z" fill="#1c5a37"/><path d="M50 36v13M43.500 42.500h13" stroke="#ffffff"/>' },
};
const INK: Readonly<Record<RibbonId, string>> = { calculator: "#7a4b06", pioneer: "#0b4a52", rookie: "#8c2f1d", streak: "#432b86", helper: "#1c5a37" };

const pleats = (r: number, k: number, n: number): string =>
  Array.from({ length: n * 2 }, (_v, i) => {
    const a = (i * Math.PI) / n;
    const d = i % 2 ? r - k : r;
    return `${(50 + d * Math.cos(a)).toFixed(1)},${(44 + d * Math.sin(a)).toFixed(1)}`;
  }).join(" ");

/** A nested `<svg>`, 100 × 120 units. */
export function ribbonMarkup(id: RibbonId, { x = 0, y = 0, width = 100 }: { x?: number; y?: number; width?: number } = {}): string {
  const { outer, inner, tail, glyph } = LOOK[id];
  return `<svg xmlns="http://www.w3.org/2000/svg" x="${x}" y="${y}" width="${width}" height="${width * 1.2}" viewBox="0 0 100 120"><path d="M34 66l-10 48 13-7 8 11 8-46zM66 66l10 48-13-7-8 11-8-46z" fill="${tail}"/><polygon points="${pleats(42, 4.5, 22)}" fill="${outer}"/><circle cx="50" cy="44" r="31" fill="${tail}" opacity="0.35"/><circle cx="50" cy="44" r="29" fill="${inner}"/><g fill="none" stroke="${INK[id]}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">${glyph}</g></svg>`;
}
