/** Molecules as vector pictures, turned so that their flattest side faces the viewer. */
import { elementByZ } from "@shared/chemistryConstants.ts";
import type { Snapshot } from "@shared/graph.ts";
import { atomColor } from "../lib/colors";

type Vec = [number, number, number];

/** Eigenvectors of a symmetric 3 × 3 matrix by Jacobi rotations, largest eigenvalue first. */
function axes(m: number[][]): Vec[] {
  const a = m.map((r) => [...r]);
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 24; sweep++) {
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      if (Math.abs(a[p]![q]!) < 1e-12) continue;
      const theta = 0.5 * Math.atan2(2 * a[p]![q]!, a[q]![q]! - a[p]![p]!);
      const [c, s] = [Math.cos(theta), Math.sin(theta)];
      for (let k = 0; k < 3; k++) [a[k]![p], a[k]![q]] = [c * a[k]![p]! - s * a[k]![q]!, s * a[k]![p]! + c * a[k]![q]!];
      for (let k = 0; k < 3; k++) [a[p]![k], a[q]![k]] = [c * a[p]![k]! - s * a[q]![k]!, s * a[p]![k]! + c * a[q]![k]!];
      for (let k = 0; k < 3; k++) [v[k]![p], v[k]![q]] = [c * v[k]![p]! - s * v[k]![q]!, s * v[k]![p]! + c * v[k]![q]!];
    }
  }
  return [0, 1, 2].sort((i, j) => a[j]![j]! - a[i]![i]!).map((i) => [v[0]![i]!, v[1]![i]!, v[2]![i]!]);
}

/** Positions around the centre with the longest axis across and the shortest towards the viewer; handedness is kept. */
export function facing(snapshot: Snapshot): Vec[] {
  const n = snapshot.atoms.length || 1;
  const c = [0, 1, 2].map((k) => snapshot.atoms.reduce((s, a) => s + a.pos[k]! / n, 0));
  const at = snapshot.atoms.map((a) => a.pos.map((v, k) => v - c[k]!) as Vec);
  const spread = [0, 1, 2].map((i) => [0, 1, 2].map((j) => at.reduce((s, p) => s + p[i]! * p[j]!, 0)));
  const [x, y] = axes(spread) as [Vec, Vec, Vec];
  const z: Vec = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
  return at.map((p) => [x, y, z].map((u) => p[0] * u[0] + p[1] * u[1] + p[2] * u[2]) as Vec);
}

const shade = (hex: string, k: number): string => {
  const v = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  return `#${v.map((c) => Math.round(k > 0 ? c + (255 - c) * k : c * (1 + k)).toString(16).padStart(2, "0")).join("")}`;
};
const f = (v: number) => Math.round(v * 1000) / 1000;

export interface PictureOptions {
  readonly width: number;
  readonly height: number;
  readonly x?: number;
  readonly y?: number;
  /** Gradient ids start with this; give every picture in one document its own. */
  readonly prefix?: string;
}

/** A nested `<svg>` with shaded atoms, far ones drawn first. */
export function moleculeMarkup(snapshot: Snapshot, { width, height, x = 0, y = 0, prefix = "a" }: PictureOptions): string {
  const at = facing(snapshot);
  const radius = snapshot.atoms.map((a) => Math.max(0.24, Math.min(0.5, (elementByZ(a.z)?.radius ?? 0.8) * 0.52)));
  const [w, h] = [0, 1].map((k) => Math.max(0.9, ...at.map((p, i) => Math.abs(p[k]!) + radius[i]! + 0.08))) as [number, number];
  const symbols = [...new Set(snapshot.atoms.map((a) => elementByZ(a.z)?.symbol ?? "C"))];
  const defs = symbols.map((s) => {
    const color = atomColor(s);
    return `<radialGradient id="${prefix}${s}" cx="0.36" cy="0.32" r="0.75"><stop offset="0" stop-color="${shade(color, 0.6)}"/><stop offset="0.45" stop-color="${color}"/><stop offset="1" stop-color="${shade(color, -0.42)}"/></radialGradient>`;
  }).join("");
  const pieces: { z: number; markup: string }[] = [];
  for (const b of snapshot.bonds) {
    const [p, q] = [at[b.a]!, at[b.b]!];
    const length = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    const [nx, ny] = [-(q[1] - p[1]) / length, (q[0] - p[0]) / length];
    const lines = b.order === 3 ? 3 : b.order === 1 ? 1 : 2;
    const [ca, cb] = [b.a, b.b].map((i) => shade(atomColor(elementByZ(snapshot.atoms[i]!.z)?.symbol ?? "C"), -0.12)) as [string, string];
    const markup = Array.from({ length: lines }, (_v, k) => {
      const d = (k - (lines - 1) / 2) * 0.2;
      const [x1, y1, x2, y2] = [p[0] + nx * d, -(p[1] + ny * d), q[0] + nx * d, -(q[1] + ny * d)];
      const [mx, my] = [(x1 + x2) / 2, (y1 + y2) / 2];
      const width1 = lines === 1 ? 0.2 : 0.12;
      const line = (ax: number, ay: number, bx: number, by: number, stroke: string, extra: string) => `<line x1="${f(ax)}" y1="${f(ay)}" x2="${f(bx)}" y2="${f(by)}" stroke="${stroke}" ${extra}/>`;
      return `${line(x1, y1, x2, y2, "#1e293b", `stroke-opacity="0.45" stroke-width="${width1 + 0.06}"`)}${line(x1, y1, mx, my, ca, `stroke-width="${width1}"${b.order === 1.5 && k === 1 ? ' stroke-dasharray="0.16 0.1"' : ""}`)}${line(mx, my, x2, y2, cb, `stroke-width="${width1}"${b.order === 1.5 && k === 1 ? ' stroke-dasharray="0.16 0.1"' : ""}`)}`;
    }).join("");
    pieces.push({ z: Math.min(p[2], q[2]) - 0.01, markup });
  }
  snapshot.atoms.forEach((a, i) => pieces.push({ z: at[i]![2], markup: `<circle cx="${f(at[i]![0])}" cy="${f(-at[i]![1])}" r="${f(radius[i]!)}" fill="url(#${prefix}${elementByZ(a.z)?.symbol ?? "C"})" stroke="#1e293b" stroke-opacity="0.4" stroke-width="0.03"/>` }));
  return `<svg xmlns="http://www.w3.org/2000/svg" x="${x}" y="${y}" width="${width}" height="${height}" viewBox="${f(-w)} ${f(-h)} ${f(2 * w)} ${f(2 * h)}" preserveAspectRatio="xMidYMid meet"><defs>${defs}</defs>${pieces.sort((p, q) => p.z - q.z).map((p) => p.markup).join("")}</svg>`;
}
