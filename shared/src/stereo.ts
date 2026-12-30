/**
 * Stereochemistry from 3D coordinates: R/S by the signed volume of the four substituents in
 * Cahn–Ingold–Prelog order, E/Z by the dot product of the substituents perpendicular to the double
 * bond, and cis/trans for square-planar complexes.
 */
import { type Mol, type Vec3, cross, dot, ligands, neighbors, other, scale, sub, unit } from "./graph.ts";
import type { RingInfo } from "./rings.ts";

/** Below this |det| of unit vectors the centre is too flat to read. */
export const MIN_CHIRAL_VOLUME = 0.08;
const MIN_PLANAR_OFFSET = 0.12;
/** Largest hierarchical digraph explored per centre before giving up (treated as a tie). */
const MAX_NODES = 12_000;

export interface StereoInfo {
  /** Atom index → descriptor ("R", "S", "cis", "trans"). */
  readonly centers: Map<number, string>;
  /** Bond index → "E" or "Z". */
  readonly doubles: Map<number, string>;
  /** Stereogenic atoms and bonds, including those whose geometry is still too flat to read. */
  readonly stereogenic: { atoms: number[]; bonds: number[] };
}

interface Node {
  atom: number;
  /** Atomic number; a mancude (delocalised) duplicate carries the average of the atoms it stands for. */
  z: number;
  /** Atoms on the way back to the centre, or null for a duplicate, which has no substituents. */
  path: readonly number[] | null;
}

class Budget {
  left = MAX_NODES;
}

function childrenOf(mol: Mol, node: Node, budget: Budget): Node[] {
  if (!node.path) return [];
  const { atom, path } = node;
  const parent = path[path.length - 1]!;
  const out: Node[] = [];
  const delocalized = mol.atoms[atom]!.covalent.filter((i) => mol.bonds[i]!.delocalized);
  for (const i of mol.atoms[atom]!.covalent) {
    const bond = mol.bonds[i]!;
    const to = other(bond, atom);
    const z = mol.atoms[to]!.z;
    if (to !== parent) out.push(path.includes(to) ? { atom: to, z, path: null } : { atom: to, z, path: [...path, atom] });
    if (!bond.delocalized && !bond.oxo) for (let k = 1; k < bond.order; k++) out.push({ atom: to, z, path: null });
  }
  if (delocalized.length) {
    const sum = delocalized.reduce((s, i) => s + mol.atoms[other(mol.bonds[i]!, atom)]!.z, 0);
    out.push({ atom, z: sum / delocalized.length, path: null });
  }
  const oxo = mol.atoms[atom]!.covalent.filter((i) => mol.bonds[i]!.oxo);
  if (oxo.length > 1) out.push({ atom, z: mol.atoms[other(mol.bonds[oxo[0]!]!, atom)]!.z, path: null });
  budget.left -= out.length;
  return out;
}

const compareLists = (x: readonly number[], y: readonly number[]): number => {
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (Math.abs(d) > 1e-9) return d;
  }
  return 0;
};

/** One sphere outwards: the atomic numbers to compare, and the next sphere's nodes grouped by rank. */
function sphere(mol: Mol, classes: Node[][], budget: Budget): { sequence: number[][]; next: Node[][] } {
  const sequence: number[][] = [];
  const next: Node[][] = [];
  for (const tied of classes) {
    const expanded = tied.map((node) => {
      const children = childrenOf(mol, node, budget).sort((x, y) => y.z - x.z);
      return { children, zs: children.map((c) => c.z) };
    });
    expanded.sort((x, y) => compareLists(y.zs, x.zs));
    for (let i = 0; i < expanded.length; ) {
      let j = i;
      while (j < expanded.length && compareLists(expanded[i]!.zs, expanded[j]!.zs) === 0) j++;
      const group = expanded.slice(i, j);
      for (const e of group) sequence.push(e.zs);
      const values = [...new Set(group[0]!.zs)];
      for (const z of values) next.push(group.flatMap((e) => e.children.filter((c) => Math.abs(c.z - z) < 1e-9)));
      i = j;
    }
  }
  return { sequence, next };
}

/** Compare two substituents of `centre`; positive when `x` outranks `y`, 0 when they are the same or undecidable. */
function comparePriority(mol: Mol, centre: number, x: number, y: number, budget: Budget): number {
  const dz = mol.atoms[x]!.z - mol.atoms[y]!.z;
  if (dz) return dz;
  let left: Node[][] = [[{ atom: x, z: mol.atoms[x]!.z, path: [centre] }]];
  let right: Node[][] = [[{ atom: y, z: mol.atoms[y]!.z, path: [centre] }]];
  while (left.length && right.length && budget.left > 0) {
    const l = sphere(mol, left, budget);
    const r = sphere(mol, right, budget);
    for (let i = 0; i < Math.max(l.sequence.length, r.sequence.length); i++) {
      const d = compareLists(l.sequence[i] ?? [], r.sequence[i] ?? []);
      if (d) return d;
    }
    left = l.next;
    right = r.next;
  }
  return left.length && budget.left > 0 ? 1 : right.length && budget.left > 0 ? -1 : 0;
}

/** Substituents of `centre` from highest to lowest priority, or null when two of them tie. */
export function cipOrder(mol: Mol, centre: number, substituents: readonly number[]): number[] | null {
  const budget = new Budget();
  const ranked = [...substituents];
  let tie = false;
  ranked.sort((x, y) => {
    const d = comparePriority(mol, centre, y, x, budget);
    if (d === 0) tie = true;
    return d;
  });
  return tie ? null : ranked;
}

/** det[u1−u4, u2−u4, u3−u4] of the unit vectors towards four substituents. */
export function signedVolume(centre: Vec3, p: readonly Vec3[]): number {
  const u = p.map((q) => unit(sub(q, centre)));
  return dot(sub(u[0]!, u[3]!), cross(sub(u[1]!, u[3]!), sub(u[2]!, u[3]!)));
}

const perpendicular = (from: Vec3, to: Vec3, axis: Vec3): Vec3 => {
  const v = sub(to, from);
  return sub(v, scale(axis, dot(v, axis)));
};

export function perceiveStereo(mol: Mol, rings: RingInfo): StereoInfo {
  const centers = new Map<number, string>();
  const doubles = new Map<number, string>();
  const atoms: number[] = [];
  const bonds: number[] = [];
  mol.atoms.forEach((atom, i) => {
    if (atom.z === 6 && atom.covalent.length === 4 && atom.covalent.every((b) => mol.bonds[b]!.order === 1)) {
      const subs = neighbors(mol, i);
      if (subs.filter((s) => mol.atoms[s]!.z === 1).length > 1) return;
      const order = cipOrder(mol, i, subs);
      if (!order) return;
      atoms.push(i);
      const volume = signedVolume(atom.pos, order.map((s) => mol.atoms[s]!.pos));
      if (Math.abs(volume) >= MIN_CHIRAL_VOLUME) centers.set(i, volume > 0 ? "S" : "R");
      return;
    }
    // Square-planar platinum with two pairs of ligands: cis or trans.
    if (atom.z === 78 && atom.coordinate.length === 4) {
      const around = ligands(mol, i);
      const kinds = new Map<number, number[]>();
      for (const l of around) kinds.set(mol.atoms[l]!.z, [...(kinds.get(mol.atoms[l]!.z) ?? []), l]);
      if (kinds.size !== 2 || [...kinds.values()].some((k) => k.length !== 2)) return;
      atoms.push(i);
      const [x, y] = kinds.get(Math.max(...kinds.keys()))!;
      const cosine = dot(unit(sub(mol.atoms[x!]!.pos, atom.pos)), unit(sub(mol.atoms[y!]!.pos, atom.pos)));
      centers.set(i, cosine < -0.6 ? "trans" : "cis");
    }
  });
  mol.bonds.forEach((bond, i) => {
    if (bond.kind !== "covalent" || bond.order !== 2 || bond.delocalized) return;
    if (rings.smallest[i]! > 0 && rings.smallest[i]! < 8) return;
    const pair = [mol.atoms[bond.a]!.z, mol.atoms[bond.b]!.z];
    if (!pair.every((z) => z === 6) && !pair.every((z) => z === 7)) return;
    const high = [bond.a, bond.b].map((atom) => {
      const subs = neighbors(mol, atom).filter((n) => n !== other(bond, atom));
      if (subs.length === 0 || subs.length > 2) return null;
      return subs.length === 1 ? (mol.atoms[atom]!.z === 7 ? subs[0]! : null) : cipOrder(mol, atom, subs)?.[0] ?? null;
    });
    if (high[0] === null || high[1] === null) return;
    bonds.push(i);
    const [A, B] = [mol.atoms[bond.a]!.pos, mol.atoms[bond.b]!.pos];
    const axis = unit(sub(B, A));
    const nA = perpendicular(A, mol.atoms[high[0]!]!.pos, axis);
    const nB = perpendicular(B, mol.atoms[high[1]!]!.pos, axis);
    const product = dot(nA, nB);
    if (Math.abs(product) >= MIN_PLANAR_OFFSET) doubles.set(i, product > 0 ? "Z" : "E");
  });
  return { centers, doubles, stereogenic: { atoms, bonds } };
}
