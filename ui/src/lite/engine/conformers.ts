/**
 * Which 3D form (conformer) of a molecule a calculation starts from, by the rules of compute/mfcompute/chem/conformers.py,
 * which gives the reasons: the lowest of several forms, a saturated six-membered ring of it that is no chair tried as both,
 * and each of its bonds turned to where its other minima are. OpenChemLib's generator leaves the hydrogens of hydroxyl and
 * amino groups as they come, so these are turned here.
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
const SAME = 0.1; // kcal/mol; closer than this, two forms count as one

/** How many forms of a molecule with so many atoms are built by chance. It depends on the size alone and not on the time they
 * take, so that a molecule gets the same coordinates on every computer. */
export const formsOf = (atoms: number): number => Math.max(1, Math.min(MOST_FORMS, Math.floor(WORK / atoms ** 2)));

/** How many are made of the best of them by turning its bonds, at most. */
export const turnsOf = (atoms: number): number => (formsOf(atoms) > 1 ? formsOf(atoms) : 0);

/** The oxygen, nitrogen and sulfur atoms whose lone pair fills the empty orbital of a boron (or aluminium) with three
 * neighbours, or of a carbene, or goes to a sulfur that holds a metal (a dithiocarbamate's, a thiourea's): they lie flat with
 * it, though RDKit has them as in an ether or an amine. */
export function flatLonePairs(g: Graph, hybrid: string[]): Set<number> {
  const carbene = (i: number) => g.z[i] === 6 && g.near[i]!.length === 2 && g.near[i]!.every((b) => b.order === 1);
  const open = (i: number) => g.charge[i] === 0 && (carbene(i) || ([5, 13, 31, 49].includes(g.z[i]!) && g.near[i]!.length === 3));
  const heavierOxygen = (i: number) => [16, 34, 52].includes(g.z[i]!) && g.near[i]!.length > 1; // with one neighbour more than in a thioamide
  const passing = (i: number) => g.z[i] === 6 && g.near[i]!.some((b) => b.order === 2 && heavierOxygen(b.atom));
  return new Set(g.z.flatMap((z, i) => ([7, 8, 16].includes(z) && g.charge[i] === 0 && hybrid[i] === "sp3" && g.near[i]!.some((b) => open(b.atom) || passing(b.atom)) ? [i] : [])));
}

/** A bond to turn about: the atoms at its ends, those beyond the second, and the angles (degrees) from one of its minima to
 * the others. */
export interface Rotor {
  ends: [number, number];
  beyond: number[];
  degrees: number[];
}

/** The same number for atoms that nothing tells apart, such as the hydrogens of a methyl group. */
function kindsOf(g: Graph): number[] {
  let kinds = g.z;
  for (let many = 0; ;) {
    const names = kinds.map((kind, i) => `${kind} ${g.charge[i]} ${g.near[i]!.map((b) => `${b.order}:${kinds[b.atom]}`).sort().join()}`);
    const numbers = new Map([...new Set(names)].map((name, k) => [name, k]));
    if (numbers.size === many) return kinds;
    many = numbers.size;
    kinds = names.map((name) => numbers.get(name)!);
  }
}

/** Phosphorus, sulfur and the elements below them. */
const HEAVY = new Set([15, 16, 33, 34, 51, 52]);

/** Whether a double bond gives forms of one molecule when turned, and no isomers: that to an atom of `HEAVY` with more than two
 * neighbours, in an ylide or a sulfoximine, and those beside each other in N=S=N, N=S=O and C=S=O, for which no text has a label. */
const turnsLikeOne = (g: Graph, a: number, b: number) =>
  [a, b].some((i) => HEAVY.has(g.z[i]!) && (g.near[i]!.length > 2 || g.near[i]!.filter((n) => n.order === 2).length > 1));

/** The bonds that make another form of the molecule when turned: not those in rings, and not those of a methyl group and the
 * like, whose three ends are the same. */
export function rotors(g: Graph, hybrid: string[]): Rotor[] {
  const kinds = kindsOf(g);
  const flat = flatLonePairs(g, hybrid);
  const inRing = (a: number, b: number) => g.rings.some((ring) => ring.includes(a) && ring.includes(b));
  const others = (a: number, b: number) => g.near[a]!.map((n) => n.atom).filter((i) => i !== b);
  const alike = (side: number[]) => side.length === 3 && new Set(side.map((i) => kinds[i])).size === 1;
  const out: Rotor[] = [];
  g.near.forEach((near, a) => near.forEach(({ atom: b, order }) => {
    const [mine, yours] = [others(a, b), others(b, a)];
    if (b < a || order > 2 || (order === 2 && !turnsLikeOne(g, a, b)) || !mine.length || !yours.length || hybrid[a] === "sp" || hybrid[b] === "sp" || alike(mine) || alike(yours) || inRing(a, b)) return;
    const beyond = new Set(yours);
    for (const i of beyond) for (const n of g.near[i]!) if (n.atom !== b) beyond.add(n.atom);
    const saturated = [a, b].some((i) => hybrid[i] === "sp3" && !flat.has(i));
    out.push({ ends: [a, b], beyond: [...beyond], degrees: saturated ? [120, 240] : [180] });
  }));
  return out;
}

const CROSSED = 2;
const FACING = 5;

/** What a force field does not know about lone pairs (lone_pairs on the desktop, which gives the reasons), in kcal/mol: those
 * of two nitrogen atoms in a row are at right angles, and the O–H groups of a boric or boronic acid do not point at each
 * other. */
export function lonePairs(g: Graph, at: Vec3[]): number {
  let sum = 0;
  const pair = (i: number, axis: Vec3) => {
    const [p, q, r] = g.near[i]!.map((n) => unit(sub(at[n.atom]!, at[i]!))) as [Vec3, Vec3, Vec3];
    const up = cross(sub(q, p), sub(r, p)); // at right angles to a flat nitrogen, the lone pair's direction at a pyramid
    return unit(sub(up, scale(axis, dot(up, axis))));
  };
  const amine = (i: number) => g.z[i] === 7 && g.near[i]!.length === 3 && g.charge[i] === 0;
  g.near.forEach((near, a) => {
    for (const { atom: b } of near) if (a < b && amine(a) && amine(b)) {
      const axis = unit(sub(at[b]!, at[a]!));
      sum += CROSSED * 2 * dot(pair(a, axis), pair(b, axis)) ** 2;
    }
    if (g.z[a] !== 5 || near.length !== 3) return;
    const arms = near.flatMap(({ atom: o }) => (g.z[o] === 8 && g.near[o]!.length === 2 && !g.rings.some((ring) => ring.includes(o)) ? [[o, g.near[o]!.find((n) => n.atom !== a)!.atom] as const] : []));
    arms.forEach(([o, end], k) => arms.slice(k + 1).forEach(([other, its]) => {
      const inside = [dihedral(at[end]!, at[o]!, at[a]!, at[other]!), dihedral(at[its]!, at[other]!, at[a]!, at[o]!)].map((turn) => Math.max(0, Math.cos((turn * Math.PI) / 180)));
      sum += FACING * inside[0]! * inside[1]!;
    }));
  });
  return sum;
}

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

/** Turns atoms by an angle (degrees) about the axis from one atom to the next, which they are on. */
const turned = (from: number, on: number, atoms: number[], degrees: number): Move => (at) => {
  const [origin, axis] = [at[on]!, unit(sub(at[on]!, at[from]!))];
  const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  const out = [...at];
  for (const i of atoms) {
    const p = sub(at[i]!, origin);
    out[i] = add(origin, add(add(scale(p, c), scale(cross(axis, p), s)), scale(axis, dot(axis, p) * (1 - c))));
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

/** The form with each of the bonds turned to its other minima, and what is lower kept, until no turn leads lower or there have
 * been so many `tries`. */
export function turnBonds(bonds: Rotor[], form: Form, settle: Settle, tries: number): Form {
  let best = form;
  let waiting = bonds;
  while (waiting.length && tries > 0) {
    const [bond, ...rest] = waiting as [Rotor, ...Rotor[]];
    waiting = rest;
    const start = best.at;
    for (const degrees of bond.degrees.slice(0, tries)) {
      tries -= 1;
      const now = settle(turned(...bond.ends, bond.beyond, degrees)(start));
      if (now.energy < best.energy - SAME) [best, waiting] = [now, bonds.filter((other) => other !== bond)];
    }
  }
  return best;
}
