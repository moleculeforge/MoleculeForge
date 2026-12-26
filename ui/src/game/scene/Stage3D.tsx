/**
 * One place for every other 3D scene of the game: molecules on cards, medals, the podium, the lab.
 * It owns the renderer, follows the size of its box, turns by dragging or with the arrow keys,
 * sleeps while hidden, and gives everything back to the graphics card when it goes away.
 */
import { type ReactNode, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { cx } from "@/design-system/primitives";

export interface StageTools {
  readonly renderer: THREE.WebGLRenderer;
  /** Lights and anything else beside the main object go here. */
  readonly scene: THREE.Object3D;
  readonly camera: THREE.PerspectiveCamera;
  /** WebGL runs on the CPU here: no reflections, shadows or glass. */
  readonly software: boolean;
  /** The player asked for less motion: draw a still scene. */
  readonly still: boolean;
  /** Draw one more frame after a change from outside. */
  readonly redraw: () => void;
}
export interface StageContent {
  readonly object: THREE.Object3D;
  /** Called for every frame with the time since the scene began. */
  readonly update?: (seconds: number, delta: number) => void;
  /** Called after a frame has been drawn, for what lies flat over it. */
  readonly after?: () => void;
  readonly dispose?: () => void;
  /** Called with what was clicked, nearest first. */
  readonly onClick?: (hits: THREE.Intersection[], ray: THREE.Ray) => void;
  /** A press on an object that wants to be dragged itself: return true to take it over. */
  readonly onGrab?: (hits: THREE.Intersection[]) => boolean;
  readonly onDrag?: (ray: THREE.Ray) => void;
  readonly onDrop?: () => void;
}
export interface StageView {
  /** Camera distance and height as seen from the target. */
  readonly position: readonly [number, number, number];
  readonly target?: readonly [number, number, number];
  readonly fov?: number;
  /** How far the scene may be turned by hand, in radians: [left, right], [up, down]. */
  readonly yaw?: readonly [number, number];
  readonly pitch?: readonly [number, number];
}
export interface Stage3DProps {
  /** Builds the scene. Whenever `scene` changes it is built again, with the same renderer and camera. */
  readonly build: (tools: StageTools) => StageContent;
  readonly scene: string;
  readonly view: StageView;
  readonly label: string;
  /** Turns by itself at this many radians a second until touched. */
  readonly spin?: number;
  readonly draggable?: boolean;
  readonly className?: string;
  /** Shown where WebGL is not available. */
  readonly fallback?: ReactNode;
  readonly testId?: string;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** True when WebGL is served by a CPU rasteriser; asked once. */
let software: boolean | null = null;
function isSoftware(renderer: THREE.WebGLRenderer): boolean {
  if (software !== null) return software;
  const gl = renderer.getContext();
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  software = /swiftshader|llvmpipe|softpipe|software/i.test(String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)));
  return software;
}

/** Free every geometry, material and texture under an object. */
export function disposeTree(root: THREE.Object3D): void {
  const done = new Set<unknown>();
  const once = (thing: { dispose: () => void }) => {
    if (!done.has(thing)) thing.dispose();
    done.add(thing);
  };
  root.traverse((node) => {
    const mesh = node as Partial<THREE.Mesh>;
    if (mesh.geometry) once(mesh.geometry);
    for (const material of mesh.material ? (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) : []) {
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) once(value);
      once(material);
    }
    if (node instanceof THREE.InstancedMesh) node.dispose();
    if (node instanceof THREE.Light && "dispose" in node) (node as THREE.DirectionalLight).dispose();
  });
}

export function Stage3D({ build, scene: name, view, label, spin = 0, draggable = true, className, fallback, testId = "stage-3d" }: Stage3DProps) {
  const host = useRef<HTMLDivElement>(null);
  const [missing, setMissing] = useState(false);
  const latest = useRef({ build, spin, draggable, view });
  latest.current = { build, spin, draggable, view };
  const nudge = useRef<((dx: number, dy: number) => void) | null>(null);
  /** Swap what is on the stage; null once the stage is gone. */
  const show = useRef<(() => void) | null>(null);

  useEffect(() => {
    const box = host.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
    } catch {
      setMissing(true);
      return;
    }
    const cpu = isSoftware(renderer);
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.domElement.setAttribute("aria-hidden", "true");
    renderer.domElement.className = "absolute inset-0 size-full";
    box.prepend(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(latest.current.view.fov ?? 35, 1, 0.05, 200);
    scene.add(camera);
    let dirty = true;
    const redraw = () => {
      dirty = true;
    };
    // Everything a scene adds, lights included, hangs on one root, so that it can be taken away again.
    let root = new THREE.Group();
    let content: StageContent = { object: root };
    const clear = () => {
      content.dispose?.();
      scene.remove(root);
      disposeTree(root);
    };
    const goal = new THREE.Vector3();
    const start = new THREE.Spherical();
    show.current = () => {
      clear();
      goal.set(...(latest.current.view.target ?? [0, 0, 0]));
      start.setFromVector3(new THREE.Vector3(...latest.current.view.position));
      root = new THREE.Group();
      scene.add(root);
      content = latest.current.build({ renderer, scene: root, camera, software: cpu, still, redraw });
      root.add(content.object);
      if (still) content.update?.(0, 0);
      dirty = true;
    };

    // ---- the camera circles its target; dragging adds to the angles and lets go with a little momentum
    const { yaw = [-Infinity, Infinity], pitch = [-1.2, 1.2] } = latest.current.view;
    let [turn, tilt, turnSpeed, tiltSpeed] = [0, 0, 0, 0];
    let touched = false;
    const place = () => {
      const s = new THREE.Spherical(start.radius, clamp(start.phi - tilt, 0.05, Math.PI - 0.05), start.theta - turn);
      camera.position.setFromSpherical(s).add(goal);
      camera.lookAt(goal);
      camera.updateMatrixWorld();
    };
    const move = (dx: number, dy: number) => {
      turn = clamp(turn + dx, yaw[0], yaw[1]);
      tilt = clamp(tilt + dy, pitch[0], pitch[1]);
      dirty = true;
    };
    nudge.current = (dx, dy) => {
      touched = true;
      move(dx, dy);
    };

    const raycaster = new THREE.Raycaster();
    const aim = (e: PointerEvent) => {
      const r = renderer.domElement.getBoundingClientRect();
      raycaster.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), camera);
      return raycaster;
    };
    let grip: { id: number; x: number; y: number; moved: number; object: boolean } | null = null;
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || grip) return;
      const object = content.onGrab?.(aim(e).intersectObject(content.object, true)) ?? false;
      grip = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0, object };
      if (object) box.setPointerCapture(e.pointerId);
      [turnSpeed, tiltSpeed] = [0, 0];
    };
    const drag = (e: PointerEvent) => {
      if (!grip || e.pointerId !== grip.id) return;
      const [dx, dy] = [e.clientX - grip.x, e.clientY - grip.y];
      grip.moved += Math.hypot(dx, dy);
      [grip.x, grip.y] = [e.clientX, e.clientY];
      if (grip.object) {
        content.onDrag?.(aim(e).ray);
        dirty = true;
      } else if (latest.current.draggable && grip.moved > 4) {
        if (!box.hasPointerCapture(e.pointerId)) box.setPointerCapture(e.pointerId);
        touched = true;
        [turnSpeed, tiltSpeed] = [dx * 0.0085, dy * 0.006];
        move(turnSpeed, tiltSpeed);
      }
    };
    const up = (e: PointerEvent) => {
      if (!grip || e.pointerId !== grip.id) return;
      if (grip.object) content.onDrop?.();
      if (grip.moved <= 4 && content.onClick) {
        content.onClick(aim(e).intersectObject(content.object, true), raycaster.ray);
        dirty = true;
      }
      grip = null;
    };
    box.addEventListener("pointerdown", down);
    box.addEventListener("pointermove", drag);
    box.addEventListener("pointerup", up);
    box.addEventListener("pointercancel", up);

    const resize = () => {
      const { clientWidth: w, clientHeight: h } = box;
      if (w === 0 || h === 0) return;
      renderer.setPixelRatio(cpu ? 1 : Math.min(window.devicePixelRatio, 2));
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      // A tall box sees as much from side to side as a square one does.
      const fov = latest.current.view.fov ?? 35;
      camera.fov = w < h ? (Math.atan(Math.tan((fov * Math.PI) / 360) * (h / w)) * 360) / Math.PI : fov;
      camera.updateProjectionMatrix();
      dirty = true;
    };
    const observer = new ResizeObserver(resize);
    observer.observe(box);
    resize();

    // ---- frames are drawn only while the scene can be seen
    let visible = true;
    const watcher = typeof IntersectionObserver === "function" ? new IntersectionObserver(([entry]) => (visible = entry?.isIntersecting ?? true)) : null;
    watcher?.observe(box);
    let [frame, before, clock] = [0, performance.now(), 0];
    const slow = cpu ? 1000 / 24 : 0;
    const paint = (now: number) => {
      frame = requestAnimationFrame(paint);
      if (!visible || document.hidden) {
        before = now;
        return;
      }
      if (now - before < slow) return;
      const delta = Math.min(0.05, (now - before) / 1000);
      before = now;
      if (!still) {
        clock += delta;
        content.update?.(clock, delta);
        if (!touched && latest.current.spin && !grip) move(latest.current.spin * delta, 0);
        if (!grip && Math.abs(turnSpeed) + Math.abs(tiltSpeed) > 1e-4) {
          const keep = Math.exp(-delta * 4.5);
          move(turnSpeed, tiltSpeed);
          [turnSpeed, tiltSpeed] = [turnSpeed * keep, tiltSpeed * keep];
        }
      }
      if (!dirty && (still || !content.update)) return;
      place();
      renderer.render(scene, camera);
      content.after?.();
      dirty = false;
    };
    frame = requestAnimationFrame(paint);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      watcher?.disconnect();
      nudge.current = null;
      show.current = null;
      for (const [type, handler] of [["pointerdown", down], ["pointermove", drag], ["pointerup", up], ["pointercancel", up]] as const) box.removeEventListener(type, handler);
      clear();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, []);

  useEffect(() => show.current?.(), [name]);

  if (missing) return <div className={cx("relative grid place-items-center", className)} role="img" aria-label={label} data-testid={`${testId}-missing`}>{fallback}</div>;
  return (
    <div
      ref={host}
      className={cx("relative overflow-hidden", draggable && "cursor-grab touch-pan-y active:cursor-grabbing", className)}
      role="img"
      aria-label={label}
      tabIndex={draggable ? 0 : undefined}
      onKeyDown={(e) => {
        const step = { ArrowLeft: [-0.2, 0], ArrowRight: [0.2, 0], ArrowUp: [0, -0.12], ArrowDown: [0, 0.12] }[e.key];
        if (!step || !draggable) return;
        e.preventDefault();
        nudge.current?.(step[0]!, step[1]!);
      }}
      data-testid={testId}
    />
  );
}
