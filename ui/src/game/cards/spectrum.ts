/**
 * A chemist's emission spectrum: every molecule they have discovered is one bright line, placed by its
 * score from 1 to 1,000 and coloured by its band. No two collections look the same.
 */
import { bandOf } from "@shared/scoring.ts";

const COLORS = ["#ff5a52", "#ff8a3d", "#ffb52e", "#f5dc2f", "#a4e043", "#43dd90", "#35cfe2", "#57a0ff", "#8f86ff", "#cf80ff"];

export function spectrumMarkup(scores: readonly number[], { x = 0, y = 0, width, height }: { x?: number; y?: number; width: number; height: number }): string {
  const inset = width * 0.02;
  const at = (score: number) => Math.round((inset + (Math.max(1, Math.min(1000, score)) / 1000) * (width - 2 * inset)) * 10) / 10;
  const glow = COLORS.map((c, i) => `<stop offset="${(i + 0.5) / 10}" stop-color="${c}"/>`).join("");
  const lines = [...new Set(scores.map((s) => Math.round(s)))].sort((a, b) => a - b).map((s) => {
    const color = COLORS[bandOf(s) - 1]!;
    return `<rect x="${at(s) - 4}" width="8" height="${height}" fill="${color}" opacity="0.28"/><rect x="${at(s) - 1.25}" width="2.5" height="${height}" fill="${color}"/>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" x="${x}" y="${y}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none"><defs><linearGradient id="visible">${glow}</linearGradient></defs><rect width="${width}" height="${height}" fill="#05070f"/><rect width="${width}" height="${height}" fill="url(#visible)" opacity="0.13"/>${lines}</svg>`;
}
