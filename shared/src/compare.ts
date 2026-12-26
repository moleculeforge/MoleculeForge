/** What separates a drawing from the molecule a player is trying to build: atoms still to add, and mirrored centres. */
import { type Analysis, analyze, constitutionLabels } from "./canonical.ts";
import { elementByZ } from "./chemistryConstants.ts";
import type { Snapshot } from "./graph.ts";

/**
 * Pair every atom of `a` with one of `b` so that all bonds agree; null when the constitutions differ.
 * Equal labels narrow the choice to equivalent atoms, so the search rarely has to turn back.
 */
export function mapAtoms(a: Analysis, b: Analysis): number[] | null {
  const n = a.mol.atoms.length;
  if (n !== b.mol.atoms.length) return null;
  const [x, y] = [constitutionLabels(a), constitutionLabels(b)];
  const candidates = new Map<string, number[]>();
  y.labels.forEach((label, i) => candidates.set(label, [...(candidates.get(label) ?? []), i]));
  if ([...x.labels].sort().join() !== [...y.labels].sort().join()) return null;

  // Walk each part from its rarest atom outwards: every further atom hangs on one that is already placed.
  const order: number[] = [];
  const seen = new Set<number>();
  for (const part of a.parts) {
    const start = [...part].sort((p, q) => candidates.get(x.labels[p]!)!.length - candidates.get(x.labels[q]!)!.length)[0]!;
    const queue = [start];
    seen.add(start);
    for (let head = 0; head < queue.length; head++) {
      order.push(queue[head]!);
      for (const { to } of x.edges[queue[head]!]!) if (!seen.has(to)) (seen.add(to), queue.push(to));
    }
    for (const i of part) if (!seen.has(i)) (seen.add(i), order.push(i));
  }
  const map = new Array<number>(n).fill(-1);
  const used = new Set<number>();
  let budget = 50_000;
  const place = (k: number): boolean => {
    if (k === order.length) return true;
    if (--budget < 0) return false;
    const i = order[k]!;
    const anchor = x.edges[i]!.find((e) => map[e.to]! >= 0);
    const options = anchor ? y.edges[map[anchor.to]!]!.map((e) => e.to) : candidates.get(x.labels[i]!)!;
    for (const j of options) {
      if (used.has(j) || y.labels[j] !== x.labels[i]) continue;
      if (!x.edges[i]!.every((e) => map[e.to]! < 0 || y.edges[j]!.some((f) => f.to === map[e.to] && f.label === e.label))) continue;
      map[i] = j;
      used.add(j);
      if (place(k + 1)) return true;
      map[i] = -1;
      used.delete(j);
    }
    return false;
  };
  return place(0) ? map : null;
}

/** Stereocentres and double bonds of a drawing whose geometry differs from the target's; null when the molecules differ in more than that. */
export function stereoDifferences(drawn: Snapshot, target: Snapshot): { atoms: number[]; bonds: number[] } | null {
  const [a, b] = [analyze(drawn), analyze(target)];
  const map = mapAtoms(a, b);
  if (!map) return null;
  const targetBond = new Map(b.mol.bonds.map((bond, i) => [`${Math.min(bond.a, bond.b)}-${Math.max(bond.a, bond.b)}`, i] as const));
  return {
    atoms: a.stereo.stereogenic.atoms.filter((i) => a.stereo.centers.get(i) !== b.stereo.centers.get(map[i]!)),
    bonds: a.stereo.stereogenic.bonds.filter((i) => {
      const { a: p, b: q } = a.mol.bonds[i]!;
      const [u, v] = [map[p]!, map[q]!];
      return a.stereo.doubles.get(i) !== b.stereo.doubles.get(targetBond.get(`${Math.min(u, v)}-${Math.max(u, v)}`)!);
    }),
  };
}

/** Atoms per element a drawing still needs (positive) or has too many of (negative) to reach a target. */
export function elementGap(drawn: Snapshot, target: Snapshot): Record<string, number> {
  const gap: Record<string, number> = {};
  for (const [atoms, sign] of [[target.atoms, 1], [drawn.atoms, -1]] as const) {
    for (const atom of atoms) {
      const symbol = elementByZ(atom.z)?.symbol ?? "?";
      gap[symbol] = (gap[symbol] ?? 0) + sign;
    }
  }
  return Object.fromEntries(Object.entries(gap).filter(([, n]) => n !== 0));
}
