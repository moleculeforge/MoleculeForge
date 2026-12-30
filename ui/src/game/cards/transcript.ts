/** The mastery transcript: one A4 page with the six-sided chart, its figures and the groups met so far. */
import { FUNCTIONAL_GROUPS, type FunctionalGroup } from "@shared/functionalGroups.ts";
import type { Mastery } from "@shared/mastery.ts";
import { escapeXml, fitSize, wrapText } from "../lib/svg";
import { anchorOf, corner, dots, RINGS, ring } from "./radar";
import { spectrumMarkup } from "./spectrum";

export const TRANSCRIPT_SIZE = [595, 842] as const;
const [INK, SOFT, LINE, BLUE] = ["#14264a", "#52617a", "#cbd5e1", "#0b6aa2"];

export function transcriptSvg({ handle, school, scores, values, groups, stats, words, lang }: {
  handle: string; school: string | null; scores: readonly number[]; values: readonly Mastery[]; groups: ReadonlySet<string>;
  stats: readonly (readonly [label: string, value: string])[];
  words: { readonly title: string; readonly note: string; readonly groups: string; readonly issued: string; readonly axis: (m: Mastery) => string; readonly value: (m: Mastery) => string; readonly group: (g: FunctionalGroup) => string };
  lang: string;
}): string {
  const n = values.length;
  const chart = `<g transform="translate(297.5 372)">${RINGS.map((k) => `<polygon points="${ring(n, 112 * k)}" fill="none" stroke="${LINE}"/>`).join("")}${values.map((_m, i) => {
    const [x, y] = corner(i, n, 112);
    return `<line x2="${x}" y2="${y}" stroke="${LINE}"/>`;
  }).join("")}<polygon points="${dots(values, 112).map((p) => p.join(",")).join(" ")}" fill="${BLUE}" fill-opacity="0.1" stroke="${BLUE}" stroke-width="2" stroke-linejoin="round"/>${dots(values, 112).map(([x, y]) => `<circle cx="${x}" cy="${y}" r="5" fill="${BLUE}" stroke="#ffffff" stroke-width="2"/>`).join("")}${values.map((m, i) => {
    const [x, y] = corner(i, n, 126);
    const lift = Math.abs(x) < 1 ? (y < 0 ? -10 : 14) : 0;
    return `<text x="${x}" y="${y + lift}" text-anchor="${anchorOf(i, n)}" font-size="${Math.min(12, fitSize(words.axis(m), 150, 12.9))}" font-weight="500" fill="${INK}">${escapeXml(words.axis(m))}</text><text x="${x}" y="${y + lift + 15}" text-anchor="${anchorOf(i, n)}" font-size="11" fill="${SOFT}">${escapeXml(words.value(m))}</text>`;
  }).join("")}</g>`;
  const list = FUNCTIONAL_GROUPS.map((g, i) => {
    const [x, y] = [48 + (i % 4) * 126, 612 + Math.floor(i / 4) * 26];
    const met = groups.has(g);
    return `<circle cx="${x + 5}" cy="${y - 4}" r="5" fill="${met ? BLUE : "#ffffff"}" stroke="${met ? BLUE : LINE}" stroke-width="1.4"/>${met ? `<path d="M${x + 2.4} ${y - 4}l1.900 2 3.400-4" fill="none" stroke="#ffffff" stroke-width="1.4"/>` : ""}<text x="${x + 16}" y="${y}" font-size="${Math.min(11, fitSize(words.group(g), 104, 11.9))}" fill="${met ? INK : SOFT}">${escapeXml(words.group(g))}</text>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="595" height="842" viewBox="0 0 595 842"><rect width="595" height="842" fill="#ffffff"/>
<text x="48" y="58" font-size="13" font-weight="500" fill="${INK}">MoleculeForge</text>
<text x="48" y="100" font-size="${fitSize(words.title, 499, 28)}" font-weight="500" fill="${INK}">${escapeXml(words.title)}</text>
<text x="48" y="134" font-size="${fitSize(handle, 499, 19)}" font-weight="500" fill="#8a5a00" data-field="handle">${escapeXml(handle)}</text>
${school ? `<text x="48" y="153" font-size="${Math.min(12, fitSize(school, 499, 12.9))}" fill="${SOFT}">${escapeXml(school)}</text>` : ""}
${stats.slice(0, 4).map(([label, value], i) => `<text x="${48 + i * 126}" y="192" font-size="${fitSize(value, 118, 22)}" font-weight="500" fill="${INK}">${escapeXml(value)}</text><text x="${48 + i * 126}" y="208" font-size="${Math.min(10, fitSize(label, 118, 10.9))}" fill="${SOFT}">${escapeXml(label)}</text>`).join("")}
${chart}
<text x="48" y="584" font-size="13" font-weight="500" fill="${INK}">${escapeXml(words.groups)}</text>${list}
${spectrumMarkup(scores, { x: 48, y: 724, width: 499, height: 34 })}
${wrapText(words.note, 499, 9.5, lang).slice(0, 2).map((l, i) => `<text x="48" y="${778 + i * 13}" font-size="9.5" fill="${SOFT}">${escapeXml(l)}</text>`).join("")}
<text x="48" y="814" font-size="9.5" fill="${SOFT}">${escapeXml(words.issued)}</text></svg>`;
}
