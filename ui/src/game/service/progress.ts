/** Progress of a player without a server, kept in this browser or app only. */
import { readPreference, writePreference } from "@/lib/preferences";
import type { LabLayout } from "@shared/api.ts";
import { EMPTY_LAB } from "./types";

export interface LocalCard {
  readonly formula: string;
  readonly best: number;
  readonly times: number;
  readonly at: string;
}
export interface LocalSeason {
  readonly code: string;
  /** Best score of each molecule this month, by hash. */
  readonly best: Readonly<Record<string, number>>;
  readonly highest: number;
  readonly attempts: number;
  readonly correct: number;
}
export interface ClosedSeason {
  readonly code: string;
  readonly score: number;
  readonly molecules: number;
}
export interface Progress {
  readonly cards: Readonly<Record<string, LocalCard>>;
  /** Molecules made for the Story Clinic. */
  readonly story: readonly string[];
  readonly mysteryDays: readonly string[];
  readonly stardust: number;
  readonly season: LocalSeason;
  readonly closed: readonly ClosedSeason[];
  readonly bestTier: number;
  /** When a wrong Pro answer was given for a molecule: for a day, a repeat is no longer a first try. */
  readonly failed: Readonly<Record<string, number>>;
}

const KEY = "game.progress";
const LAB_KEY = "game.lab";
export const emptySeason = (code: string): LocalSeason => ({ code, best: {}, highest: 0, attempts: 0, correct: 0 });
const EMPTY: Progress = { cards: {}, story: [], mysteryDays: [], stardust: 0, season: emptySeason(""), closed: [], bestTier: 0, failed: {} };

function readJson(key: string): Record<string, unknown> | null {
  const text = readPreference(key);
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null; // written by something else, or cut short: start afresh rather than fail
  }
}

/** What this page knows, and what could be read from storage then: something else there comes from the game in another tab. */
let memory: { readonly progress: Progress; readonly stored: string | null } | null = null;
export function loadProgress(): Progress {
  const text = readPreference(KEY);
  if (memory && memory.stored === text) return memory.progress;
  const stored = readJson(KEY);
  const has = (k: keyof Progress) => stored !== null && typeof stored[k] === typeof EMPTY[k] && Array.isArray(stored[k]) === Array.isArray(EMPTY[k]) && stored[k] !== null;
  const kept = Object.fromEntries((Object.keys(EMPTY) as (keyof Progress)[]).filter(has).map((k) => [k, stored![k]])) as Partial<Progress>;
  const progress = { ...EMPTY, ...kept, season: { ...EMPTY.season, ...kept.season } };
  memory = { progress, stored: text };
  return progress;
}
/** Where storage is full or switched off nothing new can be read back, and the game goes on from memory. */
export function saveProgress(progress: Progress): void {
  writePreference(KEY, JSON.stringify(progress));
  memory = { progress, stored: readPreference(KEY) };
}
export function forgetProgress(): void {
  memory = null;
  writePreference(KEY, "");
  writePreference(LAB_KEY, "");
}

export function loadLocalLab(): LabLayout {
  const stored = readJson(LAB_KEY);
  return stored && Array.isArray(stored.items) ? { items: stored.items as LabLayout["items"], outfit: (stored.outfit as LabLayout["outfit"]) ?? null } : EMPTY_LAB;
}
export const saveLocalLab = (layout: LabLayout): void => writePreference(LAB_KEY, JSON.stringify(layout));
