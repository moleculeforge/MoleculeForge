/** A picture of a finished molecule to post: 1200 × 630, the size every feed shows whole. */
import { displayFormula } from "@shared/canonical.ts";
import type { Snapshot } from "@shared/graph.ts";
import type { GameTheme } from "@shared/api.ts";
import { bandOf } from "@shared/scoring.ts";
import { escapeXml, fitSize, wrapText } from "../lib/svg";
import { moleculeMarkup } from "../scene/flat";
import { backdrop, PALETTES } from "./palette";

export const CARD_SIZE = [1200, 630] as const;

/** Subscript digits as raised and lowered runs, which every SVG renderer understands. */
export function formulaRuns(formula: string): string {
  return (displayFormula(formula).match(/\d+|[^\d]+/g) ?? []).map((part, i) => (/^\d/.test(part) && i > 0 ? `<tspan dy="0.22em" font-size="0.68em">${part}</tspan><tspan dy="-0.15em" font-size="1em">\u200b</tspan>` : `<tspan>${escapeXml(part)}</tspan>`)).join("");
}

export function shareCardSvg({ snapshot, name, formula, score, base, theme, lang, words }: {
  snapshot: Snapshot; name: string; formula: string; score: number; base: number; theme: GameTheme; lang: string;
  words: { readonly points: string; readonly band: string; readonly line: string };
}): string {
  const p = PALETTES[theme];
  const band = bandOf(base);
  const size = Math.max(40, fitSize(name, 1000, 64));
  const lines = wrapText(name, 500, size, lang).slice(0, 3);
  const top = 232 - (lines.length - 1) * size * 0.55;
  const gauge = p.bands.map((c, i) => `<rect x="${640 + i * 49}" y="420" width="46" height="16" rx="3" fill="${c}" opacity="${i + 1 === band ? 1 : 0.4}"/>`).join("");
  const mark = 640 + Math.max(4, Math.min(484, (base / 1000) * 488));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">${backdrop(p, 1200, 630)}
<circle cx="312" cy="315" r="262" fill="${p.bands[band - 1]}" opacity="0.13"/>${moleculeMarkup(snapshot, { x: 62, y: 65, width: 500, height: 500, prefix: "m" })}
${lines.map((l, i) => `<text x="640" y="${top + i * size * 1.12}" font-size="${size}" font-weight="500" fill="${p.ink}">${escapeXml(l)}</text>`).join("")}
<text x="640" y="${top + (lines.length - 1) * size * 1.12 + 52}" font-size="32" fill="${p.soft}">${formulaRuns(formula)}</text>
${gauge}<rect x="${mark - 2.5}" y="410" width="5" height="36" rx="2.5" fill="${p.ink}"/>
<text x="640" y="486" font-size="24" fill="${p.soft}">${escapeXml(words.band)}</text>
<text x="640" y="566" font-size="60" font-weight="500" fill="${p.gold}">${score}<tspan font-size="26" fill="${p.soft}" dx="12">${escapeXml(words.points)}</tspan></text>
<text x="640" y="96" font-size="26" fill="${p.soft}">${escapeXml(words.line)}</text></svg>`;
}
