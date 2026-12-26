/**
 * The eight Living Molecule effects. Each is a function of time drawn on a transparent canvas above
 * the molecule; nothing is loaded and nothing is remembered between frames, so any frame can be
 * dropped and any number of particles left out.
 */
import type { LivingEffect } from "@shared/catalog.ts";

export interface ScreenAtom {
  readonly x: number;
  readonly y: number;
  /** Radius of the drawn atom in pixels. */
  readonly r: number;
  readonly color: string;
  readonly charge: number;
  /** Part of a π system: it glows in the bioluminescent effect. */
  readonly glows: boolean;
}
export interface EffectScene {
  readonly width: number;
  readonly height: number;
  readonly atoms: readonly ScreenAtom[];
  readonly bonds: readonly (readonly [number, number])[];
  /** Middle of the molecule and the radius around it that holds every atom, in pixels. */
  readonly centre: { readonly x: number; readonly y: number; readonly r: number };
  /** Everyday thing the molecule smells of, for the plume's badge. */
  readonly aroma: Aroma | null;
  /** Particle count after the governor has had its say. */
  readonly count: (full: number) => number;
}
export type Aroma = "banana" | "orange" | "apple" | "pineapple" | "vanilla" | "cinnamon";
export const AROMAS: Readonly<Record<string, Aroma>> = {
  "isoamyl-acetate": "banana", limonene: "orange", "ethyl-acetate": "apple", "ethyl-butyrate": "pineapple", vanillin: "vanilla", cinnamaldehyde: "cinnamon",
};

type Draw = (g: CanvasRenderingContext2D, scene: EffectScene, seconds: number, fade: number) => void;
export interface EffectSpec {
  readonly seconds: number;
  readonly draw: Draw;
}

const TAU = Math.PI * 2;
/** The same "random" number for the same particle in every frame. */
const seed = (i: number, k: number): number => {
  const v = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return v - Math.floor(v);
};
const circle = (g: CanvasRenderingContext2D, x: number, y: number, r: number): void => {
  g.beginPath();
  g.arc(x, y, Math.max(0, r), 0, TAU);
};

function bubble(g: CanvasRenderingContext2D, x: number, y: number, r: number, alpha: number, rim: string): void {
  g.globalAlpha = alpha;
  g.strokeStyle = rim;
  g.lineWidth = Math.max(0.8, r * 0.16);
  circle(g, x, y, r);
  g.stroke();
  g.globalAlpha = alpha * 0.9;
  g.fillStyle = "#ffffff";
  circle(g, x - r * 0.35, y - r * 0.38, r * 0.2);
  g.fill();
}

const aquaRipple: Draw = (g, { centre, count }, t, fade) => {
  const floor = centre.y + centre.r * 0.75;
  for (let i = 0; i < 4; i++) {
    const age = (t * 0.55 + i / 4) % 1;
    const radius = centre.r * (0.5 + age * 2.1);
    g.globalAlpha = fade * (1 - age) * 0.75;
    g.strokeStyle = i % 2 ? "#7dd3fc" : "#e0f7ff";
    g.lineWidth = 1 + 3.2 * (1 - age);
    g.beginPath();
    g.ellipse(centre.x, floor, radius, radius * 0.27, 0, 0, TAU);
    g.stroke();
  }
  for (let i = 0; i < count(28); i++) {
    const rise = (t * (0.16 + 0.16 * seed(i, 1)) + seed(i, 2)) % 1;
    const x = centre.x + (seed(i, 3) - 0.5) * centre.r * 3 + Math.sin(t * 1.7 + i * 2.1) * 9;
    bubble(g, x, floor - rise * centre.r * 2.4, 2 + 5 * seed(i, 4), fade * Math.sin(rise * Math.PI) * 0.85, "#a5e4ff");
  }
};

const energeticSpark: Draw = (g, { atoms, bonds, centre, count }, t, fade) => {
  if (bonds.length === 0) return;
  g.globalCompositeOperation = "lighter";
  for (let i = 0; i < count(45); i++) {
    const [a, b] = bonds[Math.floor(seed(i, 1) * bonds.length)]!;
    const [p, q] = [atoms[a]!, atoms[b]!];
    const along = 0.5 + 0.5 * Math.sin(t * (0.8 + seed(i, 2)) + i);
    const angle = t * (3 + 3 * seed(i, 3)) + i * 2.4;
    const [dx, dy] = [q.x - p.x, q.y - p.y];
    const length = Math.hypot(dx, dy) || 1;
    const swing = Math.sin(angle) * (10 + centre.r * 0.12);
    const x = p.x + dx * along - (dy / length) * swing;
    const y = p.y + dy * along + (dx / length) * swing;
    const size = (1.3 + 2.4 * seed(i, 4)) * (0.65 + 0.35 * Math.cos(angle));
    g.globalAlpha = fade * (0.45 + 0.55 * seed(i, 5));
    g.fillStyle = i % 3 ? "#fcd34d" : "#fff7d6";
    g.beginPath();
    for (let k = 0; k < 4; k++) {
      const c = (k * Math.PI) / 2;
      g.lineTo(x + Math.cos(c) * size * 3, y + Math.sin(c) * size * 3);
      g.lineTo(x + Math.cos(c + Math.PI / 4) * size * 0.7, y + Math.sin(c + Math.PI / 4) * size * 0.7);
    }
    g.fill();
  }
};

function frostArm(g: CanvasRenderingContext2D, x: number, y: number, angle: number, length: number, depth: number): void {
  const [ex, ey] = [x + Math.cos(angle) * length, y + Math.sin(angle) * length];
  g.moveTo(x, y);
  g.lineTo(ex, ey);
  if (depth === 0) return;
  for (const at of [0.38, 0.62, 0.84]) {
    const [bx, by] = [x + (ex - x) * at, y + (ey - y) * at];
    for (const side of [-1, 1]) frostArm(g, bx, by, angle + (side * Math.PI) / 3, length * 0.42 * (1.15 - at), depth - 1);
  }
}
const frostBloom: Draw = (g, { width, height, count }, t, fade) => {
  const grown = 1 - (1 - Math.min(1, t / 1.8)) ** 3;
  const reach = Math.min(width, height) * 0.46 * grown;
  const corners = [[0, 0, 0], [width, 0, Math.PI / 2], [width, height, Math.PI], [0, height, -Math.PI / 2]] as const;
  g.lineCap = "round";
  for (const [x, y, turn] of corners) {
    const mist = g.createRadialGradient(x, y, 0, x, y, reach * 1.15 + 1);
    mist.addColorStop(0, "rgba(219, 244, 255, 0.55)");
    mist.addColorStop(1, "rgba(219, 244, 255, 0)");
    g.globalAlpha = fade * 0.8;
    g.fillStyle = mist;
    g.fillRect(x - reach * 1.2, y - reach * 1.2, reach * 2.4, reach * 2.4);
    g.globalAlpha = fade * 0.85;
    g.strokeStyle = "#eefaff";
    g.lineWidth = 1.2;
    g.beginPath();
    const arms = Math.max(2, Math.round(count(50) / 10));
    for (let i = 0; i < arms; i++) frostArm(g, x, y, turn + ((i + 0.5) / arms) * (Math.PI / 2), reach * (0.6 + 0.4 * seed(i, turn + 3)), count(100) > 45 ? 2 : 1);
    g.stroke();
  }
};

/** Small drawn pictures of the everyday things some molecules smell of, about 40 pixels across. */
const PICTURES: Readonly<Record<Aroma, (g: CanvasRenderingContext2D) => void>> = {
  banana: (g) => {
    g.lineWidth = 8;
    g.lineCap = "round";
    g.strokeStyle = "#facc15";
    g.beginPath();
    g.arc(0, -10, 17, 0.35, Math.PI - 0.5);
    g.stroke();
    g.lineWidth = 3.4;
    g.strokeStyle = "#854d0e";
    g.beginPath();
    g.moveTo(15.4, -5.5);
    g.lineTo(17.6, -10);
    g.stroke();
  },
  orange: (g) => {
    g.fillStyle = "#fb923c";
    circle(g, 0, 0, 14);
    g.fill();
    g.strokeStyle = "#fff7ed";
    g.lineWidth = 2;
    circle(g, 0, 0, 10.5);
    g.stroke();
    g.beginPath();
    for (let i = 0; i < 8; i++) {
      g.moveTo(0, 0);
      g.lineTo(10.5 * Math.cos((i * TAU) / 8), 10.5 * Math.sin((i * TAU) / 8));
    }
    g.stroke();
  },
  apple: (g) => {
    g.fillStyle = "#f87171";
    circle(g, -5.5, 2, 10);
    g.fill();
    circle(g, 5.5, 2, 10);
    g.fill();
    g.strokeStyle = "#7c2d12";
    g.lineWidth = 2.4;
    g.beginPath();
    g.moveTo(0, -5);
    g.quadraticCurveTo(1, -11, 4, -14);
    g.stroke();
    g.fillStyle = "#4ade80";
    g.beginPath();
    g.ellipse(8.5, -11, 5.5, 2.8, -0.5, 0, TAU);
    g.fill();
  },
  pineapple: (g) => {
    g.fillStyle = "#4ade80";
    for (const a of [-0.8, -0.4, 0, 0.4, 0.8]) {
      g.beginPath();
      g.ellipse(Math.sin(a) * 6, -13, 2.3, 7.5, a, 0, TAU);
      g.fill();
    }
    g.fillStyle = "#fbbf24";
    g.beginPath();
    g.ellipse(0, 4, 9, 12.5, 0, 0, TAU);
    g.fill();
    g.strokeStyle = "#b45309";
    g.lineWidth = 1;
    g.beginPath();
    for (const y of [-3, 2, 7, 12]) {
      g.moveTo(-7.5, y);
      g.lineTo(7.5, y - 5);
      g.moveTo(-7.5, y - 5);
      g.lineTo(7.5, y);
    }
    g.stroke();
  },
  vanilla: (g) => {
    g.fillStyle = "#fef3c7";
    for (let i = 0; i < 5; i++) {
      g.beginPath();
      g.ellipse(Math.cos((i * TAU) / 5 - 1.57) * 8, Math.sin((i * TAU) / 5 - 1.57) * 8, 4.3, 8, (i * TAU) / 5, 0, TAU);
      g.fill();
    }
    g.fillStyle = "#f59e0b";
    circle(g, 0, 0, 4);
    g.fill();
    g.strokeStyle = "#451a03";
    g.lineWidth = 3;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(-14, 14);
    g.quadraticCurveTo(4, 17, 15, 6);
    g.stroke();
  },
  cinnamon: (g) => {
    for (const [y, turn] of [[-5, -0.25], [5, 0.2]] as const) {
      g.save();
      g.translate(0, y);
      g.rotate(turn);
      g.fillStyle = "#b45309";
      g.fillRect(-15, -4, 30, 8);
      g.fillStyle = "#78350f";
      circle(g, 15, 0, 4);
      g.fill();
      g.fillStyle = "#d97706";
      circle(g, 15, 0, 1.8);
      g.fill();
      g.restore();
    }
  },
};

const aromaPlume: Draw = (g, { centre, aroma, count }, t, fade) => {
  const colours = ["#fbcfe8", "#fde68a", "#c7d2fe"];
  const height = centre.r * 2.3 * Math.min(1, t / 1.4);
  const steps = count(28);
  g.lineCap = "round";
  g.lineJoin = "round";
  colours.forEach((colour, k) => {
    for (const [width, alpha] of [[22, 0.16], [9, 0.4]] as const) {
      g.globalAlpha = fade * alpha;
      g.strokeStyle = colour;
      g.lineWidth = width;
      g.beginPath();
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        g.lineTo(centre.x + (k - 1) * centre.r * 0.45 * (0.4 + u) + Math.sin(u * 5 - t * 2.1 + k * 2) * centre.r * 0.26 * (0.3 + u), centre.y - u * height);
      }
      g.stroke();
    }
  });
  if (!aroma) return;
  const shown = Math.min(1, Math.max(0, t - 0.7) * 2.5);
  const [x, y] = [centre.x + centre.r * 0.9, centre.y - centre.r * 0.95 - 6 * Math.sin(t * 1.6)];
  g.save();
  g.translate(Math.max(34, x), Math.max(34, y));
  g.scale(shown, shown);
  g.globalAlpha = fade;
  g.fillStyle = "rgba(255, 255, 255, 0.94)";
  circle(g, 0, 0, 28);
  g.fill();
  g.strokeStyle = "#fbcfe8";
  g.lineWidth = 3;
  g.stroke();
  PICTURES[aroma](g);
  g.restore();
};

const effervescentFizz: Draw = (g, { width, height, count }, t, fade) => {
  for (let i = 0; i < count(60); i++) {
    const rise = (t * (0.24 + 0.3 * seed(i, 1)) + seed(i, 2)) % 1;
    const x = width * seed(i, 3) + Math.sin(t * 3 + i * 1.7) * 6;
    bubble(g, x, height * (1 - rise), 2 + 6 * seed(i, 4) * (0.5 + rise * 0.5), fade * Math.min(1, (1 - rise) * 4) * 0.8, "#fef3c7");
  }
};

const bioluminescence: Draw = (g, { width, height, atoms, bonds }, t, fade) => {
  g.globalAlpha = 0.6 * fade;
  g.fillStyle = "#020617";
  g.fillRect(0, 0, width, height);
  g.globalCompositeOperation = "lighter";
  const lit = atoms.some((a) => a.glows) ? atoms.map((a) => a.glows) : atoms.map(() => true);
  const pulse = 0.72 + 0.28 * Math.sin(t * 4);
  g.lineCap = "round";
  for (const [colour, width2, alpha] of [["#22c55e", 14, 0.16], ["#86efac", 5, 0.5], ["#f0fdf4", 1.6, 0.9]] as const) {
    g.globalAlpha = fade * alpha * pulse;
    g.strokeStyle = colour;
    g.lineWidth = width2;
    g.beginPath();
    for (const [a, b] of bonds) {
      if (!lit[a] || !lit[b]) continue;
      g.moveTo(atoms[a]!.x, atoms[a]!.y);
      g.lineTo(atoms[b]!.x, atoms[b]!.y);
    }
    g.stroke();
  }
};

const medicinalShield: Draw = (g, { centre, count }, t, fade) => {
  for (let ring = 0; ring < 2; ring++) {
    const tilt = ring ? -0.5 : 0.45;
    const radius = centre.r * (1.25 + 0.05 * Math.sin(t * 2 + ring * 2));
    g.save();
    g.translate(centre.x, centre.y);
    g.rotate(tilt + t * (ring ? -0.25 : 0.25));
    for (const [width, alpha] of [[9, 0.2], [2.4, 0.85]] as const) {
      g.globalAlpha = fade * alpha;
      g.strokeStyle = ring ? "#34d399" : "#a7f3d0";
      g.lineWidth = width;
      g.beginPath();
      g.ellipse(0, 0, radius, radius * 0.36, 0, 0, TAU);
      g.stroke();
    }
    const motes = count(9);
    for (let i = 0; i < motes; i++) {
      const a = t * 1.5 + (i * TAU) / motes;
      const [x, y, arm] = [Math.cos(a) * radius, Math.sin(a) * radius * 0.36, 4.5 + 1.5 * Math.sin(a)];
      g.globalAlpha = fade * (0.55 + 0.45 * Math.sin(a));
      g.fillStyle = "#ecfdf5";
      g.fillRect(x - arm, y - arm / 3, arm * 2, (arm * 2) / 3);
      g.fillRect(x - arm / 3, y - arm, (arm * 2) / 3, arm * 2);
    }
    g.restore();
  }
};

const ionicLattice: Draw = (g, { atoms, centre, count }, t, fade) => {
  const ions = atoms.filter((a) => a.charge !== 0);
  const [plus, minus] = [ions.find((a) => a.charge > 0), ions.find((a) => a.charge < 0)];
  const span = plus && minus ? Math.hypot(plus.x - minus.x, plus.y - minus.y) : 0;
  const step = Math.max(46, Math.min(centre.r * 1.1, span || centre.r));
  const reach = count(100) > 50 ? 3 : 2;
  const spin = t * 0.22;
  const at = (i: number, j: number, k: number): [number, number, number] => {
    const [x, z] = [i * Math.cos(spin) - k * Math.sin(spin), i * Math.sin(spin) + k * Math.cos(spin)];
    return [centre.x + x * step, centre.y + (j * 0.94 + z * 0.34) * step, z];
  };
  const shown = Math.min(1, t / 1.2) * (reach + 1);
  g.lineWidth = 1.4;
  for (let i = -reach; i <= reach; i++) {
    for (let j = -2; j <= 2; j++) {
      for (let k = -1; k <= 1; k++) {
        const far = Math.max(Math.abs(i), Math.abs(j), Math.abs(k));
        if (far > shown) continue;
        const [x, y, z] = at(i, j, k);
        const glint = 0.35 + 0.65 * Math.max(0, Math.sin(t * 2.4 + i * 1.3 + j * 0.9 + k));
        g.strokeStyle = (i + j + k) % 2 ? "#a5f3fc" : "#ddd6fe";
        for (const [di, dj, dk] of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const) {
          if (i + di > reach || j + dj > 2 || k + dk > 1) continue;
          const [x2, y2] = at(i + di, j + dj, k + dk);
          g.globalAlpha = fade * glint * 0.5 * (1 - far / (reach + 2));
          g.beginPath();
          g.moveTo(x, y);
          g.lineTo(x2, y2);
          g.stroke();
        }
        g.globalAlpha = fade * glint * (1 - far / (reach + 2));
        g.fillStyle = (i + j + k) % 2 ? "#22d3ee" : "#c4b5fd";
        circle(g, x, y, 3 + z * 0.6);
        g.fill();
      }
    }
  }
};

export const EFFECTS: Readonly<Record<LivingEffect, EffectSpec>> = {
  AQUA_RIPPLE: { seconds: 5, draw: aquaRipple },
  ENERGETIC_SPARK: { seconds: 5, draw: energeticSpark },
  FROST_BLOOM: { seconds: 5, draw: frostBloom },
  AROMA_PASTEL_PLUME: { seconds: 6, draw: aromaPlume },
  EFFERVESCENT_FIZZ: { seconds: 5, draw: effervescentFizz },
  BIOLUMINESCENT_GLOW: { seconds: 2.5, draw: bioluminescence },
  MEDICINAL_SHIELD: { seconds: 5, draw: medicinalShield },
  IONIC_CRYSTAL_LATTICE: { seconds: 5, draw: ionicLattice },
};

/** 0 at both ends, 1 in between. */
export const envelope = (seconds: number, length: number): number => Math.max(0, Math.min(1, seconds / 0.35, (length - seconds) / 0.8));

/** Draw one frame of an effect and leave the canvas state as it was. `motion` stops the movement without stopping the fade. */
export function drawEffect(g: CanvasRenderingContext2D, effect: LivingEffect, scene: EffectScene, seconds: number, motion = seconds): void {
  const spec = EFFECTS[effect];
  g.save();
  spec.draw(g, scene, motion, envelope(seconds, spec.seconds));
  g.restore();
}
