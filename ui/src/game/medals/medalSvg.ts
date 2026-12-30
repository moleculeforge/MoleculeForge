/**
 * The honour medals as stand-alone vector pictures: for lists, the ID card and printed certificates.
 * Built as text so that the same drawing can sit in a page, a downloaded SVG or a canvas.
 */
import type { MedalCode } from "@shared/rewards.ts";
import { escapeXml } from "../lib/svg";

interface Look {
  readonly metal: readonly [light: string, mid: string, dark: string];
  readonly leaf: readonly [light: string, dark: string];
  readonly core: readonly [light: string, dark: string];
  readonly ribbon: readonly [main: string, stripe: string];
  readonly emblem: string;
}

const TAU = Math.PI * 2;
const f = (v: number) => Math.round(v * 100) / 100;
const around = (n: number, r: number, start = -Math.PI / 2): [number, number][] => Array.from({ length: n }, (_v, i) => [f(r * Math.cos(start + (i * TAU) / n)), f(r * Math.sin(start + (i * TAU) / n))]);
const polygon = (points: readonly (readonly [number, number])[], attributes: string) => `<polygon points="${points.map((p) => p.join(",")).join(" ")}" ${attributes}/>`;
const star = (x: number, y: number, r: number, fill: string) => polygon(around(10, 1).map(([a, b], i): [number, number] => [f(x + a * (i % 2 ? r * 0.42 : r)), f(y + b * (i % 2 ? r * 0.42 : r))]), `fill="${fill}"`);

/** A tetrahedral lattice seen along one of its bonds. */
function lattice(): string {
  const nodes: [number, number, number][] = [[0, 2, 7], [0, -22, 5.2], [-19, 13, 5.2], [19, 13, 5.2], [-19, -33, 3.6], [19, -33, 3.6], [-38, 2, 3.6], [38, 2, 3.6], [-19, 35, 3.6], [19, 35, 3.6]];
  const links = [[0, 1], [0, 2], [0, 3], [1, 4], [1, 5], [2, 6], [3, 7], [2, 8], [3, 9]] as const;
  return `${links.map(([a, b]) => `<line x1="${nodes[a]![0]}" y1="${nodes[a]![1]}" x2="${nodes[b]![0]}" y2="${nodes[b]![1]}" stroke="#fff0e4" stroke-width="3" stroke-linecap="round"/>`).join("")}${nodes.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff6ee" stroke="#8a4a35" stroke-width="1.2"/>`).join("")}`;
}

const LOOKS: Readonly<Record<MedalCode, Look>> = {
  SOVEREIGN_PLATINUM_GOLD_1: {
    metal: ["#fff3bf", "#f2b92f", "#a86a08"], leaf: ["#ffe27a", "#c98a12"], core: ["#ffffff", "#b9c4d0"], ribbon: ["#fbf6e6", "#d79a1b"],
    emblem: `${[0, 60, 120].map((a) => `<ellipse rx="41" ry="14" transform="rotate(${a})" fill="none" stroke="#c78a12" stroke-width="2.6"/>`).join("")}
      <polygon points="0,-19 15,-6 0,21 -15,-6" fill="#dff6ff" stroke="#5aa7c8" stroke-width="1.4"/><path d="M-15 -6H15M0 -19L-6 -6L0 21L6 -6Z" fill="none" stroke="#5aa7c8" stroke-width="1.2"/><polygon points="0,-19 -6,-6 -15,-6" fill="#ffffff"/>`,
  },
  QUANTUM_SILVER_LAUREATE_2: {
    metal: ["#ffffff", "#c2ccd6", "#6f7e8d"], leaf: ["#f1f5f9", "#8795a3"], core: ["#f8fbfd", "#a9b7c4"], ribbon: ["#0e8ea8", "#dff9ff"],
    emblem: `${polygon(around(6, 34), 'fill="none" stroke="#0794b3" stroke-width="5" stroke-linejoin="round"')}<circle r="19" fill="none" stroke="#22c7e6" stroke-width="4"/>${around(6, 34).map(([x, y]) => `<circle cx="${x}" cy="${y}" r="5.4" fill="#22c7e6" stroke="#065a6e" stroke-width="1.2"/>`).join("")}`,
  },
  COVALENT_BRONZE_LAUREATE_3: { metal: ["#ffe0cf", "#d08a68", "#7d4028"], leaf: ["#f3b99d", "#96543a"], core: ["#e3a283", "#9c553a"], ribbon: ["#8e3f34", "#f3d9c6"], emblem: lattice() },
  ELITE_TITANIUM_MASTER_4_5: {
    metal: ["#8d93a8", "#3c4155", "#12141f"], leaf: ["#8a91a8", "#31364a"], core: ["#343a50", "#10121c"], ribbon: ["#5b2bb5", "#c9b3f7"],
    emblem: `${polygon(around(6, 36), 'fill="none" stroke="#a78bfa" stroke-width="2.4"')}${polygon(around(6, 24, 0), 'fill="#5b2bb5" stroke="#c4b5fd" stroke-width="2"')}${polygon(around(6, 12, 0), 'fill="#c4b5fd"')}`,
  },
  VANGUARD_TOP10_HONOR_6_10: {
    metal: ["#fdf6dc", "#cdb87f", "#7d6a35"], leaf: ["#f4e4ae", "#a48a3f"], core: ["#f2f4f6", "#a9b1ba"], ribbon: ["#16305e", "#e3bd55"],
    emblem: `<ellipse rx="36" ry="14" transform="rotate(-28)" fill="none" stroke="#16305e" stroke-width="3"/><ellipse rx="36" ry="14" transform="rotate(28)" fill="none" stroke="#16305e" stroke-width="3"/>${star(0, 0, 17, "#d3a52c")}`,
  },
};

export interface MedalOptions {
  /** Gradient ids start with this; give every medal in one document its own. */
  readonly prefix?: string;
  readonly stars?: number;
  readonly title?: string;
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
}

export function medalMarkup(code: MedalCode, { prefix = "m", stars = 0, title = "", x = 0, y = 0, width = 200 }: MedalOptions = {}): string {
  const { metal, leaf, core, ribbon, emblem } = LOOKS[code];
  const gradient = (id: string, stops: readonly string[]) => `<linearGradient id="${prefix}${id}" x1="0" y1="0" x2="1" y2="1">${stops.map((c, i) => `<stop offset="${f(i / (stops.length - 1))}" stop-color="${c}"/>`).join("")}</linearGradient>`;
  const leaves = [-1, 1].flatMap((side) => Array.from({ length: 9 }, (_v, i) => {
    const a = Math.PI / 2 - side * (0.32 + i * 0.275);
    const [cx, cy] = [f(63 * Math.cos(a)), f(63 * Math.sin(a))];
    return `<ellipse cx="${cx}" cy="${cy}" rx="11.5" ry="4.6" transform="rotate(${f((a * 180) / Math.PI - side * 62)} ${cx} ${cy})" fill="url(#${prefix}leaf)" stroke="${metal[2]}" stroke-width="0.7"/>`;
  })).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" x="${x}" y="${y}" width="${width}" height="${f(width * 1.3)}" viewBox="0 0 200 260" role="img">${title ? `<title>${escapeXml(title)}</title>` : ""}
<defs>${gradient("metal", [metal[0], metal[1], metal[2], metal[1], metal[0]])}${gradient("leaf", leaf)}${gradient("core", core)}</defs>
<path d="M52 0H92L122 78L88 100Z" fill="${ribbon[0]}"/><path d="M148 0H108L78 78L112 100Z" fill="${ribbon[0]}"/>
<path d="M66 0H78L110 84L100 92Z" fill="${ribbon[1]}"/><path d="M134 0H122L90 84L100 92Z" fill="${ribbon[1]}"/>
<rect x="84" y="82" width="32" height="12" rx="6" fill="url(#${prefix}metal)" stroke="${metal[2]}"/>
<g transform="translate(100 172)"><circle r="82" fill="url(#${prefix}metal)" stroke="${metal[2]}" stroke-width="1.5"/><circle r="74" fill="${core[1]}" opacity="0.35"/>${leaves}<circle r="50" fill="url(#${prefix}core)" stroke="url(#${prefix}metal)" stroke-width="4"/>${emblem}
${Array.from({ length: stars }, (_v, i) => star(f((i - (stars - 1) / 2) * 19), 70, 8.5, i === 3 ? "#ffffff" : metal[0]).replace("/>", ` stroke="${metal[2]}" stroke-width="1"/>`)).join("")}</g></svg>`;
}
