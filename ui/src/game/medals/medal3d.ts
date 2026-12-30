/** The five honour medals as physically based geometry, to be held and turned in the trophy room. */
import * as THREE from "three";
import type { MedalCode } from "@shared/rewards.ts";
import { studioLight } from "../bridge/skins";

interface Metal {
  readonly color: string;
  readonly roughness: number;
}
const metal = ({ color, roughness }: Metal, envMap: THREE.Texture, more: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness, metalness: 1, envMap, envMapIntensity: 1.25, ...more });

const GOLD: Metal = { color: "#ffbf3a", roughness: 0.2 };
const PLATINUM: Metal = { color: "#e6ebf0", roughness: 0.16 };
const SILVER: Metal = { color: "#cfd8e0", roughness: 0.2 };
const BRONZE: Metal = { color: "#d98d6b", roughness: 0.28 };
const TITANIUM: Metal = { color: "#343a52", roughness: 0.32 };
const GILDED: Metal = { color: "#e2cd92", roughness: 0.24 };

const BODY: Readonly<Record<MedalCode, { rim: Metal; core: Metal; leaves: Metal; ribbon: readonly [string, string] }>> = {
  SOVEREIGN_PLATINUM_GOLD_1: { rim: GOLD, core: PLATINUM, leaves: GOLD, ribbon: ["#f6efdc", "#d79a1b"] },
  QUANTUM_SILVER_LAUREATE_2: { rim: SILVER, core: SILVER, leaves: PLATINUM, ribbon: ["#0e8ea8", "#dff9ff"] },
  COVALENT_BRONZE_LAUREATE_3: { rim: BRONZE, core: BRONZE, leaves: BRONZE, ribbon: ["#8e3f34", "#f3d9c6"] },
  ELITE_TITANIUM_MASTER_4_5: { rim: TITANIUM, core: TITANIUM, leaves: { color: "#6f77a0", roughness: 0.3 }, ribbon: ["#5b2bb5", "#c9b3f7"] },
  VANGUARD_TOP10_HONOR_6_10: { rim: GILDED, core: SILVER, leaves: GILDED, ribbon: ["#16305e", "#e3bd55"] },
};

function ribbonTexture([main, stripe]: readonly [string, string]): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 8;
  const g = canvas.getContext("2d");
  if (g) {
    g.fillStyle = main;
    g.fillRect(0, 0, 64, 8);
    g.fillStyle = stripe;
    g.fillRect(6, 0, 7, 8);
    g.fillRect(28, 0, 8, 8);
    g.fillRect(51, 0, 7, 8);
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  return map;
}

function starShape(r: number): THREE.Shape {
  const shape = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const [a, k] = [Math.PI / 2 + (i * Math.PI) / 5, i % 2 ? r * 0.42 : r];
    if (i === 0) shape.moveTo(k * Math.cos(a), k * Math.sin(a));
    else shape.lineTo(k * Math.cos(a), k * Math.sin(a));
  }
  shape.closePath();
  return shape;
}

const mesh = (geometry: THREE.BufferGeometry, material: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh => {
  const m = new THREE.Mesh(geometry, material);
  m.position.set(x, y, z);
  return m;
};
/** A bar between two points. */
function rod(a: THREE.Vector3, b: THREE.Vector3, r: number, material: THREE.Material): THREE.Mesh {
  const along = b.clone().sub(a);
  const m = mesh(new THREE.CylinderGeometry(r, r, along.length(), 12), material);
  m.position.copy(a).add(b).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), along.normalize());
  return m;
}

/** Crest of each medal, raised from the face of the disc. Returns parts that turn by themselves. */
function crest(code: MedalCode, face: THREE.Group, env: THREE.Texture): THREE.Object3D[] {
  if (code === "SOVEREIGN_PLATINUM_GOLD_1") {
    const diamond = mesh(new THREE.OctahedronGeometry(0.27, 0), new THREE.MeshPhysicalMaterial({ color: "#e9fbff", roughness: 0.02, metalness: 0, envMap: env, envMapIntensity: 2.2, clearcoat: 1, flatShading: true, emissive: "#5fc9ee", emissiveIntensity: 0.18 }), 0, 0, 0.34);
    diamond.scale.set(1, 1.3, 1);
    const rings = [0, 1, 2].map((k) => {
      const ring = mesh(new THREE.TorusGeometry(0.5 + k * 0.07, 0.018, 10, 72), metal(GOLD, env), 0, 0, 0.34);
      ring.rotation.set(k === 0 ? Math.PI / 2 : 0.5, k === 1 ? Math.PI / 2 : 0.4, 0);
      ring.add(mesh(new THREE.SphereGeometry(0.045, 14, 10), new THREE.MeshStandardMaterial({ color: "#8be9ff", emissive: "#38bdf8", emissiveIntensity: 1.2 }), 0.5 + k * 0.07));
      return ring;
    });
    face.add(diamond, ...rings);
    return [diamond, ...rings];
  }
  if (code === "QUANTUM_SILVER_LAUREATE_2") {
    const cyan = new THREE.MeshStandardMaterial({ color: "#22c7e6", emissive: "#0891b2", emissiveIntensity: 0.55, roughness: 0.25, metalness: 0.4, envMap: env });
    const corners = Array.from({ length: 6 }, (_v, i) => new THREE.Vector3(0.42 * Math.cos((i * Math.PI) / 3 + Math.PI / 6), 0.42 * Math.sin((i * Math.PI) / 3 + Math.PI / 6), 0.16));
    corners.forEach((c, i) => face.add(mesh(new THREE.SphereGeometry(0.075, 18, 14), cyan, c.x, c.y, c.z), rod(c, corners[(i + 1) % 6]!, 0.035, cyan)));
    const cloud = mesh(new THREE.TorusGeometry(0.24, 0.032, 12, 60), cyan, 0, 0, 0.17);
    face.add(cloud);
    return [];
  }
  if (code === "COVALENT_BRONZE_LAUREATE_3") {
    const light = metal({ color: "#ffd9c2", roughness: 0.22 }, env);
    const corners = ([[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]] as const).map((c) => new THREE.Vector3(...c).multiplyScalar(0.24));
    const cell = new THREE.Group();
    cell.position.z = 0.36;
    cell.add(mesh(new THREE.SphereGeometry(0.12, 20, 16), light));
    corners.forEach((c, i) => {
      cell.add(mesh(new THREE.SphereGeometry(0.085, 18, 14), light, c.x, c.y, c.z), rod(new THREE.Vector3(), c, 0.03, light));
      for (const d of corners.slice(i + 1)) cell.add(rod(c, d, 0.012, light));
    });
    face.add(cell);
    return [cell];
  }
  if (code === "ELITE_TITANIUM_MASTER_4_5") {
    const gem = mesh(new THREE.CylinderGeometry(0.2, 0.34, 0.16, 6), new THREE.MeshPhysicalMaterial({ color: "#6d3be0", emissive: "#4c1d95", emissiveIntensity: 0.6, roughness: 0.08, clearcoat: 1, envMap: env, envMapIntensity: 1.6, flatShading: true }), 0, 0, 0.18);
    gem.rotation.x = Math.PI / 2;
    const setting = mesh(new THREE.TorusGeometry(0.46, 0.022, 8, 6), metal({ color: "#a78bfa", roughness: 0.25 }, env), 0, 0, 0.13);
    face.add(gem, setting);
    return [];
  }
  const star = mesh(new THREE.ExtrudeGeometry(starShape(0.26), { depth: 0.06, bevelEnabled: true, bevelSize: 0.02, bevelThickness: 0.02, bevelSegments: 2 }), metal(GOLD, env), 0, 0, 0.14);
  const navy = new THREE.MeshStandardMaterial({ color: "#1c3f7d", roughness: 0.3, metalness: 0.6, envMap: env });
  for (const k of [-1, 1]) {
    const orbit = mesh(new THREE.TorusGeometry(0.42, 0.025, 10, 64), navy, 0, 0, 0.15);
    orbit.scale.y = 0.4;
    orbit.rotation.z = k * 0.5;
    face.add(orbit);
  }
  face.add(star);
  return [];
}

export interface Medal3D {
  readonly object: THREE.Group;
  readonly update: (seconds: number) => void;
}

/** Two units wide, hanging from its ribbon, facing +z. */
export function medalObject(code: MedalCode, stars: number, renderer: THREE.WebGLRenderer): Medal3D {
  const look = BODY[code];
  const env = studioLight(renderer, ["#ffffff", "#8fa3ba", "#20283a"]);
  const object = new THREE.Group();
  const rimMetal = metal(look.rim, env);
  const disc = mesh(new THREE.CylinderGeometry(0.93, 0.93, 0.14, 72), metal(look.core, env));
  disc.rotation.x = Math.PI / 2;
  object.add(disc, mesh(new THREE.TorusGeometry(0.93, 0.085, 18, 96), rimMetal), mesh(new THREE.TorusGeometry(0.6, 0.03, 12, 72), rimMetal, 0, 0, 0.08));

  // Laurels on both faces: two branches that meet at the bottom.
  const leafShape = new THREE.SphereGeometry(1, 14, 10);
  const leaves = new THREE.InstancedMesh(leafShape, metal(look.leaves, env), 44);
  const place = new THREE.Object3D();
  let n = 0;
  for (const back of [1, -1]) {
    for (const side of [-1, 1]) {
      for (let i = 0; i < 11; i++) {
        const a = -Math.PI / 2 + side * (0.3 + i * 0.235);
        place.position.set(0.765 * Math.cos(a), 0.765 * Math.sin(a), back * 0.1);
        place.rotation.set(0, 0, a + side * 2.05);
        place.scale.set(0.12, 0.045, 0.03);
        place.updateMatrix();
        leaves.setMatrixAt(n++, place.matrix);
      }
    }
  }
  object.add(leaves);

  const face = new THREE.Group();
  object.add(face);
  const moving = crest(code, face, env);
  // Laureate stars where the branches meet, in front of the leaves; the fourth, for a whole year, is white.
  for (let i = 0; i < stars; i++) {
    const year = i === 3;
    const star = metal(year ? PLATINUM : GOLD, env, { emissive: year ? "#aebccb" : "#c98207", emissiveIntensity: 0.55 });
    object.add(mesh(new THREE.ExtrudeGeometry(starShape(0.095), { depth: 0.02, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.018, bevelSegments: 2 }), star, (i - (stars - 1) / 2) * 0.235, -0.79, 0.14));
  }

  // Clasp and a ribbon folded into a V.
  object.add(mesh(new THREE.TorusGeometry(0.13, 0.035, 12, 36), rimMetal, 0, 1.12));
  const cloth = new THREE.MeshStandardMaterial({ map: ribbonTexture(look.ribbon), roughness: 0.85, side: THREE.DoubleSide });
  for (const side of [-1, 1]) {
    const band = mesh(new THREE.PlaneGeometry(0.52, 1.5, 1, 1), cloth, side * 0.3, 1.85, side * 0.02 - 0.03);
    band.rotation.z = side * -0.38;
    object.add(band);
  }
  return {
    object,
    update: (t) => moving.forEach((part, k) => (k === 0 ? (part.rotation.y = t * 0.8) : part.rotation.set(t * (0.5 + 0.17 * k), k === 2 ? t * 0.7 : part.rotation.y, t * 0.3 * k))),
  };
}
