/**
 * 3D coordinates by distance geometry, for the structures OpenChemLib's generator has no rules for: the centres of
 * shapes.ts (SF₆, cisplatin), the metals holding a ring side on, and whatever else it gives up on.
 *
 * Bond lengths come from the reference tables, angles from the shapes, the rings and VSEPR. From a random start in four
 * dimensions, where atoms can pass each other, the distances these give are met; then a small force field (bonds, angles,
 * planes, torsions, van der Waals) settles the structure in three.
 */
import { flatLonePairs, formsOf, lonePairs, rotors, saturatedRings, toChairs, turnBonds, turnsOf, type Form, type Settle, type Turn } from "./conformers";
import { expectedBondLength, vdwRadius } from "./elements";
import { angleReference, vseprClass } from "./reference";
import { COULOMB } from "./packing";
import { besidePair, heldBond, inChelateOfFour, METALS, shapeOf, typicalBonds, type Graph, type Placed, type Shape, type Shown } from "./shapes";
import { SYMBOLS } from "./tables.generated";
import { chainsOf, type Chain } from "./torsions";
import { centroid, cornerBetween, cross, DEGREE, dihedral, dot, rng, sub, thirdSide, unit, type Vec3 } from "./vectors";

/** A structure with every hydrogen an atom, and a flat drawing of it. */
export interface Drawn extends Graph {
  isotope: number[];
  /** RDKit's hybridisation of each atom. */
  hybrid: string[];
  /** The handedness of each stereocentre as RDKit gives it, for its neighbours in the order of their bonds. */
  hand: ("cw" | "ccw" | "")[];
  /** The arrangements a SMILES states for centres with more than four neighbours or a square of them. */
  stated: Map<number, Placed>;
  /** Where the source is itself a drawing, how it shows each atom's neighbours. */
  shown: Map<number, Shown>;
  /** `cis`: of a double bond that can be cis or trans, a neighbour of `a` and one of `b`, and whether they lie on one side. */
  bonds: { a: number; b: number; order: number; aromatic: boolean; wedge: number; cis: [p: number, q: number, together: boolean] | null }[];
  at: [number, number][];
}

const ATTEMPTS = 24; // more than the forms wanted, as not every one is sound
const RIGID = 4; // forms of a molecule that has none but its own
const HOLD = 60; // kcal/mol, of a torsion angle to bring about
const FILLED = 5; // kcal/mol: half the barrier of a B–O or B–N bond, whose lone pair lies flat with boron
const HYDROGEN_BOND = 0.8; // of the distance at which two atoms touch
const METAL_SIZE = 1.5; // Å, a metal's share of that distance to any other atom: the table's 2.4 pushes the far oxygen of an acetate away from zinc
const TWO_METALS = 2.2; // Å, how near two metals may come that a ligand holds side by side: 2.4 in Rh₂(CH₃CO₂)₄, 2.5 in Al₂(CH₃)₆
const BESIDE_FLAT = 1.507; // Å, from a saturated carbon to an unsaturated one, as in propene and acetic acid
const ALKOXIDE = 1.4; // Å, from a saturated carbon to an oxygen on a metal (B3LYP: 1.38 to 1.41)
const FLAT = 0.2; // the volume that three bonds span by their directions, of an atom that counts as flat: 0.77 at a tetrahedral one

type Pair = [a: number, b: number, value: number, stiffness: number];
/** Degrees by which two ligands may be drawn aside together before what holds their angle gives way: the outer donors of calcium's EDTA
 * complex, opposite each other in an octahedron, are some 130° apart, and pulled the rings open (ASIDE in compute/mfcompute/chem/uff.py,
 * for one ligand). */
const ASIDE = 20;
/** Between two atoms, or the middles of two groups of them; `most`: how far off (degrees) it may be in a sound structure. */
type Angle = [a: number[], middle: number, b: number[], degrees: number, stiffness: number, most: number];
type Gap = [a: number[], b: number[], value: number, stiffness: number];
type Torsion = [a: number, b: number, c: number, d: number, fold: number, phase: number, stiffness: number];
/** The volume the first three atoms span with the fourth: nought in a plane, of one sign or the other at a stereocentre. */
type Volume = [a: number, b: number, c: number, middle: number, least: number];

/** What a structure's bonds, angles and planes should be. */
export interface Rules {
  bonds: Pair[];
  angles: Angle[];
  torsions: Torsion[];
  volumes: Volume[];
  /** The labelled stereocentres with four bonds, each with 1 or -1 for its handedness. */
  centres: [atom: number, hand: number][];
  /** Distances across two or three bonds, for the rough start. */
  across: Gap[];
  /** How near two atoms that nothing else ties may come (n × n). */
  contact: Float64Array;
}

/** The shapes of the atoms that need one stated. */
export const shapesOf = (d: Drawn): Shape[] => d.z.flatMap((_, i) => shapeOf(d, i, d.stated.get(i), d.shown.get(i)) ?? []);

export function rules(d: Drawn, shapes: Shape[]): Rules {
  const n = d.z.length;
  const shaped = new Map(shapes.map((s) => [s.atom, s]));
  const heldBy = (metal: number, atom: number) => shaped.get(metal)?.sideOn.has(atom) ?? false;
  /** The neighbours that set an atom's angles: not a metal that holds it side on. */
  const near = d.near.map((list, i) => list.filter((b) => !heldBy(b.atom, i)));
  const held = d.near.map((list, i) => list.length > near[i]!.length);

  const length = new Map<number, number>();
  const key = (a: number, b: number) => Math.min(a, b) * n + Math.max(a, b);
  const usual = typicalBonds(d, d.bonds);
  // A single bond between flat atoms is shorter than the table's, 1.48 Å in biphenyl, where that is not an amide's or an ester's already.
  const conjugated = (b: Drawn["bonds"][number]) => b.order === 1 && !b.aromatic && [b.a, b.b].every((i) => [6, 7, 8, 16].includes(d.z[i]!) && d.hybrid[i] === "sp2");
  const besideFlat = ({ a, b, order, aromatic }: Drawn["bonds"][number]) =>
    order === 1 && !aromatic && d.z[a] === 6 && d.z[b] === 6 && [d.hybrid[a], d.hybrid[b]].sort().join() === "sp2,sp3";
  const alkoxide = ({ a, b, order }: Drawn["bonds"][number]) => {
    const [carbon, oxygen] = d.z[a] === 6 ? [a, b] : [b, a];
    return order === 1 && d.z[carbon] === 6 && d.hybrid[carbon] === "sp3" && d.z[oxygen] === 8 && d.near[oxygen]!.length === 2 && d.near[oxygen]!.some((x) => METALS.has(d.z[x.atom]!));
  };
  const bonds = d.bonds.map((b, k): Pair => {
    const together = b.order === 1 && d.near[b.a]!.some((x) => heldBy(x.atom, b.a) && heldBy(x.atom, b.b));
    const { length: typical, alike } = usual[k]!;
    const value = together ? heldBond(d, b.a, b.b) : conjugated(b) && !alike ? Math.min(typical, (typical + expectedBondLength(SYMBOLS[d.z[b.a]!]!, SYMBOLS[d.z[b.b]!]!, "aromatic")) / 2) : besideFlat(b) && !alike ? Math.min(typical, BESIDE_FLAT) : alkoxide(b) ? ALKOXIDE : typical;
    length.set(key(b.a, b.b), value);
    return [b.a, b.b, value, 600];
  });
  const bond = (a: number, b: number) => length.get(key(a, b))!;

  const ringOf = (a: number, middle: number, b: number) => d.rings.filter((r) => {
    const at = r.indexOf(middle);
    const ends = [r[(at + 1) % r.length], r[(at + r.length - 1) % r.length]];
    return at >= 0 && ends.includes(a) && ends.includes(b);
  }).sort((p, q) => p.length - q.length)[0];
  const special = (i: number) => shaped.has(i) || METALS.has(d.z[i]!);
  const filling = flatLonePairs(d, d.hybrid);
  const flat = d.z.map((_, i) => !shaped.has(i) && near[i]!.length <= 3 && (d.hybrid[i] === "sp2" || held[i]! || filling.has(i)));

  const angles: Angle[] = [];
  const across: Gap[] = [];
  const met = new Set(length.keys());
  const contact = new Float64Array(n * n);
  const size = d.z.map((z) => vdwRadius(SYMBOLS[z]!));
  const metal = d.z.map((z) => METALS.has(z));
  const room = (i: number, beside: number) => (metal[i] && !metal[beside] ? METAL_SIZE : size[i]!);
  const gives = d.z.map((z, i) => z === 1 && d.near[i]!.some((b) => [7, 8, 9].includes(d.z[b.atom]!)));
  const takes = d.z.map((z) => [7, 8, 9].includes(z));
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const bound = (gives[i] && takes[j]) || (gives[j] && takes[i]);
    const tied = metal[i] && metal[j] && d.rings.some((ring) => ring.length <= 8 && ring.includes(i) && ring.includes(j));
    contact[i * n + j] = i === j || length.has(key(i, j)) ? 0 : tied ? TWO_METALS : (room(i, j) + room(j, i)) * (bound ? HYDROGEN_BOND : 1);
  }
  const opened = (a: number[], b: number[], middle: number, degrees: number, stiffness: number, reachA = 1, reachB = 1, give = 0) => {
    angles.push([a, middle, b, degrees, stiffness, Math.max(stiffness < 60 ? 35 : 20, 20 + give)]);
    for (const i of a) for (const j of b) contact[i * n + j] = contact[j * n + i] = 0;
    if (a.length * b.length === 1 && met.has(key(a[0]!, b[0]!))) return;
    across.push([a, b, thirdSide(reachA * bond(a[0]!, middle), reachB * bond(middle, b[0]!), degrees), stiffness]);
    if (a.length * b.length === 1) met.add(key(a[0]!, b[0]!));
  };
  // The groups on a ligand held side on lie in its plane, nearer to the metal than atoms that only touch.
  for (const { atom, sideOn } of shapes) for (const i of sideOn) for (const { atom: k } of near[i]!) {
    if (!sideOn.has(k)) contact[atom * n + k] = contact[k * n + atom] = Math.hypot(bond(atom, i), bond(i, k)) / 1.1;
  }
  for (const shape of shapes) for (const { a, b, degrees, most, loose, give } of shape.angles) {
    const [p, q] = [shape.groups[a]!, shape.groups[b]!];
    // Ligands that a narrow chelate ring draws aside share out what it takes, and give way the more the further that is (ASIDE).
    const shared = most === 180 && (loose || give > 2);
    opened(p.atoms, q.atoms, shape.atom, degrees, shared ? 15 * Math.min(1, (ASIDE / Math.max(give, 1)) ** 2) : 120, p.reach, q.reach, give);
    const ring = ringOf(p.atoms[0]!, shape.atom, q.atoms[0]!);
    const across = ring?.length === 4 && ring[(ring.indexOf(shape.atom) + 2) % 4]!; // the angle says how far, as between two metals that share chlorides
    if (typeof across === "number") contact[shape.atom * n + across] = contact[across * n + shape.atom] = 0;
  }
  near.forEach((list, i) => {
    if (shaped.has(i) || list.length < 2 || (special(i) && list.length > 4)) return;
    const pairs = list.flatMap((p, k) => list.slice(k + 1).map((q) => [p.atom, q.atom] as const));
    const domains = flat[i] ? 3 : d.hybrid[i] === "sp" ? 2 : 4;
    const lone = Math.max(0, domains - list.length);
    const known = angleReference(SYMBOLS[d.z[i]!]!, vseprClass(list.length, lone), false);
    const ideal = !known ? [180, 120, 109.5][domains - 2]! : lone && d.z[i]! > 10 ? (known[1] + known[2]) / 2 : known[0];
    // A ring sets its own angles, and what they leave is shared by the others.
    const inRing = pairs.map(([a, b]) => {
      const ring = ringOf(a, i, b);
      if (!ring || ring.some(special)) return null;
      const s = ring.length;
      if (s === 3) return cornerBetween(bond(a, i), bond(i, b), bond(a, b)); // 91° at the oxygen between two silicons
      if (s === 4 || (flat[i] && s <= 6) || ring.every((x) => flat[x])) return 180 * (1 - 2 / s);
      return s === 5 ? 104 : flat[i] ? null : ideal + 1.5;
    });
    const set = inRing.filter((x) => x !== null);
    const open = pairs.length - set.length;
    const rest = !set.length ? ideal : flat[i] && list.length === 3 ? (360 - set.reduce((s, x) => s + x, 0)) / Math.max(1, open) : ideal + set.reduce((s, x) => s + 0.17 * Math.max(0, 109.5 - x), 0);
    pairs.forEach(([a, b], k) => {
      const chelate = !inRing[k] && ringOf(a, i, b);
      const own = inRing[k] ?? (chelate ? inChelateOfFour(d, i, chelate) : null) ?? (set.length ? null : besidePair(d, i, a, b)) ?? rest;
      opened([a], [b], i, own, chelate ? 25 : special(a) || special(b) ? 50 : 110);
    });
  });

  const volumes: Volume[] = [];
  const centres: Rules["centres"] = [];
  const sign = (i: number) => (d.hand[i] === "cw" ? -1 : 1);
  near.forEach((list, i) => {
    const [a, b, c] = list.map((x) => x.atom) as [number, number, number];
    if (flat[i] && list.length === 3) volumes.push([a, b, c, i, 0]);
  });
  d.near.forEach((list, i) => {
    const shape = shaped.get(i);
    if (shape?.stated) { // its neighbours' distances leave the mirror image open
      shape.groups.forEach((p, k) => shape.groups.slice(k + 1).forEach((q, l) => shape.groups.slice(k + l + 2).forEach((s) => {
        const volume = dot(p.towards, cross(q.towards, s.towards));
        if (Math.abs(volume) > 0.8) volumes.push([p.atoms[0]!, q.atoms[0]!, s.atoms[0]!, i, Math.sign(volume) * 2]);
      })));
    } else if (d.hand[i] && held[i]) { // beside the metal the atom is flat: the volume its four neighbours span
      const [a, b, c, e] = list.map((x) => x.atom) as [number, number, number, number];
      if (list.length === 4) volumes.push([a, b, c, e, sign(i) * 2]);
    } else if (d.hand[i] && list.length >= 3) {
      const [a, b, c] = list.map((x) => x.atom) as [number, number, number];
      volumes.push([a, b, c, i, sign(i) * 0.4 * bond(a, i) * bond(b, i) * bond(c, i)]);
      if (list.length === 4) centres.push([i, sign(i)]);
    }
  });

  // Turns about bonds: rigid ones lie as the rings and the drawing have them, others where their neighbours like it.
  const torsions: Torsion[] = [];
  const pull = (i: number) => near[i]!.some((b) => b.order > 1);
  const bent = (i: number) => [16, 34, 52].includes(d.z[i]!) && near[i]!.length === 2 && !flat[i]; // it lends the flat atom beside it its lone pair, too
  for (const { a, b, order, aromatic, cis: label } of d.bonds) {
    if (((shaped.has(a) || shaped.has(b)) && !label) || heldBy(a, b) || heldBy(b, a)) continue; // Si=C has a shape at one end, and may be cis or trans
    const left = near[a]!.filter((x) => x.atom !== b).map((x) => x.atom);
    const right = near[b]!.filter((x) => x.atom !== a).map((x) => x.atom);
    if (!left.length || !right.length || d.hybrid[a] === "sp" || d.hybrid[b] === "sp") continue;
    const rigid = label !== null || (flat[a]! && flat[b]! && (aromatic || order === 2 || (held[a]! && held[b]!)));
    const metal = shapes.find((s) => s.sideOn.has(a) && s.sideOn.has(b))?.atom;
    const first = metal !== undefined && firstTwoCis(d, metal, a, b, left, right, (i) => heldBy(metal, i));
    for (const p of left) for (const q of right) {
      if (p === q) continue;
      if (rigid) {
        const cis = label ? (p === label[0]) === (q === label[1]) === label[2]
          : metal === undefined ? sameSide(d, a, b, p, q) : (p === left[0]) === (q === right[0]) === first;
        torsions.push([p, a, b, q, 1, cis ? 0 : 180, 8]);
        if (met.has(key(p, q))) continue;
        met.add(key(p, q));
        const [x, y, z] = [bond(p, a), bond(a, b), bond(b, q)];
        const [one, two] = [angleAt(angles, p, a, b), angleAt(angles, a, b, q)].map((v) => v * DEGREE) as [number, number];
        across.push([[p], [q], Math.hypot(y - x * Math.cos(one) - z * Math.cos(two), x * Math.sin(one) - (cis ? 1 : -1) * z * Math.sin(two)), 60]);
      } else if (flat[a]! && flat[b]!) {
        const shared = (pull(a) && !pull(b)) || (pull(b) && !pull(a)); // an ester's, an amide's
        torsions.push([p, a, b, q, 2, 0, filling.has(a) || filling.has(b) ? FILLED : shared ? 1.5 : 0.4]);
      } else if (!flat[a] && !flat[b]) torsions.push([p, a, b, q, 3, 60, 0.15]);
      else if (bent(a) || bent(b)) torsions.push([p, a, b, q, 2, 0, 0.4]);
    }
  }
  for (const { first, last, pairs, flat: plane, strength } of chainsOf(d)) {
    for (const [p, q] of pairs) torsions.push([p, first, last, q, 2, plane ? 0 : 90, strength / 2]);
  }

  return { bonds, angles, torsions, volumes, centres, across, contact };
}

const angleAt = (angles: Angle[], a: number, middle: number, b: number) =>
  angles.find(([x, m, y]) => m === middle && ((x[0] === a && y[0] === b) || (x[0] === b && y[0] === a)))?.[3] ?? 120;

/** Whether `p` and `q`, neighbours of `a` and `b`, lie on one side of the rigid bond a–b, which has no label: in one ring
 * with it, or both outside it, or else as they are drawn. */
function sameSide(d: Drawn, a: number, b: number, p: number, q: number): boolean {
  const rings = d.rings.filter((r) => r.length <= 8 && r.includes(a) && r.includes(b));
  if (rings.length) {
    const [mine, yours] = [rings.findIndex((r) => r.includes(p)), rings.findIndex((r) => r.includes(q))];
    return mine >= 0 && yours >= 0 ? rings.some((r) => r.includes(p) && r.includes(q)) : mine === yours || rings.length > 1;
  }
  const side = (i: number) => (d.at[b]![0] - d.at[a]![0]) * (d.at[i]![1] - d.at[a]![1]) - (d.at[b]![1] - d.at[a]![1]) * (d.at[i]![0] - d.at[a]![0]);
  return side(p) * side(q) > 0;
}

/** Whether the first neighbour of `a` and the first of `b`, two atoms of one ligand held side on, lie on one side of a–b: the
 * way round its ring or chain, then what the labels of both atoms say, then a ring they close elsewhere. */
function firstTwoCis(d: Drawn, metal: number, a: number, b: number, left: number[], right: number[], inLigand: (i: number) => boolean): boolean {
  const [p, q] = [left[0]!, right[0]!];
  if (left.some(inLigand) && right.some(inLigand)) return inLigand(p) === inLigand(q);
  /** 1 or -1 for the side of the plane through the metal and both atoms on which the first neighbour of `here` lies. */
  const side = (here: number, other: number, x: number, [own, next]: number[]): number => {
    const list = d.near[here]!.map((n) => n.atom);
    if (!d.hand[here] || list.length !== 4 || next === undefined) return 0;
    const at = new Map<number, Vec3>([[metal, [0, 0, -3]], [other, [-x, 0, 0]], [own!, [2 * x, 1, 0.3]], [next, [2 * x, -1, 0.3]]]);
    const [u, v, w, last] = list.map((n) => at.get(n)!) as [Vec3, Vec3, Vec3, Vec3];
    return Math.sign(dot(sub(u, last), cross(sub(v, last), sub(w, last)))) * (d.hand[here] === "cw" ? -1 : 1);
  };
  const [mine, yours] = [side(a, b, -1, left), side(b, a, 1, right)];
  if (mine && yours) return mine === yours;
  const joined = (from: number | undefined, to: number | undefined) => {
    if (from === undefined || to === undefined) return false;
    const seen = new Set([from]);
    for (const i of seen) for (const n of d.near[i]!) if (n.atom !== metal && n.atom !== a && n.atom !== b) seen.add(n.atom);
    return seen.has(to);
  };
  return !(joined(p, right[1]) || joined(left[1], q));
}

type Energy = (x: Float64Array, g: Float64Array) => number;

/** The rough start's: distances to meet, planes and stereocentres, no atom nearer than contact, and a price on the
 * fourth coordinate. */
export function rough(r: Rules, n: number, fourth: number): Energy {
  const springs: Gap[] = [...r.bonds.map(([a, b, value, stiffness]): Gap => [[a], [b], value, stiffness]), ...r.across];
  return (x, g) => {
    let sum = 0;
    const push = (i: number, j: number, force: number) => {
      for (let k = 0; k < 4; k++) {
        const f = force * (x[4 * i + k]! - x[4 * j + k]!);
        g[4 * i + k]! += f;
        g[4 * j + k]! -= f;
      }
    };
    const mean = (atoms: number[], k: number) => atoms.reduce((total, i) => total + x[4 * i + k]!, 0) / atoms.length;
    for (const [a, b, value, stiffness] of springs) {
      const gap = [0, 1, 2, 3].map((k) => mean(a, k) - mean(b, k));
      const now = Math.hypot(...gap) + 1e-9;
      sum += 0.5 * stiffness * (now - value) ** 2;
      gap.forEach((v, k) => {
        const f = (stiffness * (now - value) * v) / now;
        for (const i of a) g[4 * i + k]! += f / a.length;
        for (const i of b) g[4 * i + k]! -= f / b.length;
      });
    }
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const least = 0.8 * r.contact[i * n + j]!;
      if (!least) continue;
      const dx = x[4 * i]! - x[4 * j]!, dy = x[4 * i + 1]! - x[4 * j + 1]!, dz = x[4 * i + 2]! - x[4 * j + 2]!, dw = x[4 * i + 3]! - x[4 * j + 3]!;
      const square = dx * dx + dy * dy + dz * dz + dw * dw;
      if (square >= least * least) continue;
      const now = Math.sqrt(square) + 1e-9;
      sum += 30 * (now - least) ** 2;
      push(i, j, (60 * (now - least)) / now);
    }
    sum += volumeEnergy(r.volumes, x, g, 4);
    for (let i = 0; i < n; i++) {
      sum += fourth * x[4 * i + 3]! ** 2;
      g[4 * i + 3]! += 2 * fourth * x[4 * i + 3]!;
    }
    return sum;
  };
}

function volumeEnergy(volumes: Volume[], x: Float64Array, g: Float64Array, stride: number): number {
  let sum = 0;
  const at = (i: number): Vec3 => [x[stride * i]!, x[stride * i + 1]!, x[stride * i + 2]!];
  for (const [a, b, c, middle, least] of volumes) {
    const m = at(middle);
    const [p, q, s] = [sub(at(a), m), sub(at(b), m), sub(at(c), m)];
    const parts = [cross(q, s), cross(s, p), cross(p, q)];
    const volume = dot(p, parts[0]!);
    if (least && volume / least >= 1) continue;
    sum += 4 * (volume - least) ** 2;
    const force = 8 * (volume - least);
    for (let k = 0; k < 3; k++) {
      [a, b, c].forEach((i, which) => {
        g[stride * i + k]! += force * parts[which]![k]!;
        g[stride * middle + k]! -= force * parts[which]![k]!;
      });
    }
  }
  return sum;
}

/** The force field that settles the structure, in kcal/mol and Å. */
export function settled(r: Rules, n: number): Energy {
  const cosines = r.angles.map(([, , , degrees]) => Math.cos(degrees * DEGREE));
  return (x, g) => {
    let sum = 0;
    const at = (i: number): Vec3 => [x[3 * i]!, x[3 * i + 1]!, x[3 * i + 2]!];
    const middleOf = (atoms: number[]) => (atoms.length === 1 ? at(atoms[0]!) : centroid(atoms.map(at)));
    const pushed = (i: number, f: Vec3, s: number) => {
      g[3 * i]! += s * f[0];
      g[3 * i + 1]! += s * f[1];
      g[3 * i + 2]! += s * f[2];
    };
    for (const [i, j, value, stiffness] of r.bonds) {
      const gap = sub(at(i), at(j));
      const now = Math.sqrt(dot(gap, gap)) + 1e-9;
      sum += 0.5 * stiffness * (now - value) ** 2;
      const force = (stiffness * (now - value)) / now;
      pushed(i, gap, force);
      pushed(j, gap, -force);
    }
    r.angles.forEach(([a, middle, b, , stiffness], k) => {
      const [u, v] = [sub(middleOf(a), at(middle)), sub(middleOf(b), at(middle))];
      const [lu, lv] = [Math.sqrt(dot(u, u)) + 1e-9, Math.sqrt(dot(v, v)) + 1e-9];
      const now = dot(u, v) / (lu * lv);
      const want = cosines[k]!;
      const straight = want < -0.985;
      const slope = straight ? stiffness : (stiffness * (now - want)) / (1 - want * want);
      sum += straight ? stiffness * (1 + now) : 0.5 * slope * (now - want);
      for (let q = 0; q < 3; q++) {
        const [fa, fb] = [slope * (v[q]! / (lu * lv) - (now * u[q]!) / (lu * lu)), slope * (u[q]! / (lu * lv) - (now * v[q]!) / (lv * lv))];
        for (const i of a) g[3 * i + q]! += fa / a.length;
        for (const i of b) g[3 * i + q]! += fb / b.length;
        g[3 * middle + q]! -= fa + fb;
      }
    });
    for (const [a, b, c, e, fold, phase, stiffness] of r.torsions) {
      const [p, q, s] = [sub(at(b), at(a)), sub(at(c), at(b)), sub(at(e), at(c))];
      const [u, v] = [cross(p, q), cross(q, s)];
      const [uu, vv, lq] = [dot(u, u), dot(v, v), Math.sqrt(dot(q, q)) + 1e-9];
      if (uu < 1e-4 || vv < 1e-4) continue; // three atoms in a line have no turn
      const angle = Math.atan2(dot(cross(u, v), q) / lq, dot(u, v)) * fold - phase * fold * DEGREE;
      sum += stiffness * (1 - Math.cos(angle));
      const slope = stiffness * fold * Math.sin(angle);
      const [near, far] = [dot(p, q) / (lq * lq), dot(s, q) / (lq * lq)];
      for (let k = 0; k < 3; k++) {
        const [fa, fe] = [(-slope * lq * u[k]!) / uu, (slope * lq * v[k]!) / vv];
        g[3 * a + k]! += fa;
        g[3 * e + k]! += fe;
        g[3 * b + k]! += -fa - near * fa + far * fe;
        g[3 * c + k]! += -fe + near * fa - far * fe;
      }
    }
    sum += volumeEnergy(r.volumes, x, g, 3);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const touch = 1.1 * r.contact[i * n + j]!;
      if (!touch) continue;
      const dx = x[3 * i]! - x[3 * j]!, dy = x[3 * i + 1]! - x[3 * j + 1]!, dz = x[3 * i + 2]! - x[3 * j + 2]!;
      const square = dx * dx + dy * dy + dz * dz + 1e-6;
      if (square > 100) continue;
      const pull = ((touch * touch) / square) ** 3;
      sum += 0.08 * (pull * pull - 2 * pull);
      const force = (-0.96 * (pull * pull - pull)) / square;
      g[3 * i]! += force * dx;
      g[3 * i + 1]! += force * dy;
      g[3 * i + 2]! += force * dz;
      g[3 * j]! -= force * dx;
      g[3 * j + 1]! -= force * dy;
      g[3 * j + 2]! -= force * dz;
    }
    return sum;
  };
}

/** Downhill by L-BFGS from `x`, in place; returns the energy. */
export function descend(energy: Energy, x: Float64Array, steps: number, tolerance: number): number {
  const size = x.length;
  const past: { s: Float64Array; y: Float64Array; rho: number }[] = [];
  let g = new Float64Array(size);
  let now = energy(x, g);
  for (let step = 0; step < steps; step++) {
    if (Math.sqrt(g.reduce((sum, v) => sum + v * v, 0) / size) < tolerance) break;
    const d = Float64Array.from(g, (v) => -v);
    const weights: number[] = [];
    for (let k = past.length - 1; k >= 0; k--) {
      const { s, y, rho } = past[k]!;
      weights[k] = rho * inner(s, d);
      for (let i = 0; i < size; i++) d[i]! -= weights[k]! * y[i]!;
    }
    const last = past.at(-1);
    const scaled = last ? 1 / (last.rho * inner(last.y, last.y)) : 1e-3;
    for (let i = 0; i < size; i++) d[i]! *= scaled;
    past.forEach(({ s, y, rho }, k) => {
      const back = weights[k]! - rho * inner(y, d);
      for (let i = 0; i < size; i++) d[i]! += back * s[i]!;
    });
    let slope = inner(d, g);
    if (slope >= 0) {
      past.length = 0;
      for (let i = 0; i < size; i++) d[i] = -1e-3 * g[i]!;
      slope = inner(d, g);
    }
    const longest = d.reduce((most, v) => Math.max(most, Math.abs(v)), 0);
    let along = Math.min(1, 0.5 / longest);
    let next = x;
    let there = now;
    let slopes = g;
    let tries = 0;
    for (; tries < 20; tries++, along /= 2) {
      next = Float64Array.from(x, (v, i) => v + along * d[i]!);
      slopes = new Float64Array(size);
      there = energy(next, slopes);
      if (there <= now + 1e-4 * along * slope) break;
    }
    if (tries === 20) break;
    const s = Float64Array.from(next, (v, i) => v - x[i]!);
    const y = Float64Array.from(slopes, (v, i) => v - g[i]!);
    const curve = inner(s, y);
    if (curve > 1e-10) past.push({ s, y, rho: 1 / curve });
    if (past.length > 10) past.shift();
    x.set(next);
    g = slopes;
    const gain = now - there;
    now = there;
    if (gain < 1e-9 * Math.max(1, Math.abs(now))) break;
  }
  return now;
}

function inner(a: Float64Array, b: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}

/** Whether a structure is what the rules ask for: bonds and angles near their values, stereocentres as given, and no two
 * atoms through each other. */
export function sound(r: Rules, n: number, at: Vec3[]): boolean {
  const apart = (a: number, b: number) => Math.hypot(...sub(at[a]!, at[b]!));
  if (r.bonds.some(([a, b, value]) => Math.abs(apart(a, b) - value) > 0.1)) return false;
  if (r.volumes.some(([a, b, c, middle, least]) => {
    const [p, q, s] = [a, b, c].map((i) => sub(at[i]!, at[middle]!)) as [Vec3, Vec3, Vec3];
    const volume = dot(p, cross(q, s));
    return least ? volume / least < 0.5 : Math.abs(volume) > 1.2;
  })) return false;
  if (r.angles.some(([a, middle, b, degrees, , most]) => {
    const [p, q] = [a, b].map((group) => sub(centroid(group.map((i) => at[i]!)), at[middle]!)) as [Vec3, Vec3];
    const angle = Math.acos(Math.max(-1, Math.min(1, dot(p, q) / Math.sqrt(dot(p, p) * dot(q, q))))) / DEGREE;
    return Math.abs(angle - degrees) > most;
  })) return false;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (apart(i, j) < 0.65 * r.contact[i * n + j]!) return false;
  return true;
}

/** Least volume that any three of a stereocentre's four bonds span, by their directions: 0.77 in methane, 0.12 where a
 * six-membered ring is joined trans to a cyclopropane. An atom pressed flat, or out of its neighbours' midst, is a centre that
 * cannot exist, and its label is chance. */
const INSIDE = 0.05;

/** Whether a structure has the double bonds and stereocentres that the text or drawing states. */
export function asDrawn(d: Drawn, r: Rules, at: Vec3[]): boolean {
  const pressed = r.centres.some(([i, hand]) => {
    const [p, q, s, t] = d.near[i]!.map((b) => unit(sub(at[b.atom]!, at[i]!))) as [Vec3, Vec3, Vec3, Vec3];
    return [dot(p, cross(q, s)), dot(p, cross(t, q)), dot(p, cross(s, t)), dot(q, cross(t, s))].some((v) => v * hand < INSIDE);
  });
  if (pressed) return false;
  const either = new Set(d.bonds.filter((b) => b.cis).map((b) => `${b.a},${b.b}`));
  const over = r.torsions.some(([a, b, c, e, fold, phase]) =>
    fold === 1 && either.has(`${b},${c}`) && Math.cos((dihedral(at[a]!, at[b]!, at[c]!, at[e]!) - phase) * DEGREE) < 0);
  return !over && !r.volumes.some(([a, b, c, middle, least]) => {
    const [p, q, s] = [a, b, c].map((i) => sub(at[i]!, at[middle]!)) as [Vec3, Vec3, Vec3];
    return least * dot(p, cross(q, s)) < 0;
  });
}

/** Where the rules lead a structure, and its energy by them. */
export function downhill(r: Rules, at: Vec3[], steps = 2000, tolerance = 1e-3): Form {
  const x = Float64Array.from(at.flat());
  const energy = descend(settled(r, at.length), x, steps, tolerance);
  return { at: at.map((_, i): Vec3 => [x[3 * i]!, x[3 * i + 1]!, x[3 * i + 2]!]), energy };
}

const holding = (r: Rules, turns: Turn[]): Rules => ({ ...r, torsions: [...r.torsions, ...turns.map(([a, b, c, e, degrees]): Torsion => [a, b, c, e, 1, degrees, HOLD])] });

/** The structure with torsion angles brought about. */
export const withTurns = (r: Rules, at: Vec3[], turns: Turn[]): Vec3[] => (turns.length ? downhill(holding(r, turns), at, 300, 0.1).at : at);

/** The coordinates `at` of a molecule in which other elements stood in for some of `d`, with the bonds of these and the angles
 * at them as they are in `d`. */
export function asItself(d: Drawn, at: Vec3[], standIns: Set<number>): Vec3[] {
  const r = rules(d, shapesOf(d));
  const degrees = (a: Vec3, b: Vec3) => Math.acos(Math.max(-1, Math.min(1, dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b))))) / DEGREE;
  const mean = (atoms: number[]) => centroid(atoms.map((i) => at[i]!));
  const turns = d.bonds.flatMap(({ a, b }): Turn[] => {
    const [p, q] = [d.near[a]!.find((x) => x.atom !== b)?.atom, d.near[b]!.find((x) => x.atom !== a)?.atom];
    return p === undefined || q === undefined || p === q ? [] : [[p, a, b, q, dihedral(at[p]!, at[a]!, at[b]!, at[q]!)]];
  });
  return downhill(holding({
    ...r,
    bonds: r.bonds.map(([a, b, value, stiffness]): Pair => [a, b, standIns.has(a) || standIns.has(b) ? value : Math.hypot(...sub(at[a]!, at[b]!)), stiffness]),
    angles: r.angles.map(([a, middle, b, value, stiffness, most]): Angle => [a, middle, b, standIns.has(middle) ? value : degrees(sub(mean(a), at[middle]!), sub(mean(b), at[middle]!)), stiffness, most]),
    across: [], torsions: [], contact: new Float64Array(d.z.length ** 2),
  }, turns), at).at;
}

/** The coordinates `at` with the chains of double bonds that lie in rings turned to where they rest: the rings follow, while
 * bonds and angles stay near what they are, flat atoms flat, and atoms as far apart as they are or as they need. */
export function ringsFollow(g: Graph, at: Vec3[], chains: Chain[], rests: number[]): Vec3[] {
  const n = g.z.length;
  const size = g.z.map((z) => vdwRadius(SYMBOLS[z]!));
  const contact = Float64Array.from({ length: n * n }, (_, k) => {
    const [i, j] = [Math.floor(k / n), k % n];
    return Math.min(size[i]! + size[j]!, Math.hypot(...sub(at[i]!, at[j]!))); // across a small ring they are nearer
  });
  const bonds: Pair[] = [];
  const angles: Angle[] = [];
  const volumes: Volume[] = [];
  g.near.forEach((list, i) => {
    contact[i * n + i] = 0;
    const ways = list.map(({ atom }) => unit(sub(at[atom]!, at[i]!)));
    if (list.length === 3 && Math.abs(dot(ways[0]!, cross(ways[1]!, ways[2]!))) < FLAT) volumes.push([list[0]!.atom, list[1]!.atom, list[2]!.atom, i, 0]);
    list.forEach(({ atom: a }, k) => {
      contact[i * n + a] = 0;
      if (a > i) bonds.push([i, a, Math.hypot(...sub(at[i]!, at[a]!)), 600]);
      for (let l = k + 1; l < list.length; l++) {
        const b = list[l]!.atom;
        contact[a * n + b] = contact[b * n + a] = 0;
        angles.push([[a], i, [b], Math.acos(Math.max(-1, Math.min(1, dot(ways[k]!, ways[l]!)))) / DEGREE, 110, 0]);
      }
    });
  });
  // Each pair towards one place alone: it could rest on the other side as well, but in another molecule.
  const torsions = chains.flatMap(({ first, last, pairs, strength }, k) => pairs.map(([p, q]): Torsion =>
    [p, first, last, q, 1, rests[k]! + (p === pairs[0][0] ? 0 : 180) + (q === pairs[0][1] ? 0 : 180), 2 * strength]));
  return downhill({ bonds, angles, torsions, volumes, centres: [], across: [], contact }, at).at;
}

/** The energy (kcal/mol) between the partial charges of a molecule, which its rules leave out; those of atoms three bonds
 * apart count three quarters. */
function coulomb(d: Drawn, partial: number[]): (at: Vec3[]) => number {
  const pairs: Pair[] = d.near.flatMap((near, i) => {
    const two = new Set([i, ...near.flatMap((b) => [b.atom, ...d.near[b.atom]!.map((x) => x.atom)])]);
    const three = new Set([...two].flatMap((k) => d.near[k]!.map((x) => x.atom)));
    return d.z.flatMap((_, j): Pair[] => (j <= i || two.has(j) ? [] : [[i, j, 0, COULOMB * partial[i]! * partial[j]! * (three.has(j) ? 0.75 : 1)]]));
  });
  return (at) => pairs.reduce((sum, [i, j, , strength]) => sum + strength / Math.max(0.5, Math.hypot(...sub(at[i]!, at[j]!))), 0);
}

/** Coordinates for one molecule, or null if none of the attempts gives a sound one. `partial`: the partial charges of its
 * atoms, for one without metals. */
export function embed(d: Drawn, seed: number, partial?: number[]): Vec3[] | null {
  const n = d.z.length;
  const shapes = shapesOf(d);
  const r = rules(d, shapes);
  const charges = partial ? coulomb(d, partial) : () => 0;
  const settle: Settle = (at, turns = []) => {
    const form = downhill(r, withTurns(r, at, turns));
    const right = sound(r, n, form.at) && asDrawn(d, r, form.at);
    return { at: form.at, energy: right ? form.energy + lonePairs(d, form.at) + charges(form.at) : Infinity };
  };
  const bonds = n > 150 ? [] : rotors(d, d.hybrid);
  const random = rng(seed);
  const box = 1.6 * Math.cbrt(n) + 1;
  const wanted = bonds.length ? formsOf(n) : Math.min(RIGID, formsOf(n));
  let best: Form | null = null;
  for (let attempt = 0, found = 0; attempt < ATTEMPTS && found < wanted; attempt++) {
    const start = Float64Array.from({ length: 4 * n }, () => box * (random() - 0.5));
    descend(rough(r, n, 0.1), start, 300, 0.5);
    descend(rough(r, n, 30), start, 300, 0.1);
    const form = settle(d.z.map((_, i): Vec3 => [start[4 * i]!, start[4 * i + 1]!, start[4 * i + 2]!]));
    if (form.energy === Infinity) continue;
    found += 1;
    if (!best || form.energy < best.energy) best = form;
  }
  if (best) return turnBonds(bonds, toChairs(saturatedRings(d), best, settle), settle, turnsOf(n)).at;
  const sideOn = new Set(shapes.flatMap((s) => [...s.sideOn]));
  if (!d.hand.some((hand, i) => hand && sideOn.has(i))) return null;
  return embed({ ...d, hand: d.hand.map((hand, i) => (sideOn.has(i) ? "" : hand)) }, seed, partial); // labels no such ligand can have
}
