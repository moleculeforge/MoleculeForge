/** Quantum workspace state: the calculation set up, the one running and the last result. */
import { create } from "zustand";
import { DEFAULT_SETTINGS, DEFAULT_TASK, type QcCatalog, type QcFrame, type QcResult, type QcSettings, type QcTask } from "@/ipc/qc";
import type { Molecule } from "@/ipc/schema";
import { readPreference, writePreference } from "@/lib/preferences";

const PREF = "quantumSetup";

/** Settings and task saved from an earlier session, merged over the defaults (unknown keys dropped). */
function restore(): { settings: QcSettings; task: QcTask } {
  try {
    const saved = JSON.parse(readPreference(PREF) ?? "null") as { settings?: Partial<QcSettings>; task?: Partial<QcTask> } | null;
    if (!saved || typeof saved !== "object") return { settings: DEFAULT_SETTINGS, task: DEFAULT_TASK };
    const pick = <T extends object>(defaults: T, value: unknown): T => {
      if (!value || typeof value !== "object") return defaults;
      const out = { ...defaults };
      for (const key of Object.keys(defaults) as (keyof T)[]) {
        const v = (value as Partial<T>)[key];
        const d = defaults[key];
        if (v !== undefined && (typeof v === typeof d || d === null)) out[key] = v as T[keyof T];
      }
      return out;
    };
    const task = pick(DEFAULT_TASK, saved.task);
    // A saved scan refers to atoms of another molecule; charge and spin belong to the molecule too.
    return { settings: { ...pick(DEFAULT_SETTINGS, saved.settings), charge: 0, multiplicity: 1 }, task: { ...task, scan: null, optimization: { ...task.optimization, frozen: [] } } };
  } catch {
    return { settings: DEFAULT_SETTINGS, task: DEFAULT_TASK };
  }
}

export interface Running {
  percent: number;
  stage: string;
  message: string;
}

interface QuantumState {
  catalog: QcCatalog | null;
  settings: QcSettings;
  task: QcTask;
  running: Running | null;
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
  start: () => void;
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
  log: [],
  frames: [],
  result: null,
  resultMolecule: null,
  setCatalog: (catalog) => set({ catalog }),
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
  start: () => set({ running: { percent: 0, stage: "quantum", message: "" }, log: [], frames: [] }),
  progress: (running, log, frame) =>
    set((s) => ({
      running,
      // The log can grow long on big jobs: keep the latest 5,000 lines on screen.
      log: log === undefined ? s.log : [...s.log.slice(-4999), ...log.split("\n")],
      frames: frame ? [...s.frames.slice(-999), frame] : s.frames,
    })),
  finish: (result, molecule) => set((s) => ({ running: null, result: result ?? s.result, resultMolecule: result ? molecule : s.resultMolecule })),
  clear: () => set({ result: null, resultMolecule: null, log: [], frames: [] }),
}));
