/** Everything that can stand in a Cozy Lab, built from simple shapes. One unit is a metre. */
import * as THREE from "three";
import type { LabItem } from "@shared/api.ts";
import type { CosmeticId } from "@shared/rewards.ts";
import type { AtomSkin } from "@shared/rewards.ts";
import { studioLight } from "../bridge/skins";
import { structureOf } from "../lib/chem";
import { moleculeObject, reach } from "../scene/molecule";

export interface DecorTools {
  readonly renderer: THREE.WebGLRenderer;
  readonly software: boolean;
  readonly skin: AtomSkin;
}
export interface Decor {
  readonly object: THREE.Object3D;
  readonly update?: (seconds: number) => void;
}

const matte = (color: string, roughness = 0.8, more: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness, ...more });
const box = (w: number, h: number, d: number, material: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.position.set(x, y, z);
  return m;
};
const tube = (top: number, bottom: number, h: number, material: THREE.Material, x = 0, y = 0, z = 0, sides = 24, open = false): THREE.Mesh => {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(top, bottom, h, sides, 1, open), material);
  m.position.set(x, y, z);
  return m;
};
const ball = (r: number, material: THREE.Material, x = 0, y = 0, z = 0, detail = 20): THREE.Mesh => {
  const m = new THREE.Mesh(new THREE.SphereGeometry(r, detail, Math.round(detail * 0.7)), material);
  m.position.set(x, y, z);
  return m;
};
const glass = (tint = "#cfeaff", opacity = 0.2) => new THREE.MeshStandardMaterial({ color: tint, roughness: 0.05, metalness: 0.1, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false });
const group = (...parts: THREE.Object3D[]): THREE.Group => new THREE.Group().add(...parts);

const OAK = "#b98350";
const BRASS = { color: "#d2a24a", metalness: 0.75, roughness: 0.32 };

function desk(wood: string, trim: string, w: number, d: number): THREE.Group {
  const [top, edge] = [matte(wood, 0.62), matte(trim, 0.5)];
  const legs = [-1, 1].flatMap((x) => [-1, 1].map((z) => box(0.1, 0.72, 0.1, top, x * (w / 2 - 0.1), 0.36, z * (d / 2 - 0.1))));
  return group(box(w, 0.07, d, top, 0, 0.755), box(w + 0.04, 0.03, d + 0.04, edge, 0, 0.715), box(w * 0.34, 0.2, d * 0.8, top, w * 0.26, 0.6), ball(0.025, new THREE.MeshStandardMaterial(BRASS), w * 0.26, 0.6, d * 0.42, 10), ...legs);
}

/** Things that belong on a table bring a small round one when they stand on the floor. */
const stool = (): THREE.Group => group(tube(0.3, 0.3, 0.05, matte("#a8764a", 0.6), 0, 0.735), tube(0.04, 0.05, 0.68, matte("#7d5534", 0.7), 0, 0.38), tube(0.18, 0.22, 0.05, matte("#7d5534", 0.7), 0, 0.03));

function nebula(): THREE.Texture {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [256, 320];
  const g = canvas.getContext("2d");
  if (g) {
    g.fillStyle = "#070a1c";
    g.fillRect(0, 0, 256, 320);
    for (const [x, y, r, c] of [[80, 100, 120, "rgba(124,58,237,.65)"], [180, 160, 110, "rgba(14,165,233,.55)"], [110, 240, 100, "rgba(236,72,153,.45)"], [190, 70, 60, "rgba(253,224,71,.25)"]] as const) {
      const cloud = g.createRadialGradient(x, y, 4, x, y, r);
      cloud.addColorStop(0, c);
      cloud.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = cloud;
      g.fillRect(0, 0, 256, 320);
    }
    for (let i = 0; i < 170; i++) {
      const s = Math.sin(i * 91.7) * 43758.5;
      const u = s - Math.floor(s);
      const v = (i * 0.61803) % 1;
      g.fillStyle = `rgba(255,255,255,${0.35 + 0.6 * ((u * 7) % 1)})`;
      g.fillRect(u * 256, v * 320, i % 13 === 0 ? 2.4 : 1.2, i % 13 === 0 ? 2.4 : 1.2);
    }
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  return map;
}

const flowers = (): THREE.Group => {
  const stem = matte("#3f8f5b");
  const heads = ["#7df9d0", "#c6a8ff", "#8fdcff", "#ffc2e6", "#b9ffd9"];
  return group(...heads.flatMap((c, i) => {
    const [a, h] = [i * 1.256, 0.34 + (i % 3) * 0.07];
    const [x, z] = [Math.cos(a) * 0.12, Math.sin(a) * 0.12];
    const line = tube(0.008, 0.008, h, stem, x * 0.6, 0.24 + h / 2, z * 0.6, 6);
    line.rotation.set(z * 1.6, 0, -x * 1.6);
    return [line, ball(0.055, new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.75, roughness: 0.6 }), x * 1.5, 0.24 + h, z * 1.5, 10)];
  }));
};

function dome(molecule: string | undefined, tools: DecorTools, base: THREE.Object3D, radius: number): Decor {
  const parts: THREE.Object3D[] = [base];
  let inside: THREE.Group | null = null;
  const snapshot = molecule ? structureOf(molecule) : undefined;
  if (snapshot) {
    inside = moleculeObject(snapshot, { skin: tools.skin, renderer: tools.renderer, software: tools.software });
    inside.scale.setScalar((radius * 0.8) / reach(snapshot));
    inside.position.y = radius * 1.12;
    parts.push(inside);
  }
  const shell = new THREE.Mesh(new THREE.SphereGeometry(radius, 28, 18, 0, Math.PI * 2, 0, Math.PI * 0.72), glass());
  shell.position.y = radius * 1.02;
  const glow = new THREE.Mesh(new THREE.CircleGeometry(radius * 0.95, 30), new THREE.MeshBasicMaterial({ color: "#8fe3ff", transparent: true, opacity: 0.35 }));
  glow.rotation.x = -Math.PI / 2;
  glow.position.y = 0.075;
  parts.push(glow, shell);
  return { object: group(...parts), update: (t) => inside && (inside.rotation.y = t * 0.4) };
}

/** A six-sided glass lantern on a stand. */
function lantern(metal: THREE.Material, pane: THREE.Material): THREE.Group {
  const bars = Array.from({ length: 6 }, (_v, i) => tube(0.012, 0.012, 0.52, metal, 0.3 * Math.cos((i * Math.PI) / 3), 1.06, 0.3 * Math.sin((i * Math.PI) / 3), 6));
  const cage = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.52, 6, 1, true), pane);
  cage.position.y = 1.06;
  const roof = new THREE.Mesh(new THREE.ConeGeometry(0.34, 0.22, 6), metal);
  roof.position.y = 1.43;
  return group(tube(0.34, 0.4, 0.1, metal, 0, 0.75, 0, 6), tube(0.05, 0.07, 0.66, metal, 0, 0.38, 0, 6), tube(0.24, 0.3, 0.06, metal, 0, 0.03, 0, 6), cage, ...bars, roof);
}

const builders: Readonly<Record<string, (tools: DecorTools, molecule?: string) => Decor>> = {
  DECOR_OAK_DESK: () => ({ object: desk(OAK, "#8b5a33", 1.7, 0.85) }),
  DECOR_GRANDMASTER_DESK: () => {
    const wood = desk("#4a2c22", "#c9973a", 2.1, 1);
    const inlay = new THREE.MeshStandardMaterial({ ...BRASS, emissive: "#6b4a10", emissiveIntensity: 0.3 });
    for (let i = 0; i < 5; i++) wood.add(tube(0.13, 0.13, 0.012, inlay, -0.72 + (i % 3) * 0.24 + (i > 2 ? 0.12 : 0), 0.795, i > 2 ? 0.2 : -0.02, 6));
    const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.13), new THREE.MeshStandardMaterial({ color: "#a78bfa", emissive: "#7c3aed", emissiveIntensity: 0.7, flatShading: true }));
    crystal.position.set(0.72, 1.02, -0.2);
    wood.add(crystal, tube(0.07, 0.11, 0.1, inlay, 0.72, 0.84, -0.2, 6));
    return { object: wood, update: (t) => (crystal.rotation.y = t * 0.6) };
  },
  DECOR_READING_LAMP: () => {
    const brass = new THREE.MeshStandardMaterial(BRASS);
    const arm = tube(0.014, 0.014, 0.42, brass, 0.06, 0.24, 0, 8);
    arm.rotation.z = -0.28;
    const shade = tube(0.06, 0.15, 0.15, matte("#2f7d6b", 0.5, { side: THREE.DoubleSide }), 0.16, 0.46, 0, 22, true);
    shade.rotation.z = -0.35;
    const light = new THREE.PointLight("#ffd9a0", 2.2, 3.4, 1.6);
    light.position.set(0.2, 0.42, 0);
    return { object: group(tube(0.1, 0.12, 0.035, brass, 0, 0.02), arm, shade, ball(0.05, new THREE.MeshBasicMaterial({ color: "#fff0cf" }), 0.18, 0.42, 0, 12), light) };
  },
  DECOR_POTTED_FERN: () => {
    const leaf = matte("#4c9b61", 0.75, { side: THREE.DoubleSide });
    const plant = group(tube(0.24, 0.17, 0.34, matte("#c86f4a"), 0, 0.17), tube(0.22, 0.22, 0.02, matte("#4a3527"), 0, 0.335));
    for (let i = 0; i < 15; i++) {
      const frond = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.75, 4), leaf);
      frond.scale.z = 0.2;
      frond.geometry.translate(0, 0.375, 0);
      frond.position.y = 0.33;
      frond.rotation.set(0.42 + (i % 3) * 0.25, i * 2.4, 0, "YXZ");
      plant.add(frond);
    }
    return { object: plant };
  },
  DECOR_BRASS_GLASSWARE: () => {
    const brass = new THREE.MeshStandardMaterial(BRASS);
    const flask = (x: number, r: number, c: string) => group(ball(r, glass("#e8f6ff", 0.32), x, r + 0.09), ball(r * 0.82, new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.25, transparent: true, opacity: 0.75 }), x, r + 0.075), tube(r * 0.24, r * 0.24, r * 1.5, glass("#e8f6ff", 0.4), x, r * 2.4 + 0.09, 0, 14, true), tube(r * 0.7, r * 0.8, 0.04, brass, x, 0.08));
    return { object: group(box(0.72, 0.03, 0.26, brass, 0, 0.015), flask(-0.22, 0.12, "#4fc3f7"), flask(0.04, 0.09, "#ffb74d"), flask(0.25, 0.1, "#ba68c8"), tube(0.012, 0.012, 0.62, brass, -0.36, 0.32, 0, 8), tube(0.012, 0.012, 0.3, brass, -0.24, 0.55, 0, 8)) };
  },
  DECOR_FLORAL_VASE: () => ({ object: group(tube(0.07, 0.12, 0.26, matte("#e8eef7", 0.3), 0, 0.13), flowers()) }),
  DECOR_NEBULA_WINDOW: () => {
    const frame = matte("#5a4231", 0.6);
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.9), new THREE.MeshBasicMaterial({ map: nebula() }));
    pane.position.set(0, 1.35, 0.03);
    return { object: group(pane, box(1.66, 0.09, 0.12, frame, 0, 0.36), box(1.66, 0.09, 0.12, frame, 0, 2.34), box(0.09, 2.06, 0.12, frame, -0.79, 1.35), box(0.09, 2.06, 0.12, frame, 0.79, 1.35), box(0.04, 1.9, 0.07, frame, 0, 1.35), box(1.5, 0.04, 0.07, frame, 0, 1.55), box(1.8, 0.32, 0.3, frame, 0, 0.16)) };
  },
  DECOR_GOLDEN_TERRARIUM: () => {
    const gold = new THREE.MeshStandardMaterial({ ...BRASS, color: "#f0bf3c" });
    const garden = group(ball(0.13, matte("#4c9b61"), -0.06, 0.87, 0.04, 10), ball(0.1, matte("#79c06c"), 0.1, 0.86, -0.05, 10), ball(0.05, new THREE.MeshStandardMaterial({ color: "#ffd166", emissive: "#ffb703", emissiveIntensity: 0.8 }), 0.04, 1.02, 0.06, 10));
    return { object: group(lantern(gold, glass("#fff4cf", 0.16)), garden) };
  },
  DECOR_DIAMOND_TERRARIUM: () => {
    const silver = new THREE.MeshStandardMaterial({ color: "#dfe9f3", metalness: 0.85, roughness: 0.18 });
    const diamond = new THREE.Mesh(new THREE.OctahedronGeometry(0.17), new THREE.MeshStandardMaterial({ color: "#d8f6ff", emissive: "#6fd3ff", emissiveIntensity: 0.55, roughness: 0.05, metalness: 0.2, flatShading: true }));
    diamond.scale.y = 1.25;
    diamond.position.y = 1.08;
    return { object: group(lantern(silver, glass("#d6f3ff", 0.2)), diamond), update: (t) => (diamond.rotation.y = t * 0.7) };
  },
  DECOR_STUDY_SHELF: () => {
    const wood = matte("#8b6340", 0.7);
    const shelf = group(box(1.3, 0.05, 0.32, wood, 0, 0.05), box(1.3, 0.05, 0.32, wood, 0, 1.95), box(0.05, 1.95, 0.32, wood, -0.65, 1), box(0.05, 1.95, 0.32, wood, 0.65, 1), box(1.3, 1.95, 0.03, matte("#6d4c30"), 0, 1, -0.15));
    const colors = ["#c8553d", "#3d7ea6", "#e0a030", "#5b8c5a", "#7b5ea7", "#d9cbb0"].map((c) => matte(c));
    for (let row = 0; row < 4; row++) {
      if (row > 0) shelf.add(box(1.25, 0.035, 0.3, wood, 0, 0.05 + row * 0.47));
      let x = -0.58;
      for (let i = 0; x < (row === 2 ? 0.1 : 0.5); i++) {
        const [w, h] = [0.05 + ((i * 7 + row) % 4) * 0.014, 0.28 + ((i * 5 + row * 3) % 5) * 0.025];
        shelf.add(box(w, h, 0.21, colors[(i * 5 + row) % 6]!, x + w / 2, 0.07 + row * 0.47 + h / 2, 0.02));
        x += w + 0.006;
      }
    }
    return { object: shelf };
  },
  DECOR_ORRERY: () => {
    const brass = new THREE.MeshStandardMaterial(BRASS);
    const arms = [0.28, 0.44, 0.62].map((r, i) => {
      const arm = group(tube(0.009, 0.009, r, brass, r / 2, 0, 0, 6), ball(0.045 + i * 0.018, matte(["#5fb3f3", "#e58f65", "#c9b6f2"][i]!, 0.4), r, 0, 0, 14));
      arm.children[0]!.rotation.z = Math.PI / 2;
      arm.position.y = 1.12 + i * 0.05;
      const track = new THREE.Mesh(new THREE.TorusGeometry(r, 0.005, 6, 60), brass);
      track.rotation.x = Math.PI / 2;
      arm.add(track);
      return arm;
    });
    return { object: group(tube(0.2, 0.28, 0.05, brass, 0, 0.03), tube(0.025, 0.035, 1.1, brass, 0, 0.6, 0, 10), ball(0.12, new THREE.MeshStandardMaterial({ color: "#ffd166", emissive: "#ffb020", emissiveIntensity: 0.9 }), 0, 1.24), ...arms), update: (t) => arms.forEach((a, i) => (a.rotation.y = t * (0.9 - i * 0.26))) };
  },
  TERRARIUM: (tools, molecule) => dome(molecule, tools, group(tube(0.25, 0.27, 0.07, matte("#7d5534", 0.6), 0, 0.035), tube(0.235, 0.235, 0.01, matte("#4f7f52"), 0, 0.075)), 0.24),
};

/** Table tops: half sizes and height. */
const DESKS: Readonly<Record<string, { w: number; d: number }>> = { DECOR_OAK_DESK: { w: 0.85, d: 0.42 }, DECOR_GRANDMASTER_DESK: { w: 1.05, d: 0.5 } };
const TABLETOP = new Set<string>(["TERRARIUM", "DECOR_READING_LAMP", "DECOR_BRASS_GLASSWARE", "DECOR_FLORAL_VASE"]);
export const DESK_HEIGHT = 0.79;

/** Height at which an item stands: on a desk when it is over one, else 0. */
export function standsAt(item: LabItem, all: readonly LabItem[]): number {
  if (!TABLETOP.has(item.item)) return 0;
  return all.some((other) => {
    const top = DESKS[other.item];
    if (!top) return false;
    const [dx, dz] = [item.x - other.x, item.z - other.z];
    const [c, s] = [Math.cos(other.turn), Math.sin(other.turn)];
    return Math.abs(dx * c - dz * s) <= top.w - 0.08 && Math.abs(dx * s + dz * c) <= top.d - 0.04;
  }) ? DESK_HEIGHT : 0;
}

export function decorObject(item: LabItem, all: readonly LabItem[], tools: DecorTools): Decor {
  const made = builders[item.item]!(tools, item.molecule);
  const height = standsAt(item, all);
  const object = new THREE.Group();
  if (TABLETOP.has(item.item) && height === 0) {
    object.add(stool());
    made.object.position.y = 0.76;
  }
  object.add(made.object);
  object.position.set(item.x, height, item.z);
  object.rotation.y = item.turn;
  return { object, ...(made.update ? { update: made.update } : {}) };
}

/** Orbit in the room, dressed as its owner likes. */
export function orbitObject(outfit: CosmeticId | null, renderer: THREE.WebGLRenderer): Decor {
  const body = new THREE.Group();
  const film = new THREE.MeshStandardMaterial({ color: "#eaf6ff", roughness: 0.14, metalness: 0.05, envMap: studioLight(renderer, ["#ffffff", "#a9d6ff", "#d8b9f5"]), envMapIntensity: 0.85, emissive: "#8fcdf7", emissiveIntensity: 0.22 });
  body.add(ball(0.24, film, 0, 0, 0, 32));
  const dark = matte("#17233d", 0.3);
  for (const x of [-0.085, 0.085]) {
    const eye = ball(0.03, dark, x, 0.03, 0.222, 14);
    eye.scale.y = 1.4;
    body.add(eye, ball(0.01, new THREE.MeshBasicMaterial({ color: "#ffffff" }), x + 0.012, 0.055, 0.25, 8));
  }
  const smile = new THREE.Mesh(new THREE.TorusGeometry(0.05, 0.009, 8, 20, Math.PI), dark);
  smile.position.set(0, -0.03, 0.234);
  smile.rotation.z = Math.PI;
  body.add(smile);
  if (outfit === "OUTFIT_SCARF") {
    const wool = matte("#e0564b", 0.95);
    const loop = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.045, 10, 30), wool);
    loop.rotation.x = Math.PI / 2;
    loop.position.y = -0.13;
    body.add(loop, box(0.08, 0.17, 0.03, wool, 0.1, -0.22, 0.19));
  } else if (outfit) {
    const golden = outfit === "OUTFIT_GOLDEN_COAT";
    const coat = new THREE.Mesh(new THREE.SphereGeometry(0.255, 30, 16, Math.PI / 2 + 0.28, Math.PI * 2 - 0.56, Math.PI * 0.58, Math.PI * 0.42), golden ? new THREE.MeshStandardMaterial({ color: "#f3c64a", metalness: 0.55, roughness: 0.35, side: THREE.DoubleSide }) : matte("#fafdff", 0.7, { side: THREE.DoubleSide }));
    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.014, 8, 40), matte(golden ? "#9a6a14" : "#2f6f9f"));
    collar.rotation.x = Math.PI / 2;
    collar.position.y = -0.065;
    body.add(coat, collar);
  }
  const ring = new THREE.Group();
  const track = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.006, 8, 60), new THREE.MeshStandardMaterial({ color: "#c4b5fd", emissive: "#a78bfa", emissiveIntensity: 0.6 }));
  ring.add(track, ball(0.026, new THREE.MeshStandardMaterial({ color: "#7dd3fc", emissive: "#38bdf8", emissiveIntensity: 1 }), 0.34, 0, 0, 12));
  ring.rotation.set(1.92, 0.3, 0);
  body.add(ring);
  body.rotation.x = -0.24;
  return {
    object: body,
    update: (t) => {
      body.position.y = 1.35 + Math.sin(t * 1.3) * 0.05;
      ring.rotation.z = t * 1.6;
    },
  };
}
