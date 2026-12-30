/**
 * The studio's own geometry engine: bond springs, VSEPR angles, planar π systems, chirality and soft
 * repulsion, integrated with heavy damping. It is made to be safe rather than exact: distances never
 * fall below 0.15 Å in a denominator, forces and time steps are clamped, and nothing is random.
 */
import { elementByZ } from "./chemistryConstants.ts";
import { type Analysis, analyze } from "./canonical.ts";
import { type Mol, type SnapAtom, type SnapBond, type Snapshot, type Vec3, add, cross, dist, dot, ligands, neighbors, norm, other, scale, sub, unit } from "./graph.ts";
import { lonePairDelocalized } from "./aromatic.ts";
import { lonePairs, missingBonds, vseprAngle } from "./precision.ts";

export const MIN_SAFE_DISTANCE = 0.15;
export const MAX_FORCE = 60;
export const DAMPING = 0.82;
export const MAX_DT = 0.033;

interface Spring {
  a: number;
  b: number;
  length: number;
  k: number;
}
interface Planar {
  centre: number;
  around: [number, number, number];
}
/** The atoms x–a=b–y about a flat bond, x and y on the same side of it or on opposite sides. */
interface Torsion {
  atoms: [number, number, number, number];
  together: boolean;
}
interface Chiral {
  atoms: [number, number, number, number];
  target: number;
}

const ORDER_SHRINK: Record<string, number> = { "1": 1, "1.5": 0.93, "2": 0.87, "3": 0.78 };

/** Deterministic unit vector for a pair of coincident atoms. */
function fallbackDirection(i: number, j: number): Vec3 {
  const t = (i * 12.9898 + j * 78.233) % (2 * Math.PI);
  const c = Math.cos(i * 4.1414 + j * 2.7183);
  const s = Math.sqrt(1 - c * c);
  return [s * Math.cos(t), s * Math.sin(t), c];
}

/** Bond length used by the springs and by new atoms, Å. */
export function idealLength(mol: Mol, bond: number): number {
  const b = mol.bonds[bond]!;
  // Hydrogen's covalent radius is taken from its bonds to other elements; H₂ itself is longer than twice that.
  if (mol.atoms[b.a]!.z === 1 && mol.atoms[b.b]!.z === 1) return 0.74;
  const sum = elementByZ(mol.atoms[b.a]!.z)!.radius + elementByZ(mol.atoms[b.b]!.z)!.radius;
  if (b.kind === "ionic") return sum;
  return sum * ORDER_SHRINK[b.delocalized || b.oxo ? "1.5" : String(b.order)]!;
}

/**
 * Electron domains around an atom and how many of them are lone pairs. An atom beside a double bond that lacks one more
 * neighbour keeps the place for it: it is bent already, so that the double bond is one isomer (E or Z) from the beginning.
 */
export function domains(mol: Mol, atom: number): { steric: number; pairs: number } {
  const count = ligands(mol, atom).length;
  let pairs = lonePairs(mol, atom) - mol.atoms[atom]!.coordinate.length;
  if (pairs < 0) pairs = 0;
  if (lonePairDelocalized(mol, atom) && count >= 2) pairs = Math.max(0, pairs - 1);
  const open = count === 2 && pairs === 0 && missingBonds(mol, atom) === 1 ? 1 : 0;
  return { steric: count + pairs + open, pairs };
}

const square = (x: number) => x * x;
const angleDistance = (r1: number, r2: number, degrees: number) => Math.sqrt(square(r1) + square(r2) - 2 * r1 * r2 * Math.cos((degrees * Math.PI) / 180));

export interface RelaxOptions {
  /** Wanted sign of the chiral volume (neighbours in index order) per stereocentre; others keep theirs. */
  chirality?: ReadonlyMap<number, 1 | -1>;
}

/** Signed volume of the first four neighbours in index order, in Å³. */
export function chiralVolume(positions: readonly Vec3[], around: readonly number[]): number {
  const [p1, p2, p3, p4] = around.map((i) => positions[i]!) as [Vec3, Vec3, Vec3, Vec3];
  return dot(sub(p1, p4), cross(sub(p2, p4), sub(p3, p4)));
}

export class Relaxer {
  readonly positions: [number, number, number][];
  private readonly velocity: [number, number, number][];
  private readonly springs: Spring[] = [];
  private readonly repel: { a: number; b: number; min: number }[] = [];
  /** Ligands of centres with five or more domains, which spread out by repulsion alone. */
  private readonly spread: number[][] = [];
  private readonly planar: Planar[] = [];
  private readonly torsions: Torsion[] = [];
  private readonly linear: { centre: number; a: number; b: number }[] = [];
  private readonly chiral: Chiral[] = [];
  /** Largest movement in the last step, Å. */
  maxMove = Infinity;

  constructor(analysis: Analysis, options: RelaxOptions = {}) {
    const { mol, rings, stereo } = analysis;
    const n = mol.atoms.length;
    this.positions = mol.atoms.map((a) => a.pos.map((v) => (Number.isFinite(v) ? v : 0)) as [number, number, number]);
    this.velocity = mol.atoms.map(() => [0, 0, 0]);
    const near = new Set<number>();
    const key = (a: number, b: number) => (a < b ? a * n + b : b * n + a);
    const spring = (a: number, b: number, length: number, k: number) => {
      if (a === b || near.has(key(a, b))) return;
      near.add(key(a, b));
      this.springs.push({ a, b, length, k });
    };
    mol.bonds.forEach((b, i) => spring(b.a, b.b, idealLength(mol, i), b.kind === "ionic" ? 12 : 60));
    // Oppositely charged parts pull each other into contact.
    if (analysis.parts.length > 1) {
      const charged = mol.atoms.flatMap((a, i) => (a.charge ? [i] : []));
      const partOf = new Map(analysis.parts.flatMap((p, k) => p.map((i) => [i, k] as const)));
      for (const i of charged) {
        for (const j of charged) {
          if (j <= i || partOf.get(i) === partOf.get(j) || mol.atoms[i]!.charge * mol.atoms[j]!.charge >= 0) continue;
          spring(i, j, elementByZ(mol.atoms[i]!.z)!.radius + elementByZ(mol.atoms[j]!.z)!.radius, 6);
        }
      }
    }
    const lengthBetween = (centre: number, end: number) => {
      const i = [...mol.atoms[centre]!.covalent, ...mol.atoms[centre]!.coordinate].find((b) => other(mol.bonds[b]!, centre) === end)!;
      return idealLength(mol, i);
    };
    const ringAngle = new Map<number, number>();
    for (const ring of rings.rings) {
      if (ring.length > 5) continue;
      ring.forEach((c, i) => {
        const [x, y] = [ring[(i + 1) % ring.length]!, ring[(i + ring.length - 1) % ring.length]!];
        const id = key(x, y) * n + c;
        ringAngle.set(id, ((ring.length - 2) * 180) / ring.length);
      });
    }
    const flat = this.positions.every((p) => Math.abs(p[2] - this.positions[0]![2]) < 1e-3);
    mol.atoms.forEach((atom, c) => {
      const around = ligands(mol, c);
      if (around.length < 2) return;
      const { steric, pairs } = domains(mol, c);
      if (atom.coordinate.length === 4 && (atom.z === 78 || atom.z === 79 || atom.z === 29 || atom.z === 26 || atom.z === 12 || atom.z === 27)) {
        // Square planar: keep the opposite partner each ligand already has.
        const order = this.byAngle(c, around);
        for (let i = 0; i < 4; i++) {
          for (let j = i + 1; j < 4; j++) spring(order[i]!, order[j]!, angleDistance(lengthBetween(c, order[i]!), lengthBetween(c, order[j]!), j - i === 2 ? 180 : 90), 14);
        }
        this.planar.push({ centre: c, around: [order[0]!, order[1]!, order[2]!] });
        return;
      }
      if (steric >= 5) {
        this.spread.push(around);
        for (let i = 0; i < around.length; i++) for (let j = i + 1; j < around.length; j++) near.add(key(around[i]!, around[j]!));
        return;
      }
      const ideal = atom.coordinate.length >= 5 ? 90 : vseprAngle(steric, pairs);
      for (let i = 0; i < around.length; i++) {
        for (let j = i + 1; j < around.length; j++) {
          const degrees = ringAngle.get(key(around[i]!, around[j]!) * n + c) ?? ideal;
          spring(around[i]!, around[j]!, angleDistance(lengthBetween(c, around[i]!), lengthBetween(c, around[j]!), degrees), 16);
        }
      }
      if (steric === 2 && around.length === 2) this.linear.push({ centre: c, a: around[0]!, b: around[1]! });
      if (steric === 3 && around.length === 3) this.planar.push({ centre: c, around: around as [number, number, number] });
    });
    // Double and aromatic bonds are flat: the outer atoms keep the side they are on, except in small
    // rings, where the side follows from the ring itself. The two outer atoms of one end are on opposite
    // sides, so a twisted bond is looked at as a whole: all its distances ask for the isomer it is nearer to.
    mol.bonds.forEach((b, i) => {
      if (b.kind !== "covalent") return;
      const amide = lonePairDelocalized(mol, b.a) || lonePairDelocalized(mol, b.b);
      const conjugated = b.order === 2 || b.delocalized || (amide && domains(mol, b.a).steric === 3 && domains(mol, b.b).steric === 3);
      if (!conjugated) return;
      const axis = unit(sub(this.positions[b.b]!, this.positions[b.a]!));
      const side = (from: number, to: number) => {
        const v = sub(this.positions[to]!, this.positions[from]!);
        return sub(v, scale(axis, dot(v, axis)));
      };
      const l = idealLength(mol, i);
      const ring = rings.ringBonds.findIndex((r) => r.length <= 7 && r.includes(i));
      const inside = ring < 0 ? null : new Set(rings.rings[ring]);
      const [left, right] = [ligands(mol, b.a).filter((x) => x !== b.b), ligands(mol, b.b).filter((y) => y !== b.a)];
      const across = (from: number, outer: number[]) => (outer.length === 2 ? sub(side(from, outer[0]!), side(from, outer[1]!)) : side(from, outer[0]!));
      // Sulfur's and phosphorus' three other neighbours cannot all lie in one plane with the bond.
      const pairwise = left.length > 2 || right.length > 2;
      const firstsTogether = !pairwise && left.length > 0 && right.length > 0 && dot(across(b.a, left), across(b.b, right)) > 0;
      for (const x of left) {
        for (const y of right) {
          if (x === y || mol.atoms[x]!.z === 78) continue;
          const [r1, r2] = [lengthBetween(b.a, x), lengthBetween(b.b, y)];
          const [t1, t2] = [b.a, b.b].map((c, k) => {
            const id = ringAngle.get(key(k ? b.a : b.b, k ? y : x) * n + c) ?? vseprAngle(domains(mol, c).steric, domains(mol, c).pairs);
            return (id * Math.PI) / 180;
          }) as [number, number];
          const together = inside ? inside.has(x) === inside.has(y) : pairwise ? dot(side(b.a, x), side(b.b, y)) > 0 : (left.indexOf(x) === right.indexOf(y)) === firstsTogether;
          const along = l - r1 * Math.cos(t1) - r2 * Math.cos(t2);
          const apart = r1 * Math.sin(t1) - (together ? 1 : -1) * r2 * Math.sin(t2);
          spring(x, y, Math.hypot(along, apart), 6);
          if (!pairwise) this.torsions.push({ atoms: [x, b.a, b.b, y], together });
        }
      }
    });
    // A drawing is flat: lift atoms out of the page so tetrahedral centres can form.
    if (flat && n > 2) {
      this.positions.forEach((p, i) => {
        const sp3 = mol.atoms[i]!.covalent.length === 1 || domains(mol, i).steric === 4;
        if (sp3) p[2] += 0.35 * Math.sin(i * 2.399 + 0.7);
      });
    }
    // Stereocentres: hold the current handedness, or push towards the wanted one.
    for (const c of stereo.stereogenic.atoms) {
      const around = neighbors(mol, c).sort((x, y) => x - y);
      if (around.length !== 4) continue;
      const wanted = options.chirality?.get(c);
      const now = chiralVolume(this.positions, around);
      const sign = wanted ?? (Math.abs(now) > 0.05 ? Math.sign(now) : 0);
      if (!sign) continue;
      const [l1, l2, l3, l4] = around.map((a) => lengthBetween(c, a)) as [number, number, number, number];
      this.chiral.push({ atoms: around as Chiral["atoms"], target: sign * 1.54 * ((l1 + l2 + l3 + l4) / 4) ** 3 * 1.2 });
    }
    for (let a = 0; a < n; a++) {
      for (let b = a + 1; b < n; b++) {
        if (near.has(key(a, b))) continue;
        const h = (mol.atoms[a]!.z === 1 ? 1 : 0) + (mol.atoms[b]!.z === 1 ? 1 : 0);
        this.repel.push({ a, b, min: h === 2 ? 2.2 : h === 1 ? 2.6 : 3.0 });
      }
    }
  }

  /** Ligands sorted by angle around their common plane, so neighbours in the list are neighbours in space. */
  private byAngle(centre: number, around: number[]): number[] {
    const c = this.positions[centre]!;
    const v = around.map((i) => unit(sub(this.positions[i]!, c)));
    const x = norm(v[0]!) > 0 ? v[0]! : ([1, 0, 0] as Vec3);
    let normal: Vec3 = [0, 0, 0];
    for (const w of v) if (norm(cross(x, w)) > norm(normal)) normal = cross(x, w);
    const z = norm(normal) > 1e-6 ? unit(normal) : ([0, 0, 1] as Vec3);
    const y = cross(z, x);
    return around.map((i, k) => ({ i, t: Math.atan2(dot(v[k]!, y), dot(v[k]!, x)) })).sort((p, q) => p.t - q.t).map((e) => e.i);
  }

  /** Advance by `dt` seconds (clamped, so a tab that slept for 30 s takes one ordinary step). */
  step(dt = MAX_DT): number {
    const h = Math.min(Math.max(Number.isFinite(dt) ? dt : MAX_DT, 0), MAX_DT);
    const p = this.positions;
    const force = p.map(() => [0, 0, 0] as [number, number, number]);
    const push = (i: number, v: Vec3, k: number) => {
      force[i]![0] += v[0] * k;
      force[i]![1] += v[1] * k;
      force[i]![2] += v[2] * k;
    };
    const pair = (a: number, b: number, magnitude: (d: number) => number) => {
      const dx = p[b]![0] - p[a]![0];
      const dy = p[b]![1] - p[a]![1];
      const dz = p[b]![2] - p[a]![2];
      const real = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const d = Math.max(real, MIN_SAFE_DISTANCE);
      const direction: Vec3 = real > 1e-6 ? [dx / real, dy / real, dz / real] : fallbackDirection(a, b);
      const f = magnitude(d);
      push(a, direction, f);
      push(b, direction, -f);
    };
    for (const s of this.springs) pair(s.a, s.b, (d) => s.k * (d - s.length));
    for (const r of this.repel) {
      const dx = p[r.b]![0] - p[r.a]![0];
      const dy = p[r.b]![1] - p[r.a]![1];
      const dz = p[r.b]![2] - p[r.a]![2];
      if (dx * dx + dy * dy + dz * dz < r.min * r.min) pair(r.a, r.b, (d) => -7 * (r.min - d));
    }
    for (const around of this.spread) {
      for (let i = 0; i < around.length; i++) {
        for (let j = i + 1; j < around.length; j++) pair(around[i]!, around[j]!, (d) => -18 / (d * d));
      }
    }
    // Four atoms in one plane: the volume they span should be zero (a true gradient, so nothing starts to spin).
    const flatten = (centre: number, [i, j, l]: Planar["around"]) => {
      const c = p[centre]!;
      const [u, v, w] = [sub(p[i]!, c), sub(p[j]!, c), sub(p[l]!, c)];
      const k = -1.6 * dot(u, cross(v, w));
      const [g1, g2, g3] = [cross(v, w), cross(w, u), cross(u, v)];
      push(i, g1, k);
      push(j, g2, k);
      push(l, g3, k);
      push(centre, [-(g1[0] + g2[0] + g3[0]), -(g1[1] + g2[1] + g3[1]), -(g1[2] + g2[2] + g3[2])], k);
    };
    for (const { centre, around } of this.planar) flatten(centre, around);
    // The distances across a double bond hardly change any more when it is nearly flat. This takes it the rest of the way, once
    // both outer atoms are on their sides.
    for (const { atoms: [x, a, b, y], together } of this.torsions) {
      const axis = unit(sub(p[b]!, p[a]!));
      const [v, w] = [sub(p[x]!, p[a]!), sub(p[y]!, p[b]!)];
      const beside = dot(v, w) - dot(v, axis) * dot(w, axis) > 0;
      if (beside === together) flatten(a, [x, b, y]);
    }
    // Linear centres sit half-way between their two neighbours.
    for (const { centre, a, b } of this.linear) {
      const axis = unit(sub(p[b]!, p[a]!));
      const v = sub(p[centre]!, p[a]!);
      const off = sub(v, scale(axis, dot(v, axis)));
      push(centre, off, -24);
      push(a, off, 12);
      push(b, off, 12);
    }
    for (const { atoms, target } of this.chiral) {
      const [p1, p2, p3, p4] = [p[atoms[0]]!, p[atoms[1]]!, p[atoms[2]]!, p[atoms[3]]!];
      const [u, v, w] = [sub(p1, p4), sub(p2, p4), sub(p3, p4)];
      const volume = dot(u, cross(v, w));
      const wrong = volume * target < 0;
      const k = Math.max(-4, Math.min(4, target - volume)) * (wrong ? 2.4 : Math.abs(volume) < Math.abs(target) * 0.7 ? 1 : 0);
      if (k === 0) continue;
      const [g1, g2, g3] = [cross(v, w), cross(w, u), cross(u, v)];
      push(atoms[0], g1, k);
      push(atoms[1], g2, k);
      push(atoms[2], g3, k);
      push(atoms[3], [-(g1[0] + g2[0] + g3[0]), -(g1[1] + g2[1] + g3[1]), -(g1[2] + g2[2] + g3[2])], k);
    }
    let move = 0;
    for (let i = 0; i < p.length; i++) {
      const f = force[i]!;
      const size = Math.sqrt(f[0] * f[0] + f[1] * f[1] + f[2] * f[2]);
      const clamp = size > MAX_FORCE ? MAX_FORCE / size : 1;
      const v = this.velocity[i]!;
      let moved = 0;
      for (let k = 0; k < 3; k++) {
        v[k] = (v[k]! + f[k]! * clamp * h) * DAMPING;
        const d = v[k]! * h * 4;
        p[i]![k]! += d;
        moved += d * d;
      }
      move = Math.max(move, moved);
    }
    this.maxMove = Math.sqrt(move);
    return this.maxMove;
  }

  /** Step until nothing moves or `steps` is reached. */
  run(steps = 600): this {
    for (let i = 0; i < steps; i++) if (this.step() < 2e-5 && i > 30) break;
    return this;
  }
}

/** Relaxed coordinates of an analysed molecule. */
export const relaxPositions = (analysis: Analysis, steps = 600): Vec3[] =>
  analysis.mol.atoms.length < 2 ? analysis.mol.atoms.map((a) => a.pos) : new Relaxer(analysis).run(steps).positions;

/** Relax a snapshot and return it with new positions. */
export function relaxSnapshot(snapshot: Snapshot, options: RelaxOptions & { steps?: number } = {}): Snapshot {
  if (snapshot.atoms.length < 2) return snapshot;
  const relaxer = new Relaxer(analyze(snapshot), options).run(options.steps ?? 600);
  return { atoms: snapshot.atoms.map((a, i) => ({ ...a, pos: [...relaxer.positions[i]!] as Vec3 })), bonds: snapshot.bonds };
}

/** What is right and what is up for somebody who looks from `eye` (a unit vector towards them). The stage keeps its y axis upright. */
export function screenAxes(eye: Vec3): { right: Vec3; up: Vec3 } {
  const across = cross([0, 1, 0], eye);
  const right: Vec3 = norm(across) > 1e-3 ? unit(across) : [1, 0, 0];
  return { right, up: cross(eye, right) };
}

/** Directions all round, about five degrees apart. */
const SAMPLES: readonly Vec3[] = Array.from({ length: 2000 }, (_v, s) => {
  const z = 1 - (2 * (s + 0.5)) / 2000;
  const t = s * Math.PI * (3 - Math.sqrt(5));
  const r = Math.sqrt(1 - z * z);
  return [r * Math.cos(t), r * Math.sin(t), z];
});

/**
 * Directions for `count` new neighbours of an atom, as nearly as possible at the angle its electron domains ask for. Of
 * equally good ones the one with the most `room` is taken, then the one that shows best from `eye`: across the line of
 * sight, a little turned so that nothing hides behind the atom, and downwards, the way water is drawn.
 */
function freeDirections(existing: readonly Vec3[], count: number, degrees: number, eye: Vec3, room: (v: Vec3) => number): Vec3[] {
  const { right: across, up } = screenAxes(eye);
  const turned = unit(add(eye, scale(across, 0.36)));
  const right = unit(sub(across, scale(eye, 0.36)));
  const ideal = (degrees * Math.PI) / 180;
  const taken = existing.map(unit).filter((v) => norm(v) > 0);
  const out: Vec3[] = [];
  if (taken.length === 0) out.push(count === 1 ? right : add(scale(right, Math.sin(ideal / 2)), scale(up, -Math.cos(ideal / 2))));
  while (out.length < count) {
    const around = [...taken, ...out];
    let [best, least] = [SAMPLES[0]!, Infinity];
    for (const v of SAMPLES) {
      const strain = around.reduce((sum, d) => sum + square(Math.acos(Math.max(-1, Math.min(1, dot(d, v)))) - ideal), 0);
      // The preferences only choose between directions that strain the angles equally little. The room, up to 3 Å, is looked at last because it takes longest.
      const cost = strain + 0.01 * square(dot(v, turned)) + 0.003 * dot(v, up);
      if (cost - 0.03 >= least) continue;
      const total = cost - 0.01 * room(v);
      if (total < least) [best, least] = [v, total];
    }
    out.push(best);
  }
  return out;
}

/** Add the hydrogens every unfinished atom still needs, seen from `eye`. Existing atoms keep their indices. */
export function fillHydrogens(snapshot: Snapshot, eye: Vec3 = [0, 0, 1]): Snapshot {
  const { mol } = analyze(snapshot);
  // A ring drawn with aromatic bonds has no double bonds yet: each of its carbons will get one.
  const drawnAromatic = new Set(mol.kekulized ? [] : snapshot.bonds.flatMap((b) => (b.order === 1.5 ? [b.a, b.b] : [])));
  const missing = mol.atoms.map((atom, i) => (atom.z === 1 ? 0 : Math.max(0, missingBonds(mol, i) - (drawnAromatic.has(i) ? 1 : 0))));
  if (missing.every((n) => n === 0)) return { atoms: [...snapshot.atoms], bonds: [...snapshot.bonds] };
  // The finished molecule's electron domains set the angles, so it is put together first and arranged afterwards.
  const atoms: SnapAtom[] = [...snapshot.atoms];
  const bonds: SnapBond[] = [...snapshot.bonds];
  missing.forEach((count, i) => {
    for (let k = 0; k < count; k++) {
      atoms.push({ z: 1, charge: 0, pos: mol.atoms[i]!.pos });
      bonds.push({ a: i, b: atoms.length - 1, order: 1 });
    }
  });
  const whole = analyze({ atoms, bonds }).mol;
  let next = snapshot.atoms.length;
  missing.forEach((count, i) => {
    if (count === 0) return;
    const centre = mol.atoms[i]!;
    const { steric, pairs } = domains(whole, i);
    const length = elementByZ(centre.z)!.radius + elementByZ(1)!.radius;
    const at = (v: Vec3) => add(centre.pos, scale(v, length));
    const bonded = ligands(mol, i);
    const others = atoms.slice(0, next).filter((_a, j) => j !== i && !bonded.includes(j));
    // Beyond 3 Å it makes no difference how far away the others are.
    const room = (v: Vec3) => others.reduce((least, o) => Math.min(least, dist(at(v), o.pos)), 3);
    const existing = bonded.map((j) => sub(mol.atoms[j]!.pos, centre.pos));
    for (const v of freeDirections(existing, count, steric >= 5 ? 90 : vseprAngle(steric, pairs), eye, room)) {
      atoms[next] = { ...atoms[next]!, pos: at(v) };
      next++;
    }
  });
  return { atoms, bonds };
}

/** Handedness of every readable stereocentre, for `RelaxOptions.chirality`. */
export function chiralitySigns(analysis: Analysis): Map<number, 1 | -1> {
  const { mol, stereo } = analysis;
  const out = new Map<number, 1 | -1>();
  for (const c of stereo.stereogenic.atoms) {
    const around = neighbors(mol, c).sort((x, y) => x - y);
    if (around.length !== 4) continue;
    const volume = chiralVolume(mol.atoms.map((a) => a.pos), around);
    if (Math.abs(volume) > 0.05) out.set(c, volume > 0 ? 1 : -1);
  }
  return out;
}

/** Turn one stereocentre into its mirror image and let the rest of the molecule settle around it. */
export function invertCentre(snapshot: Snapshot, centre: number): Snapshot {
  const analysis = analyze(snapshot);
  const signs = chiralitySigns(analysis);
  signs.set(centre, signs.get(centre) === 1 ? -1 : 1);
  return relaxSnapshot(snapshot, { chirality: signs, steps: 900 });
}

/** Swap E and Z: turn one end of a double bond by 180° about its axis. */
export function flipDoubleBond(snapshot: Snapshot, bond: number): Snapshot {
  const { mol } = analyze(snapshot);
  const { a, b } = mol.bonds[bond]!;
  const side = new Set([b]);
  const queue = [b];
  while (queue.length) {
    for (const n of ligands(mol, queue.pop()!)) {
      if (n === a && side.size === 1) continue;
      if (n !== a && !side.has(n)) {
        side.add(n);
        queue.push(n);
      }
    }
  }
  const origin = mol.atoms[a]!.pos;
  const axis = unit(sub(mol.atoms[b]!.pos, origin));
  const atoms = snapshot.atoms.map((atom, i) => {
    if (!side.has(i)) return atom;
    const v = sub(atom.pos, origin);
    const along = scale(axis, dot(v, axis));
    return { ...atom, pos: [origin[0] + 2 * along[0] - v[0], origin[1] + 2 * along[1] - v[1], origin[2] + 2 * along[2] - v[2]] as Vec3 };
  });
  return { atoms, bonds: snapshot.bonds };
}

/** Bond angle in degrees. */
export function bondAngle(p: readonly Vec3[], a: number, centre: number, b: number): number {
  const cosine = dot(unit(sub(p[a]!, p[centre]!)), unit(sub(p[b]!, p[centre]!)));
  return (Math.acos(Math.max(-1, Math.min(1, cosine))) * 180) / Math.PI;
}

export const bondLength = (p: readonly Vec3[], a: number, b: number): number => dist(p[a]!, p[b]!);
