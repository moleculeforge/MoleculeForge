/** The room around a Cozy Lab: floor, two walls with a window, and the museum niches. */
import * as THREE from "three";
import { type GameTheme, LAB_EXTENT, type LabItem, type LabLayout } from "@shared/api.ts";
import type { AtomSkin } from "@shared/rewards.ts";
import { structureOf } from "../lib/chem";
import { moleculeObject, reach } from "../scene/molecule";
import type { StageContent, StageTools } from "../scene/Stage3D";
import { type Decor, decorObject, orbitObject } from "./decor";

const LOOKS: Readonly<Record<GameTheme, { wall: string; side: string; floor: [string, string]; trim: string; sky: [string, string]; sun: string; ambient: string; power: number }>> = {
  "quantum-midnight": { wall: "#4b5878", side: "#434f6e", floor: ["#7d6252", "#705648"], trim: "#6b7a9e", sky: ["#0b1430", "#31508f"], sun: "#dfe8ff", ambient: "#c4cfe8", power: 0.8 },
  "cozy-botanical": { wall: "#7f9a7c", side: "#6d8a6d", floor: ["#b98a5b", "#a97a4d"], trim: "#e9e2cb", sky: ["#ffd9a8", "#8fc7c2"], sun: "#ffe2b0", ambient: "#d8ead0", power: 1.25 },
  "daylight-studio": { wall: "#e9eef5", side: "#dde5ef", floor: ["#d8b892", "#cda981"], trim: "#ffffff", sky: ["#f2f9ff", "#9fd0f7"], sun: "#ffffff", ambient: "#ffffff", power: 1.6 },
};

function planks([a, b]: readonly [string, string]): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const g = canvas.getContext("2d");
  if (g) {
    for (let row = 0; row < 4; row++) {
      for (let k = 0; k < 3; k++) {
        g.fillStyle = (row * 2 + k) % 3 === 0 ? b : a;
        g.fillRect(k * 128 - (row % 2) * 64, row * 64, 128, 64);
        g.strokeStyle = "rgba(0,0,0,.18)";
        g.strokeRect(k * 128 - (row % 2) * 64 + 0.5, row * 64 + 0.5, 128, 64);
      }
      g.strokeStyle = "rgba(0,0,0,.06)";
      for (let y = 8; y < 64; y += 12) {
        g.beginPath();
        for (let x = 0; x <= 256; x += 16) g.lineTo(x, row * 64 + y + Math.sin(x * 0.06 + row * 2 + y) * 2.4);
        g.stroke();
      }
    }
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(5, 5);
  return map;
}

function sky([low, high]: readonly [string, string], night: boolean): THREE.Texture {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [256, 192];
  const g = canvas.getContext("2d");
  if (g) {
    const fade = g.createLinearGradient(0, 0, 0, 192);
    fade.addColorStop(0, high);
    fade.addColorStop(1, low);
    g.fillStyle = fade;
    g.fillRect(0, 0, 256, 192);
    g.fillStyle = night ? "rgba(255,255,255,.9)" : "rgba(255,255,255,.75)";
    if (night) {
      for (let i = 0; i < 60; i++) g.fillRect((i * 97) % 256, (i * 41) % 130, i % 9 ? 1.2 : 2.2, i % 9 ? 1.2 : 2.2);
      g.beginPath();
      g.arc(196, 44, 17, 0, 7);
      g.fill();
    } else {
      for (const [x, y, r] of [[60, 60, 17], [80, 54, 23], [104, 62, 16], [180, 96, 14], [198, 92, 19]] as const) {
        g.beginPath();
        g.arc(x, y, r, 0, 7);
        g.fill();
      }
    }
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  return map;
}

const WALL = 5.4;
const flat = (color: string, roughness = 0.9) => new THREE.MeshStandardMaterial({ color, roughness });
function slab(w: number, h: number, d: number, material: THREE.Material, x: number, y: number, z: number): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.position.set(x, y, z);
  return m;
}

export interface Exhibit {
  readonly rank: number;
  /** Null when the champion's best molecule is not in the catalogue. */
  readonly molecule: string | null;
}
const PLATE = ["#f2b92f", "#cfd8e0", "#d08a68"];

/** Where the player stands in their lab: the camera of the hub, before it is turned. */
export const HOME: readonly [number, number, number] = [5.4, 3.5, 7.2];
/** How far a champion's molecule floats before the wall. */
const FLOAT = 0.48;

/** A niche in the back wall for each of last month's three best chemists, with their molecule in it. Without champions the wall is bare. */
function museum(exhibits: readonly Exhibit[], tools: StageTools, look: (typeof LOOKS)[GameTheme]): { object: THREE.Group; turning: THREE.Object3D[] } {
  const object = new THREE.Group();
  const turning: THREE.Object3D[] = [];
  const trim = flat(look.trim, 0.6);
  exhibits.slice(0, 3).forEach(({ molecule }, i) => {
    const x = -0.2 + i * 1.55;
    const back = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 1.2), new THREE.MeshBasicMaterial({ color: "#1b2748" }));
    back.name = "niche";
    back.position.set(x, 2.2, -LAB_EXTENT + 0.03);
    object.add(back, slab(1.36, 0.08, 0.3, trim, x, 1.56, -LAB_EXTENT + 0.12), slab(1.36, 0.08, 0.16, trim, x, 2.84, -LAB_EXTENT + 0.06), slab(0.08, 1.36, 0.16, trim, x - 0.64, 2.2, -LAB_EXTENT + 0.06), slab(0.08, 1.36, 0.16, trim, x + 0.64, 2.2, -LAB_EXTENT + 0.06));
    object.add(slab(0.34, 0.1, 0.03, new THREE.MeshStandardMaterial({ color: PLATE[i]!, metalness: 0.5, roughness: 0.35, emissive: PLATE[i]!, emissiveIntensity: 0.25 }), x, 1.56, -LAB_EXTENT + 0.29));
    const snapshot = molecule ? structureOf(molecule) : undefined;
    if (!snapshot) return;
    const piece = moleculeObject(snapshot, { renderer: tools.renderer, software: tools.software });
    piece.name = "exhibit";
    piece.scale.setScalar(0.46 / reach(snapshot));
    // Seen from home, what floats before a niche leaves it to one side. Half of that to the other side keeps it inside from there and from straight ahead.
    const drift = (FLOAT * (HOME[0] - x)) / (HOME[2] + LAB_EXTENT - FLOAT);
    piece.position.set(x + drift / 2, 2.2, -LAB_EXTENT + FLOAT);
    turning.push(piece);
    object.add(piece);
  });
  return { object, turning };
}

export interface RoomOptions {
  readonly layout: LabLayout;
  readonly theme: GameTheme;
  readonly skin: AtomSkin;
  readonly mascot: boolean;
  readonly exhibits: readonly Exhibit[];
  /** Index of the item being arranged, with a ring under it. */
  readonly selected?: number | null;
  readonly onSelect?: (index: number | null) => void;
  readonly onMove?: (index: number, x: number, z: number, done: boolean) => void;
}

export function buildRoom(tools: StageTools, options: RoomOptions): StageContent {
  const { theme, layout } = options;
  const look = LOOKS[theme];
  const night = theme === "quantum-midnight";
  const E = LAB_EXTENT;
  const object = new THREE.Group();
  object.add(new THREE.HemisphereLight(look.ambient, "#8a6a4d", 1.25 * look.power));
  const sun = new THREE.DirectionalLight(look.sun, 1.7 * look.power);
  sun.position.set(4, 7, 5);
  object.add(sun);

  const wall = flat(look.wall);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(2 * E, 2 * E), new THREE.MeshStandardMaterial({ map: planks(look.floor), roughness: 0.75 }));
  floor.rotation.x = -Math.PI / 2;
  const trim = flat(look.trim, 0.6);
  object.add(floor, slab(2 * E, WALL, 0.1, wall, 0, WALL / 2, -E - 0.05), slab(0.1, WALL, 2 * E, flat(look.side), -E - 0.05, WALL / 2, 0), slab(2 * E, 0.16, 0.06, trim, 0, 0.08, -E + 0.03), slab(0.06, 0.16, 2 * E, trim, -E + 0.03, 0.08, 0), slab(2 * E + 0.2, 0.3, 0.12, trim, 0, -0.16, E + 0.06), slab(0.12, 0.3, 2 * E + 0.2, trim, E + 0.06, -0.16, 0));

  // A window on the side wall.
  const pane = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 1.9), new THREE.MeshBasicMaterial({ map: sky(look.sky, night) }));
  pane.rotation.y = Math.PI / 2;
  pane.position.set(-E + 0.02, 2.35, 0.6);
  object.add(pane);
  for (const [w, h, y, z] of [[2.8, 0.1, 3.35, 0.6], [2.8, 0.1, 1.35, 0.6], [0.1, 2.1, 2.35, -0.75], [0.1, 2.1, 2.35, 1.95], [0.06, 1.95, 2.35, 0.6], [2.6, 0.05, 2.35, 0.6]] as const) object.add(slab(0.1, h, w, trim, -E + 0.06, y, z));
  // A round rug where the player's own things usually stand.
  const rug = new THREE.Mesh(new THREE.CircleGeometry(1.9, 48), flat(night ? "#5d6d99" : theme === "cozy-botanical" ? "#d9b98a" : "#b9d2ea", 1));
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(0, 0.006, 0.4);
  const inner = new THREE.Mesh(new THREE.RingGeometry(1.5, 1.6, 48), flat(look.trim, 1));
  inner.rotation.x = -Math.PI / 2;
  inner.position.set(0, 0.011, 0.4);
  object.add(rug, inner);

  const gallery = museum(options.exhibits, tools, look);
  object.add(gallery.object);

  const placed: Decor[] = layout.items.map((item) => decorObject(item, layout.items, { renderer: tools.renderer, software: tools.software, skin: options.skin }));
  placed.forEach((d, i) => {
    d.object.traverse((o) => (o.userData.item = i));
    object.add(d.object);
  });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.62, 0.7, 48), new THREE.MeshBasicMaterial({ color: "#38bdf8", transparent: true, opacity: 0.9, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2;
  ring.visible = false;
  object.add(ring);
  const markSelected = (i: number | null | undefined) => {
    const item = typeof i === "number" ? placed[i]?.object : undefined;
    ring.visible = item !== undefined;
    if (item) ring.position.set(item.position.x, 0.02, item.position.z);
  };
  markSelected(options.selected);

  const orbit = options.mascot ? orbitObject(layout.outfit, tools.renderer) : null;
  if (orbit) {
    orbit.object.position.set(1.5, 1.35, 1.7);
    orbit.object.rotation.y = 0.5;
    object.add(orbit.object);
    orbit.update?.(0);
  }

  // ---- arranging: press an item to choose it, drag it over the floor
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const point = new THREE.Vector3();
  let held: { index: number; dx: number; dz: number } | null = null;
  const itemOf = (hits: THREE.Intersection[]): number | null => {
    const found = hits.find((h) => typeof h.object.userData.item === "number");
    return found ? (found.object.userData.item as number) : null;
  };
  const arranging = options.onSelect
    ? {
        onGrab: (hits: THREE.Intersection[]) => {
          const index = itemOf(hits);
          if (index === null || !options.onMove) return false;
          const at = placed[index]!.object.position;
          const hit = hits.find((h) => h.object.userData.item === index)!;
          held = { index, dx: at.x - hit.point.x, dz: at.z - hit.point.z };
          markSelected(index);
          return true;
        },
        onDrag: (ray: THREE.Ray) => {
          if (!held || !ray.intersectPlane(ground, point)) return;
          const clamp = (v: number) => Math.round(Math.max(-E + 0.3, Math.min(E - 0.3, v)) * 20) / 20;
          const at = placed[held.index]!.object.position;
          [at.x, at.z] = [clamp(point.x + held.dx), clamp(point.z + held.dz)];
          markSelected(held.index);
          options.onMove?.(held.index, at.x, at.z, false);
        },
        onDrop: () => {
          if (!held) return;
          const { index } = held;
          held = null;
          const at = placed[index]!.object.position;
          options.onSelect?.(index);
          options.onMove?.(index, at.x, at.z, true);
        },
        onClick: (hits: THREE.Intersection[]) => {
          if (itemOf(hits) === null) options.onSelect?.(null);
        },
      }
    : {};

  return {
    object,
    update: (t) => {
      for (const d of placed) d.update?.(t);
      for (const piece of gallery.turning) piece.rotation.y = t * 0.35;
      orbit?.update?.(t);
    },
    ...arranging,
  };
}

/** Where things stand until their owner arranges them: the starter furniture and the newest molecules. */
export function shownLayout(layout: LabLayout, molecules: readonly string[]): LabLayout {
  if (layout.items.length > 0) return layout;
  const spots: readonly [number, number][] = [[-0.55, -0.35], [-0.05, -0.42], [0.42, -0.3], [-1.9, 1.3], [1.9, -1.3]];
  const items: LabItem[] = [
    { item: "DECOR_OAK_DESK", x: 0, z: -0.4, turn: 0 }, { item: "DECOR_READING_LAMP", x: 0.72, z: -0.55, turn: 2.7 }, { item: "DECOR_POTTED_FERN", x: -2.6, z: -2.6, turn: 0 },
    ...molecules.slice(0, spots.length).map((molecule, i): LabItem => ({ item: "TERRARIUM", molecule, x: spots[i]![0], z: spots[i]![1], turn: 0 })),
  ];
  return { items, outfit: layout.outfit };
}
