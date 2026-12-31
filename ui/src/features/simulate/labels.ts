/**
 * What a simulation result is called, and which of its values belong on the Overview tab.
 *
 * Both follow the job that produced the result, not the one chosen in the panel now: after a Properties run,
 * switching the selector to Dock used to show the property battery's leftovers as cards (and an object as
 * "[object Object]"), and switching away from a Minimise result hid its own values.
 */
import type { TFunction } from "i18next";
import type { PropertyValue, SimulationResult } from "@/ipc/schema";

export type Job = "properties" | "minimize" | "md" | "dock";
/** The job a result came from, as the view started it. */
export interface RanJob {
  job: Job;
  /** The accuracy level of a property battery. */
  level?: "fast" | "standard" | "thorough";
}

const JOB_KEY: Record<Job, string> = {
  properties: "simulate.resultProperties",
  minimize: "simulate.resultMinimize",
  md: "simulate.resultMd",
  dock: "simulate.resultDock",
};
const LEVEL_KEY = { fast: "simulate.levelFast", standard: "simulate.levelStandard", thorough: "simulate.levelThorough" } as const;

/**
 * The result's title, in the reader's language. ``result.method`` ("energy minimisation", "molecular docking")
 * is the engine's own English name and stands in only where the job is not known.
 */
export function resultMethodName(ran: RanJob | null, result: SimulationResult, t: TFunction): string {
  if (!ran) return result.method;
  if (ran.job === "properties") return t(JOB_KEY.properties, { level: t(LEVEL_KEY[ran.level ?? "standard"]) });
  return t(JOB_KEY[ran.job]);
}

/** Whether a value can be a card: a number, a word, or a short list of numbers (a dipole, three moments). */
export function cardable(pv: PropertyValue): boolean {
  const value = pv.value;
  if (Array.isArray(value)) return value.length <= 3 && value.every((v) => typeof v === "number");
  return value === null || ["number", "string", "boolean"].includes(typeof value);
}

/**
 * The keys shown as cards below the groups: what a job returns beyond the property battery's named groups
 * (a minimisation's steps, dynamics' averages, docking's contacts). Per-atom lists and tables are left to
 * the tabs that draw them; the property battery itself has nothing beyond its groups.
 */
export function overviewExtras(properties: Record<string, PropertyValue>, ran: RanJob | null, grouped: Set<string>): string[] {
  if (!ran || ran.job === "properties") return [];
  return Object.keys(properties).filter((key) => !grouped.has(key) && !key.startsWith("md.") && cardable(properties[key]!));
}
