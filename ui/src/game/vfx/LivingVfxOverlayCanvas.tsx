/** `<LivingVfxOverlayCanvas>`: draws a molecule's living effect over the stage, within the governor's budget. */
import { useEffect, useRef } from "react";
import type { ViewerHandle } from "@/features/canvas/Viewer3D";
import { CPK_FALLBACK } from "@/lib/chemistry";
import type { Analysis } from "@shared/canonical.ts";
import type { LivingEffect } from "@shared/catalog.ts";
import { elementByZ } from "@shared/chemistryConstants.ts";
import type { HostBox } from "../bridge/viewportHost";
import { type Aroma, drawEffect, EFFECTS, type EffectScene, type ScreenAtom } from "./effects";
import { LodGovernor } from "./governor";

export interface EffectCue {
  readonly effect: LivingEffect;
  readonly aroma: Aroma | null;
  /** A new number plays the effect again. */
  readonly id: number;
}
/** Kept between effects: a slow device does not have to find out again. */
export const governor = new LodGovernor();

function pi(analysis: Analysis, atom: number): boolean {
  return analysis.mol.atoms[atom]!.coordinate.length > 0 || analysis.mol.atoms[atom]!.covalent.some((b) => analysis.mol.bonds[b]!.order > 1 || analysis.mol.bonds[b]!.delocalized);
}

export function sceneFor(viewer: ViewerHandle, analysis: Analysis, box: HostBox, positions: readonly (readonly [number, number, number])[], aroma: Aroma | null, count: (n: number) => number): EffectScene {
  const atoms: ScreenAtom[] = analysis.mol.atoms.map((a, i) => {
    const p = viewer.project(positions[i] ?? a.pos) ?? { x: -1000, y: -1000, scale: 0 };
    const element = elementByZ(a.z);
    return { x: p.x, y: p.y, r: p.scale * Math.max(0.17, Math.min(0.42, (element?.radius ?? 1) * 0.42)), color: CPK_FALLBACK[element?.symbol ?? "C"] ?? "#a0a0a0", charge: a.charge, glows: pi(analysis, i) };
  });
  const seen = atoms.filter((a) => a.x > -1000);
  const [x0, x1] = [Math.min(...seen.map((a) => a.x)), Math.max(...seen.map((a) => a.x))];
  const [y0, y1] = [Math.min(...seen.map((a) => a.y)), Math.max(...seen.map((a) => a.y))];
  const centre = seen.length ? { x: (x0 + x1) / 2, y: (y0 + y1) / 2, r: Math.max(48, Math.hypot(x1 - x0, y1 - y0) / 2 + 18) } : { x: box.width / 2, y: box.height / 2, r: 80 };
  return { width: box.width, height: box.height, atoms, bonds: analysis.mol.bonds.map((b) => [b.a, b.b] as const), centre, aroma, count };
}

export function LivingVfxOverlayCanvas({ box, viewer, analysis, positions, cue, onDone }: {
  box: HostBox;
  viewer: ViewerHandle | null;
  analysis: Analysis | null;
  positions: () => readonly (readonly [number, number, number])[];
  cue: EffectCue | null;
  onDone?: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef({ box, viewer, analysis, positions, onDone });
  latest.current = { box, viewer, analysis, positions, onDone };

  useEffect(() => {
    const element = canvas.current;
    if (!element || !cue) return;
    const g = element.getContext("2d");
    if (!g) return;
    const { seconds } = EFFECTS[cue.effect];
    // People who asked for less motion see one still picture of the effect that fades in and out.
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    let start: number | null = null;
    let index = 0;
    let frame = requestAnimationFrame(function paint(now: number) {
      start ??= now;
      const t = (now - start) / 1000;
      const { box: b, viewer: v, analysis: a, positions: at } = latest.current;
      if (t >= seconds || !v || !a) {
        g.clearRect(0, 0, element.width, element.height);
        latest.current.onDone?.();
        return;
      }
      frame = requestAnimationFrame(paint);
      if (index++ % governor.stride !== 0) return;
      const began = performance.now();
      g.setTransform(b.pixelRatio, 0, 0, b.pixelRatio, 0, 0);
      g.clearRect(0, 0, b.width, b.height);
      drawEffect(g, cue.effect, sceneFor(v, a, b, at(), cue.aroma, (n) => governor.count(n)), t, still ? Math.min(t, seconds * 0.45) : t);
      governor.report(performance.now() - began);
    });
    return () => {
      cancelAnimationFrame(frame);
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, element.width, element.height);
    };
  }, [cue]);

  return (
    <canvas
      ref={canvas}
      aria-hidden="true"
      data-testid="vfx-overlay"
      className="pointer-events-none absolute inset-0 z-20"
      width={Math.round(box.width * box.pixelRatio)}
      height={Math.round(box.height * box.pixelRatio)}
      style={{ width: box.width, height: box.height }}
    />
  );
}
