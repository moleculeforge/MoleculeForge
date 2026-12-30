/**
 * 3D molecular viewer and builder surface (Three.js). Atoms and bonds are GPU-instanced, so thousands
 * of atoms render at interactive frame rates; frames render on demand and continuously only while
 * something animates (halo pulse, vibration). Picking uses instance ids: the nearest atom or bond
 * under the pointer, with the side of the atom that was hit (where the builder grows a new bond).
 * For building it can highlight what the pointer is over, preview the atom a click would add, and
 * let a drag move atoms instead of turning the view.
 */
import { type KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { cx } from "@/design-system/primitives";
import type { Molecule } from "@/ipc/schema";
import { CPK_FALLBACK } from "@/lib/chemistry";
import { formulaOf } from "@/lib/molecule";
import { keepCtrlWheel } from "@/lib/wheel";
import { useApp } from "@/state/app";
import {
  atomRadii, bondLines, type BondLine, detailFor, displacedPositions, FACETS, type Mark, placeAtoms, placeBonds, placeMarks, type RenderStyle, restPositions, swingOf, withRoom,
} from "./structureMeshes";
import { viewKey } from "./viewKeys";

export type { RenderStyle } from "./structureMeshes";

/** A triangle mesh drawn with the molecule: an orbital lobe, a density surface, a mapped potential. */
export interface ViewerSurface {
  id: string;
  /** xyz per vertex, three vertices per triangle, Å. */
  positions: Float32Array;
  normals: Float32Array;
  /** Per-vertex colours (linear RGB, 0–1); otherwise the single `color`. */
  colors?: Float32Array;
  color?: string;
  opacity?: number;
  wireframe?: boolean;
}

type V3 = [number, number, number];

/** Where an atom was hit: the point on its sphere and the unit direction to it from the centre. */
export interface AtomPick {
  point: V3;
  normal: V3;
}

export type HoverTarget = { kind: "atom"; index: number; pick: AtomPick } | { kind: "bond"; index: number } | null;

/** A drag with the move tool, measured from where it started: a shift in Å, or a turn (radians)
 * about an axis through the moving atoms' centre. */
export type DragMotion = { kind: "translate"; delta: V3 } | { kind: "rotate"; axis: V3; angle: number };

export interface Viewer3DProps {
  molecule: Molecule;
  selectedAtoms?: number[];
  errorAtoms?: Set<number>;
  warningAtoms?: Set<number>;
  style?: RenderStyle;
  /** Normal-mode displacement vectors (Å, per atom) to animate, or null. */
  vibration?: number[][] | null;
  /** Isosurfaces to draw around the atoms. */
  surfaces?: readonly ViewerSurface[];
  onAtomClick?: (index: number, event: MouseEvent, pick: AtomPick) => void;
  onBondClick?: (index: number, event: MouseEvent) => void;
  onBackgroundClick?: (point: [number, number, number], event: MouseEvent) => void;
  /** The atom or bond under the pointer (null: nothing), as the pointer moves. */
  onHover?: (target: HoverTarget) => void;
  /** Highlight the atom or bond under the pointer (the editing tools). */
  hoverHighlight?: boolean;
  /** How far beside an atom or bond a fingertip may land, in pixels, and still mean it (0: it has to hit, as a mouse does). */
  fingerReach?: number;
  /** A translucent preview of the atom (element `el`) and bond the next click would add. */
  ghost?: { from: V3; to: V3; el: string } | null;
  /** Start dragging atoms rather than turning the view: the atoms a drag on atom `index` moves,
   * or null to turn the view as usual. Shift-drag turns the atoms instead of shifting them. */
  onDragStart?: (index: number, event: PointerEvent) => number[] | null;
  onDrag?: (motion: DragMotion, event: PointerEvent) => void;
  onDragEnd?: (moved: boolean) => void;
  /** CSS cursor over empty space; over an atom or bond with `hoverHighlight` the cursor is a pointer. */
  cursor?: string;
  className?: string;
  testId?: string;
  fitKey?: string;
  /** Formula for the accessible name; the editor passes the live one (implicit hydrogens included). */
  formula?: string;
  /** Called with a handle once the scene exists and with null after it has been disposed of (GameSimulationBridge). */
  onReady?: (handle: ViewerHandle | null) => void;
}

/** What other parts of the app may do with a running viewer. */
export interface ViewerHandle {
  readonly canvas: HTMLCanvasElement;
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  /** WebGL runs on the CPU here: expensive materials should be avoided. */
  readonly software: boolean;
  /** Where a point (Å) appears on the canvas, in CSS pixels, and how many pixels one Å covers there; null behind the camera. */
  project: (point: readonly [number, number, number]) => { x: number; y: number; scale: number } | null;
  /** The direction from the structure towards whoever looks at it (a unit vector). */
  toEye: () => [number, number, number];
  /** Replace the atoms' and bonds' material (null: the default one). The viewer disposes of it. */
  setMaterials: (materials: { atoms: THREE.Material; bonds: THREE.Material } | null) => void;
  requestRender: () => void;
}

/** See the development hook in the scene setup. */
interface DevViewerHook {
  project: (atom: number) => { x: number; y: number } | null;
  hit: (x: number, y: number) => { kind: "atom" | "bond"; index: number } | null;
  elements: () => string[];
  /** What this view holds on the graphics card, so a test can see that building and clearing leaks nothing. */
  resources: () => { geometries: number; textures: number; programs: number };
}

/** The marks round atoms with an issue pulse this long when they appear, then stay steady: anything that
 * moves by itself for longer than five seconds needs a way to stop it (WCAG 2.2.2). */
const PULSE_MS = 4500;
const HALO_OPACITY = 0.32;
/** How long a lost graphics context may stay lost before the view starts a new one. */
const CONTEXT_WAIT_MS = 2000;
const CONTEXT_RESTARTS = 3;

function cssColor(variable: string): THREE.Color {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(variable).trim();
  const color = new THREE.Color();
  color.setStyle(`hsl(${raw.split(" ").join(", ")})`);
  return color;
}

/** True when WebGL is served by a CPU rasteriser (SwiftShader, llvmpipe, softpipe). */
function softwareRenderer(): boolean {
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return false;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return /swiftshader|llvmpipe|softpipe|software/i.test(name);
  } catch {
    return false;
  }
}

/** Dispose of a material and the textures only it uses. */
function disposeMaterial(material: THREE.Material): void {
  for (const value of Object.values(material)) if (value instanceof THREE.Texture && value !== (material as THREE.MeshStandardMaterial).envMap) value.dispose();
  material.dispose();
}

/** Stretch a unit cylinder (height along y) between two points with the given radius. */
function placeCylinder(mesh: THREE.Mesh, a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }, radius: number): void {
  const from = new THREE.Vector3(a.x, a.y, a.z);
  const to = new THREE.Vector3(b.x, b.y, b.z);
  const dir = to.clone().sub(from);
  const length = dir.length();
  mesh.position.copy(from).add(to).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), length > 1e-9 ? dir.normalize() : new THREE.Vector3(0, 1, 0));
  mesh.scale.set(radius, length, radius);
}

/**
 * The 3D view. A graphics driver that restarts takes the view's context with it: usually it comes back and the
 * picture is drawn again; when it does not, the view starts over with a new one.
 */
export function Viewer3D(props: Viewer3DProps) {
  const [starts, setStarts] = useState(0);
  return <View key={starts} {...props} onContextGone={starts < CONTEXT_RESTARTS ? () => setStarts(starts + 1) : undefined} />;
}

const NO_ATOMS: number[] = [];

function View({
  molecule,
  selectedAtoms = NO_ATOMS,
  errorAtoms,
  warningAtoms,
  style = "ball-and-stick",
  vibration = null,
  surfaces,
  onAtomClick,
  onBondClick,
  onBackgroundClick,
  onHover,
  hoverHighlight = false,
  fingerReach = 0,
  ghost = null,
  onDragStart,
  onDrag,
  onDragEnd,
  cursor = "default",
  className,
  testId = "viewer-3d",
  fitKey,
  formula,
  onReady,
  onContextGone,
}: Viewer3DProps & { onContextGone?: () => void }) {
  const { t } = useTranslation();
  const theme = useApp((s) => s.theme);
  const elements = useApp((s) => s.elements);
  const host = useRef<HTMLDivElement>(null);
  // A touchpad pinch (Ctrl + wheel) zooms the structure, not the whole window.
  useEffect(() => (host.current ? keepCtrlWheel(host.current) : undefined), []);
  const keysHelp = useId();
  /** Fits this view to the structure (Shift F fits every view through the "mf:fit3d" event; 0 or Home only this one). */
  const fitRef = useRef<(() => void) | null>(null);
  const [webglMissing, setWebglMissing] = useState(false);
  const three = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    atoms: THREE.InstancedMesh;
    bonds: THREE.InstancedMesh;
    halos: THREE.InstancedMesh;
    selection: THREE.InstancedMesh;
    hover: { atom: THREE.Mesh; bond: THREE.Mesh };
    ghost: { atom: THREE.Mesh; bond: THREE.Mesh };
    /** Forget what the pointer is over (the molecule changed under it, or the tool did). */
    resetHover: () => void;
    requestRender: () => void;
    /** The processor draws the view, not a GPU. */
    software: boolean;
    /** `pulseUntil`: when the marks stop pulsing (the clock of requestAnimationFrame); `swing`: see swingOf. */
    animating: { halos: boolean; pulseUntil: number; vibration: boolean; swing: number };
    /** What is drawn round the atoms' positions; see structureMeshes.ts. */
    drawn: { radii: number[]; lines: BondLine[]; halos: Mark[]; selection: Mark[] };
    dispose: () => void;
  } | null>(null);
  const latest = useRef({ molecule, onAtomClick, onBondClick, onBackgroundClick, onHover, hoverHighlight, fingerReach, onDragStart, onDrag, onDragEnd, cursor, vibration, testId, onReady, onContextGone });
  latest.current = { molecule, onAtomClick, onBondClick, onBackgroundClick, onHover, hoverHighlight, fingerReach, onDragStart, onDrag, onDragEnd, cursor, vibration, testId, onReady, onContextGone };

  const cpk = useMemo(() => {
    const map = new Map<string, string>();
    for (const el of elements) map.set(el.symbol, el.cpkColorHex);
    return (symbol: string) => map.get(symbol) ?? CPK_FALLBACK[symbol] ?? "#ff1493";
  }, [elements]);
  const radii = useMemo(() => {
    const vdw = new Map(elements.map((el) => [el.symbol, el.radiusVanDerWaals.value]));
    // An element without a measured radius counts as 2 Å, as in the engine's surface areas.
    return atomRadii(molecule, style, (symbol) => (vdw.get(symbol) ?? 200) / 100);
  }, [molecule, style, elements]);

  // ---- scene setup (once)
  useEffect(() => {
    const container = host.current!;
    let renderer: THREE.WebGLRenderer;
    const software = softwareRenderer();
    try {
      // Multisampling is nearly free on a GPU but costs several times the frame time when WebGL
      // falls back to a CPU rasteriser (no GPU driver, virtual machines).
      renderer = new THREE.WebGLRenderer({ antialias: !software, alpha: false, powerPreference: "high-performance" });
    } catch {
      container.dataset.webgl = "unavailable";
      setWebglMissing(true);
      return;
    }
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(renderer.domElement);
    renderer.domElement.setAttribute("aria-hidden", "true");
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 2000);
    camera.position.set(0, 0, 12);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.12;
    controls.rotateSpeed = 0.8;
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 1.25));
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(4, 6, 8);
    camera.add(key);
    const rim = new THREE.DirectionalLight(0xffffff, 0.5);
    rim.position.set(-6, -2, -4);
    camera.add(rim);
    scene.add(camera);

    const make = (geometry: THREE.BufferGeometry, material: THREE.Material, capacity: number) => {
      const mesh = new THREE.InstancedMesh(geometry, material, capacity);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false;
      scene.add(mesh);
      return mesh;
    };
    const atoms = make(new THREE.SphereGeometry(1, 32, 20), new THREE.MeshStandardMaterial({ roughness: 0.42, metalness: 0.04 }), 64);
    const bonds = make(new THREE.CylinderGeometry(1, 1, 1, 18, 1, false), new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.03 }), 128);
    const halos = make(new THREE.SphereGeometry(1, 24, 16), new THREE.MeshBasicMaterial({ transparent: true, opacity: HALO_OPACITY, depthWrite: false }), 16);
    const selection = make(new THREE.SphereGeometry(1, 24, 16), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.28, depthWrite: false }), 16);
    const overlay = (geometry: THREE.BufferGeometry, opacity: number) => {
      const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ transparent: true, opacity, depthWrite: false }));
      mesh.visible = false;
      mesh.renderOrder = 3;
      scene.add(mesh);
      return mesh;
    };
    const hover = { atom: overlay(new THREE.SphereGeometry(1, 24, 16), 0.3), bond: overlay(new THREE.CylinderGeometry(1, 1, 1, 14), 0.3) };
    const ghost = { atom: overlay(new THREE.SphereGeometry(1, 24, 16), 0.42), bond: overlay(new THREE.CylinderGeometry(1, 1, 1, 12), 0.42) };

    let frame = 0;
    let dirty = true;
    const animating = { halos: false, pulseUntil: 0, vibration: false, swing: 0 };
    const requestRender = () => {
      dirty = true;
    };
    const tick = (time: number) => {
      frame = requestAnimationFrame(tick);
      const moving = controls.update();
      if (animating.halos) {
        animating.halos = time < animating.pulseUntil;
        (halos.material as THREE.MeshBasicMaterial).opacity = animating.halos ? 0.22 + 0.14 * (0.5 + 0.5 * Math.sin(time / 260)) : HALO_OPACITY;
        dirty = true;
      }
      if (animating.vibration) {
        vibrate(time);
        dirty = true;
      }
      if (dirty || moving) {
        renderer.render(scene, camera);
        dirty = false;
      }
    };
    frame = requestAnimationFrame(tick);
    controls.addEventListener("change", requestRender);

    const resize = () => {
      const { clientWidth: w, clientHeight: h } = container;
      if (w === 0 || h === 0) return;
      renderer.setPixelRatio(software ? 1 : Math.min(window.devicePixelRatio, 2)); // follows the window to another screen
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = "100%";
      renderer.domElement.style.height = "100%";
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      requestRender();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();

    // A lost context leaves the canvas blank. Three.js takes a restored one up again, but only draws on request.
    let waiting = 0;
    const onContextLost = () => {
      waiting = window.setTimeout(() => latest.current.onContextGone?.(), CONTEXT_WAIT_MS);
    };
    const onContextRestored = () => {
      window.clearTimeout(waiting);
      requestRender();
    };
    renderer.domElement.addEventListener("webglcontextlost", onContextLost);
    renderer.domElement.addEventListener("webglcontextrestored", onContextRestored);

    // Picking: the nearest atom or bond under the pointer. The meshes are read from the current state:
    // a growing molecule replaces them with larger ones.
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    type Hit = { kind: "atom"; index: number; pick: AtomPick } | { kind: "bond"; index: number } | null;
    const aim = (e: { clientX: number; clientY: number }) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(pointer, camera);
    };
    const pick = (e: { clientX: number; clientY: number }): Hit => {
      const state = three.current;
      if (!state) return null;
      aim(e);
      const hits = [...raycaster.intersectObject(state.atoms, false), ...raycaster.intersectObject(state.bonds, false)]
        .filter((h) => h.instanceId !== undefined)
        .sort((x, y) => x.distance - y.distance);
      const hit = hits[0];
      if (!hit) return null;
      if (hit.object === state.atoms) {
        const a = latest.current.molecule.atoms[hit.instanceId!];
        if (!a) return null;
        const normal = hit.point.clone().sub(new THREE.Vector3(a.x, a.y, a.z)).normalize();
        return { kind: "atom", index: hit.instanceId!, pick: { point: [hit.point.x, hit.point.y, hit.point.z], normal: [normal.x, normal.y, normal.z] } };
      }
      const line = state.drawn.lines[Math.floor(hit.instanceId! / 2)];
      return line ? { kind: "bond", index: line.bond } : null;
    };
    /** What a fingertip that hit nothing was meant for: the closest atom within `reach` pixels of it, or else the closest bond. */
    const beside = (e: { clientX: number; clientY: number }, reach: number): Hit => {
      const { atoms, bonds } = latest.current.molecule;
      const rect = renderer.domElement.getBoundingClientRect();
      const finger = new THREE.Vector3(e.clientX - rect.left, e.clientY - rect.top, 0);
      const at = atoms.map((a) => {
        const v = new THREE.Vector3(a.x, a.y, a.z).project(camera);
        return new THREE.Vector3(((v.x + 1) / 2) * rect.width, ((1 - v.y) / 2) * rect.height, 0);
      });
      const closest = (distances: number[]) => {
        const least = Math.min(...distances);
        return least <= reach ? distances.indexOf(least) : -1;
      };
      const atom = closest(at.map((p) => p.distanceTo(finger)));
      const a = atoms[atom];
      if (a) {
        aim(e);
        const centre = new THREE.Vector3(a.x, a.y, a.z);
        const point = raycaster.ray.closestPointToPoint(centre, new THREE.Vector3());
        const normal = point.clone().sub(centre).normalize();
        return { kind: "atom", index: atom, pick: { point: [point.x, point.y, point.z], normal: [normal.x, normal.y, normal.z] } };
      }
      const bond = closest(bonds.map((b) => new THREE.Line3(at[b.a], at[b.b]).closestPointToPoint(finger, true, new THREE.Vector3()).distanceTo(finger)));
      return bond < 0 ? null : { kind: "bond", index: bond };
    };
    const viewPlaneThrough = (p: THREE.Vector3) =>
      new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()).negate(), p);

    // Development builds only (the end-to-end tests): where an atom is on screen, and what a click
    // at a point would hit, so that a test can click a particular atom.
    const devHooks = import.meta.env.DEV ? ((window as unknown as { __mfViewers?: Record<string, DevViewerHook> }).__mfViewers ??= {}) : null;
    const hookId = latest.current.testId;
    if (devHooks) {
      devHooks[hookId] = {
        project: (i) => {
          const a = latest.current.molecule.atoms[i];
          if (!a) return null;
          const v = new THREE.Vector3(a.x, a.y, a.z).project(camera);
          const r = renderer.domElement.getBoundingClientRect();
          return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
        },
        hit: (x, y) => {
          const h = pick({ clientX: x, clientY: y });
          return h ? { kind: h.kind, index: h.index } : null;
        },
        elements: () => latest.current.molecule.atoms.map((a) => a.el),
        resources: () => ({ geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures, programs: renderer.info.programs?.length ?? 0 }),
      };
    }

    // Hover: one pick per frame at most.
    let hovered: Hit = null;
    let hoverFrame = 0;
    const showHover = (hit: Hit) => {
      const state = three.current;
      if (!state) return;
      const on = latest.current.hoverHighlight;
      const mol = latest.current.molecule;
      state.hover.atom.visible = Boolean(on && hit?.kind === "atom");
      state.hover.bond.visible = Boolean(on && hit?.kind === "bond");
      if (on && hit?.kind === "atom") {
        const a = mol.atoms[hit.index]!;
        state.hover.atom.position.set(a.x, a.y, a.z);
        state.hover.atom.scale.setScalar((state.drawn.radii[hit.index] ?? 0.3) * 1.35 + 0.1);
      } else if (on && hit?.kind === "bond") {
        const b = mol.bonds[hit.index]!;
        placeCylinder(state.hover.bond, mol.atoms[b.a]!, mol.atoms[b.b]!, 0.2);
      }
      renderer.domElement.style.cursor = on && hit ? "pointer" : latest.current.cursor;
      state.requestRender();
    };
    const onMove = (e: PointerEvent) => {
      if (drag) return void dragMove(e);
      if (e.buttons !== 0 || (!latest.current.hoverHighlight && !latest.current.onHover)) return;
      cancelAnimationFrame(hoverFrame);
      hoverFrame = requestAnimationFrame(() => {
        const hit = pick(e);
        const same = hit?.kind === hovered?.kind && hit?.index === hovered?.index;
        hovered = hit;
        if (!same) showHover(hit);
        latest.current.onHover?.(hit);
      });
    };
    const onLeave = () => {
      cancelAnimationFrame(hoverFrame);
      if (hovered) {
        hovered = null;
        showHover(null);
        latest.current.onHover?.(null);
      }
    };
    const resetHover = () => {
      cancelAnimationFrame(hoverFrame);
      hovered = null;
      hover.atom.visible = false;
      hover.bond.visible = false;
      renderer.domElement.style.cursor = latest.current.cursor;
    };

    // Dragging atoms (the move tool). Runs in the capture phase, before the orbit controls see the
    // pointer, so that a drag that moves atoms never also turns the view.
    let drag: { id: number; x: number; y: number; plane: THREE.Plane; start: THREE.Vector3; moved: boolean } | null = null;
    const onDownCapture = (e: PointerEvent) => {
      downAt = { x: e.clientX, y: e.clientY };
      if (e.button !== 0 || !latest.current.onDragStart) return;
      const hit = pick(e);
      if (hit?.kind !== "atom") return;
      const atoms = latest.current.onDragStart(hit.index, e);
      if (!atoms?.length) return;
      const a = latest.current.molecule.atoms[hit.index]!;
      const plane = viewPlaneThrough(new THREE.Vector3(a.x, a.y, a.z));
      const start = new THREE.Vector3();
      if (!raycaster.ray.intersectPlane(plane, start)) return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, plane, start, moved: false };
      controls.enabled = false;
      renderer.domElement.setPointerCapture(e.pointerId);
      e.stopImmediatePropagation();
    };
    const dragMove = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 3) return;
      drag.moved = true;
      if (e.shiftKey) {
        // A trackball turn: dragging right turns the near side right (about the view's up axis),
        // dragging down turns it down (about the view's right axis).
        const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
        const axis = up.multiplyScalar(dx).add(right.multiplyScalar(dy));
        if (axis.lengthSq() < 1e-9) return;
        axis.normalize();
        latest.current.onDrag?.({ kind: "rotate", axis: [axis.x, axis.y, axis.z], angle: Math.hypot(dx, dy) * 0.01 }, e);
      } else {
        aim(e);
        const now = new THREE.Vector3();
        if (!raycaster.ray.intersectPlane(drag.plane, now)) return;
        const delta = now.sub(drag.start);
        latest.current.onDrag?.({ kind: "translate", delta: [delta.x, delta.y, delta.z] }, e);
      }
    };
    const endDrag = (cancelled: boolean) => {
      if (!drag) return false;
      const moved = drag.moved && !cancelled;
      if (renderer.domElement.hasPointerCapture(drag.id)) renderer.domElement.releasePointerCapture(drag.id);
      drag = null;
      controls.enabled = true;
      latest.current.onDragEnd?.(moved);
      return moved;
    };

    // Clicks: a press and release within a few pixels.
    let downAt = { x: 0, y: 0 };
    const onUp = (e: PointerEvent) => {
      if (drag && e.pointerId === drag.id && endDrag(false)) return;
      const reach = e.pointerType === "touch" ? latest.current.fingerReach : 0;
      if (Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > Math.max(4, reach / 2) || e.button !== 0) return;
      const hit = pick(e) ?? (reach > 0 ? beside(e, reach) : null);
      if (hit?.kind === "atom") latest.current.onAtomClick?.(hit.index, e, hit.pick);
      else if (hit?.kind === "bond" && latest.current.onBondClick) latest.current.onBondClick(hit.index, e);
      else if (!hit && latest.current.onBackgroundClick) {
        aim(e);
        const point = new THREE.Vector3();
        if (raycaster.ray.intersectPlane(viewPlaneThrough(controls.target), point)) latest.current.onBackgroundClick([point.x, point.y, point.z], e);
      }
    };
    const onCancel = () => endDrag(true);
    renderer.domElement.addEventListener("pointerdown", onDownCapture, { capture: true });
    renderer.domElement.addEventListener("pointermove", onMove);
    renderer.domElement.addEventListener("pointerup", onUp);
    renderer.domElement.addEventListener("pointercancel", onCancel);
    renderer.domElement.addEventListener("pointerleave", onLeave);

    /** One frame of the vibration: the atoms along the mode's displacements, with their bonds and marks. */
    function vibrate(time: number) {
      const state = three.current;
      const { molecule: mol, vibration: mode } = latest.current;
      if (!state || !mode) return;
      const at = displacedPositions(restPositions(mol), mode, Math.sin(time / 140) * state.animating.swing);
      placeAtoms(state.atoms, state.drawn.radii, at);
      placeBonds(state.bonds, state.drawn.lines, at);
      placeMarks(state.halos, state.drawn.halos, at);
      placeMarks(state.selection, state.drawn.selection, at);
    }

    const plain = { atoms: atoms.material as THREE.Material, bonds: bonds.material as THREE.Material };
    const setMaterials: ViewerHandle["setMaterials"] = (materials) => {
      const state = three.current;
      if (!state) return;
      for (const key of ["atoms", "bonds"] as const) {
        const previous = state[key].material as THREE.Material;
        state[key].material = materials?.[key] ?? plain[key];
        if (previous !== plain[key] && previous !== state[key].material) disposeMaterial(previous);
      }
      requestRender();
    };
    const project: ViewerHandle["project"] = ([x, y, z]) => {
      const p = new THREE.Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse);
      const depth = -p.z;
      if (depth <= camera.near) return null;
      const { clientWidth: w, clientHeight: h } = container;
      p.applyMatrix4(camera.projectionMatrix);
      return { x: ((p.x + 1) / 2) * w, y: ((1 - p.y) / 2) * h, scale: h / (2 * depth * Math.tan((camera.fov * Math.PI) / 360)) };
    };

    three.current = {
      renderer, scene, camera, controls, atoms, bonds, halos, selection, hover, ghost, resetHover, requestRender, software, animating,
      drawn: { radii: [], lines: [], halos: [], selection: [] },
      dispose: () => {
        cancelAnimationFrame(frame);
        cancelAnimationFrame(hoverFrame);
        window.clearTimeout(waiting);
        observer.disconnect();
        renderer.domElement.removeEventListener("webglcontextlost", onContextLost);
        renderer.domElement.removeEventListener("webglcontextrestored", onContextRestored);
        renderer.domElement.removeEventListener("pointerdown", onDownCapture, { capture: true });
        renderer.domElement.removeEventListener("pointermove", onMove);
        renderer.domElement.removeEventListener("pointerup", onUp);
        renderer.domElement.removeEventListener("pointercancel", onCancel);
        renderer.domElement.removeEventListener("pointerleave", onLeave);
        controls.dispose();
        setMaterials(null);
        const state = three.current;
        const meshes: THREE.Mesh[] = state
          ? [state.atoms, state.bonds, state.halos, state.selection, state.hover.atom, state.hover.bond, state.ghost.atom, state.ghost.bond]
          : [atoms, bonds, halos, selection, hover.atom, hover.bond, ghost.atom, ghost.bond];
        for (const mesh of meshes) {
          mesh.geometry.dispose();
          (mesh.material as THREE.Material).dispose();
          if (mesh instanceof THREE.InstancedMesh) mesh.dispose();
        }
        renderer.dispose();
        // A browser keeps few contexts at a time (Chromium 16): give this one back now, not when it is collected.
        renderer.forceContextLoss();
        renderer.domElement.remove();
        if (devHooks) delete devHooks[hookId];
      },
    };
    const toEye = (): [number, number, number] => camera.position.clone().sub(controls.target).normalize().toArray();
    latest.current.onReady?.({ canvas: renderer.domElement, renderer, scene, software, project, toEye, setMaterials, requestRender });
    return () => {
      three.current?.dispose();
      three.current = null;
      latest.current.onReady?.(null);
    };
  }, []);

  // ---- theme
  useEffect(() => {
    const state = three.current;
    if (!state) return;
    state.scene.background = cssColor("--viewport-bg");
    (state.halos.material as THREE.MeshBasicMaterial).color = cssColor("--danger");
    (state.selection.material as THREE.MeshBasicMaterial).color = cssColor("--accent");
    (state.hover.atom.material as THREE.MeshBasicMaterial).color = cssColor("--accent");
    (state.hover.bond.material as THREE.MeshBasicMaterial).color = cssColor("--accent");
    state.requestRender();
  }, [theme]);

  // ---- cursor over empty space; the highlight goes with the tool that asked for it
  useEffect(() => {
    const state = three.current;
    if (!state) return;
    state.resetHover();
    state.requestRender();
  }, [cursor, hoverHighlight]);

  // ---- preview of the atom the next click adds
  useEffect(() => {
    const state = three.current;
    if (!state) return;
    state.ghost.atom.visible = Boolean(ghost);
    state.ghost.bond.visible = Boolean(ghost);
    if (ghost) {
      const color = new THREE.Color(cpk(ghost.el));
      (state.ghost.atom.material as THREE.MeshBasicMaterial).color = color;
      (state.ghost.bond.material as THREE.MeshBasicMaterial).color = color;
      state.ghost.atom.position.set(...ghost.to);
      state.ghost.atom.scale.setScalar(ghost.el === "H" ? 0.22 : 0.3);
      placeCylinder(state.ghost.bond, { x: ghost.from[0], y: ghost.from[1], z: ghost.from[2] }, { x: ghost.to[0], y: ghost.to[1], z: ghost.to[2] }, 0.09);
    }
    state.requestRender();
  }, [ghost, cpk]);

  // ---- geometry upload
  useEffect(() => {
    const state = three.current;
    if (!state) return;
    const atoms = molecule.atoms;
    const lines = bondLines(molecule, style);
    state.drawn = { ...state.drawn, radii, lines };
    // Level of detail (`detailFor`). Bond ends are hidden inside the atom spheres, so the coarser sticks have no caps.
    const detail = detailFor(atoms.length, state.software);
    const atomMesh = (state.atoms = withRoom(state.atoms, atoms.length));
    if (atomMesh.userData.detail !== detail) {
      atomMesh.geometry.dispose();
      atomMesh.geometry = new THREE.SphereGeometry(1, ...FACETS[detail]!.ball);
      atomMesh.userData.detail = detail;
    }
    const bondMesh = (state.bonds = withRoom(state.bonds, lines.length * 2));
    if (bondMesh.userData.detail !== detail) {
      bondMesh.geometry.dispose();
      bondMesh.geometry = new THREE.CylinderGeometry(1, 1, 1, FACETS[detail]!.stick, 1, detail > 0);
      bondMesh.userData.detail = detail;
    }
    const at = restPositions(molecule);
    placeAtoms(atomMesh, radii, at);
    placeBonds(bondMesh, lines, at);
    const color = new THREE.Color();
    // Color.set converts the sRGB hex to the linear working space already (ColorManagement).
    atoms.forEach((a, i) => atomMesh.setColorAt(i, color.set(cpk(a.el))));
    lines.forEach((line, i) => {
      bondMesh.setColorAt(i * 2, color.set(cpk(atoms[line.a]!.el)));
      bondMesh.setColorAt(i * 2 + 1, color.set(cpk(atoms[line.b]!.el)));
    });
    if (atomMesh.instanceColor) atomMesh.instanceColor.needsUpdate = true;
    if (bondMesh.instanceColor) bondMesh.instanceColor.needsUpdate = true;
    // What was under the pointer may be another atom now (or gone).
    state.resetHover();
    state.requestRender();
  }, [molecule, style, radii, cpk]);

  // ---- marks: issues and the selection, a little larger than the balls of the current style
  const flagged = useRef("");
  useEffect(() => {
    const state = three.current;
    if (!state) return;
    const mark = (list: readonly number[], factor: number, extra: number): Mark[] =>
      list.filter((i) => molecule.atoms[i]).map((atom) => ({ atom, radius: (radii[atom] ?? 0.3) * factor + extra }));
    const halos = mark([...new Set([...(errorAtoms ?? []), ...(warningAtoms ?? [])])], 1.9, 0.25);
    const selection = mark(selectedAtoms, 1.45, 0.12);
    state.drawn = { ...state.drawn, halos, selection };
    state.halos = withRoom(state.halos, halos.length);
    state.selection = withRoom(state.selection, selection.length);
    const at = restPositions(molecule);
    placeMarks(state.halos, halos, at);
    placeMarks(state.selection, selection, at);
    // New issues pulse to be noticed; those already shown stay as they are.
    const key = halos.map((h) => h.atom).join(",");
    if (!key) {
      state.animating.halos = false;
    } else if (key !== flagged.current) {
      state.animating.halos = true;
      state.animating.pulseUntil = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : performance.now() + PULSE_MS;
    }
    flagged.current = key;
    state.requestRender();
  }, [molecule, radii, selectedAtoms, errorAtoms, warningAtoms]);

  // ---- vibration: started here, drawn frame by frame in the scene's loop, and put back to rest at its end
  useEffect(() => {
    const state = three.current;
    if (!state || !vibration) return;
    state.animating.vibration = true;
    state.animating.swing = swingOf(latest.current.molecule, vibration);
    return () => {
      state.animating.vibration = false;
      const at = restPositions(latest.current.molecule);
      if (state.drawn.radii.length * 3 !== at.length) return; // another structure: its own upload places it
      placeAtoms(state.atoms, state.drawn.radii, at);
      placeBonds(state.bonds, state.drawn.lines, at);
      placeMarks(state.halos, state.drawn.halos, at);
      placeMarks(state.selection, state.drawn.selection, at);
      state.requestRender();
    };
  }, [vibration]);

  // ---- isosurfaces (transparent ones are drawn after the atoms, without writing depth)
  useEffect(() => {
    const state = three.current;
    if (!state || !surfaces || surfaces.length === 0) return;
    const group = new THREE.Group();
    for (const s of surfaces) {
      if (s.positions.length === 0) continue;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(s.positions, 3));
      geometry.setAttribute("normal", new THREE.BufferAttribute(s.normals, 3));
      if (s.colors) geometry.setAttribute("color", new THREE.BufferAttribute(s.colors, 3));
      const opacity = Math.min(1, Math.max(0.05, s.opacity ?? 0.8));
      const material = new THREE.MeshStandardMaterial({
        color: s.colors ? 0xffffff : new THREE.Color(s.color ?? "#2f6fdf"),
        vertexColors: Boolean(s.colors),
        roughness: 0.38,
        metalness: 0,
        transparent: opacity < 1,
        opacity,
        depthWrite: opacity >= 1,
        side: THREE.DoubleSide,
        wireframe: s.wireframe ?? false,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = s.id;
      mesh.renderOrder = opacity < 1 ? 2 : 0;
      group.add(mesh);
    }
    state.scene.add(group);
    state.requestRender();
    return () => {
      state.scene.remove(group);
      for (const child of group.children) {
        const mesh = child as THREE.Mesh;
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
      }
      state.requestRender();
    };
  }, [surfaces]);

  /** Bring the whole structure into view, seen from `from` (a unit vector) or from where the camera is. */
  const fit = useCallback((mol: Molecule, from?: THREE.Vector3) => {
    const state = three.current;
    if (!state || mol.atoms.length === 0) return;
    const { camera, controls } = state;
    const sphere = new THREE.Box3().setFromArray(restPositions(mol)).getBoundingSphere(new THREE.Sphere());
    const dist = (Math.max(sphere.radius, 1.5) + 1.2) / Math.sin((camera.fov * Math.PI) / 360);
    const direction = from ?? camera.position.clone().sub(controls.target).normalize();
    controls.target.copy(sphere.center);
    camera.position.copy(sphere.center).addScaledVector(direction, dist);
    camera.near = Math.max(0.05, dist / 200);
    camera.far = dist * 20;
    camera.updateProjectionMatrix();
    state.requestRender();
  }, []);

  // ---- camera fit when a new molecule (or atom count change from empty) arrives
  const fitSignature = fitKey ?? `${molecule.id}:${molecule.atoms.length > 0}`;
  useEffect(() => {
    fit(latest.current.molecule);
  }, [fit, fitSignature]);

  useEffect(() => {
    const handler = () => fit(molecule, new THREE.Vector3(0, 0, 1));
    fitRef.current = handler;
    window.addEventListener("mf:fit3d", handler);
    return () => {
      fitRef.current = null;
      window.removeEventListener("mf:fit3d", handler);
    };
  }, [fit, molecule]);

  /** The keyboard's way to look round the structure: turn, zoom and fit (viewKeys.ts), as dragging and the wheel do. */
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const action = viewKey(e.nativeEvent);
    const state = three.current;
    if (!action || !state || molecule.atoms.length === 0) return;
    e.preventDefault();
    if (action.kind === "fit") {
      fitRef.current?.();
      return;
    }
    const { camera, controls } = state;
    const offset = camera.position.clone().sub(controls.target);
    if (action.kind === "turn") {
      const spherical = new THREE.Spherical().setFromVector3(offset);
      spherical.theta += action.azimuth;
      spherical.phi = THREE.MathUtils.clamp(spherical.phi + action.polar, 0.05, Math.PI - 0.05);
      offset.setFromSpherical(spherical);
    } else {
      const dist = THREE.MathUtils.clamp(offset.length() * action.factor, 1, 1000);
      offset.setLength(dist);
      camera.near = Math.max(0.05, dist / 200);
      camera.far = Math.max(camera.far, dist * 20);
      camera.updateProjectionMatrix();
    }
    camera.position.copy(controls.target).add(offset);
    camera.lookAt(controls.target);
    state.requestRender();
  };

  return (
    <div
      ref={host}
      className={cx("relative overflow-hidden bg-viewport outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent", className)}
      data-testid={testId}
      data-atoms={molecule.atoms.length}
      data-surfaces={surfaces?.length ?? 0}
      // Focusable and turned from the keyboard (onKeyDown), so a widget of its own, not a picture.
      role="application"
      tabIndex={0}
      onKeyDown={onKeyDown}
      aria-label={
        molecule.atoms.length > 0
          ? t("canvas.viewerLabel", { count: molecule.atoms.length, formula: formula || molecule.formula || formulaOf(molecule) })
          : t("canvas.viewerEmptyLabel")
      }
      aria-describedby={keysHelp}
    >
      <p id={keysHelp} className="sr-only">
        {t("canvas.viewerKeys")}
      </p>
      {webglMissing && (
        <p className="absolute inset-0 grid place-items-center p-6 text-center text-xs leading-5 text-ink-3" data-testid="webgl-missing">
          {t("canvas.webglMissing")}
        </p>
      )}
    </div>
  );
}
