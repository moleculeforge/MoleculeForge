/**
 * Which 3D form (conformer) of a molecule a calculation starts from, by the rules of compute/mfcompute/chem/conformers.py,
 * which gives the reasons: the lowest of several forms, and a saturated six-membered ring of it that is no chair tried as
 * both. OpenChemLib's generator leaves the hydrogens of hydroxyl and amino groups as they come, so these are turned here.
 */
import type { Graph } from "./shapes";
import { add, cross, dihedral, dot, scale, sub, unit, type Vec3 } from "./vectors";

/** A 3D form and its energy (kcal/mol), good for comparing forms of one molecule only. Infinite for another isomer. */
export interface Form {
  at: Vec3[];
  energy: number;
}
/** A torsion angle to bring about: its four atoms, and the angle in degrees. */
export type Turn = [a: number, b: number, c: number, d: number, degrees: number];
/** Takes a structure downhill, once the torsion angles asked for are brought about. */
export type Settle = (at: Vec3[], turns?: Turn[]) => Form;

const MOST_FORMS = 20;
const WORK = 12_000; // forms × atoms²: most of a second

/** How many forms of a molecule with so many atoms are built. It depends on the size alone and not on the time they take, so
 * that a molecule gets the same coordinates on every computer. */
export const formsOf = (atoms: number): number => Math.max(1, Math.min(MOST_FORMS, Math.floor(WORK / atoms ** 2)));

/** The six-membered rings of single bonds, which are chairs unless something keeps them from it. */
export function saturatedRings(g: Graph): number[][] {
  const single = (a: number, b: number) => g.near[a]!.find((n) => n.atom === b)?.order === 1;
  return g.rings.filter((ring) => ring.length === 6 && ring.every((a, k) => single(a, ring[(k + 1) % 6]!)));
}

const around = (ring: number[]) => ring.map((d, k): [number, number, number, number] => [ring[(k + 3) % 6]!, ring[(k + 4) % 6]!, ring[(k + 5) % 6]!, d]);
const torsions = (at: Vec3[], ring: number[]) => around(ring).map(([a, b, c, d]) => dihedral(at[a]!, at[b]!, at[c]!, at[d]!));

export function isChair(at: Vec3[], ring: number[]): boolean {
  const turns = torsions(at, ring);
  return turns.every((turn, k) => Math.abs(turn) > 20 && turn * turns[(k + 1) % 6]! < 0);
}

/** Those of the rings that are flat or nearly: a drawing does not say which form they have. (Their torsion angles add up to 0°
 * in a drawing, 240° in a boat and 330° in a chair.) */
export const undecided = (at: Vec3[], rings: number[][]): number[][] =>
  rings.filter((ring) => torsions(at, ring).reduce((sum, turn) => sum + Math.abs(turn), 0) < 120);

/** Whether a saturated atom is in two rings or more. A drawing without wedges does not say how they are joined there, and the
 * forces on a flat one join them anyhow. */
export const fused = (rings: number[][], hybrid: string[]): boolean =>
  rings.some((ring, k) => ring.some((a) => hybrid[a] === "sp3" && rings.some((other, l) => l > k && other.includes(a))));

/** The form with each of `rings` that is no chair tried as both chairs, and what is lower kept, or a chair that is higher by
 * less than `favour` (kcal/mol). */
export function toChairs(rings: number[][], form: Form, settle: Settle, favour = 0): Form {
  let best = form;
  for (let pass = 0; pass < 2; pass++) { // a ring fused to another may turn only after that has
    const before = best;
    for (const ring of rings) {
      if (isChair(best.at, ring)) continue;
      const from = best;
      let limit = from.energy + favour;
      for (const sign of [55, -55]) {
        const now = settle(from.at, around(ring).map((four, k): Turn => [...four, k % 2 ? sign : -sign]));
        if (now.energy < (isChair(now.at, ring) ? limit : best.energy) - 0.01) [best, limit] = [now, now.energy];
      }
    }
    if (best === before) break;
  }
  return best;
}

/** Another place for the hydrogens of a group: the structure with them there. */
type Move = (at: Vec3[]) => Vec3[];

/** Turns hydrogens by an angle (degrees) about the axis from one atom to the one they are on. */
const turned = (from: number, on: number, hydrogens: number[], degrees: number): Move => (at) => {
  const [origin, axis] = [at[on]!, unit(sub(at[on]!, at[from]!))];
  const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  const out = [...at];
  for (const h of hydrogens) {
    const p = sub(at[h]!, origin);
    out[h] = add(origin, add(add(scale(p, c), scale(cross(axis, p), s)), scale(axis, dot(axis, p) * (1 - c))));
  }
  return out;
};

/** Puts the hydrogen of a secondary amine where the lone pair is, on the other side of the plane of the nitrogen's bonds. */
const swapped = (on: number, [a, b]: [number, number], hydrogen: number): Move => (at) => {
  const across = unit(cross(sub(at[a]!, at[on]!), sub(at[b]!, at[on]!)));
  const out = [...at];
  out[hydrogen] = sub(at[hydrogen]!, scale(across, 2 * dot(sub(at[hydrogen]!, at[on]!), across)));
  return out;
};

/** The hydroxyl, thiol and amino groups, each by its moves. On a flat atom (a phenol, an acid) a hydroxyl has two places, on
 * another three. */
function groupsOf(g: Graph): Move[][] {
  const flat = (i: number) => g.near[i]!.some((n) => n.order > 1);
  return g.near.flatMap((near, on): Move[][] => {
    const hydrogens = near.filter((n) => g.z[n.atom] === 1).map((n) => n.atom);
    const [a, b] = near.filter((n) => g.z[n.atom] !== 1).map((n) => n.atom);
    const chalcogen = [8, 16, 34].includes(g.z[on]!);
    if (a === undefined || !hydrogens.length || (!chalcogen && g.z[on] !== 7) || g.near[a]!.length < 2) return [];
    if (near.length === (chalcogen ? 2 : 3) && b === undefined) {
      if (!flat(a)) return [[120, 240].map((degrees) => turned(a, on, hydrogens, degrees))];
      return chalcogen ? [[turned(a, on, hydrogens, 180)]] : [];
    }
    return near.length === 3 && b !== undefined && !flat(on) && !flat(a) && !flat(b) ? [[swapped(on, [a, b], hydrogens[0]!)]] : [];
  });
}

/** The structure with the hydrogens of its hydroxyl, thiol and amino groups moved, one group after the other, to where its
 * energy is lowest: a catechol's two may point at each other, 17 kcal/mol too high. */
export function placeHydrogens(g: Graph, at: Vec3[], energy: (at: Vec3[]) => number): Vec3[] {
  const groups = groupsOf(g);
  if (!groups.length) return at;
  let best = at;
  let low = energy(at);
  for (let pass = 0; pass < 2; pass++) {
    const before = best;
    for (const moves of groups) {
      const from = best;
      for (const move of moves) {
        const next = move(from);
        const now = energy(next);
        if (now < low - 0.01) [best, low] = [next, now];
      }
    }
    if (best === before) break;
  }
  return best;
}
