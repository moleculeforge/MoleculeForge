/**
 * 3D molecular viewer and builder surface (Three.js). Atoms and bonds are GPU-instanced, so thousands
 * of atoms render at interactive frame rates; frames render on demand and continuously only while
 * something animates (halo pulse, vibration). Picking uses instance ids: the nearest atom or bond
 * under the pointer, with the side of the atom that was hit (where the builder grows a new bond).
 * For building it can highlight what the pointer is over, preview the atom a click would add, and
 * let a drag move atoms instead of turning the view.
 */
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { cx } from "@/design-system/primitives";
import type { Molecule } from "@/ipc/schema";
import { CPK_FALLBACK } from "@/lib/chemistry";
import { covalentRadius, formulaOf } from "@/lib/molecule";
import { keepCtrlWheel } from "@/lib/wheel";
import { useApp } from "@/state/app";
import { viewKey } from "./viewKeys";

export type RenderStyle = "ball-and-stick" | "spacefill" | "sticks";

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
}

/** See the development hook in the scene setup. */
interface DevViewerHook {
  project: (atom: number) => { x: number; y: number } | null;
  hit: (x: number, y: number) => { kind: "atom" | "bond"; index: number } | null;
  elements: () => string[];
}

const VDW: Record<string, number> = { H: 1.2, C: 1.7, N: 1.55, O: 1.52, F: 1.47, P: 1.8, S: 1.8, Cl: 1.75, Br: 1.85, I: 1.98 };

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

export function Viewer3D({
  molecule,
  selectedAtoms = [],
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
  ghost = null,
  onDragStart,
  onDrag,
  onDragEnd,
  cursor = "default",
  className,
  testId = "viewer-3d",
  fitKey,
  formula,
}: Viewer3DProps) {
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
    animating: { halos: boolean; vibration: boolean };
    dispose: () => void;
  } | null>(null);
  const latest = useRef({ molecule, onAtomClick, onBondClick, onBackgroundClick, onHover, hoverHighlight, onDragStart, onDrag, onDragEnd, cursor, vibration, testId });
  latest.current = { molecule, onAtomClick, onBondClick, onBackgroundClick, onHover, hoverHighlight, onDragStart, onDrag, onDragEnd, cursor, vibration, testId };

  const cpk = useMemo(() => {
    const map = new Map<string, string>();
    for (const el of elements) map.set(el.symbol, el.cpkColorHex);
    return (symbol: string) => map.get(symbol) ?? CPK_FALLBACK[symbol] ?? "#ff1493";
  }, [elements]);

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
    renderer.setPixelRatio(software ? 1 : Math.min(window.devicePixelRatio, 2));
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
    const halos = make(new THREE.SphereGeometry(1, 24, 16), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.32, depthWrite: false }), 16);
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
    const animating = { halos: false, vibration: false };
    const requestRender = () => {
      dirty = true;
    };
    const tick = (time: number) => {
      frame = requestAnimationFrame(tick);
      const moving = controls.update();
      if (animating.halos) {
        const s = 1 + 0.08 * Math.sin(time / 260);
        halos.scale.setScalar(1);
        (halos.material as THREE.MeshBasicMaterial).opacity = 0.22 + 0.14 * (0.5 + 0.5 * Math.sin(time / 260));
        halos.userData.pulse = s;
        dirty = true;
      }
      if (animating.vibration) {
        writeAtoms(time);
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
      const bond = (state.bonds.userData.bondOf as number[] | undefined)?.[hit.instanceId!];
      return bond === undefined ? null : { kind: "bond", index: bond };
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
      const radii: number[] = state.atoms.userData.radii ?? [];
      state.hover.atom.visible = Boolean(on && hit?.kind === "atom");
      state.hover.bond.visible = Boolean(on && hit?.kind === "bond");
      if (on && hit?.kind === "atom") {
        const a = mol.atoms[hit.index]!;
        state.hover.atom.position.set(a.x, a.y, a.z);
        state.hover.atom.scale.setScalar((radii[hit.index] ?? 0.3) * 1.35 + 0.1);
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
      if (Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 4 || e.button !== 0) return;
      const hit = pick(e);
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

    function writeAtoms(time: number) {
      const state = three.current;
      if (!state) return;
      const { molecule: mol, vibration: modes } = latest.current;
      const amp = modes ? Math.sin(time / 140) * 0.9 : 0;
      const m4 = new THREE.Matrix4();
      mol.atoms.forEach((a, i) => {
        const d = modes?.[i];
        const r = state.atoms.userData.radii?.[i] ?? 0.3;
        m4.makeScale(r, r, r).setPosition(a.x + (d ? d[0]! * amp : 0), a.y + (d ? d[1]! * amp : 0), a.z + (d ? d[2]! * amp : 0));
        state.atoms.setMatrixAt(i, m4);
      });
      state.atoms.instanceMatrix.needsUpdate = true;
    }

    three.current = {
      renderer, scene, camera, controls, atoms, bonds, halos, selection, hover, ghost, resetHover, requestRender, animating,
      dispose: () => {
        cancelAnimationFrame(frame);
        cancelAnimationFrame(hoverFrame);
        observer.disconnect();
        renderer.domElement.removeEventListener("pointerdown", onDownCapture, { capture: true });
        renderer.domElement.removeEventListener("pointermove", onMove);
        renderer.domElement.removeEventListener("pointerup", onUp);
        renderer.domElement.removeEventListener("pointercancel", onCancel);
        renderer.domElement.removeEventListener("pointerleave", onLeave);
        controls.dispose();
        const state = three.current;
        const meshes: THREE.Mesh[] = state
          ? [state.atoms, state.bonds, state.halos, state.selection, state.hover.atom, state.hover.bond, state.ghost.atom, state.ghost.bond]
          : [atoms, bonds, halos, selection, hover.atom, hover.bond, ghost.atom, ghost.bond];
        for (const mesh of meshes) {
          mesh.geometry.dispose();
          (mesh.material as THREE.Material).dispose();
        }
        renderer.dispose();
        renderer.domElement.remove();
        if (devHooks) delete devHooks[hookId];
      },
    };
    return () => {
      three.current?.dispose();
      three.current = null;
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
    const grow = (mesh: THREE.InstancedMesh, needed: number, key: "atoms" | "bonds" | "halos" | "selection") => {
      if (needed <= mesh.instanceMatrix.count) return mesh;
      const capacity = Math.max(needed, mesh.instanceMatrix.count * 2);
      const next = new THREE.InstancedMesh(mesh.geometry, mesh.material, capacity);
      next.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      next.frustumCulled = false;
      next.userData = { ...mesh.userData };
      state.scene.remove(mesh);
      state.scene.add(next);
      state[key] = next;
      return next;
    };
    // Level of detail: typical molecules keep smooth spheres; large systems trade facets for
    // frame rate (about 7× fewer triangles above 1,500 atoms). Bond ends are hidden inside the
    // atom spheres, so the cheaper tiers drop the cylinder caps.
    const tier = atoms.length > 1500 ? 2 : atoms.length > 300 ? 1 : 0;
    const atomMesh = grow(state.atoms, atoms.length, "atoms");
    if (atomMesh.userData.tier !== tier) {
      atomMesh.geometry.dispose();
      atomMesh.geometry = new THREE.SphereGeometry(1, [32, 16, 10][tier], [20, 12, 7][tier]);
      atomMesh.userData.tier = tier;
    }
    if (state.bonds.userData.tier !== tier) {
      state.bonds.geometry.dispose();
      state.bonds.geometry = new THREE.CylinderGeometry(1, 1, 1, [18, 10, 6][tier], 1, tier > 0);
      state.bonds.userData.tier = tier;
    }
    const radii = atoms.map((a) =>
      style === "spacefill" ? VDW[a.el] ?? 1.9 : style === "sticks" ? 0.16 : Math.max(0.17, Math.min(0.42, covalentRadius(a.el) * 0.42)),
    );
    atomMesh.userData.radii = radii;
    const m4 = new THREE.Matrix4();
    const color = new THREE.Color();
    atoms.forEach((a, i) => {
      m4.makeScale(radii[i]!, radii[i]!, radii[i]!).setPosition(a.x, a.y, a.z);
      atomMesh.setMatrixAt(i, m4);
      // Color.set converts the sRGB hex to the linear working space already (ColorManagement).
      atomMesh.setColorAt(i, color.set(cpk(a.el)));
    });
    atomMesh.count = atoms.length;
    atomMesh.instanceMatrix.needsUpdate = true;
    if (atomMesh.instanceColor) atomMesh.instanceColor.needsUpdate = true;

    // bonds: two half-cylinders per bond line, offset lines for multiple bonds
    const segments: { from: THREE.Vector3; to: THREE.Vector3; el: string; radius: number; bond: number }[] = [];
    if (style !== "spacefill") {
      const up = new THREE.Vector3();
      for (const [bondIndex, b] of molecule.bonds.entries()) {
        const pa = atoms[b.a];
        const pb = atoms[b.b];
        if (!pa || !pb) continue;
        const A = new THREE.Vector3(pa.x, pa.y, pa.z);
        const B = new THREE.Vector3(pb.x, pb.y, pb.z);
        const axis = B.clone().sub(A).normalize();
        up.set(0, 0, 1);
        if (Math.abs(axis.dot(up)) > 0.9) up.set(0, 1, 0);
        const perp = new THREE.Vector3().crossVectors(axis, up).normalize();
        const lines = b.order === "double" || b.order === "aromatic" ? 2 : b.order === "triple" ? 3 : 1;
        const radius = style === "sticks" ? 0.16 : lines === 1 ? 0.11 : 0.075;
        const spread = 0.17;
        for (let k = 0; k < lines; k++) {
          const offset = lines === 1 ? 0 : lines === 2 ? (k - 0.5) * spread * 1.4 : (k - 1) * spread;
          const shift = perp.clone().multiplyScalar(offset);
          const a2 = A.clone().add(shift);
          const b2 = B.clone().add(shift);
          const mid = a2.clone().add(b2).multiplyScalar(0.5);
          const r = b.order === "aromatic" && k === 1 ? radius * 0.6 : radius;
          segments.push({ from: a2, to: mid, el: pa.el, radius: r, bond: bondIndex });
          segments.push({ from: mid, to: b2, el: pb.el, radius: r, bond: bondIndex });
        }
      }
    }
    const bondMesh = grow(state.bonds, segments.length, "bonds");
    const yAxis = new THREE.Vector3(0, 1, 0);
    const q = new THREE.Quaternion();
    segments.forEach((s, i) => {
      const dir = s.to.clone().sub(s.from);
      const len = dir.length();
      q.setFromUnitVectors(yAxis, dir.normalize());
      m4.compose(s.from.clone().add(s.to).multiplyScalar(0.5), q, new THREE.Vector3(s.radius, len, s.radius));
      bondMesh.setMatrixAt(i, m4);
      bondMesh.setColorAt(i, color.set(cpk(s.el)));
    });
    bondMesh.userData.bondOf = segments.map((sg) => sg.bond);
    bondMesh.count = segments.length;
    bondMesh.instanceMatrix.needsUpdate = true;
    if (bondMesh.instanceColor) bondMesh.instanceColor.needsUpdate = true;
    // What was under the pointer may be another atom now (or gone).
    state.resetHover();
    state.requestRender();
  }, [molecule, style, cpk]);

  // ---- selection + issue halos
  useEffect(() => {
    const state = three.current;
    if (!state) return;
    const m4 = new THREE.Matrix4();
    const radii: number[] = state.atoms.userData.radii ?? [];
    const flagged = [...(errorAtoms ?? []), ...[...(warningAtoms ?? [])].filter((i) => !errorAtoms?.has(i))];
    const halos = flagged.filter((i) => molecule.atoms[i]);
    if (halos.length > state.halos.instanceMatrix.count) {
      const next = new THREE.InstancedMesh(state.halos.geometry, state.halos.material, halos.length * 2);
      state.scene.remove(state.halos);
      state.scene.add(next);
      next.frustumCulled = false;
      state.halos = next;
    }
    halos.forEach((i, k) => {
      const a = molecule.atoms[i]!;
      const r = (radii[i] ?? 0.3) * 1.9 + 0.25;
      m4.makeScale(r, r, r).setPosition(a.x, a.y, a.z);
      state.halos.setMatrixAt(k, m4);
    });
    state.halos.count = halos.length;
    state.halos.instanceMatrix.needsUpdate = true;
    state.animating.halos = halos.length > 0;
    const sel = selectedAtoms.filter((i) => molecule.atoms[i]);
    if (sel.length > state.selection.instanceMatrix.count) {
      const next = new THREE.InstancedMesh(state.selection.geometry, state.selection.material, sel.length * 2);
      state.scene.remove(state.selection);
      state.scene.add(next);
      next.frustumCulled = false;
      state.selection = next;
    }
    sel.forEach((i, k) => {
      const a = molecule.atoms[i]!;
      const r = (radii[i] ?? 0.3) * 1.45 + 0.12;
      m4.makeScale(r, r, r).setPosition(a.x, a.y, a.z);
      state.selection.setMatrixAt(k, m4);
    });
    state.selection.count = sel.length;
    state.selection.instanceMatrix.needsUpdate = true;
    state.requestRender();
  }, [molecule, selectedAtoms, errorAtoms, warningAtoms]);

  // ---- vibration animation toggle
  useEffect(() => {
    const state = three.current;
    if (!state) return;
    state.animating.vibration = Boolean(vibration);
    if (!vibration) {
      // restore rest positions
      const m4 = new THREE.Matrix4();
      const radii: number[] = state.atoms.userData.radii ?? [];
      molecule.atoms.forEach((a, i) => {
        const r = radii[i] ?? 0.3;
        m4.makeScale(r, r, r).setPosition(a.x, a.y, a.z);
        state.atoms.setMatrixAt(i, m4);
      });
      state.atoms.instanceMatrix.needsUpdate = true;
      state.requestRender();
    }
  }, [vibration, molecule]);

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

  // ---- camera fit when a new molecule (or atom count change from empty) arrives
  const fitSignature = fitKey ?? `${molecule.id}:${molecule.atoms.length > 0}`;
  useEffect(() => {
    const state = three.current;
    if (!state || molecule.atoms.length === 0) return;
    const box = new THREE.Box3();
    for (const a of molecule.atoms) box.expandByPoint(new THREE.Vector3(a.x, a.y, a.z));
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const radius = Math.max(sphere.radius, 1.5) + 1.2;
    const dist = radius / Math.sin((state.camera.fov * Math.PI) / 360);
    const dir = state.camera.position.clone().sub(state.controls.target).normalize();
    state.controls.target.copy(sphere.center);
    state.camera.position.copy(sphere.center.clone().add(dir.multiplyScalar(dist)));
    state.camera.near = Math.max(0.05, dist / 200);
    state.camera.far = dist * 20;
    state.camera.updateProjectionMatrix();
    state.requestRender();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitSignature]);

  useEffect(() => {
    const handler = () => {
      const state = three.current;
      if (!state || molecule.atoms.length === 0) return;
      const box = new THREE.Box3();
      for (const a of molecule.atoms) box.expandByPoint(new THREE.Vector3(a.x, a.y, a.z));
      const sphere = box.getBoundingSphere(new THREE.Sphere());
      const dist = (Math.max(sphere.radius, 1.5) + 1.2) / Math.sin((state.camera.fov * Math.PI) / 360);
      state.controls.target.copy(sphere.center);
      state.camera.position.copy(sphere.center.clone().add(new THREE.Vector3(0, 0, dist)));
      state.requestRender();
    };
    fitRef.current = handler;
    window.addEventListener("mf:fit3d", handler);
    return () => {
      fitRef.current = null;
      window.removeEventListener("mf:fit3d", handler);
    };
  }, [molecule]);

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
