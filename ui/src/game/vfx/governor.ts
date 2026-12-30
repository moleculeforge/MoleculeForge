/** Auto-LOD: living effects may cost at most two milliseconds a frame, or they shed particles. */
export const FRAME_BUDGET_MS = 2;
/** Consecutive frames over budget before anything is taken away. */
export const PATIENCE = 10;
/** 40% fewer particles at each step. */
export const STEP = 0.6;
const LEAST = 0.1;
const LONGEST_STRIDE = 4;

export class LodGovernor {
  /** Share of the particles to draw, 0.1–1. */
  quality = 1;
  /** Draw every n-th frame; above one only when the smallest picture is still too expensive. */
  stride = 1;
  private over = 0;

  /** Report what drawing one frame cost. */
  report(milliseconds: number): void {
    this.over = milliseconds > FRAME_BUDGET_MS ? this.over + 1 : 0;
    if (this.over < PATIENCE) return;
    this.over = 0;
    if (this.quality > LEAST) this.quality = Math.max(LEAST, this.quality * STEP);
    else if (this.stride < LONGEST_STRIDE) this.stride++;
  }

  count(full: number): number {
    return Math.max(1, Math.round(full * this.quality));
  }
}
