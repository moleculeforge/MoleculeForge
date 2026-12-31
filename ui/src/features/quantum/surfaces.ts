/** Orbital, density and potential surfaces of a finished calculation, from qc.volume grids. */
import { decodeVolume, qcApi } from "@/ipc/qc";
import type { CallOptions } from "@/ipc/client";
import type { ViewerSurface } from "../canvas/Viewer3D";
import { type Grid, isosurface, potentialColors, sample } from "@/lib/isosurface";

/** GaussView's defaults: 0.02 (e/bohr³)^½ for orbitals, 0.0004 e/bohr³ for the density. */
export const DEFAULT_ISO = { orbital: 0.02, density: 0.0004 } as const;
/** The isovalues on offer. The engine's grid holds the surface of the lowest one whole (LOWEST_ISO in compute/mfcompute/qc/analysis.py). */
export const ISO_RANGE = { orbital: [0.002, 0.2], density: [0.00005, 0.05] } as const;

export type SurfaceKind = "orbital" | "density" | "potential";

export interface SurfaceRequest {
  checkpoint: string;
  kind: SurfaceKind;
  /** 0-based orbital index (orbital only). */
  orbital?: number;
  spin?: "alpha" | "beta";
  iso: number;
  opacity: number;
  colors: { positive: string; negative: string };
}

// The last few grids, so changing the isovalue or opacity does not ask the engine again.
const cache = new Map<string, Promise<Grid>>();
const CACHE_SIZE = 8;

function grid(checkpoint: string, kind: "orbital" | "density" | "potential", orbital: number | undefined, spin: "alpha" | "beta", options: CallOptions): Promise<Grid> {
  const key = `${checkpoint}:${kind}:${orbital ?? ""}:${spin}`;
  let hit = cache.get(key);
  if (!hit) {
    hit = qcApi.volume(checkpoint, kind, { ...options, orbital, spin }).then((v) => ({ values: decodeVolume(v), counts: v.counts, origin: v.origin, spacing: v.spacing }));
    hit.catch(() => cache.delete(key));
    cache.set(key, hit);
    while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value as string);
  }
  return hit;
}

export function forgetGrids(checkpoint?: string): void {
  for (const key of [...cache.keys()]) if (!checkpoint || key.startsWith(`${checkpoint}:`)) cache.delete(key);
}

/** The surfaces to draw for a request. The potential is mapped onto the density isosurface (red negative, blue positive). */
export async function buildSurfaces(req: SurfaceRequest, options: CallOptions = {}): Promise<{ surfaces: ViewerSurface[]; range?: [number, number] }> {
  const spin = req.spin ?? "alpha";
  if (req.kind === "orbital") {
    const g = await grid(req.checkpoint, "orbital", req.orbital, spin, options);
    const plus = isosurface(g, req.iso, 1);
    const minus = isosurface(g, req.iso, -1);
    return {
      surfaces: [
        { id: "orbital+", ...plus, color: req.colors.positive, opacity: req.opacity },
        { id: "orbital-", ...minus, color: req.colors.negative, opacity: req.opacity },
      ],
    };
  }
  const density = await grid(req.checkpoint, "density", undefined, spin, options);
  const surface = isosurface(density, req.iso, 1);
  if (req.kind === "density") return { surfaces: [{ id: "density", ...surface, color: req.colors.positive, opacity: req.opacity }] };
  const potential = await grid(req.checkpoint, "potential", undefined, spin, options);
  const values = sample(potential, surface.positions);
  // A symmetric colour range around zero, as GaussView's default, from the values on the surface.
  let extreme = 0;
  for (const v of values) extreme = Math.max(extreme, Math.abs(v));
  extreme = extreme || 1e-3;
  return {
    surfaces: [{ id: "potential", ...surface, colors: potentialColors(values, -extreme, extreme), opacity: req.opacity }],
    range: [-extreme, extreme],
  };
}
