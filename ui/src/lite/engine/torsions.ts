/**
 * The turn between the two ends of a chain of double bonds with nothing between them, as on the desktop (torsions.py): the
 * groups of an allene, a ketenimine or a carbodiimide are at right angles to each other, those of a butatriene lie in one
 * plane. MMFF94 has no term for that, and OpenChemLib's takes none from outside: a minimisation leaves the ends as their
 * groups push them, and they are put right after it (ocl.ts).
 */
import { METALS, type Graph } from "./shapes";
import { add, cross, DEGREE, dihedral, dot, scale, sub, unit, type Vec3 } from "./vectors";

/** kcal/mol for each pair of groups in a chain of two double bonds, and what every further bond leaves of that. */
const ACROSS = 7;
const FURTHER = 0.8;

export interface Chain {
  first: number;
  last: number;
  /** The groups at the first atom, each with each at the last one. */
  pairs: [[number, number], ...[number, number][]];
  /** Whether they lie in one plane, as in a butatriene, or at right angles. */
  flat: boolean;
  /** kcal/mol, by which one pair resists turning. */
  strength: number;
  /** The end with fewer atoms, and which way turning it turns the pairs: null in a ring. */
  end: { atoms: number[]; way: 1 | -1 } | null;
}

/** The chains of double bonds with nothing between them that have groups at both ends. Those with a bend are not among them
 * (sulfur has a lone pair there: SO₂, sulfur diimides), nor those that end at a metal (its vinylidene complexes). */
export function chainsOf(g: Graph): Chain[] {
  const straight = (i: number) => [5, 6, 7].includes(g.z[i]!) && g.near[i]!.length === 2 && g.near[i]!.every((b) => b.order === 2);
  return g.z.flatMap((z, first) => (straight(first) || METALS.has(z) ? [] : g.near[first]!).flatMap(({ atom, order }): Chain[] => {
    const inside = new Set<number>();
    let last = atom;
    while (order === 2 && straight(last) && !inside.has(last)) {
      inside.add(last);
      last = g.near[last]!.find((b) => b.atom !== first && !inside.has(b.atom))?.atom ?? first;
    }
    if (!inside.size || first >= last || METALS.has(g.z[last]!)) return [];
    const [left, right] = [first, last].map((i) => g.near[i]!.filter((b) => b.order !== 2).map((b) => b.atom)) as [number[], number[]];
    const [pair, ...more] = left.flatMap((p) => right.map((q): [number, number] => [p, q])).filter(([p, q]) => p !== q && p !== last && q !== first);
    if (!pair) return [];
    const [one, other] = [first, last].map((i) => {
      const met = new Set([i]);
      for (const k of met) for (const b of g.near[k]!) if (!inside.has(b.atom)) met.add(b.atom);
      return [...met];
    }) as [number[], number[]];
    const end = one.includes(last) ? null : other.length <= one.length ? { atoms: other, way: 1 as const } : { atoms: one, way: -1 as const };
    return [{ first, last, pairs: [pair, ...more], flat: inside.size % 2 === 0, strength: ACROSS * FURTHER ** (inside.size - 1), end }];
  }));
}

/** The torsion angle (degrees) between the groups of a pair. */
const turnOf = ({ first, last }: Chain, [p, q]: [number, number], at: Vec3[]): number => dihedral(at[p]!, at[first]!, at[last]!, at[q]!);

/** What the turns of the chains add to the energy (kcal/mol). */
export const twistEnergy = (chains: Chain[], at: Vec3[]): number =>
  chains.reduce((sum, chain) => sum + chain.pairs.reduce((part, pair) =>
    part + (chain.strength / 2) * (1 + (chain.flat ? -1 : 1) * Math.cos(2 * turnOf(chain, pair, at) * DEGREE)), 0), 0);

/** The turn of a chain's first pair where it rests, on the side where that is in `at`: the other hand of an allene, or the
 * other isomer of a butatriene, is another molecule. */
export function restOf(chain: Chain, at: Vec3[]): number {
  const now = turnOf(chain, chain.pairs[0], at);
  if (chain.flat) return Math.abs(now) < 90 ? 0 : 180;
  return now < 0 ? -90 : 90;
}

/** The structure with one end of a chain outside rings turned so that its first pair is at `degrees`. */
export function turnedTo(chain: Chain, at: Vec3[], degrees: number): Vec3[] {
  const [from, axis] = [at[chain.first]!, unit(sub(at[chain.last]!, at[chain.first]!))];
  const by = chain.end!.way * (degrees - turnOf(chain, chain.pairs[0], at)) * DEGREE;
  const moved = new Set(chain.end!.atoms);
  return at.map((p, i) => {
    if (!moved.has(i)) return p;
    const v = sub(p, from);
    return add(from, add(add(scale(v, Math.cos(by)), scale(cross(axis, v), Math.sin(by))), scale(axis, dot(axis, v) * (1 - Math.cos(by)))));
  });
}
