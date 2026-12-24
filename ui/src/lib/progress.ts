/**
 * A running job's detail line (what it is doing now) in the reader's language. Both engines send a
 * code with parameters (`detail`; compute/mfcompute/progress.py, src/lite/engine/progress.ts) and its
 * English text (`message`), which is the fallback for a code this version does not know.
 */
import i18next from "i18next";
import type { Progress } from "@/ipc/schema";

export type ProgressDetail = NonNullable<Progress["detail"]>;

/** What a view keeps of a running job between progress events. */
export interface RunningJob {
  percent: number;
  stage: string;
  message: string;
  detail?: ProgressDetail;
}

/**
 * The job after a progress event. Log lines and frames come without a detail, and the last detail
 * stays while the stage is the same; a new stage without one shows none rather than a stale one.
 */
export function advance(prev: RunningJob | null, p: Pick<Progress, "percent" | "stage" | "message" | "detail">): RunningJob {
  if (p.detail || !prev || prev.stage !== p.stage) return { percent: p.percent, stage: p.stage, message: p.message, detail: p.detail };
  return { ...prev, percent: p.percent };
}

/** The detail line, or "" when the job has said nothing yet. */
export function progressText(job: Pick<RunningJob, "message" | "detail"> | null): string {
  if (!job?.detail) return "";
  return i18next.t(`progress.${job.detail.code}`, { defaultValue: job.message, ...job.detail.params });
}
