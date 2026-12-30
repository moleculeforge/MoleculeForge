/** The three themes for pictures that leave the game. */
import type { GameTheme } from "@shared/api.ts";

export interface Palette {
  readonly inner: string;
  readonly outer: string;
  readonly ink: string;
  readonly soft: string;
  readonly accent: string;
  readonly gold: string;
  readonly line: string;
  readonly bands: readonly string[];
}
const NIGHT = ["#F4635E", "#F98B4B", "#F7B23B", "#E6D13A", "#9DD147", "#4CC98A", "#3FBFD0", "#5B9DF2", "#8B84F2", "#C07BEA"];
export const PALETTES: Readonly<Record<GameTheme, Palette>> = {
  "quantum-midnight": { inner: "#1b2a4f", outer: "#090d1a", ink: "#f8fafc", soft: "#a9b8cd", accent: "#38bdf8", gold: "#fbbf24", line: "#33456f", bands: NIGHT },
  "cozy-botanical": { inner: "#33493b", outer: "#17201a", ink: "#f7f4eb", soft: "#c3d1bf", accent: "#6ee7b7", gold: "#fbbf24", line: "#4b6352", bands: NIGHT },
  "daylight-studio": { inner: "#ffffff", outer: "#dfe8f2", ink: "#0f172a", soft: "#475569", accent: "#0369a1", gold: "#b45309", line: "#cbd5e1", bands: ["#D8423F", "#CF5B14", "#B07404", "#867B08", "#54871A", "#138A56", "#0B8396", "#2467CB", "#5548D1", "#8B35BE"] },
};
export const backdrop = (p: Palette, width: number, height: number): string =>
  `<defs><radialGradient id="back" cx="0.62" cy="0.3" r="0.9"><stop offset="0" stop-color="${p.inner}"/><stop offset="1" stop-color="${p.outer}"/></radialGradient></defs><rect width="${width}" height="${height}" fill="url(#back)"/>`;
