/**
 * The Simulate view's running job and last result. They live here, not in the view, so that a job left running
 * while another view was open can still be followed and cancelled, and its result read when it is done.
 */
import { create } from "zustand";
import type { RanJob } from "@/features/simulate/labels";
import type { Molecule, Progress, SimulationResult } from "@/ipc/schema";
import { withCoordinates } from "@/lib/molecule";
import { advance, type RunningJob } from "@/lib/progress";

interface SimulationState {
  running: RunningJob | null;
  /** Cancels the running job. */
  controller: AbortController | null;
  /** The structure the running job computes. */
  runningMolecule: Molecule | null;
  /** Its latest streamed geometry (minimisation or dynamics frames). */
  preview: Molecule | null;
  result: SimulationResult | null;
  /** The structure the result was computed for: the view shows the result only while that structure is open. */
  resultMolecule: Molecule | null;
  /** The job that produced the result: it names the result and decides which values are shown, whatever the panel's
   *  selector says now. */
  resultJob: RanJob | null;
  start: (molecule: Molecule, controller: AbortController, job: RanJob) => void;
  progress: (progress: Progress) => void;
  finish: (result: SimulationResult | null) => void;
  /** The job now running, which becomes ``resultJob`` when it finishes. */
  runningJob: RanJob | null;
  /** Cancel the running job (it then finishes as cancelled). */
  cancel: () => void;
}

export const useSimulation = create<SimulationState>((set, get) => ({
  running: null,
  controller: null,
  runningMolecule: null,
  preview: null,
  result: null,
  resultMolecule: null,
  resultJob: null,
  runningJob: null,
  start: (molecule, controller, job) =>
    set({ running: { percent: 0, stage: "start", message: "" }, controller, runningMolecule: molecule, runningJob: job, preview: null, result: null,
          resultMolecule: null, resultJob: null }),
  progress: (progress) =>
    set((s) => {
      const frame = progress.data?.frame;
      const base = s.runningMolecule;
      const preview = base && Array.isArray(frame) && frame.length === base.atoms.length ? withCoordinates({ molecule: base, layout: [] }, frame as number[][]).molecule : s.preview;
      return { running: advance(s.running, progress), preview };
    }),
  finish: (result) =>
    set((s) => ({ running: null, controller: null, runningMolecule: null, runningJob: null, preview: null, result,
                  resultMolecule: result ? s.runningMolecule : null, resultJob: result ? s.runningJob : null })),
  cancel: () => get().controller?.abort(),
}));
