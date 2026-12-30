/** Ring perception: ring bonds, the smallest ring through each bond, and an SSSR. */
import { type Mol, components, other } from "./graph.ts";

/** Structures with more independent rings than this are refused before any ring search. */
export const MAX_RINGS = 60;

interface Edge {
  a: number;
  b: number;
  index: number;
}
/** Rings are made of covalent bonds; a metal bound inside a macrocycle does not cut it into smaller ones. */
const covalentEdges = (mol: Mol): Edge[] => mol.bonds.flatMap((b, index) => (b.kind === "covalent" ? [{ a: b.a, b: b.b, index }] : []));

export interface RingInfo {
  /** Atoms of each ring of the smallest set of smallest rings, in ring order. */
  readonly rings: number[][];
  /** Bond indices of each ring. */
  readonly ringBonds: number[][];
  /** Size of the smallest ring through each bond, 0 when it is in none. Independent of the SSSR chosen. */
  readonly smallest: number[];
}

/** Number of independent rings, found without a ring search. */
export function ringCount(mol: Mol): number {
  const edges = covalentEdges(mol);
  return edges.length - mol.atoms.length + components(mol.atoms.length, edges).length;
}

/** Shortest path from one end of a bond to the other without using it, as bond indices. */
function shortestCycle(adjacency: Edge[][], bond: Edge, size: number): { bonds: number[]; atoms: number[] } | null {
  const from = new Int32Array(size).fill(-1);
  const via: (Edge | undefined)[] = new Array(size);
  const queue = [bond.a];
  from[bond.a] = bond.a;
  for (let head = 0; head < queue.length; head++) {
    const at = queue[head]!;
    if (at === bond.b) break;
    for (const e of adjacency[at]!) {
      if (e.index === bond.index) continue;
      const to = other(e, at);
      if (from[to] !== -1) continue;
      from[to] = at;
      via[to] = e;
      queue.push(to);
    }
  }
  if (from[bond.b] === -1) return null;
  const bonds = [bond.index];
  const atoms = [bond.b];
  for (let at = bond.b; at !== bond.a; at = from[at]!) {
    bonds.push(via[at]!.index);
    atoms.push(from[at]!);
  }
  return { bonds, atoms };
}

export function perceiveRings(mol: Mol): RingInfo {
  const n = mol.atoms.length;
  let edges = covalentEdges(mol);
  // Strip chains and leaves: what remains is the cyclic core (and bridges between rings).
  const degree = new Array<number>(n).fill(0);
  for (const e of edges) {
    degree[e.a]!++;
    degree[e.b]!++;
  }
  for (let changed = true; changed; ) {
    changed = false;
    edges = edges.filter((e) => {
      if (degree[e.a]! > 1 && degree[e.b]! > 1) return true;
      degree[e.a]!--;
      degree[e.b]!--;
      changed = true;
      return false;
    });
  }
  const adjacency: Edge[][] = Array.from({ length: n }, () => []);
  for (const e of edges) {
    adjacency[e.a]!.push(e);
    adjacency[e.b]!.push(e);
  }
  const smallest = new Array<number>(mol.bonds.length).fill(0);
  const ringEdges: Edge[] = [];
  for (const e of edges) {
    const cycle = shortestCycle(adjacency, e, n);
    if (cycle) {
      smallest[e.index] = cycle.bonds.length;
      ringEdges.push(e);
    }
  }

  // Horton's candidates: for every ring atom and ring bond, the shortest cycle through both.
  const ringAdjacency: Edge[][] = Array.from({ length: n }, () => []);
  for (const e of ringEdges) {
    ringAdjacency[e.a]!.push(e);
    ringAdjacency[e.b]!.push(e);
  }
  const ringAtoms = [...new Set(ringEdges.flatMap((e) => [e.a, e.b]))].sort((x, y) => x - y);
  const wanted = ringEdges.length - ringAtoms.length + countParts(ringAtoms, ringAdjacency);
  const candidates = new Map<string, { bonds: number[]; atoms: number[] }>();
  for (const root of ringAtoms) {
    const parent = new Int32Array(n).fill(-1);
    const via: (Edge | undefined)[] = new Array(n);
    const depth = new Int32Array(n).fill(-1);
    const queue = [root];
    parent[root] = root;
    depth[root] = 0;
    for (let head = 0; head < queue.length; head++) {
      const at = queue[head]!;
      for (const e of ringAdjacency[at]!) {
        const to = other(e, at);
        if (parent[to] !== -1) continue;
        parent[to] = at;
        via[to] = e;
        depth[to] = depth[at]! + 1;
        queue.push(to);
      }
    }
    const pathUp = (at: number): number[] => {
      const path = [at];
      while (at !== root) path.push((at = parent[at]!));
      return path;
    };
    for (const e of ringEdges) {
      if (depth[e.a] === -1 || via[e.a]?.index === e.index || via[e.b]?.index === e.index) continue;
      const left = pathUp(e.a);
      const right = pathUp(e.b);
      const leftSet = new Set(left);
      if (right.some((atom) => atom !== root && leftSet.has(atom))) continue; // not a simple cycle through the root
      const atoms = [...left.reverse(), ...right.slice(0, -1)];
      const bonds = [e.index, ...left.filter((a) => a !== root).map((a) => via[a]!.index), ...right.filter((a) => a !== root).map((a) => via[a]!.index)];
      const key = [...bonds].sort((x, y) => x - y).join(",");
      if (!candidates.has(key)) candidates.set(key, { bonds, atoms });
    }
  }
  const sorted = [...candidates.values()].sort((x, y) => x.bonds.length - y.bonds.length);
  // Keep the shortest linearly independent cycles (Gaussian elimination over GF(2)).
  const position = new Map(ringEdges.map((e, i) => [e.index, i]));
  const words = Math.ceil(ringEdges.length / 32);
  const basis: { pivot: number; bits: Uint32Array }[] = [];
  const rings: number[][] = [];
  const ringBonds: number[][] = [];
  for (const cycle of sorted) {
    if (rings.length === wanted) break;
    const bits = new Uint32Array(words);
    for (const b of cycle.bonds) {
      const p = position.get(b)!;
      bits[p >> 5]! ^= 1 << (p & 31);
    }
    for (const row of basis) {
      if ((bits[row.pivot >> 5]! >>> (row.pivot & 31)) & 1) for (let w = 0; w < words; w++) bits[w]! ^= row.bits[w]!;
    }
    const word = bits.findIndex((w) => w !== 0);
    if (word < 0) continue;
    basis.push({ pivot: word * 32 + (31 - Math.clz32(bits[word]! & -bits[word]!)), bits });
    rings.push(cycle.atoms);
    ringBonds.push(cycle.bonds);
  }
  return { rings, ringBonds, smallest };
}

function countParts(atoms: number[], adjacency: Edge[][]): number {
  const seen = new Set<number>();
  let parts = 0;
  for (const start of atoms) {
    if (seen.has(start)) continue;
    parts++;
    const stack = [start];
    seen.add(start);
    while (stack.length) {
      const at = stack.pop()!;
      for (const e of adjacency[at]!) {
        const to = other(e, at);
        if (!seen.has(to)) {
          seen.add(to);
          stack.push(to);
        }
      }
    }
  }
  return parts;
}
