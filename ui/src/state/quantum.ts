/** Quantum workspace state: the calculation set up, the one running and the last result. */
import { create } from "zustand";
import {
  DEFAULT_SETTINGS,
  DEFAULT_TASK,
  QC_CHOICES,
  QC_LIMITS,
  type QcCatalog,
  type QcFrame,
  type QcLimit,
  type QcResult,
  type QcSettings,
  type QcTask,
  withinLimit,
} from "@/ipc/qc";
import type { Molecule } from "@/ipc/schema";
import { readPreference, writePreference } from "@/lib/preferences";
import type { RunningJob } from "@/lib/progress";

const PREF = "quantumSetup";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const CHOICES: Partial<Record<string, readonly string[]>> = QC_CHOICES;
const LIMITS: Partial<Record<string, QcLimit>> = QC_LIMITS;
/** The shape of the excited-states member when it is on (null, its default, says nothing of it). */
const EXCITED_STATES: NonNullable<QcTask["excitedStates"]> = { states: 10, triplets: false, tda: false };

/** Whether a saved value may stand for the member `key` whose default is `d`. */
function fits(key: string, d: unknown, v: unknown): boolean {
  if (typeof v !== typeof d || typeof d === "object") return false; // a null default (scan) is set elsewhere
  if (typeof v === "number") return withinLimit(LIMITS[key] ?? { min: -Infinity, max: Infinity }, v);
  if (typeof v === "string") return CHOICES[key]?.includes(v) ?? true;
  return true;
}

/**
 * `value` merged over `defaults` key by key: only keys the defaults have, each kept only if it fits the
 * member (its default's type; for a number, the set-up's range; for a choice, one of QC_CHOICES), nested
 * objects merged the same way. What another version of the app saved never adds, drops or retypes a
 * member of a request, nor sets one the engine would refuse.
 */
function pick<T extends object>(defaults: T, value: unknown): T {
  const out = { ...defaults };
  if (!isRecord(value)) return out;
  for (const key of Object.keys(defaults) as (keyof T & string)[]) {
    const v: unknown = value[key];
    const d = defaults[key];
    if (v === undefined) continue;
    if (Array.isArray(d)) {
      // Lists: only the population analyses are kept (frozen coordinates belong to another molecule).
      const allowed = CHOICES[key];
      if (key === "population" && allowed && Array.isArray(v) && v.every((x) => typeof x === "string" && allowed.includes(x))) {
        out[key] = [...new Set(v)] as T[keyof T & string];
      }
    } else if (isRecord(d)) out[key] = pick(d, v) as T[keyof T & string];
    else if (fits(key, d, v)) out[key] = v as T[keyof T & string];
  }
  return out;
}

/** Settings and task saved from an earlier session, merged over the defaults (see pick). */
function restore(): { settings: QcSettings; task: QcTask } {
  try {
    const saved: unknown = JSON.parse(readPreference(PREF) ?? "null");
    if (!isRecord(saved)) return { settings: DEFAULT_SETTINGS, task: DEFAULT_TASK };
    const task = pick(DEFAULT_TASK, saved.task);
    const excited: unknown = isRecord(saved.task) ? saved.task.excitedStates : null;
    // A saved scan refers to atoms of another molecule; charge and spin belong to the molecule too.
    return {
      settings: { ...pick(DEFAULT_SETTINGS, saved.settings), charge: 0, multiplicity: 1 },
      task: { ...task, excitedStates: isRecord(excited) ? pick(EXCITED_STATES, excited) : null, scan: null, optimization: { ...task.optimization, frozen: [] } },
    };
  } catch {
    return { settings: DEFAULT_SETTINGS, task: DEFAULT_TASK };
  }
}

/**
 * `name` as the catalogue spells it: the engine reads names without regard to case, and an alias names
 * the same method (a keyword renamed between versions stays an alias). A name the catalogue does not
 * list becomes `fallback`, or the catalogue's first entry when it lists no such thing either.
 */
function listed(entries: readonly { keyword: string; aliases: readonly string[] }[], name: string, fallback: string): string {
  const find = (n: string) => {
    const key = n.trim().toUpperCase();
    return entries.find((e) => e.keyword.toUpperCase() === key || e.aliases.some((a) => a.toUpperCase() === key));
  };
  return (find(name) ?? find(fallback) ?? entries[0])?.keyword ?? name;
}

/** The settings with their method, basis and solvent as the catalogue names them (see listed). */
function reconcile(settings: QcSettings, catalog: QcCatalog): QcSettings {
  const solvents = catalog.solvents.map((s) => ({ keyword: s.name, aliases: s.gaussian ? [s.gaussian] : [] }));
  const next = {
    ...settings,
    method: listed(catalog.methods, settings.method, DEFAULT_SETTINGS.method),
    basis: listed(catalog.bases, settings.basis, DEFAULT_SETTINGS.basis),
    solvent: listed(solvents, settings.solvent, DEFAULT_SETTINGS.solvent),
  };
  return next.method === settings.method && next.basis === settings.basis && next.solvent === settings.solvent ? settings : next;
}

export type Running = RunningJob;

interface QuantumState {
  catalog: QcCatalog | null;
  settings: QcSettings;
  task: QcTask;
  running: Running | null;
  /**
   * The running calculation's structure, and the handle that cancels it. Both live here, not in the view,
   * so that a calculation left running while another view was open can still be followed and cancelled.
   */
  runningMolecule: Molecule | null;
  controller: AbortController | null;
  /** Log lines streamed by the running calculation. */
  log: string[];
  /** Optimisation (or IRC, scan) steps streamed while it runs. */
  frames: QcFrame[];
  result: QcResult | null;
  /** The structure the result belongs to (atoms in the same order as the result's). */
  resultMolecule: Molecule | null;
  setCatalog: (catalog: QcCatalog) => void;
  setSettings: (patch: Partial<QcSettings>) => void;
  setTask: (patch: Partial<QcTask>) => void;
  start: (molecule: Molecule, controller: AbortController) => void;
  /** Cancel the running calculation (it then finishes as cancelled). */
  cancel: () => void;
  progress: (running: Running, log?: string, frame?: QcFrame) => void;
  finish: (result: QcResult | null, molecule: Molecule | null) => void;
  clear: () => void;
}

const initial = restore();

function persist(settings: QcSettings, task: QcTask) {
  writePreference(PREF, JSON.stringify({ settings, task }));
}

export const useQuantum = create<QuantumState>((set, get) => ({
  catalog: null,
  settings: initial.settings,
  task: initial.task,
  running: null,
  runningMolecule: null,
  controller: null,
  log: [],
  frames: [],
  result: null,
  resultMolecule: null,
  setCatalog: (catalog) => {
    // A saved method, basis or solvent this version does not list would show as another in the menus.
    const settings = reconcile(get().settings, catalog);
    if (settings !== get().settings) persist(settings, get().task);
    set({ catalog, settings });
  },
  setSettings: (patch) => {
    const settings = { ...get().settings, ...patch };
    persist(settings, get().task);
    set({ settings });
  },
  setTask: (patch) => {
    const task = { ...get().task, ...patch };
    persist(get().settings, task);
    set({ task });
  },
  start: (molecule, controller) => set({ running: { percent: 0, stage: "quantum", message: "" }, runningMolecule: molecule, controller, log: [], frames: [] }),
  cancel: () => get().controller?.abort(),
  progress: (running, log, frame) =>
    set((s) => ({
      running,
      // The log can grow long on big jobs: keep the latest 5,000 lines on screen.
      log: log === undefined ? s.log : [...s.log.slice(-4999), ...log.split("\n")],
      frames: frame ? [...s.frames.slice(-999), frame] : s.frames,
    })),
  finish: (result, molecule) =>
    set((s) => ({ running: null, runningMolecule: null, controller: null, result: result ?? s.result, resultMolecule: result ? molecule : s.resultMolecule })),
  clear: () => set({ result: null, resultMolecule: null, log: [], frames: [] }),
}));
