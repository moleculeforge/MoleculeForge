/** Relaxed-scan helpers for the quantum workspace (kept free of React so they can be unit-tested). */
import type { QcCoordinateType } from "@/ipc/qc";

export type ScanType = Exclude<QcCoordinateType, "xyz">;
export const COORDINATE_ATOMS: Record<ScanType, number> = { distance: 2, angle: 3, dihedral: 4 };

/**
 * A scan range that starts at the coordinate's present value (when it can be measured): 1 Å longer for a distance,
 * 30° for an angle (away from linear), and a full turn in 30° steps for a dihedral. The model allows ±360.
 */
export function scanRange(type: ScanType, now: number | null): { start: number; stop: number; steps: number } {
  const round = (v: number, digits: number) => Math.round(v * 10 ** digits) / 10 ** digits;
  if (type === "distance") {
    const start = now !== null && now > 0 ? round(now, 3) : 1.0;
    return { start, stop: round(start + 1, 3), steps: 10 };
  }
  if (type === "angle") {
    const start = now !== null ? round(now, 1) : 90;
    return { start, stop: round(start <= 150 ? start + 30 : start - 30, 1), steps: 10 };
  }
  const start = now !== null ? round(now, 1) : 0;
  return { start, stop: round(start > 0 ? start - 360 : start + 360, 1), steps: 12 };
}
