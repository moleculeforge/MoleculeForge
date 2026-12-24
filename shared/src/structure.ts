/** The compact structure format of shared/data/structures.json. */
import type { BondOrder, SnapAtom, SnapBond, Snapshot, Vec3 } from "./graph.ts";

export interface CompactStructure {
  /** Atomic numbers. */
  readonly z: readonly number[];
  /** Non-zero formal charges by atom index. */
  readonly q: Readonly<Record<string, number>>;
  /** Bonds as a, b, order triples (Kekulé). */
  readonly b: readonly number[];
  /** 3D coordinates, Å. */
  readonly p: readonly number[];
  /** 2D layout, Å. */
  readonly f: readonly number[];
}

export function decodeStructure(s: CompactStructure): Snapshot {
  const atoms: SnapAtom[] = s.z.map((z, i) => ({ z, charge: s.q[i] ?? 0, pos: [s.p[3 * i]!, s.p[3 * i + 1]!, s.p[3 * i + 2]!] as Vec3 }));
  const bonds: SnapBond[] = [];
  for (let k = 0; k < s.b.length; k += 3) bonds.push({ a: s.b[k]!, b: s.b[k + 1]!, order: s.b[k + 2]! as BondOrder });
  return { atoms, bonds };
}

export const structureLayout = (s: CompactStructure): [number, number][] => s.z.map((_z, i) => [s.f[2 * i]!, s.f[2 * i + 1]!]);
