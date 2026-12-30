/**
 * `<SimulatorHostViewport>`: the simulator's own 3D canvas inside the game. A ResizeObserver keeps
 * the overlay on top of it to the pixel, whatever drawers or panels open beside it, and everything
 * the canvas allocated on the graphics card is released when it goes away.
 */
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cx } from "@/design-system/primitives";
import { type HoverTarget, Viewer3D, type ViewerHandle } from "@/features/canvas/Viewer3D";
import type { Molecule } from "@/ipc/schema";
import type { Doc, Vec3 } from "@/lib/molecule";
import { useEditor } from "@/state/editor";
import { issueAtoms, useValidation } from "@/state/validation";
import type { AtomSkin } from "@shared/rewards.ts";
import { bridge } from "./adapter";
import { applyVisualSkin } from "./skins";

type Ghost = { from: Vec3; to: Vec3; el: string };
const sameGhost = (a: Ghost | null, b: Ghost | null) => a === b || (a !== null && b !== null && a.el === b.el && a.to.every((v, k) => Math.abs(v - b.to[k]!) < 1e-3));

/** Half of the 44 pixels a finger needs: on a phone a hydrogen is drawn smaller than that. */
const FINGER_REACH = 22;
/** An atom closer to the edge of the stage than this, in pixels, is not in view. */
const EDGE = 14;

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
  /** The molecule can be turned and looked at, but not changed. */
  locked?: boolean;
}

export function SimulatorHostViewport({ skin = "DEFAULT_CPK", className, overlay, onViewer, onTouch, locked = false }: SimulatorHostViewportProps) {
  const doc = useEditor((s) => s.doc);
  const { molecule } = doc;
  const tool = useEditor((s) => s.tool);
  const element = useEditor((s) => s.element);
  const selected = useEditor((s) => s.selection.atoms);
  const issues = useValidation((s) => s.issues);
  const wrong = useMemo(() => issueAtoms(issues, "error"), [issues]);
  const [attach, box] = useHostBox();
  const [viewer, setViewer] = useState<ViewerHandle | null>(null);
  const tell = useRef(onViewer);
  tell.current = onViewer;
  const ready = useCallback((handle: ViewerHandle | null) => {
    if (handle) bridge.eye = handle.toEye;
    setViewer(handle);
    tell.current?.(handle);
  }, []);
  useEffect(() => (viewer ? applyVisualSkin(viewer, skin) : undefined), [viewer, skin]);

  // Whoever has the whole molecule in view keeps it in view: when an edit puts an atom beyond the edge, the view steps back. A close-up stays one.
  const [steps, setSteps] = useState(0);
  const drawn = useRef(molecule);
  useEffect(() => {
    const before = drawn.current;
    drawn.current = molecule;
    if (!viewer || before.id !== molecule.id) return;
    const inView = ({ atoms }: Molecule) => atoms.every((a) => {
      const p = viewer.project([a.x, a.y, a.z]);
      return p !== null && p.x > EDGE && p.y > EDGE && p.x < box.width - EDGE && p.y < box.height - EDGE;
    });
    if (inView(before) && !inView(molecule)) setSteps((n) => n + 1);
  }, [molecule, viewer, box]);

  // The atom the next tap would add, for the drawing and the element it was worked out for.
  const [preview, setPreview] = useState<{ ghost: Ghost | null; doc: Doc; element: string } | null>(null);
  const ghost = preview && preview.doc === doc && preview.element === element && tool === "atom" ? preview.ghost : null;
  const onHover = useCallback((target: HoverTarget) => {
    const now = useEditor.getState();
    const next = target?.kind === "atom" ? bridge.preview(target.index, target.pick.normal) : null;
    setPreview((p) => (p && p.doc === now.doc && p.element === now.element && sameGhost(p.ghost, next) ? p : { ghost: next, doc: now.doc, element: now.element }));
  }, []);

  return (
    <div ref={attach} className={cx("relative isolate", className)} data-testid="host-viewport">
      <Viewer3D
        className="!absolute inset-0 z-10"
        molecule={molecule}
        selectedAtoms={selected}
        errorAtoms={wrong}
        fitKey={`${molecule.id}:${molecule.atoms.length > 0}:${steps}`}
        fingerReach={FINGER_REACH}
        testId="studio-3d"
        onReady={ready}
        hoverHighlight={!locked}
        onHover={onHover}
        ghost={ghost}
        onAtomClick={(atom, event, pick) => {
          bridge.clickAtom(atom, { towards: pick.normal, extend: event.shiftKey });
          onTouch?.();
        }}
        onBondClick={(bond) => {
          bridge.clickBond(bond);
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
