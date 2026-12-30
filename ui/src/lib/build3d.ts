/**
 * The 3D builder's geometry: where new atoms, hydrogens and fragments go, and exact edits of
 * distances, angles and dihedrals.
 *
 * - Shapes follow VSEPR: an atom's steric number is its neighbours plus its lone pairs, counted from
 *   its valence electrons, charge and bond orders, so carbon with four single bonds is tetrahedral,
 *   a carbonyl carbon trigonal, a nitrile carbon linear, ammonia pyramidal and SF4 a see-saw.
 * - Hydrogens fill each atom's valence (the same valence lists RDKit uses, with charged atoms treated
 *   as their isoelectronic neighbours: N⁺ like C, O⁻ like F), so a structure built here is complete,
 *   with every hydrogen explicit and in place. Metals get none.
 * - New groups are turned about their bond to keep away from the atoms already there, which gives
 *   staggered single bonds; the two ends of a double bond stay coplanar, those of an allene at right angles.
 * - Geometry edits move only one side of the molecule: the part on the far side of the bond (or,
 *   inside a ring, just the moving atom and its hydrogens), as Gaussian's builder does.
 *
 * Pure functions over the editor document; the caller records each result as one undoable command.
 */
import type { Atom, Bond, BondOrderT, Molecule } from "@/ipc/schema";
import { BOND_2D, type Doc, type Vec2, type Vec3, idealBondLength } from "./molecule";

// ---------------------------------------------------------------------------------------------
// Vectors
// ---------------------------------------------------------------------------------------------

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: Vec3): Vec3 => {
  const n = norm(a);
  return n > 1e-12 ? scale(a, 1 / n) : [1, 0, 0];
};
const posOf = (a: Atom): Vec3 => [a.x, a.y, a.z];

/** Any unit vector perpendicular to `u`. */
export function perpendicular(u: Vec3): Vec3 {
  const ref: Vec3 = Math.abs(u[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
  return unit(cross(u, ref));
}

/** Rotate `p` about the axis through `origin` along unit `axis` by `angle` radians (right-hand rule). */
export function rotateAbout(p: Vec3, origin: Vec3, axis: Vec3, angle: number): Vec3 {
  const v = sub(p, origin);
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const k = axis;
  const kv = cross(k, v);
  const kdv = dot(k, v);
  return add(origin, [v[0] * c + kv[0] * s + k[0] * kdv * (1 - c), v[1] * c + kv[1] * s + k[1] * kdv * (1 - c), v[2] * c + kv[2] * s + k[2] * kdv * (1 - c)]);
}

/** The rotation (axis, angle) that turns unit vector `from` into unit vector `to`. */
function rotationBetween(from: Vec3, to: Vec3): { axis: Vec3; angle: number } {
  const c = Math.max(-1, Math.min(1, dot(from, to)));
  const axis = cross(from, to);
  if (norm(axis) < 1e-9) return c > 0 ? { axis: [1, 0, 0], angle: 0 } : { axis: perpendicular(from), angle: Math.PI };
  return { axis: unit(axis), angle: Math.acos(c) };
}

const turn = (p: Vec3, r: { axis: Vec3; angle: number }): Vec3 => rotateAbout(p, [0, 0, 0], r.axis, r.angle);
const angleBetween = (a: Vec3, b: Vec3) => Math.acos(Math.max(-1, Math.min(1, dot(a, b))));

// ---------------------------------------------------------------------------------------------
// Valence model
// ---------------------------------------------------------------------------------------------

export const ORDER_VALUE: Record<BondOrderT, number> = { single: 1, double: 2, triple: 3, aromatic: 1.5 };

/** Valence electrons of the main-group elements (noble gases included, for their lone pairs). */
const VALENCE_ELECTRONS: Record<string, number> = {
  H: 1, He: 2, Li: 1, Be: 2, B: 3, C: 4, N: 5, O: 6, F: 7, Ne: 8,
  Na: 1, Mg: 2, Al: 3, Si: 4, P: 5, S: 6, Cl: 7, Ar: 8,
  K: 1, Ca: 2, Ga: 3, Ge: 4, As: 5, Se: 6, Br: 7, Kr: 8,
  Rb: 1, Sr: 2, In: 3, Sn: 4, Sb: 5, Te: 6, I: 7, Xe: 8,
  Cs: 1, Ba: 2, Tl: 3, Pb: 4, Bi: 5, Po: 6, At: 7, Rn: 8,
};

// Groups 13–17 by period; a charge moves an atom along its row (N⁺ → C, O⁻ → F), as RDKit does.
const ROWS = [
  ["B", "C", "N", "O", "F"],
  ["Al", "Si", "P", "S", "Cl"],
  ["Ga", "Ge", "As", "Se", "Br"],
  ["In", "Sn", "Sb", "Te", "I"],
];
const VALENCES: Record<string, number[]> = {
  B: [3], C: [4], N: [3], O: [2], F: [1],
  Al: [3], Si: [4], P: [3, 5, 7], S: [2, 4, 6], Cl: [1],
  Ga: [3], Ge: [4], As: [3, 5, 7], Se: [2, 4, 6], Br: [1],
  In: [3], Sn: [4], Sb: [3, 5, 7], Te: [2, 4, 6], I: [1, 3, 5],
};

/** The valences an atom may have, smallest first; empty when the builder adds no hydrogens to it. */
export function allowedValences(el: string, charge: number): number[] {
  if (el === "H") return charge === 0 ? [1] : [];
  for (const row of ROWS) {
    const at = row.indexOf(el);
    if (at < 0) continue;
    const shifted = row[at - charge];
    return shifted ? VALENCES[shifted]! : [];
  }
  return [];
}

/** Sum of bond orders at atom `i` (aromatic bonds count 1.5). */
export function bondOrderSum(m: Molecule, i: number): number {
  let sum = 0;
  for (const b of m.bonds) if (b.a === i || b.b === i) sum += ORDER_VALUE[b.order];
  return sum;
}

/** Hydrogens atom `i` needs on top of the bonds it has (heavy and hydrogen): never negative. */
export function missingHydrogens(m: Molecule, i: number): number {
  const atom = m.atoms[i]!;
  const bos = bondOrderSum(m, i);
  const target = allowedValences(atom.el, atom.charge).find((v) => v >= bos - 1e-9);
  return target === undefined ? 0 : Math.max(0, Math.floor(target - bos + 1e-9));
}

/** The largest valence atom `el` may reach with this charge, or Infinity when the builder sets none. */
export function maxValence(el: string, charge: number): number {
  const list = allowedValences(el, charge);
  return list.length ? list[list.length - 1]! : Infinity;
}

/**
 * Steric number: neighbours plus lone pairs. The lone pairs come from the valence electrons left
 * after the charge and the bonds (`extraBonds` more single bonds still to be made, such as
 * hydrogens about to be added); an odd electron counts as no lone pair (CH₃· is planar).
 */
export function stericNumber(el: string, charge: number, neighbourCount: number, bondOrders: number): number {
  const electrons = VALENCE_ELECTRONS[el];
  if (electrons === undefined) return neighbourCount; // transition metals: no VSEPR
  const lonePairs = Math.max(0, Math.floor((electrons - charge - bondOrders) / 2 + 1e-9));
  return Math.max(neighbourCount, Math.min(MAX_DOMAINS, neighbourCount + lonePairs));
}

// ---------------------------------------------------------------------------------------------
// Ideal arrangements
// ---------------------------------------------------------------------------------------------

const T = 1 / Math.sqrt(3);
const H3 = Math.sqrt(3) / 2;
const pentagon = (k: number): Vec3 => [Math.cos((2 * Math.PI * k) / 5), Math.sin((2 * Math.PI * k) / 5), 0];
/** Unit vectors of the ideal arrangements, in the order atoms should take them (lone pairs take
 * the rest: equatorial in a trigonal bipyramid, axial in an octahedron). Seven domains (IF₇) make a
 * pentagonal bipyramid. */
const TEMPLATES: Record<number, Vec3[]> = {
  1: [[1, 0, 0]],
  2: [[1, 0, 0], [-1, 0, 0]],
  3: [[1, 0, 0], [-0.5, H3, 0], [-0.5, -H3, 0]],
  4: [[T, T, T], [T, -T, -T], [-T, T, -T], [-T, -T, T]],
  5: [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-0.5, H3, 0], [-0.5, -H3, 0]],
  6: [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]],
  7: [pentagon(0), pentagon(1), pentagon(2), pentagon(3), pentagon(4), [0, 0, 1], [0, 0, -1]],
};
const MAX_DOMAINS = 7;

/** Directions spread evenly over the sphere (a Fibonacci lattice), for atoms beyond the templates. */
const SPHERE: Vec3[] = Array.from({ length: 96 }, (_v, k) => {
  const z = 1 - (2 * k + 1) / 96;
  const r = Math.sqrt(1 - z * z);
  const phi = k * Math.PI * (3 - Math.sqrt(5));
  return [r * Math.cos(phi), r * Math.sin(phi), z];
});

/** The direction farthest (in angle) from all of `taken`. */
function emptiestDirection(taken: Vec3[]): Vec3 {
  if (!taken.length) return [1, 0, 0];
  let best: Vec3 = SPHERE[0]!;
  let gap = -1;
  for (const v of SPHERE) {
    const g = Math.min(...taken.map((u) => angleBetween(u, v)));
    if (g > gap) [gap, best] = [g, v];
  }
  return best;
}

/**
 * Twists about unit `axis` that turn each of `from` onto each of `to`, both seen along the axis (the
 * components along it ignored). With `to` negated this gives the staggered twists: a new bond exactly
 * anti to a bond at the other end.
 */
function alignTwists(axis: Vec3, from: Vec3[], to: Vec3[]): number[] {
  const flat = (v: Vec3) => sub(v, scale(axis, dot(v, axis)));
  const out: number[] = [];
  for (const f of from) {
    const p = flat(f);
    if (norm(p) < 1e-6) continue;
    for (const t of to) {
      const q = flat(t);
      if (norm(q) < 1e-6) continue;
      out.push(Math.atan2(dot(axis, cross(p, q)), dot(p, q)));
    }
  }
  return out;
}

/** `n` twists evenly spaced over a full turn. */
const grid = (n: number) => Array.from({ length: n }, (_v, k) => (2 * Math.PI * k) / n);

/** Rotation taking the frame of (f1, f2) onto the frame of (e1, e2), as a function. */
function frameMap(f1: Vec3, f2: Vec3, e1: Vec3, e2: Vec3): (p: Vec3) => Vec3 {
  const fa = unit(f1);
  const fb = unit(sub(f2, scale(fa, dot(f2, fa))));
  const fc = cross(fa, fb);
  const ea = unit(e1);
  let eb = sub(e2, scale(ea, dot(e2, ea)));
  eb = norm(eb) < 1e-6 ? perpendicular(ea) : unit(eb);
  const ec = cross(ea, eb);
  return (p) => {
    const x = dot(p, fa);
    const y = dot(p, fb);
    const z = dot(p, fc);
    return add(add(scale(ea, x), scale(eb, y)), scale(ec, z));
  };
}

/**
 * The ideal arrangement of `total` electron domains turned to fit the unit vectors `fixed`: all its
 * slots, and the ones the fixed vectors took. With two or more fixed vectors the arrangement is fitted
 * to them; with one, it is turned about it by `twist` (radians); with none, it is used as it is.
 */
function fitTemplate(fixed: Vec3[], total: number, twist = 0): { slots: Vec3[]; used: Set<number> } {
  const template = TEMPLATES[Math.max(1, Math.min(MAX_DOMAINS, total))]!;
  if (fixed.length === 0) return { slots: template.map((t) => [...t] as Vec3), used: new Set() };
  if (fixed.length === 1) {
    const r = rotationBetween(template[0]!, fixed[0]!);
    return { slots: template.map((t) => rotateAbout(turn(t, r), [0, 0, 0], fixed[0]!, twist)), used: new Set([0]) };
  }
  // Fit: map the first two fixed vectors onto every ordered pair of slots, keep the best fit.
  let best: { score: number; slots: Vec3[]; used: Set<number> } | null = null;
  const [u1, u2] = [fixed[0]!, fixed[1]!];
  const want = angleBetween(u1, u2);
  for (let i = 0; i < template.length; i++) {
    for (let j = 0; j < template.length; j++) {
      if (i === j) continue;
      const map = frameMap(template[i]!, template[j]!, u1, u2);
      const slots = template.map(map);
      const used = new Set([i, j]);
      let score = Math.abs(angleBetween(template[i]!, template[j]!) - want);
      for (const u of fixed.slice(2)) {
        let pick = -1;
        let gap = Infinity;
        slots.forEach((s, k) => {
          if (used.has(k)) return;
          const g = angleBetween(s, u);
          if (g < gap) [gap, pick] = [g, k];
        });
        if (pick < 0) break;
        used.add(pick);
        score += gap;
      }
      if (!best || score < best.score - 1e-9) best = { score, slots, used };
    }
  }
  return best!;
}

/** The directions an atom with `total` electron domains has free, given the unit vectors of the
 * bonds it keeps (see fitTemplate). */
export function freeDirections(fixed: Vec3[], total: number, twist = 0): Vec3[] {
  if (fixed.length >= Math.max(1, Math.min(MAX_DOMAINS, total))) return [];
  const { slots, used } = fitTemplate(fixed, total, twist);
  return slots.filter((_s, k) => !used.has(k));
}

// ---------------------------------------------------------------------------------------------
// A mutable draft of the document, compacted at the end
// ---------------------------------------------------------------------------------------------

interface Draft {
  atoms: Atom[];
  bonds: Bond[];
  layout: Vec2[];
  removed: Set<number>;
}

function draftOf(doc: Doc): Draft {
  return {
    atoms: doc.molecule.atoms.map((a) => ({ ...a })),
    bonds: doc.molecule.bonds.map((b) => ({ ...b })),
    layout: doc.molecule.atoms.map((_a, i) => doc.layout[i] ?? ([0, 0] as Vec2)),
    removed: new Set(),
  };
}

const live = (d: Draft) => (b: Bond) => !d.removed.has(b.a) && !d.removed.has(b.b);

function neighboursIn(d: Draft, i: number): number[] {
  const out: number[] = [];
  for (const b of d.bonds) {
    if (d.removed.has(b.a) || d.removed.has(b.b)) continue;
    if (b.a === i) out.push(b.b);
    else if (b.b === i) out.push(b.a);
  }
  return out;
}

const isH = (d: Draft, i: number) => d.atoms[i]!.el === "H";
/** A hydrogen that only this atom holds (a bridging hydrogen is not one). */
const terminalH = (d: Draft, centre: number) => neighboursIn(d, centre).filter((n) => isH(d, n) && neighboursIn(d, n).length === 1);

function moleculeOf(d: Draft, base: Molecule): Molecule {
  return { ...base, atoms: d.atoms, bonds: d.bonds.filter(live(d)) };
}

/** X–H length for a new hydrogen on `el` (covalent radii; the force field refines it). */
const hLength = (el: string) => idealBondLength(el, "H", "single");

function addAtomTo(d: Draft, el: string, p: Vec3, at2d: Vec2 | null = null, charge = 0): number {
  const index = d.atoms.length;
  d.atoms.push({ i: index, el, x: p[0], y: p[1], z: p[2], charge, isotope: null, hCount: null });
  d.layout.push(at2d ?? projected(d, p));
  return index;
}

function addBondTo(d: Draft, a: number, b: number, order: BondOrderT): number {
  d.bonds.push({ a, b, order, stereo: "none" });
  return d.bonds.length - 1;
}

// ---------------------------------------------------------------------------------------------
// The 2D drawing kept beside the 3D structure
// ---------------------------------------------------------------------------------------------

/** Sketch units per ångström when a 3D point is projected onto the sketch (x right, y down). */
const SKETCH_PER_ANGSTROM = BOND_2D / 1.4;

/** A lone atom's 2D position: its 3D point seen down the z axis, nudged off any atom already there. */
function projected(d: Draft, p: Vec3): Vec2 {
  const at: Vec2 = [p[0] * SKETCH_PER_ANGSTROM, -p[1] * SKETCH_PER_ANGSTROM];
  while (d.layout.some((q, i) => !d.removed.has(i) && Math.hypot(q[0] - at[0], q[1] - at[1]) < BOND_2D * 0.5)) at[0] += BOND_2D;
  return at;
}

/**
 * The most open 2D direction around atom `i`: the middle of the widest gap between its neighbours
 * (those in `ignore` left out), 120° from a single neighbour, up and to the right with none.
 */
function open2D(d: Draft, i: number, ignore: (n: number) => boolean = () => false): Vec2 {
  const c = d.layout[i]!;
  const angles = neighboursIn(d, i)
    .filter((n) => !ignore(n))
    .map((n) => Math.atan2(d.layout[n]![1] - c[1], d.layout[n]![0] - c[0]))
    .sort((x, y) => x - y);
  if (!angles.length) return [Math.cos(Math.PI / 6), -Math.sin(Math.PI / 6)];
  if (angles.length === 1) {
    const out = angles[0]! + (2 * Math.PI) / 3;
    return [Math.cos(out), Math.sin(out)];
  }
  let gap = -1;
  let middle = 0;
  angles.forEach((a, k) => {
    const b = k + 1 < angles.length ? angles[k + 1]! : angles[0]! + 2 * Math.PI;
    if (b - a > gap) [gap, middle] = [b - a, a + (b - a) / 2];
  });
  return [Math.cos(middle), Math.sin(middle)];
}

/** Spread atom `centre`'s terminal hydrogens over the open space around it in the 2D drawing. */
function spreadHydrogens2D(d: Draft, centre: number): void {
  const hs = terminalH(d, centre);
  if (!hs.length || !d.layout[centre]) return;
  const placed = new Set<number>();
  const c = d.layout[centre]!;
  for (const h of hs) {
    const dir = open2D(d, centre, (n) => hs.includes(n) && !placed.has(n));
    d.layout[h] = [c[0] + dir[0] * BOND_2D * 0.75, c[1] + dir[1] * BOND_2D * 0.75];
    placed.add(h);
  }
}

/** Where a new atom bonded to `anchor` goes in 2D: one bond length into its most open space between
 * heavy neighbours (or, with none, along the hydrogen it replaces). With automatic hydrogens the
 * anchor's own are laid out again around it afterwards; without, they stay put and take up room. */
function grown2D(d: Draft, anchor: number, replaced: number | null, autoH: boolean): Vec2 {
  const c = d.layout[anchor]!;
  const heavy = neighboursIn(d, anchor).filter((n) => !isH(d, n));
  const ignored = (n: number) => n === replaced || (autoH && isH(d, n));
  let dir: Vec2;
  if (heavy.length || replaced === null || !d.layout[replaced]) dir = open2D(d, anchor, ignored);
  else {
    const q = d.layout[replaced]!;
    const len = Math.hypot(q[0] - c[0], q[1] - c[1]);
    dir = len > 1e-6 ? [(q[0] - c[0]) / len, (q[1] - c[1]) / len] : open2D(d, anchor, ignored);
  }
  return [c[0] + dir[0] * BOND_2D, c[1] + dir[1] * BOND_2D];
}

function finish(d: Draft, doc: Doc): { doc: Doc; map: number[] } {
  const map: number[] = [];
  let next = 0;
  d.atoms.forEach((_a, i) => (map[i] = d.removed.has(i) ? -1 : next++));
  const atoms = d.atoms.filter((_a, i) => !d.removed.has(i)).map((a) => ({ ...a, i: map[a.i]! }));
  const bonds = d.bonds.filter(live(d)).map((b) => ({ ...b, a: map[b.a]!, b: map[b.b]! }));
  const layout = d.layout.filter((_p, i) => !d.removed.has(i));
  return { doc: { ...doc, molecule: { ...doc.molecule, atoms, bonds }, layout }, map };
}

const setPos = (d: Draft, i: number, p: Vec3) => {
  const a = d.atoms[i]!;
  a.x = p[0];
  a.y = p[1];
  a.z = p[2];
};

/**
 * How crowded `points` would be among the draft's atoms outside `skip`: a soft repulsion, Σ 1/r⁶,
 * dominated by the closest contacts but still telling apart arrangements whose closest contact is the
 * same (staggered and eclipsed ethane both have their closest contact across the C–C bond). Lower is
 * better.
 */
function crowding(d: Draft, points: Vec3[], skip: Set<number>): number {
  let sum = 0;
  d.atoms.forEach((a, i) => {
    if (skip.has(i) || d.removed.has(i)) return;
    for (const p of points) {
      const r2 = Math.max(1e-6, (p[0] - a.x) ** 2 + (p[1] - a.y) ** 2 + (p[2] - a.z) ** 2);
      sum += 1 / (r2 * r2 * r2);
    }
  });
  return sum;
}

/** Of the `twists`, the one whose arrangement `score` rates lowest (the first among equals). */
function bestTwist(twists: number[], score: (twist: number) => number): number {
  let best = Infinity;
  let pick = twists[0] ?? 0;
  for (const t of twists) {
    const s = score(t);
    if (s < best - 1e-9 * Math.abs(best) || (best === Infinity && s < Infinity)) [best, pick] = [s, t];
  }
  return pick;
}

/** The sine of how far a bond may be out of line with the one before it and still count as straight on: 10°. */
const STRAIGHT_ON = 0.17;

/**
 * The unit vector normal to the plane that the double bond from `centre` holds the groups of `other` in: that of `centre`'s own
 * groups, if it has any. Where more double bonds follow in a straight line it goes by the groups at the end of the chain, and
 * each of them turns the plane by a right angle (an allene's ends are across each other, a butatriene's in one plane).
 */
function piNormal(d: Draft, centre: number, other: number): Vec3 | null {
  const axis = unit(sub(posOf(d.atoms[other]!), posOf(d.atoms[centre]!)));
  let [here, before, turned] = [centre, other, false];
  for (let step = 0; step < d.atoms.length; step++) {
    const c = posOf(d.atoms[here]!);
    const subs = neighboursIn(d, here).filter((n) => n !== before);
    for (const s of subs) {
      const n = cross(axis, unit(sub(posOf(d.atoms[s]!), c)));
      if (norm(n) > STRAIGHT_ON) return turned ? cross(axis, unit(n)) : unit(n);
    }
    const [next, ...more] = subs;
    if (next === undefined || more.length || orderBetween(d, here, next) !== "double") return null;
    [here, before, turned] = [next, here, !turned];
  }
  return null;
}

/** Bond order between two atoms in the draft (single if not bonded). */
function orderBetween(d: Draft, a: number, b: number): BondOrderT {
  return d.bonds.find((x) => live(d)(x) && ((x.a === a && x.b === b) || (x.a === b && x.b === a)))?.order ?? "single";
}

/**
 * Fill atom `centre`'s valence with hydrogens in VSEPR positions, reusing (and moving) the hydrogens
 * it has and removing any it has too many of. Heavy neighbours stay where they are.
 */
function saturate(d: Draft, base: Molecule, centre: number): void {
  if (d.removed.has(centre)) return;
  const atom = d.atoms[centre]!;
  if (atom.el === "H") return;
  const hs = terminalH(d, centre);
  const heavy = neighboursIn(d, centre).filter((n) => !hs.includes(n));
  // Hydrogens wanted: count the bonds without this atom's own hydrogens.
  const hsSet = new Set(hs);
  const m = moleculeOf(d, base);
  const heavyOrders = m.bonds.filter((b) => (b.a === centre && !hsSet.has(b.b)) || (b.b === centre && !hsSet.has(b.a)))
    .reduce((s, b) => s + ORDER_VALUE[b.order], 0);
  const target = allowedValences(atom.el, atom.charge).find((v) => v >= heavyOrders - 1e-9);
  const want = target === undefined ? hs.length : Math.max(0, Math.floor(target - heavyOrders + 1e-9));
  const c = posOf(atom);
  const fixed = heavy.map((n) => unit(sub(posOf(d.atoms[n]!), c)));
  const total = stericNumber(atom.el, atom.charge, heavy.length + want, heavyOrders + want);
  const placeTwist = (twist: number) => freeDirections(fixed, total, twist);
  let slots: Vec3[];
  if (fixed.length === 1 && want > 0) {
    const other = heavy[0]!;
    const order = orderBetween(d, centre, other);
    const normal = order === "double" || order === "aromatic" ? piNormal(d, other, centre) : null;
    if (normal) {
      // Keep the substituents in the plane of the other end's: try both twists that do so.
      const candidates = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2].map((tw) => placeTwist(tw));
      slots = candidates.reduce((bestSet, set) => {
        const offPlane = (s: Vec3[]) => s.reduce((sum, v) => sum + Math.abs(dot(v, normal)), 0);
        return offPlane(set) < offPlane(bestSet) - 1e-6 ? set : bestSet;
      });
      slots = refineInPlane(fixed[0]!, normal, slots, total);
    } else if (hs.length) {
      // Keep the hydrogens it has where they are: the twist that matches them best.
      const dirs = hs.map((h) => unit(sub(posOf(d.atoms[h]!), c)));
      const zero = placeTwist(0);
      slots = placeTwist(
        bestTwist([0, ...alignTwists(fixed[0]!, zero, dirs)], (twist) => {
          const set = placeTwist(twist);
          return dirs.reduce((sum, v) => sum + Math.min(...set.map((x) => angleBetween(x, v))), 0);
        }),
      );
    } else {
      // Staggered: of the twists that put a new hydrogen exactly anti to a bond at the other end (and
      // a 15° grid), the one where the new hydrogens are least crowded.
      const skip = new Set<number>([centre]);
      const across = neighboursIn(d, other)
        .filter((n) => n !== centre)
        .map((n) => scale(sub(posOf(d.atoms[n]!), posOf(d.atoms[other]!)), -1));
      const zero = placeTwist(0);
      const len = hLength(atom.el);
      slots = placeTwist(
        bestTwist([...alignTwists(fixed[0]!, zero.slice(0, want), across), ...grid(24)], (twist) =>
          crowding(d, placeTwist(twist).slice(0, want).map((v) => add(c, scale(v, len))), skip),
        ),
      );
    }
  } else if (fixed.length === 0 && hs.length) {
    // No heavy neighbour: turn the arrangement to the hydrogens it has, so they stay where they are.
    const dirs = hs.map((h) => unit(sub(posOf(d.atoms[h]!), c)));
    slots = fitTemplate(dirs.slice(0, total), total).slots;
  } else {
    slots = placeTwist(0);
  }
  // Existing hydrogens keep the free slots nearest them (so an amine does not flip); new hydrogens take
  // the remaining slots in the arrangement's order (lone pairs get what is left); extra ones go.
  const len = hLength(atom.el);
  const open = slots.map((_s, k) => k);
  const pairs: { h: number; k: number; gap: number }[] = [];
  for (const h of hs) {
    const dir = unit(sub(posOf(d.atoms[h]!), c));
    open.forEach((k) => pairs.push({ h, k, gap: angleBetween(dir, slots[k]!) }));
  }
  pairs.sort((x, y) => x.gap - y.gap);
  const takenSlots = new Set<number>();
  const placed = new Set<number>();
  for (const { h, k } of pairs) {
    if (placed.size >= want) break;
    if (takenSlots.has(k) || placed.has(h)) continue;
    takenSlots.add(k);
    placed.add(h);
    setPos(d, h, add(c, scale(slots[k]!, len)));
  }
  for (const h of hs) if (!placed.has(h)) d.removed.add(h);
  let missing = want - placed.size;
  for (const k of open) {
    if (missing <= 0) break;
    if (takenSlots.has(k)) continue;
    addBondTo(d, centre, addAtomTo(d, "H", add(c, scale(slots[k]!, len)), d.layout[centre]!), "single");
    missing--;
  }
  // More bonds than any arrangement holds (rare: heptavalent and beyond): the emptiest directions.
  for (; missing > 0; missing--) {
    const taken = neighboursIn(d, centre).map((n) => unit(sub(posOf(d.atoms[n]!), c)));
    addBondTo(d, centre, addAtomTo(d, "H", add(c, scale(emptiestDirection(taken), len)), d.layout[centre]!), "single");
  }
  spreadHydrogens2D(d, centre);
}

/** With one neighbour across a π bond, put the trigonal slots exactly in the π plane. */
function refineInPlane(axis: Vec3, normal: Vec3, slots: Vec3[], total: number): Vec3[] {
  if (total !== 3) return slots;
  const inPlane = unit(cross(normal, axis));
  const a = (120 * Math.PI) / 180;
  const s1 = unit(add(scale(axis, Math.cos(a)), scale(inPlane, Math.sin(a))));
  const s2 = unit(add(scale(axis, Math.cos(a)), scale(inPlane, -Math.sin(a))));
  return slots.length === 1 ? [dot(slots[0]!, s1) >= dot(slots[0]!, s2) ? s1 : s2] : [s1, s2].slice(0, slots.length);
}

// ---------------------------------------------------------------------------------------------
// Where a new bond to an atom goes
// ---------------------------------------------------------------------------------------------

export interface Site {
  /** The hydrogen this site replaces, or null for a free valence with nothing on it. */
  hydrogen: number | null;
  direction: Vec3;
}

/**
 * The places atom `anchor` can take a new bond: its hydrogens and its free electron domains (a free
 * domain only while its valence allows another bond), nearest to `towards` first.
 */
export function sitesOf(doc: Doc, anchor: number, towards?: Vec3, order: BondOrderT = "single"): Site[] {
  const d = draftOf(doc);
  const atom = d.atoms[anchor]!;
  const c = posOf(atom);
  const hs = atom.el === "H" ? [] : terminalH(d, anchor);
  const sites: Site[] = hs.map((h) => ({ hydrogen: h, direction: unit(sub(posOf(d.atoms[h]!), c)) }));
  const nbrs = neighboursIn(d, anchor);
  const bos = bondOrderSum(doc.molecule, anchor) + ORDER_VALUE[order];
  if (bos <= maxValence(atom.el, atom.charge) + 1e-9 && !(atom.el === "H" && nbrs.length > 0)) {
    // The shape the atom will have once its valence is filled (a bare carbon grows tetrahedrally).
    const target = allowedValences(atom.el, atom.charge).find((v) => v >= bos - 1e-9);
    const toCome = target === undefined ? 0 : Math.max(0, Math.floor(target - bos + 1e-9));
    const fixed = nbrs.map((n) => unit(sub(posOf(d.atoms[n]!), c)));
    const total = stericNumber(atom.el, atom.charge, nbrs.length + 1 + toCome, bos + toCome);
    let free = freeDirections(fixed, total);
    const t = towards && norm(towards) > 1e-9 ? unit(towards) : null;
    if (fixed.length === 0 && t) {
      // A lone atom can bond in any direction: the pointer's.
      free = [t];
    } else if (fixed.length === 1 && free.length) {
      const zero = free;
      const twists = t
        ? // Turned so that a free direction points as nearly as it can at the pointer.
          alignTwists(fixed[0]!, zero, [t])
        : // Staggered against the neighbour's other bonds where possible, else the least crowded.
          [...alignTwists(fixed[0]!, zero.slice(0, 1), neighboursIn(d, nbrs[0]!)
            .filter((n) => n !== anchor)
            .map((n) => scale(sub(posOf(d.atoms[n]!), posOf(d.atoms[nbrs[0]!]!)), -1))), ...grid(12)];
      const score = t
        ? (twist: number) => -Math.max(...freeDirections(fixed, total, twist).map((v) => dot(v, t)))
        : (twist: number) => crowding(d, freeDirections(fixed, total, twist).slice(0, 1).map((v) => add(c, scale(v, 1.5))), new Set([anchor]));
      free = freeDirections(fixed, total, bestTwist(twists.length ? twists : [0], score));
    }
    sites.push(...free.map((direction) => ({ hydrogen: null, direction })));
  }
  if (towards && norm(towards) > 1e-9) {
    const t = unit(towards);
    sites.sort((x, y) => dot(y.direction, t) - dot(x.direction, t));
  }
  return sites;
}

// ---------------------------------------------------------------------------------------------
// Building operations
// ---------------------------------------------------------------------------------------------

export interface BuildResult {
  doc: Doc;
  /** The atoms the edit created or changed, in the new numbering (for the selection and validation). */
  atoms: number[];
  bonds: number[];
}

export type BuildFailure = { failed: "no-site" | "valence"; atom: number };
export const isFailure = (r: BuildResult | BuildFailure): r is BuildFailure => "failed" in r;

function result(d: Draft, doc: Doc, atoms: number[]): BuildResult {
  const { doc: next, map } = finish(d, doc);
  const kept = atoms.map((i) => map[i]!).filter((i) => i >= 0);
  const bonds = next.molecule.bonds.flatMap((b, k) => (kept.includes(b.a) || kept.includes(b.b) ? [k] : []));
  return { doc: next, atoms: kept, bonds };
}

/** A new atom (with its hydrogens when `autoH`) at a point in space, bonded to nothing; in 2D at
 * `at2d`, or where the point falls seen down the z axis. */
export function placeAtom(doc: Doc, el: string, at: Vec3, autoH: boolean, at2d?: Vec2): BuildResult {
  const d = draftOf(doc);
  const i = addAtomTo(d, el, at, at2d ?? null);
  if (autoH) saturate(d, doc.molecule, i);
  return result(d, doc, [i]);
}

/**
 * Grow a new `el` atom from `anchor` with a bond of `order`, on the site nearest `towards` (a
 * hydrogen it replaces, or a free valence). With `autoH`, both atoms are given exactly the hydrogens
 * their valences need, in the shape their new bonding calls for.
 */
export function growAtom(doc: Doc, anchor: number, el: string, order: BondOrderT, autoH: boolean, towards?: Vec3, site?: Site): BuildResult | BuildFailure {
  const m = doc.molecule;
  const a = m.atoms[anchor]!;
  if (a.el === "H" && !site) {
    // A hydrogen held by an atom becomes the new atom: grow from its holder, on this very site.
    const parents = neighboursIn(draftOf(doc), anchor);
    if (parents.length > 1) return { failed: "no-site", atom: anchor };
    if (parents.length === 1) {
      const parent = parents[0]!;
      const direction = unit(sub(posOf(a), posOf(m.atoms[parent]!)));
      return growAtom(doc, parent, el, order, autoH, undefined, { hydrogen: anchor, direction });
    }
  }
  const chosen = site ?? sitesOf(doc, anchor, towards, order)[0];
  if (!chosen) return { failed: "no-site", atom: anchor };
  const extra = ORDER_VALUE[order] - (chosen.hydrogen === null ? 0 : 1);
  if (autoH && heavyValence(doc, anchor, chosen.hydrogen) + ORDER_VALUE[order] > maxValence(a.el, a.charge) + 1e-9) {
    return { failed: "valence", atom: anchor };
  }
  if (!autoH && extra > 0 && bondOrderSum(m, anchor) + extra > maxValence(a.el, a.charge) + 1e-9) return { failed: "valence", atom: anchor };
  const d = draftOf(doc);
  if (chosen.hydrogen !== null) d.removed.add(chosen.hydrogen);
  const p = add(posOf(a), scale(autoH ? inNewShape(d, doc, anchor, chosen, order) : chosen.direction, idealBondLength(a.el, el, order)));
  const i = addAtomTo(d, el, p, grown2D(d, anchor, chosen.hydrogen, autoH));
  addBondTo(d, anchor, i, order);
  if (autoH) {
    saturate(d, m, anchor);
    saturate(d, m, i);
  }
  return result(d, doc, [anchor, i]);
}

/**
 * Where a new bond of `order` goes from an atom that keeps its other neighbours: into the shape the atom will have with it, on
 * the side of the site picked. A double bond on ethane's carbon stands at 120° to the C–C bond, where the hydrogen stood at
 * 109.5°, and one on ethylene's carbon goes straight on.
 */
function inNewShape(d: Draft, doc: Doc, anchor: number, site: Site, order: BondOrderT): Vec3 {
  if (order === "single") return site.direction;
  const { el, charge } = d.atoms[anchor]!;
  const own = new Set(terminalH(d, anchor));
  const heavy = neighboursIn(d, anchor).filter((n) => !own.has(n));
  if (!heavy.length) return site.direction;
  const orders = heavyValence(doc, anchor, site.hydrogen) + ORDER_VALUE[order];
  const target = allowedValences(el, charge).find((v) => v >= orders - 1e-9) ?? orders;
  const hydrogens = Math.max(0, Math.floor(target - orders + 1e-9));
  const fixed = heavy.map((n) => unit(sub(posOf(d.atoms[n]!), posOf(d.atoms[anchor]!))));
  const total = stericNumber(el, charge, heavy.length + 1 + hydrogens, orders + hydrogens);
  const twists = fixed.length === 1 ? alignTwists(fixed[0]!, freeDirections(fixed, total), [site.direction]) : [];
  const places = (twists.length ? twists : [0]).flatMap((twist) => freeDirections(fixed, total, twist));
  return places.reduce((best, v) => (dot(v, site.direction) > dot(best, site.direction) + 1e-9 ? v : best), places[0] ?? site.direction);
}

/** Bond orders at `atom` to everything but its own terminal hydrogens (and `except`). */
function heavyValence(doc: Doc, atom: number, except: number | null = null): number {
  const d = draftOf(doc);
  const hs = new Set(terminalH(d, atom));
  return doc.molecule.bonds
    .filter((b) => (b.a === atom || b.b === atom) && !hs.has(b.a === atom ? b.b : b.a) && (b.a === atom ? b.b : b.a) !== except)
    .reduce((s, b) => s + ORDER_VALUE[b.order], 0);
}

/** Change an atom's element (keeping its bonds to heavy atoms) and redo its hydrogens. */
export function changeElement(doc: Doc, atom: number, el: string, autoH: boolean): BuildResult | BuildFailure {
  const a = doc.molecule.atoms[atom]!;
  // A hydrogen held by an atom is replaced by the new element, grown on its site.
  if (a.el === "H" && neighboursIn(draftOf(doc), atom).length) return growAtom(doc, atom, el, "single", autoH);
  const used = autoH ? heavyValence(doc, atom) : bondOrderSum(doc.molecule, atom);
  if (used > maxValence(el, a.charge) + 1e-9) return { failed: "valence", atom };
  const d = draftOf(doc);
  d.atoms[atom] = { ...d.atoms[atom]!, el, hCount: null };
  if (autoH) saturate(d, doc.molecule, atom);
  const out = result(d, doc, [atom]);
  // An atom held by one heavy neighbour takes the new element's bond length at once (its hydrogens
  // move with it); elsewhere the force field settles the distances.
  const i = out.atoms[0]!;
  const m = out.doc.molecule;
  const heavy = m.bonds.filter((b) => (b.a === i || b.b === i) && m.atoms[b.a === i ? b.b : b.a]!.el !== "H");
  if (heavy.length === 1) {
    const b = heavy[0]!;
    const other = b.a === i ? b.b : b.a;
    return { ...out, doc: setDistance(out.doc, other, i, idealBondLength(m.atoms[other]!.el, el, b.order), { onlyIfSeparable: true }) };
  }
  return out;
}

/** Set a formal charge and redo the atom's hydrogens (N⁺ gains one, O⁻ loses one). */
export function changeCharge(doc: Doc, atom: number, charge: number, autoH: boolean): BuildResult | BuildFailure {
  const a = doc.molecule.atoms[atom]!;
  if (autoH && heavyValence(doc, atom) > maxValence(a.el, charge) + 1e-9) return { failed: "valence", atom };
  const d = draftOf(doc);
  d.atoms[atom] = { ...d.atoms[atom]!, charge };
  if (autoH) saturate(d, doc.molecule, atom);
  return result(d, doc, [atom]);
}

/** Set a bond's order; both atoms' hydrogens and shapes follow, and the bond takes its new length. */
export function changeBondOrder(doc: Doc, bond: number, order: BondOrderT, autoH: boolean): BuildResult | BuildFailure {
  const b = doc.molecule.bonds[bond]!;
  const before = ORDER_VALUE[b.order];
  for (const atom of [b.a, b.b]) {
    const a = doc.molecule.atoms[atom]!;
    const used = autoH ? heavyValence(doc, atom) : bondOrderSum(doc.molecule, atom);
    if (used - before + ORDER_VALUE[order] > maxValence(a.el, a.charge) + 1e-9) return { failed: "valence", atom };
  }
  const d = draftOf(doc);
  d.bonds[bond] = { ...d.bonds[bond]!, order };
  if (autoH) {
    saturate(d, doc.molecule, b.a);
    saturate(d, doc.molecule, b.b);
  }
  const out = result(d, doc, [b.a, b.b]);
  // The bond's new length: move the smaller side (only when the bond is not in a ring).
  const [x, y] = [out.atoms[0]!, out.atoms[1]!];
  const m = out.doc.molecule;
  const length = idealBondLength(m.atoms[x]!.el, m.atoms[y]!.el, order);
  const moved = setDistance(out.doc, x, y, length, { onlyIfSeparable: true });
  return { ...out, doc: moved };
}

/** Bond two atoms that are not bonded yet (closing a ring, joining fragments). */
export function connect(doc: Doc, a: number, b: number, order: BondOrderT, autoH: boolean): BuildResult | BuildFailure {
  const exists = doc.molecule.bonds.findIndex((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a));
  if (exists >= 0) return changeBondOrder(doc, exists, order, autoH);
  for (const atom of [a, b]) {
    const at = doc.molecule.atoms[atom]!;
    const used = autoH ? heavyValence(doc, atom) : bondOrderSum(doc.molecule, atom);
    if (used + ORDER_VALUE[order] > maxValence(at.el, at.charge) + 1e-9) return { failed: "valence", atom };
  }
  const d = draftOf(doc);
  addBondTo(d, a, b, order);
  if (autoH) {
    saturate(d, doc.molecule, a);
    saturate(d, doc.molecule, b);
  }
  const out = result(d, doc, [a, b]);
  // Joining two pieces: the second comes to the bond's ideal length (a ring closure is left to the
  // force field).
  const [x, y] = [out.atoms[0]!, out.atoms[1]!];
  const m = out.doc.molecule;
  return { ...out, doc: setDistance(out.doc, x, y, idealBondLength(m.atoms[x]!.el, m.atoms[y]!.el, order), { onlyIfSeparable: true }) };
}

/**
 * Delete atoms. A deleted heavy atom takes its own hydrogens with it; with `autoH`, the atoms it was
 * bonded to get hydrogens in its place (deleting a methyl from ethane leaves methane).
 */
export function deleteAtoms(doc: Doc, atoms: number[], autoH: boolean): BuildResult {
  const d = draftOf(doc);
  const gone = new Set(atoms);
  const heavyGone = atoms.filter((i) => !isH(d, i));
  for (const i of heavyGone) for (const h of terminalH(d, i)) gone.add(h);
  const touched = new Set<number>();
  for (const i of gone) for (const n of neighboursIn(d, i)) if (!gone.has(n)) touched.add(n);
  // Deleting a hydrogen leaves the gap (otherwise it would come straight back).
  const refill = new Set<number>();
  for (const i of heavyGone) for (const n of neighboursIn(d, i)) if (!gone.has(n) && !isH(d, n)) refill.add(n);
  for (const i of gone) d.removed.add(i);
  if (autoH) for (const n of refill) saturate(d, doc.molecule, n);
  return result(d, doc, [...touched]);
}

/** Delete bonds; with `autoH` both ends get hydrogens for the valence they lose. */
export function deleteBonds(doc: Doc, bonds: number[], autoH: boolean): BuildResult {
  const d = draftOf(doc);
  const ends = new Set<number>();
  const changed = new Set<number>();
  const drop = new Set(bonds);
  for (const k of bonds) {
    const b = doc.molecule.bonds[k];
    if (!b) continue;
    // A bond to a terminal hydrogen goes with the hydrogen (with automatic hydrogens it would only
    // leave a stray hydrogen atom and a new one in its place).
    const h = [b.a, b.b].find((i) => isH(d, i) && neighboursIn(d, i).length === 1);
    if (h !== undefined) d.removed.add(h);
    else ends.add(b.a).add(b.b);
    changed.add(b.a).add(b.b);
  }
  d.bonds = d.bonds.filter((_b, k) => !drop.has(k));
  if (autoH) for (const n of ends) saturate(d, doc.molecule, n);
  return result(d, doc, [...changed]);
}

/**
 * After an edit made in the 2D sketch (a bond drawn, an element or charge changed) on atoms that carry
 * explicit hydrogens, remove the hydrogens that push each listed atom past its largest valence: those
 * nearest its partner in the edit (`partners[k]` for `atoms[k]`, when given) first. Returns the new
 * document and where every old atom went (-1 when removed).
 */
export function trimHydrogens(doc: Doc, atoms: number[], partners: (number | null)[] = []): { doc: Doc; map: number[] } {
  const d = draftOf(doc);
  let changed = false;
  atoms.forEach((i, k) => {
    const a = d.atoms[i];
    if (!a || a.el === "H") return;
    const max = maxValence(a.el, a.charge);
    if (!Number.isFinite(max)) return;
    let bos = d.bonds.filter((b) => live(d)(b) && (b.a === i || b.b === i)).reduce((sum, b) => sum + ORDER_VALUE[b.order], 0);
    const partner = partners[k];
    const hs = terminalH(d, i);
    if (partner !== null && partner !== undefined && d.atoms[partner]) {
      const q = posOf(d.atoms[partner]!);
      hs.sort((x, y) => norm(sub(posOf(d.atoms[x]!), q)) - norm(sub(posOf(d.atoms[y]!), q)));
    }
    for (const h of hs) {
      if (bos <= max + 1e-9) break;
      d.removed.add(h);
      bos -= 1;
      changed = true;
    }
  });
  if (!changed) return { doc, map: doc.molecule.atoms.map((_a, i) => i) };
  return finish(d, doc);
}

/** Give every heavy atom (or just `atoms`) exactly the hydrogens its valence needs. */
export function saturateAll(doc: Doc, atoms?: number[]): BuildResult {
  const d = draftOf(doc);
  const list = atoms ?? d.atoms.map((_a, i) => i);
  for (const i of list) if (!isH(d, i)) saturate(d, doc.molecule, i);
  return result(d, doc, list);
}

// ---------------------------------------------------------------------------------------------
// Fragments
// ---------------------------------------------------------------------------------------------

export interface Fragment3D {
  key: string;
  category: string;
  atoms: { el: string; p: Vec3; charge: number }[];
  bonds: { a: number; b: number; order: BondOrderT }[];
  /** The leaving hydrogen: attaching the fragment replaces it, and the target's hydrogen, with a bond. */
  attach: number;
  /** Optional 2D drawing: the first `heavy` atoms, then the attachment point (index `heavy`). */
  heavy?: number;
  layout?: Vec2[];
}

/** The fragment's 2D drawing of its heavy atoms (and attachment point) in sketch units, y down. */
export function fragmentSketch(f: Fragment3D): Vec2[] | null {
  if (!f.layout || f.heavy === undefined || f.layout.length !== f.heavy + 1) return null;
  // Scale the drawing so its bonds are BOND_2D long.
  const lengths = f.bonds
    .filter((b) => b.a < f.heavy! && b.b < f.heavy!)
    .map((b) => Math.hypot(f.layout![b.a]![0] - f.layout![b.b]![0], f.layout![b.a]![1] - f.layout![b.b]![1]));
  const mean = lengths.length ? lengths.reduce((x, y) => x + y, 0) / lengths.length : 1;
  const k = mean > 1e-6 ? BOND_2D / mean : BOND_2D;
  return f.layout.map(([x, y]) => [x * k, -y * k] as Vec2);
}

/** The 2D direction out of fragment atom `fa` towards what it will bond to (by `leaving`). */
export function fragmentAttachDirection(f: Fragment3D, sketch: Vec2[], fa: number, leaving: number): Vec2 {
  const at = sketch[fa]!;
  let v: Vec2;
  if (leaving === f.attach) v = [sketch[f.heavy!]![0] - at[0], sketch[f.heavy!]![1] - at[1]];
  else {
    // Away from its heavy neighbours.
    const away = fragNeighbours(f, fa)
      .filter((n) => n < f.heavy!)
      .reduce<Vec2>((s, n) => {
        const dx = at[0] - sketch[n]![0];
        const dy = at[1] - sketch[n]![1];
        const len = Math.hypot(dx, dy) || 1;
        return [s[0] + dx / len, s[1] + dy / len];
      }, [0, 0]);
    v = Math.hypot(away[0], away[1]) > 1e-6 ? away : [1, 0];
  }
  const len = Math.hypot(v[0], v[1]) || 1;
  return [v[0] / len, v[1] / len];
}

const fragNeighbours = (f: Fragment3D, i: number) => f.bonds.flatMap((b) => (b.a === i ? [b.b] : b.b === i ? [b.a] : []));

/** The leaving hydrogen for attaching through fragment atom `atom`: its hydrogen pointing most outward. */
export function leavingHydrogenOf(f: Fragment3D, atom: number): number | null {
  if (f.atoms[atom]?.el === "H") return fragNeighbours(f, atom).length === 1 ? atom : null;
  const centroid = scale(f.atoms.reduce<Vec3>((s, a) => add(s, a.p), [0, 0, 0]), 1 / f.atoms.length);
  const out = unit(sub(f.atoms[atom]!.p, centroid));
  const hs = fragNeighbours(f, atom).filter((n) => f.atoms[n]!.el === "H" && fragNeighbours(f, n).length === 1);
  if (!hs.length) return null;
  return hs.reduce((best, h) => (dot(unit(sub(f.atoms[h]!.p, f.atoms[atom]!.p)), out) > dot(unit(sub(f.atoms[best]!.p, f.atoms[atom]!.p)), out) ? h : best));
}

/**
 * Put a whole fragment (its leaving hydrogen included) into the document, centred at `at`; in 2D,
 * centred at `at2d` or beside what is drawn already.
 */
export function placeFragment(doc: Doc, f: Fragment3D, at: Vec3, at2d?: Vec2): BuildResult {
  const d = draftOf(doc);
  const centroid = scale(f.atoms.reduce<Vec3>((s, a) => add(s, a.p), [0, 0, 0]), 1 / f.atoms.length);
  const offset = d.atoms.length;
  f.atoms.forEach((a) => addAtomTo(d, a.el, add(sub(a.p, centroid), at), [0, 0], a.charge));
  for (const b of f.bonds) addBondTo(d, b.a + offset, b.b + offset, b.order);
  // 2D: the fragment's own drawing (or its 3D shape seen down z), centred where it belongs.
  const sketch = fragmentSketch(f);
  const heavy2D: Vec2[] = sketch
    ? sketch.slice(0, f.heavy!)
    : f.atoms.map((a) => [(a.p[0] - centroid[0]) * SKETCH_PER_ANGSTROM, -(a.p[1] - centroid[1]) * SKETCH_PER_ANGSTROM] as Vec2);
  const n = sketch ? f.heavy! : f.atoms.length;
  const mid = heavy2D.reduce<Vec2>((s, q) => [s[0] + q[0] / n, s[1] + q[1] / n], [0, 0]);
  const xs = heavy2D.map((q) => q[0]);
  const right = doc.layout.reduce((x, q) => Math.max(x, q[0]), -Infinity);
  const centre: Vec2 = at2d ?? (Number.isFinite(right) ? [right + 2 * BOND_2D + (mid[0] - Math.min(...xs)), 0] : [0, 0]);
  heavy2D.forEach((q, i) => (d.layout[offset + i] = [centre[0] + q[0] - mid[0], centre[1] + q[1] - mid[1]]));
  // The fragment's own leaving hydrogen stays, as a hydrogen; its hydrogens spread in 2D.
  if (sketch) for (let i = 0; i < f.heavy!; i++) spreadHydrogens2D(d, offset + i);
  return result(d, doc, f.atoms.map((_a, i) => i + offset));
}

/**
 * Attach fragment `f` to atom `target`: on the hydrogen `target` (or, for a heavy atom, its site
 * nearest `towards`), through the fragment atom that holds `leaving` (default: the fragment's own
 * attachment point). The fragment is turned about the new bond to keep clear of the molecule.
 */
export function attachFragment(doc: Doc, f: Fragment3D, target: number, autoH: boolean, towards?: Vec3, leaving = f.attach): BuildResult | BuildFailure {
  const m = doc.molecule;
  let anchor = target;
  let site: Site | undefined;
  if (m.atoms[target]!.el === "H") {
    const d0 = draftOf(doc);
    const parents = neighboursIn(d0, target);
    if (parents.length !== 1) return { failed: "no-site", atom: target };
    anchor = parents[0]!;
    site = { hydrogen: target, direction: unit(sub(posOf(m.atoms[target]!), posOf(m.atoms[anchor]!))) };
  } else {
    site = sitesOf(doc, target, towards)[0];
  }
  if (!site) return { failed: "no-site", atom: target };
  const a = m.atoms[anchor]!;
  if (site.hydrogen === null && bondOrderSum(m, anchor) + 1 > maxValence(a.el, a.charge) + 1e-9) return { failed: "valence", atom: anchor };
  const fa = fragNeighbours(f, leaving)[0];
  if (fa === undefined) return { failed: "no-site", atom: target };
  // Orient: the fragment's bond to its leaving hydrogen must point back at the anchor.
  const w = unit(sub(f.atoms[leaving]!.p, f.atoms[fa]!.p));
  const u = site.direction;
  const r = rotationBetween(w, scale(u, -1));
  const start = add(posOf(a), scale(u, idealBondLength(a.el, f.atoms[fa]!.el, "single")));
  const base = f.atoms.map((x) => add(turn(sub(x.p, f.atoms[fa]!.p), r), start));
  const d = draftOf(doc);
  if (site.hydrogen !== null) d.removed.add(site.hydrogen);
  const skip = new Set<number>([anchor, ...(site.hydrogen === null ? [] : [site.hydrogen])]);
  // Candidate twists: each bond of the fragment's attachment atom anti to each bond of the anchor
  // (staggered), and a 10° grid; the one with the most room wins.
  const mine = fragNeighbours(f, fa).filter((n) => n !== leaving).map((n) => sub(base[n]!, start));
  const theirs = neighboursIn(d, anchor).map((n) => scale(sub(posOf(d.atoms[n]!), posOf(a)), -1));
  const turned = (twist: number) => base.map((p) => rotateAbout(p, start, u, twist));
  const placed = turned(
    bestTwist([...alignTwists(u, mine, theirs), ...grid(36)], (twist) =>
      crowding(d, turned(twist).filter((_p, i) => i !== leaving && i !== fa), skip),
    ),
  );
  // 2D: the attachment atom one bond out into the anchor's open space; the fragment's drawing
  // turned so that its attachment points back at the anchor (or its 3D shape seen down z).
  const fa2D = grown2D(d, anchor, site.hydrogen, autoH);
  const a2D = d.layout[anchor]!;
  const back: Vec2 = [(a2D[0] - fa2D[0]) / BOND_2D, (a2D[1] - fa2D[1]) / BOND_2D];
  const sketch = fragmentSketch(f);
  // The rotation taking the drawing's attachment direction onto `back`.
  const out = sketch ? fragmentAttachDirection(f, sketch, fa, leaving) : back;
  const cos = out[0] * back[0] + out[1] * back[1];
  const sin = out[0] * back[1] - out[1] * back[0];
  const at2D = (i: number): Vec2 => {
    if (!sketch || i >= f.heavy!) {
      return [fa2D[0] + (placed[i]![0] - placed[fa]![0]) * SKETCH_PER_ANGSTROM, fa2D[1] - (placed[i]![1] - placed[fa]![1]) * SKETCH_PER_ANGSTROM];
    }
    const dx = sketch[i]![0] - sketch[fa]![0];
    const dy = sketch[i]![1] - sketch[fa]![1];
    return [fa2D[0] + dx * cos - dy * sin, fa2D[1] + dx * sin + dy * cos];
  };
  const index = new Map<number, number>();
  f.atoms.forEach((x, i) => {
    if (i === leaving) return;
    index.set(i, addAtomTo(d, x.el, placed[i]!, at2D(i), x.charge));
  });
  for (const b of f.bonds) {
    if (b.a === leaving || b.b === leaving) continue;
    addBondTo(d, index.get(b.a)!, index.get(b.b)!, b.order);
  }
  addBondTo(d, anchor, index.get(fa)!, "single");
  if (sketch) for (let i = 0; i < f.heavy!; i++) if (index.has(i)) spreadHydrogens2D(d, index.get(i)!);
  if (autoH) saturate(d, m, anchor);
  return result(d, doc, [anchor, ...index.values()]);
}

// ---------------------------------------------------------------------------------------------
// Geometry edits
// ---------------------------------------------------------------------------------------------

/** Atoms reachable from `start` without passing through `blocked`. */
export function sideOf(m: Molecule, start: number, blocked: number[]): Set<number> {
  const stop = new Set(blocked);
  const seen = new Set<number>([start]);
  const queue = [start];
  const adjacency: number[][] = m.atoms.map(() => []);
  for (const b of m.bonds) {
    adjacency[b.a]!.push(b.b);
    adjacency[b.b]!.push(b.a);
  }
  while (queue.length) {
    const i = queue.pop()!;
    for (const n of adjacency[i]!) {
      if (stop.has(n) || seen.has(n)) continue;
      seen.add(n);
      queue.push(n);
    }
  }
  return seen;
}

/** Whether the bond a–b lies in a ring: from b, one of a's other neighbours can be reached without
 * passing through a. */
export function inRing(m: Molecule, a: number, b: number): boolean {
  const side = sideOf(m, b, [a]);
  return m.bonds.some((x) => (x.a === a && x.b !== b && side.has(x.b)) || (x.b === a && x.a !== b && side.has(x.a)));
}

/**
 * `atom` and the branches hanging off it that hold none of the `keep` atoms (its hydrogens, a methyl
 * group, a side chain; never the way round a ring back to `keep`): what moves when a change has no
 * side of its own, as inside a ring, so that the branches move with the atom instead of stretching.
 */
function ownAtoms(m: Molecule, atom: number, keep: number[]): Set<number> {
  const own = new Set([atom]);
  for (const b of m.bonds) {
    const other = b.a === atom ? b.b : b.b === atom ? b.a : -1;
    if (other < 0) continue;
    const branch = sideOf(m, other, [atom]);
    if (keep.some((k) => branch.has(k))) continue;
    for (const i of branch) own.add(i);
  }
  return own;
}

function moveAtoms(doc: Doc, atoms: Set<number>, f: (p: Vec3) => Vec3): Doc {
  const next = doc.molecule.atoms.map((a, i) => {
    if (!atoms.has(i)) return a;
    const p = f(posOf(a));
    return { ...a, x: p[0], y: p[1], z: p[2] };
  });
  return { ...doc, molecule: { ...doc.molecule, atoms: next } };
}

/** Set the distance between atoms `a` and `b` (Å) by moving `b`'s side. */
export function setDistance(doc: Doc, a: number, b: number, value: number, { onlyIfSeparable = false } = {}): Doc {
  const m = doc.molecule;
  const pa = posOf(m.atoms[a]!);
  const pb = posOf(m.atoms[b]!);
  const now = norm(sub(pb, pa));
  if (!(value > 0) || now < 1e-9) return doc;
  const shift = scale(unit(sub(pb, pa)), value - now);
  if (!sideOf(m, a, []).has(b)) return moveAtoms(doc, sideOf(m, b, []), (p) => add(p, shift)); // two molecules: b's moves
  const bonded = m.bonds.some((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a));
  if (!bonded || inRing(m, a, b)) {
    // No side of its own: b moves, with the groups only it holds.
    if (onlyIfSeparable) return doc;
    return moveAtoms(doc, ownAtoms(m, b, [a]), (p) => add(p, shift));
  }
  // A bond with two sides: the smaller one moves, so the bulk of the molecule stays where it is.
  const [sa, sb] = [sideOf(m, a, [b]), sideOf(m, b, [a])];
  return sa.size < sb.size ? moveAtoms(doc, sa, (p) => sub(p, shift)) : moveAtoms(doc, sb, (p) => add(p, shift));
}

/** Set the angle a–b–c (degrees) by turning the smaller of `a`'s and `c`'s sides about `b`; a side
 * whose bond to `b` is in a ring stays (with both in rings, only `c` and the groups it holds turn). */
export function setAngle(doc: Doc, a: number, b: number, c: number, value: number): Doc {
  const m = doc.molecule;
  const [pa, pb, pc] = [posOf(m.atoms[a]!), posOf(m.atoms[b]!), posOf(m.atoms[c]!)];
  const u = unit(sub(pa, pb));
  const v = unit(sub(pc, pb));
  const now = angleBetween(u, v);
  let axis = cross(u, v);
  axis = norm(axis) < 1e-6 ? perpendicular(u) : unit(axis);
  const delta = (Math.max(0, Math.min(180, value)) * Math.PI) / 180 - now;
  // A side can turn about b as a whole only if its bond to b is in no ring (else the ring would
  // break at b). Turning a's side the other way opens the angle just the same; the smaller turns.
  const sideC = inRing(m, b, c) ? null : sideOf(m, c, [b]);
  const sideA = inRing(m, b, a) ? null : sideOf(m, a, [b]);
  const turnA = () => moveAtoms(doc, sideA!, (p) => rotateAbout(p, pb, axis, -delta));
  const turnC = (atoms: Set<number>) => moveAtoms(doc, atoms, (p) => rotateAbout(p, pb, axis, delta));
  if (sideA && sideC) return sideA.size < sideC.size ? turnA() : turnC(sideC);
  if (sideC) return turnC(sideC);
  if (sideA) return turnA();
  return turnC(ownAtoms(m, c, [a, b]));
}

/** Set the dihedral a–b–c–d (degrees) by turning the smaller side of the b–c bond about it. */
export function setDihedral(doc: Doc, a: number, b: number, c: number, d: number, value: number): Doc {
  const m = doc.molecule;
  const [pa, pb, pc, pd] = [posOf(m.atoms[a]!), posOf(m.atoms[b]!), posOf(m.atoms[c]!), posOf(m.atoms[d]!)];
  const axis = unit(sub(pc, pb));
  const v = sub(sub(pa, pb), scale(axis, dot(sub(pa, pb), axis)));
  const w = sub(sub(pd, pc), scale(axis, dot(sub(pd, pc), axis)));
  if (norm(v) < 1e-6 || norm(w) < 1e-6) return doc;
  const now = Math.atan2(dot(cross(axis, v), w), dot(v, w));
  let delta = (value * Math.PI) / 180 - now;
  delta = Math.atan2(Math.sin(delta), Math.cos(delta));
  // When b–c is in a ring, only d and the atoms only it holds turn.
  if (inRing(m, b, c)) return moveAtoms(doc, ownAtoms(m, d, [a, b, c]), (p) => rotateAbout(p, pc, axis, delta));
  // Otherwise the side beyond c turns, or the side beyond b the other way if that is smaller.
  const [beyondB, beyondC] = [sideOf(m, b, [c]), sideOf(m, c, [b])];
  return beyondB.size < beyondC.size
    ? moveAtoms(doc, beyondB, (p) => rotateAbout(p, pc, axis, -delta))
    : moveAtoms(doc, beyondC, (p) => rotateAbout(p, pc, axis, delta));
}

/** Move atoms by a vector (Å). */
export function translateAtoms(doc: Doc, atoms: Iterable<number>, delta: Vec3): Doc {
  return moveAtoms(doc, new Set(atoms), (p) => add(p, delta));
}

/** Turn atoms about an axis through `centre` (angle in radians). */
export function rotateAtoms(doc: Doc, atoms: Iterable<number>, centre: Vec3, axis: Vec3, angle: number): Doc {
  const k = unit(axis);
  return moveAtoms(doc, new Set(atoms), (p) => rotateAbout(p, centre, k, angle));
}

/** The connected piece of the molecule atom `i` belongs to. */
export const fragmentOf = (m: Molecule, i: number): Set<number> => sideOf(m, i, []);

/** Centroid of some atoms. */
export function centroidOf(m: Molecule, atoms: Iterable<number>): Vec3 {
  let s: Vec3 = [0, 0, 0];
  let n = 0;
  for (const i of atoms) {
    s = add(s, posOf(m.atoms[i]!));
    n++;
  }
  return n ? scale(s, 1 / n) : s;
}
