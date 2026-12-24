/** The Chemist ID Card: 1200 × 630, with the owner's own emission spectrum along its edge. */
import type { GameTheme } from "@shared/api.ts";
import type { Snapshot } from "@shared/graph.ts";
import type { AvatarFrame, MedalCode } from "@shared/rewards.ts";
import { escapeXml, fitSize, textWidth } from "../lib/svg";
import { medalMarkup } from "../medals/medalSvg";
import { moleculeMarkup } from "../scene/flat";
import { backdrop, PALETTES } from "./palette";
import { spectrumMarkup } from "./spectrum";

export interface IdCardFacts {
  readonly handle: string;
  readonly school: string | null;
  readonly frame: AvatarFrame;
  readonly theme: GameTheme;
  /** Best score of every discovered molecule. */
  readonly scores: readonly number[];
  readonly showpiece: { readonly snapshot: Snapshot; readonly name: string } | null;
  readonly medals: readonly { readonly code: MedalCode; readonly stars: number }[];
  /** Up to four "label, value" pairs. */
  readonly stats: readonly (readonly [label: string, value: string])[];
  /** Earned emblems (R14's holographic stickers among them). */
  readonly emblems: readonly { readonly text: string; readonly shiny: boolean }[];
  readonly words: { readonly title: string; readonly since: string; readonly spectrum: string };
}
export const ID_CARD_SIZE = [1200, 630] as const;
const FRAME: Record<Exclude<AvatarFrame, "DEFAULT">, [string, string]> = { ORBITAL_GOLD: ["#f7c948", "#fff1b8"], ORBITAL_CYAN: ["#22c7e6", "#c9f6ff"], ORBITAL_CRYSTAL: ["#b9a7f5", "#f1ebff"] };

export function idCardSvg(facts: IdCardFacts): string {
  const p = PALETTES[facts.theme];
  const { handle, school, words, showpiece } = facts;
  const frame = facts.frame === "DEFAULT" ? null : FRAME[facts.frame];
  const nameSize = fitSize(handle, 470, 60);
  const orbit = frame
    ? [0, 1].map((k) => `<g transform="rotate(${k ? 58 : -32})"><ellipse rx="112" ry="42" fill="none" stroke="${frame[0]}" stroke-width="5"/><circle cx="${k ? 104 : 108}" cy="${k ? 15 : -11}" r="10" fill="${frame[1]}" stroke="${frame[0]}" stroke-width="3"/></g>`).join("")
    : `<circle r="96" fill="none" stroke="${p.line}" stroke-width="4"/>`;
  const stat = facts.stats.slice(0, 4).map(([label, value], i) => {
    const x = 64 + i * 188;
    return `<text x="${x}" y="428" font-size="${fitSize(value, 172, 40)}" font-weight="500" fill="${p.ink}">${escapeXml(value)}</text><text x="${x}" y="460" font-size="${Math.max(13, fitSize(label, 174, 18))}" fill="${p.soft}">${escapeXml(label)}</text>`;
  }).join("");
  let tagX = 292;
  const tags = facts.emblems.slice(0, 3).map(({ text, shiny }, i) => {
    const size = 17;
    const width = Math.round(textWidth(text) * size) + 30;
    const x = tagX;
    tagX += width + 10;
    if (x + width > 800) return "";
    return `<rect x="${x}" y="286" width="${width}" height="34" rx="17" fill="${shiny ? "url(#holo)" : p.inner}" stroke="${shiny ? "#ffffff" : p.gold}" stroke-opacity="0.8" stroke-width="1.5"/><text x="${x + width / 2}" y="309" text-anchor="middle" font-size="${size}" fill="${shiny ? "#0f172a" : p.gold}" data-emblem="${i}">${escapeXml(text)}</text>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">${backdrop(p, 1200, 630)}
<defs><linearGradient id="holo" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6ee7b7"/><stop offset="0.3" stop-color="#7dd3fc"/><stop offset="0.55" stop-color="#c4b5fd"/><stop offset="0.8" stop-color="#f9a8d4"/><stop offset="1" stop-color="#fde68a"/></linearGradient></defs>
<text x="64" y="76" font-size="26" font-weight="500" fill="${p.ink}">MoleculeForge</text><text x="1136" y="76" font-size="22" text-anchor="end" fill="${p.soft}">${escapeXml(words.title)}</text>
<line x1="64" y1="100" x2="1136" y2="100" stroke="${p.line}" stroke-width="2"/>
<g transform="translate(164 232)"><circle r="78" fill="${p.accent}" opacity="0.18"/><text text-anchor="middle" y="24" font-size="72" font-weight="500" fill="${p.accent}">${escapeXml([...handle][0]?.toUpperCase() ?? "?")}</text>${orbit}</g>
<text x="292" y="196" font-size="${nameSize}" font-weight="500" fill="${p.ink}">${escapeXml(handle)}</text>
${school ? `<text x="292" y="234" font-size="${fitSize(school, 480, 24)}" fill="${p.soft}">${escapeXml(school)}</text>` : ""}
<text x="292" y="${school ? 266 : 238}" font-size="19" fill="${p.soft}">${escapeXml(words.since)}</text>${tags}
${stat}
${showpiece ? `<circle cx="978" cy="252" r="142" fill="${p.accent}" opacity="0.1"/>${moleculeMarkup(showpiece.snapshot, { x: 838, y: 112, width: 280, height: 280, prefix: "s" })}<text x="978" y="420" text-anchor="middle" font-size="${fitSize(showpiece.name, 300, 22)}" fill="${p.soft}">${escapeXml(showpiece.name)}</text>` : ""}
${facts.medals.slice(0, 3).map((m, i) => medalMarkup(m.code, { prefix: `d${i}`, stars: m.stars, x: 1072 - i * 72, y: 432, width: 62 })).join("")}
${spectrumMarkup(facts.scores, { x: 0, y: 530, width: 1200, height: 100 })}
<text x="64" y="516" font-size="17" fill="${p.soft}">${escapeXml(words.spectrum)}</text></svg>`;
}
