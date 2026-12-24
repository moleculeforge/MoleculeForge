/**
 * `<SimulatorHostViewport>`: the simulator's own 3D canvas inside the game. A ResizeObserver keeps
 * the overlay on top of it to the pixel, whatever drawers or panels open beside it, and everything
 * the canvas allocated on the graphics card is released when it goes away.
 */
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cx } from "@/design-system/primitives";
import { Viewer3D, type ViewerHandle } from "@/features/canvas/Viewer3D";
import { useEditor } from "@/state/editor";
import { issueAtoms, useValidation } from "@/state/validation";
import type { AtomSkin } from "@shared/rewards.ts";
import { bridge } from "./adapter";
import { applyVisualSkin } from "./skins";

export interface HostBox {
  readonly width: number;
  readonly height: number;
  readonly pixelRatio: number;
}

/** Size of an element, followed through every resize and every change of screen. */
export function useHostBox(): [(element: HTMLElement | null) => void, HostBox] {
  const [box, setBox] = useState<HostBox>({ width: 0, height: 0, pixelRatio: 1 });
  const stop = useRef<(() => void) | null>(null);
  const attach = useCallback((element: HTMLElement | null) => {
    stop.current?.();
    stop.current = null;
    if (!element) return;
    const measure = () => {
      const { width, height } = element.getBoundingClientRect();
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      setBox((b) => (b.width === width && b.height === height && b.pixelRatio === pixelRatio ? b : { width, height, pixelRatio }));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener("resize", measure);
    measure();
    stop.current = () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  return [attach, box];
}

export interface SimulatorHostViewportProps {
  skin?: AtomSkin;
  className?: string;
  /** Drawn over the canvas, exactly as large as it. */
  overlay?: (box: HostBox) => ReactNode;
  onViewer?: (viewer: ViewerHandle | null) => void;
  /** Called for every click the canvas receives, so a guide can move on. */
  onTouch?: () => void;
}

export function SimulatorHostViewport({ skin = "DEFAULT_CPK", className, overlay, onViewer, onTouch }: SimulatorHostViewportProps) {
  const molecule = useEditor((s) => s.doc.molecule);
  const selected = useEditor((s) => s.selection.atoms);
  const issues = useValidation((s) => s.issues);
  const wrong = useMemo(() => issueAtoms(issues, "error"), [issues]);
  const [attach, box] = useHostBox();
  const [viewer, setViewer] = useState<ViewerHandle | null>(null);
  const tell = useRef(onViewer);
  tell.current = onViewer;
  const ready = useCallback((handle: ViewerHandle | null) => {
    setViewer(handle);
    tell.current?.(handle);
  }, []);
  useEffect(() => (viewer ? applyVisualSkin(viewer, skin) : undefined), [viewer, skin]);

  return (
    <div ref={attach} className={cx("relative isolate", className)} data-testid="host-viewport">
      <Viewer3D
        className="absolute inset-0 z-10"
        molecule={molecule}
        selectedAtoms={selected}
        errorAtoms={wrong}
        fitKey={molecule.id}
        testId="studio-3d"
        onReady={ready}
        onAtomClick={(atom, event) => {
          bridge.clickAtom(atom, event.shiftKey);
          onTouch?.();
        }}
        onBackgroundClick={() => {
          if (!bridge.placeFirst()) useEditor.getState().setSelection({ atoms: [], bonds: [] });
          onTouch?.();
        }}
      />
      {overlay?.(box)}
    </div>
  );
}
