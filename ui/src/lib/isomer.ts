/**
 * The 2D sketch and the 3D structure are two views of one molecule, and each shows every double bond as one isomer, cis or trans.
 * These functions find the double bonds that the two show differently, and turn the one view to what the other shows.
 */
import type { Atom, BondOrderT, Molecule } from "@/ipc/schema";
import { inRing, setDihedral, sideOf } from "./build3d";
import { BOND_2D, type Doc, type Vec2, type Vec3 } from "./molecule";

/** How many groups beside its double bond an atom may have to lie in one plane with them: with two, sulfur or phosphorus is a pyramid. */
const MOST_GROUPS: Readonly<Record<string, number>> = { B: 2, C: 2, N: 2, Si: 2, Ge: 2, Sn: 2, O: 1, P: 1, As: 1, S: 1, Se: 1, Te: 1 };
/** A group nearer to the line of the double bond than this (the sine of 6°) is on neither side of it. */
const ON_THE_LINE = 0.1;
/** A structure turned to between 78° and 102° about the double bond is neither isomer. */
const BETWEEN = 0.2;
/** A double bond in a ring of up to so many atoms is cis there, however it is drawn. */
const SMALL_RING = 7;

/** A double bond b=c by which there are two isomers, and the group of each end that it goes by: the others of the two are across from them. */
interface Isomeric {
  bond: number;
  a: number;
  b: number;
  c: number;
  d: number;
  /** b's other group, and c's, where they have one that is not a hydrogen atom. */
  besideA?: number;
  besideD?: number;
}

/** 1: a and d are on the same side of the double bond (cis), -1: on opposite sides (trans), 0: it cannot be said. */
type Way = 1 | -1 | 0;
const sign = (x: number): Way => (x > 0 ? 1 : x < 0 ? -1 : 0);

type Neighbours = { atom: number; order: BondOrderT }[][];

function neighboursOf(m: Molecule): Neighbours {
  const near: Neighbours = m.atoms.map(() => []);
  for (const { a, b, order } of m.bonds) {
    near[a]!.push({ atom: b, order });
    near[b]!.push({ atom: a, order });
  }
  return near;
}

/** Whether two groups of one atom are alike, so that it makes no difference which is on which side (acetone's methyl groups). */
function alike(m: Molecule, near: Neighbours, x: number, y: number): boolean {
  let kinds = m.atoms.map((atom) => `${atom.el} ${atom.charge} ${atom.isotope ?? ""} ${atom.hCount ?? ""}`);
  for (let count = 0; kinds[x] === kinds[y]; ) {
    const seen = new Map<string, string>();
    kinds = kinds.map((own, i) => {
      const key = `${own}|${near[i]!.map((n) => `${n.order}${kinds[n.atom]}`).sort().join()}`;
      if (!seen.has(key)) seen.set(key, String(seen.size));
      return seen.get(key)!;
    });
    if (seen.size === count) return true;
    count = seen.size;
  }
  return false;
}

/** Whether a and b, bonded, are in a ring of at most SMALL_RING atoms. */
function inSmallRing(near: Neighbours, a: number, b: number): boolean {
  let edge = near[a]!.filter((n) => n.atom !== b).map((n) => n.atom);
  const seen = new Set([a, ...edge]);
  for (let size = 3; size <= SMALL_RING && edge.length; size++) {
    edge = edge.flatMap((i) => near[i]!.map((n) => n.atom)).filter((i) => !seen.has(i) && (seen.add(i), true));
    if (edge.includes(b)) return true;
  }
  return false;
}

/** The double bonds that have a group on each side to go by; `isomeric` tells whether they make isomers. */
function doubleBonds(m: Molecule, near: Neighbours): Isomeric[] {
  const plainH = (i: number) => m.atoms[i]!.el === "H" && !m.atoms[i]!.isotope;
  /** The groups an end of the double bond goes by: those that are not hydrogen atoms, whose places in the sketch are seldom seen. */
  const groups = (i: number, other: number): number[] => {
    const own = near[i]!.filter((n) => n.atom !== other);
    if (own.length > (MOST_GROUPS[m.atoms[i]!.el] ?? 0) || own.some((n) => n.order === "double" || n.order === "triple")) return [];
    const heavy = own.map((n) => n.atom).filter((n) => !plainH(n));
    // An imine's hydrogen is on one side or the other; a carbon's may have another, not drawn, across from it.
    return heavy.length ? heavy.sort((x, y) => x - y) : own.length === 1 && m.atoms[i]!.el !== "C" ? [own[0]!.atom] : [];
  };
  return m.bonds.flatMap(({ a: b, b: c, order }, bond) => {
    if (order !== "double") return [];
    const [[a, besideA], [d, besideD]] = [groups(b, c), groups(c, b)];
    return a === undefined || d === undefined ? [] : [{ bond, a, b, c, d, besideA, besideD }];
  });
}

const isomeric = (m: Molecule, near: Neighbours, { a, b, c, d, besideA, besideD }: Isomeric): boolean =>
  !inSmallRing(near, b, c) && (besideA === undefined || !alike(m, near, a, besideA)) && (besideD === undefined || !alike(m, near, d, besideD));

/** The side of the line from atom `i` to `other` on which the sketch has a group of `i`, and how clearly: the sine of their angle. */
function sideInSketch(layout: Vec2[], i: number, other: number, group: number): number {
  const [p, q, g] = [layout[i]!, layout[other]!, layout[group]!];
  const [ux, uy, vx, vy] = [q[0] - p[0], q[1] - p[1], g[0] - p[0], g[1] - p[1]];
  const length = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  return length > 1e-9 ? (ux * vy - uy * vx) / length : 0;
}

/** Which isomer the sketch shows. */
function drawnWay(layout: Vec2[], { a, b, c, d, besideA, besideD }: Isomeric): Way {
  /** On which side the first group is: by whichever of the two is farther from the line, unless both are drawn on one side of it. */
  const side = (i: number, other: number, first: number, second: number | undefined): Way => {
    const own = sideInSketch(layout, i, other, first);
    const across = second === undefined ? -own : sideInSketch(layout, i, other, second);
    if (own * across > 0 || Math.max(Math.abs(own), Math.abs(across)) < ON_THE_LINE) return 0;
    return sign(Math.abs(own) >= Math.abs(across) ? own : -across);
  };
  // Seen from the other end of the line, the sides are the other way round.
  return (side(b, c, a, besideA) * -side(c, b, d, besideD) || 0) as Way;
}

const sub = (p: Atom, q: Atom): Vec3 => [p.x - q.x, p.y - q.y, p.z - q.z];
const dot = (u: Vec3, v: Vec3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];

/** Which isomer the structure is; neither (0) with a cosine of the angle between the two groups below `between`. */
function builtWay(atoms: Atom[], { a, b, c, d }: Isomeric, between = BETWEEN): Way {
  const axis = sub(atoms[c]!, atoms[b]!);
  const length = Math.sqrt(dot(axis, axis));
  if (length < 1e-6) return 0;
  /** A group's direction at right angles to the double bond, or null for one on its line. */
  const across = (group: number, from: number): Vec3 | null => {
    const v = sub(atoms[group]!, atoms[from]!);
    const along = dot(v, axis) / (length * length);
    const w: Vec3 = [v[0] - along * axis[0], v[1] - along * axis[1], v[2] - along * axis[2]];
    const n = Math.sqrt(dot(w, w));
    return n < ON_THE_LINE * Math.sqrt(dot(v, v)) || n < 1e-6 ? null : [w[0] / n, w[1] / n, w[2] / n];
  };
  const [u, v] = [across(a, b), across(d, c)];
  const cosine = u && v ? dot(u, v) : 0;
  return Math.abs(cosine) < between ? 0 : sign(cosine);
}

/** The double bonds that the sketch shows as the other isomer than the structure is; with `twisted`, also as one where it is neither. */
export function drawnOtherwise({ molecule, layout }: Doc, twisted = false): number[] {
  if (!molecule.bonds.some((b) => b.order === "double") || layout.length !== molecule.atoms.length) return [];
  const near = neighboursOf(molecule);
  const differ = (drawn: Way, built: Way) => drawn !== 0 && built !== drawn && (built !== 0 || twisted);
  return doubleBonds(molecule, near).filter((x) => differ(drawnWay(layout, x), builtWay(molecule.atoms, x)) && isomeric(molecule, near, x)).map((x) => x.bond);
}

/**
 * After an edit in the sketch: `doc` with its structure turned to the isomer that is drawn. New atoms go wherever there is room for
 * them in space, which says nothing of the side they were drawn on. `edited`: the atoms that the edit gave other neighbours or
 * bonds; only at a double bond of theirs is a structure turned that is neither isomer. `flat`: there it passes for one only from
 * this cosine on. A double bond in a ring cannot be turned by itself; there the sketch is brought in line afterwards (`drawnAsBuilt`).
 */
export function builtAsDrawn(doc: Doc, edited: readonly number[] = [], flat = BETWEEN): Doc {
  const { molecule, layout } = doc;
  if (!molecule.bonds.some((b) => b.order === "double") || layout.length !== molecule.atoms.length) return doc;
  const near = neighboursOf(molecule);
  return doubleBonds(molecule, near).reduce((next, x) => {
    const own = edited.includes(x.b) || edited.includes(x.c);
    const [drawn, built] = [drawnWay(layout, x), builtWay(molecule.atoms, x, own ? flat : BETWEEN)];
    if (!drawn || drawn === built || (!built && !own)) return next;
    return !isomeric(molecule, near, x) || inRing(molecule, x.b, x.c) ? next : setDihedral(next, x.a, x.b, x.c, x.d, drawn > 0 ? 0 : 180);
  }, doc);
}

/**
 * After an edit in 3D, or a result: `doc` with its sketch turned to the isomer that the structure is, by mirroring the smaller side
 * of the double bond across it, which leaves the rest of the drawing as it was. Null where that is not possible (in a ring) or
 * would draw atoms and bonds over each other: then the sketch is to be laid out afresh. `crowded`, for a canvas that has nothing
 * to lay it out with: the isomer is shown all the same.
 */
export function drawnAsBuilt(doc: Doc, crowded = false): Doc | null {
  const { molecule: m } = doc;
  const wrong = drawnOtherwise(doc);
  if (!wrong.length) return doc;
  const layout = [...doc.layout];
  const moved = new Set<number>();
  for (const bond of wrong) {
    const { a: b, b: c } = m.bonds[bond]!;
    if (inRing(m, b, c)) {
      if (crowded) continue;
      return null;
    }
    const [beyondB, beyondC] = [sideOf(m, b, [c]), sideOf(m, c, [b])];
    const [p, q] = [layout[b]!, layout[c]!];
    const [ux, uy] = [q[0] - p[0], q[1] - p[1]];
    for (const i of beyondB.size < beyondC.size ? beyondB : beyondC) {
      if (i === b || i === c) continue;
      const [vx, vy] = [layout[i]![0] - p[0], layout[i]![1] - p[1]];
      const along = (vx * ux + vy * uy) / (ux * ux + uy * uy);
      layout[i] = [p[0] + 2 * along * ux - vx, p[1] + 2 * along * uy - vy];
      moved.add(i);
    }
  }
  if (!moved.size) return doc;
  return !crowded && overlaps(m, layout, moved) ? null : { ...doc, layout };
}

/** Whether atoms that were moved in the sketch, or their bonds, lie on those that were not. Hydrogen atoms are not looked at. */
function overlaps(m: Molecule, layout: Vec2[], moved: ReadonlySet<number>): boolean {
  const heavy = m.atoms.filter((atom) => atom.el !== "H").map((atom) => atom.i);
  const still = heavy.filter((i) => !moved.has(i));
  const near = (i: number, k: number) => Math.hypot(layout[i]![0] - layout[k]![0], layout[i]![1] - layout[k]![1]) < BOND_2D * 0.6;
  if (heavy.some((i) => moved.has(i) && still.some((k) => near(i, k)))) return true;
  const drawn = m.bonds.filter((x) => m.atoms[x.a]!.el !== "H" && m.atoms[x.b]!.el !== "H");
  const [own, others] = [drawn.filter((x) => moved.has(x.a) || moved.has(x.b)), drawn.filter((x) => !moved.has(x.a) && !moved.has(x.b))];
  return own.some((x) => others.some((y) => cross(layout[x.a]!, layout[x.b]!, layout[y.a]!, layout[y.b]!)));
}

/** Whether the line from p to q crosses that from r to s. */
function cross(p: Vec2, q: Vec2, r: Vec2, s: Vec2): boolean {
  const side = (u: Vec2, v: Vec2, w: Vec2) => (v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0]);
  return side(p, q, r) * side(p, q, s) < 0 && side(r, s, p) * side(r, s, q) < 0;
}
