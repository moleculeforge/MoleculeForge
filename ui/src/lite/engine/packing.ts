/**
 * Places for several molecules in one structure (the ions of a salt, a drug and its hydrochloride): a port of
 * compute/mfcompute/chem/packing.py. Each molecule is moved, as it is, to where it touches those already placed: of the
 * places around them the one of lowest energy, from the atoms' charges and van der Waals attraction.
 */
import { covalentRadius, vdwRadius } from "./elements";
import { SYMBOLS } from "./tables.generated";
import { centroid, cross, dot, eigen, sub, type Vec3 } from "./vectors";

export interface PackedAtom {
  z: number;
  /** Formal charge. */
  charge: number;
  /** Partial charge, from the electronegativities; the formal one where there is none. */
  partial: number;
  neighbours: number[];
}

export const COULOMB = 332.06; // kcal/mol·Å per squared elementary charge
const DEPTH = 0.1; // kcal/mol: the van der Waals attraction of two atoms in contact
const DIRECTIONS = 120;
const PAIRS = 1_000_000; // pairs of atoms compared for one molecule, about a tenth of a second
const HETERO = new Set([7, 8, 9, 16, 17, 34, 35, 53]);
const ACID = new Set([7, 8, 9, 17, 35, 53]);

type Turn = [Vec3, Vec3, Vec3];

/** The 24 rotations of a cube: of a molecule set along its axes, they hold every parallel and every upright one. */
function cubeTurns(): Turn[] {
  const out: Turn[] = [];
  for (const [i, j, k, parity] of [[0, 1, 2, 1], [0, 2, 1, -1], [1, 0, 2, -1], [1, 2, 0, 1], [2, 0, 1, 1], [2, 1, 0, -1]] as const) {
    for (const a of [1, -1]) for (const b of [1, -1]) for (const c of [1, -1]) {
      if (parity * a * b * c < 0) continue; // a reflection
      const turn: Turn = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      turn[0][i] = a;
      turn[1][j] = b;
      turn[2][k] = c;
      out.push(turn);
    }
  }
  return out;
}

const turnedBy = (m: Turn, p: Vec3): Vec3 => m.map((row) => dot(row, p)) as Vec3;

/** `n` directions, evenly spread. */
function sphere(n: number): Vec3[] {
  return Array.from({ length: n }, (_, k): Vec3 => {
    const polar = Math.acos(1 - (2 * (k + 0.5)) / n);
    const around = Math.PI * (1 + Math.sqrt(5)) * (k + 0.5);
    return [Math.sin(polar) * Math.cos(around), Math.sin(polar) * Math.sin(around), Math.cos(polar)];
  });
}

function centred(points: Vec3[]): Vec3[] {
  const mid = centroid(points);
  return points.map((p) => sub(p, mid));
}

/** The points around their centre, turned until their longest extent lies along x and their shortest along z. */
function alongAxes(points: Vec3[]): Vec3[] {
  const from = centred(points);
  const axes = eigen([0, 1, 2].map((i) => [0, 1, 2].map((j) => from.reduce((sum, p) => sum + p[i]! * p[j]!, 0)))).sort((p, q) => q.value - p.value);
  const [x, y] = axes.map((axis) => axis.vector as Vec3) as [Vec3, Vec3];
  return from.map((p) => turnedBy([x, y, cross(x, y)], p)); // a rotation: a chiral molecule stays what it is
}

/** The distance at which two atoms of different molecules touch. A bare cation is no larger than it is in a bond: Na⁺···O
 * 2.3 Å, K⁺···O 2.7, Na⁺···Cl⁻ 2.6. */
function contacts(atoms: PackedAtom[]): (i: number, j: number) => number {
  const size = atoms.map((a) => vdwRadius(SYMBOLS[a.z]!));
  const bond = atoms.map((a) => covalentRadius(SYMBOLS[a.z]!) + 0.1);
  const ion = atoms.map((a) => !a.neighbours.length && a.charge > 0 && a.z > 1);
  const polar = atoms.map((a) => a.z === 1 && a.neighbours.some((n) => ACID.has(atoms[n]!.z)));
  const hetero = atoms.map((a) => HETERO.has(a.z));
  return (i, j) => {
    if (ion[i] !== ion[j]) {
      const [cation, other] = ion[i] ? [i, j] : [j, i];
      return bond[cation]! + (atoms[other]!.partial < 0 ? bond[other]! - 0.1 : 0.85 * size[other]!);
    }
    return ((polar[i] && hetero[j]) || (hetero[i] && polar[j]) ? 0.72 : 0.95) * (size[i]! + size[j]!);
  };
}

/** Where the molecule `moving` goes beside the atoms `placed`: its turns and the directions, tried one with another. */
function place(moving: Vec3[], placed: Vec3[], contact: Float64Array, charges: Float64Array): Vec3[] {
  const count = Math.max(8, Math.min(DIRECTIONS, Math.floor(PAIRS / (24 * contact.length))));
  const turns = cubeTurns().slice(0, Math.max(1, Math.min(24, Math.floor(PAIRS / (count * contact.length)))));
  const directions = sphere(count);
  let least = Infinity;
  let best = moving;
  const along = new Float64Array(contact.length);
  const across = new Float64Array(contact.length);
  for (const turn of turns) {
    const turned = moving.map((p) => turnedBy(turn, p));
    for (const u of directions) {
      let touching = 0;
      let k = 0;
      for (const p of turned) for (const q of placed) {
        const [x, y, z] = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
        const s = x * u[0] + y * u[1] + z * u[2];
        const off = Math.max(0, x * x + y * y + z * z - s * s);
        const reach = contact[k]! ** 2 - off;
        if (reach > 0) touching = Math.max(touching, s + Math.sqrt(reach));
        along[k] = s;
        across[k++] = off;
      }
      let energy = 0;
      for (k = 0; k < contact.length; k++) {
        const distance = Math.sqrt(across[k]! + (along[k]! - touching) ** 2);
        const pull = (contact[k]! / 0.95 / distance) ** 6;
        energy += (COULOMB * charges[k]!) / distance + DEPTH * (pull * pull - 2 * pull);
      }
      if (energy < least - 1e-9) {
        least = energy;
        best = turned.map((p): Vec3 => [p[0] + touching * u[0], p[1] + touching * u[1], p[2] + touching * u[2]]);
      }
    }
  }
  return best;
}

/** The coordinates with the separate molecules (`parts`, their atoms) beside each other, each with its own geometry. */
export function setApart(positions: Vec3[], parts: number[][], atoms: PackedAtom[]): Vec3[] {
  if (parts.length < 2) return positions;
  const contact = contacts(atoms);
  const net = new Map(parts.map((p) => [p, p.reduce((sum, i) => sum + atoms[i]!.charge, 0)]));
  const waiting = [...parts].sort((p, q) => q.length - p.length || p[0]! - q[0]!);
  const out = [...positions];
  const write = (part: number[], points: Vec3[]) => part.forEach((i, k) => (out[i] = points[k]!));
  const first = waiting.shift()!;
  write(first, alongAxes(first.map((i) => positions[i]!)));
  const done = [...first];
  let total = net.get(first)!;
  while (waiting.length) {
    // the one that leaves the least charge comes next, so that an anion lies between two cations
    const part = waiting.reduce((best, p) => (Math.abs(total + net.get(p)!) < Math.abs(total + net.get(best)!) ? p : best));
    waiting.splice(waiting.indexOf(part), 1);
    write(done, centred(done.map((i) => out[i]!)));
    const pairs = part.flatMap((i) => done.map((j) => [i, j] as const));
    write(part, place(alongAxes(part.map((i) => positions[i]!)), done.map((j) => out[j]!),
      Float64Array.from(pairs, ([i, j]) => contact(i, j)), Float64Array.from(pairs, ([i, j]) => atoms[i]!.partial * atoms[j]!.partial)));
    done.push(...part);
    total += net.get(part)!;
  }
  return centred(out);
}
