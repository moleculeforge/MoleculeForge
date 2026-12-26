/** Building blocks of the studio: rings and ring systems that can be placed, attached to an atom or fused onto a bond. */
import type { BondOrderT } from "@/ipc/schema";
import { addAtom, addBond, BOND_2D, type Doc, freeDirection2D, freeDirection3D, idealBondLength, neighbors, type Vec2, type Vec3 } from "@/lib/molecule";
import { analyze } from "@shared/canonical.ts";
import { elementByZ } from "@shared/chemistryConstants.ts";
import { decodeStructure, structureLayout } from "@shared/structure.ts";
import { structures } from "../lib/chem";

export interface Template {
  readonly key: string;
  readonly atoms: readonly { el: string; charge: number }[];
  readonly bonds: readonly { a: number; b: number; order: BondOrderT }[];
  /** y points down, bonds are BOND_2D long. */
  readonly layout: readonly Vec2[];
  /** A single ring can share one of its bonds with the drawing. */
  readonly ring: boolean;
}

function ring(key: string, size: number, doubles: readonly number[] = [], hetero: Readonly<Record<number, string>> = {}): Template {
  const r = BOND_2D / (2 * Math.sin(Math.PI / size));
  return {
    key, ring: true,
    atoms: Array.from({ length: size }, (_v, i) => ({ el: hetero[i] ?? "C", charge: 0 })),
    bonds: Array.from({ length: size }, (_v, i) => ({ a: i, b: (i + 1) % size, order: doubles.includes(i) ? "double" : "single" })),
    layout: Array.from({ length: size }, (_v, i): Vec2 => {
      const t = Math.PI / 2 + Math.PI / size + (2 * Math.PI * i) / size;
      return [r * Math.cos(t), r * Math.sin(t)];
    }),
  };
}

/** The ring atoms of a catalogue molecule, without hydrogens, side chains or metal. */
function ringSystem(key: string, from: string): Template {
  const source = structures[from]!;
  const snapshot = decodeStructure(source);
  const { rings } = analyze(snapshot);
  const keep = [...new Set(rings.rings.flat())].filter((i) => (elementByZ(snapshot.atoms[i]!.z)?.coordination.length ?? 0) === 0).sort((a, b) => a - b);
  const index = new Map(keep.map((old, now) => [old, now]));
  const layout = structureLayout(source);
  const bonds = snapshot.bonds.filter((b) => index.has(b.a) && index.has(b.b));
  const lengths = bonds.map((b) => Math.hypot(layout[b.a]![0] - layout[b.b]![0], layout[b.a]![1] - layout[b.b]![1])).sort((a, b) => a - b);
  const k = BOND_2D / lengths[lengths.length >> 1]!;
  const centre = keep.reduce<Vec2>((c, i) => [c[0] + layout[i]![0] / keep.length, c[1] + layout[i]![1] / keep.length], [0, 0]);
  return {
    key, ring: false,
    atoms: keep.map((i) => ({ el: elementByZ(snapshot.atoms[i]!.z)!.symbol, charge: 0 })),
    bonds: bonds.map((b) => ({ a: index.get(b.a)!, b: index.get(b.b)!, order: b.order === 2 ? "double" : "single" })),
    layout: keep.map((i): Vec2 => [(layout[i]![0] - centre[0]) * k, -(layout[i]![1] - centre[1]) * k]),
  };
}

const phosphate: Template = {
  key: "phosphate", ring: false,
  atoms: ["O", "P", "O", "O", "O"].map((el) => ({ el, charge: 0 })),
  bonds: [{ a: 0, b: 1, order: "single" }, { a: 1, b: 2, order: "double" }, { a: 1, b: 3, order: "single" }, { a: 1, b: 4, order: "single" }],
  layout: [[-BOND_2D, 0], [0, 0], [0, -BOND_2D], [0, BOND_2D], [BOND_2D, 0]],
};

let built: Template[] | null = null;
/** Made on first use: the ring systems are cut out of catalogue structures. */
export function templates(): readonly Template[] {
  built ??= [
    ring("benzene", 6, [0, 2, 4]), ring("cyclohexane", 6), ring("cyclopentane", 5), ring("pyrrole", 5, [1, 3], { 0: "N" }),
    ring("pyranose", 6, [], { 0: "O" }), ring("furanose", 5, [], { 0: "O" }), phosphate,
    ringSystem("indole", "tryptophan"), ringSystem("purine", "adenine"), ringSystem("steroid", "cholesterol"), ringSystem("porphyrin", "heme-b"),
  ];
  return built;
}

const minus = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const rotate = (v: Vec2, cos: number, sin: number): Vec2 => [v[0] * cos - v[1] * sin, v[0] * sin + v[1] * cos];

/** Add a template: fused onto `bond`, attached to `atom`, or on its own beside the drawing. Returns the new atoms. */
export function placeTemplate(doc: Doc, template: Template, target: { atom?: number | undefined; bond?: number | undefined }): { doc: Doc; atoms: number[] } {
  if (target.bond !== undefined && template.ring) return fuse(doc, template, target.bond);
  const offset = doc.molecule.atoms.length;
  let place: (p: Vec2) => Vec2;
  let lift: (p: Vec2) => Vec3;
  if (target.atom !== undefined) {
    // Turn the template so that its first atom faces the anchor and the rest continues outwards.
    const [origin, out] = [doc.layout[target.atom]!, freeDirection2D(doc, target.atom)];
    const first = template.layout[0]!;
    const length = Math.hypot(first[0], first[1]) || 1;
    const inward: Vec2 = [-first[0] / length, -first[1] / length];
    const [cos, sin] = [inward[0] * out[0] + inward[1] * out[1], inward[0] * out[1] - inward[1] * out[0]];
    place = (p) => {
      const q = rotate(minus(p, first), cos, sin);
      return [origin[0] + out[0] * BOND_2D + q[0], origin[1] + out[1] * BOND_2D + q[1]];
    };
    const anchor = doc.molecule.atoms[target.atom]!;
    const u = freeDirection3D(doc.molecule, target.atom);
    const v = perpendicular(u);
    const reach = idealBondLength(anchor.el, template.atoms[0]!.el, "single");
    lift = (p) => {
      const q = rotate(minus(p, first), inward[0], -inward[1]);
      return [0, 1, 2].map((k) => [anchor.x, anchor.y, anchor.z][k]! + u[k]! * (reach + q[0] * 0.95) + v[k]! * q[1] * 0.95) as Vec3;
    };
  } else {
    const right = doc.layout.reduce((m, p) => Math.max(m, p[0]), -Infinity);
    const left = Math.min(...template.layout.map((p) => p[0]));
    const right3 = doc.molecule.atoms.reduce((m, a) => Math.max(m, a.x), -Infinity);
    const [dx, dx3] = [Number.isFinite(right) ? right + 2 - left : 0, Number.isFinite(right3) ? right3 + 2.5 - left : 0];
    place = (p) => [p[0] + dx, p[1]];
    lift = (p) => [p[0] * 0.95 + dx3, -p[1] * 0.95, 0];
  }
  let next = doc;
  template.atoms.forEach((a, i) => (next = addAtom(next, a.el, place(template.layout[i]!), lift(template.layout[i]!)).doc));
  for (const b of template.bonds) next = addBond(next, offset + b.a, offset + b.b, b.order).doc;
  if (target.atom !== undefined) next = addBond(next, target.atom, offset, "single").doc;
  return { doc: next, atoms: template.atoms.map((_a, i) => offset + i) };
}

/** Share a bond of the drawing with a ring: the ring's atoms 0 and 1 are replaced by the bond's ends. */
function fuse(doc: Doc, template: Template, bond: number): { doc: Doc; atoms: number[] } {
  const { a, b } = doc.molecule.bonds[bond]!;
  const [A, B] = [doc.layout[a]!, doc.layout[b]!];
  const beside = [a, b].flatMap((i) => neighbors(doc.molecule, i)).filter((i) => i !== a && i !== b);
  const side = (p: Vec2) => (B[0] - A[0]) * (p[1] - A[1]) - (B[1] - A[1]) * (p[0] - A[0]);
  const crowded = beside.reduce((s, i) => s + Math.sign(side(doc.layout[i]!)), 0);
  const [t0, t1] = [template.layout[0]!, template.layout[1]!];
  const along = minus(t1, t0);
  const scale2 = along[0] ** 2 + along[1] ** 2;
  // Coordinates of every ring atom along and across the shared bond; "across" always points away from the drawing.
  const local = template.layout.map((p) => {
    const d = minus(p, t0);
    return [(d[0] * along[0] + d[1] * along[1]) / scale2, Math.abs(d[0] * along[1] - d[1] * along[0]) / scale2] as Vec2;
  });
  const sign = crowded > 0 ? -1 : 1;
  const [AB, across]: [Vec2, Vec2] = [minus(B, A), [-(B[1] - A[1]) * sign, (B[0] - A[0]) * sign]];
  const [pa, pb] = [doc.molecule.atoms[a]!, doc.molecule.atoms[b]!];
  const axis: Vec3 = [pb.x - pa.x, pb.y - pa.y, pb.z - pa.z];
  const length = Math.hypot(...axis) || 1;
  const lateral = awayFrom(axis, beside.map((i) => [doc.molecule.atoms[i]!.x - pa.x, doc.molecule.atoms[i]!.y - pa.y, doc.molecule.atoms[i]!.z - pa.z] as Vec3));
  let next = doc;
  const ids = [a, b];
  for (let i = 2; i < template.atoms.length; i++) {
    const [s, h] = local[i]!;
    const at2: Vec2 = [A[0] + AB[0] * s + across[0] * h, A[1] + AB[1] * s + across[1] * h];
    const at3: Vec3 = [pa.x + axis[0] * s + lateral[0] * h * length, pa.y + axis[1] * s + lateral[1] * h * length, pa.z + axis[2] * s + lateral[2] * h * length];
    const added = addAtom(next, template.atoms[i]!.el, at2, at3);
    next = added.doc;
    ids.push(added.index);
  }
  // An aromatic ring keeps alternating: its double bonds start next to the shared one if that already is double.
  const shared = doc.molecule.bonds[bond]!.order;
  const alternating = template.bonds.filter((x) => x.order === "double").length * 2 === template.atoms.length;
  const taken = new Set([a, b].filter((i) => doc.molecule.bonds.some((x, k) => k !== bond && x.order === "double" && (x.a === i || x.b === i))));
  template.bonds.forEach((x, i) => {
    if (i === 0) return;
    const order = !alternating ? x.order : shared === "double" ? (i % 2 === 0 ? "double" : "single") : taken.size === 0 ? (i % 2 === 1 ? "double" : "single") : i % 2 === 0 ? "double" : "single";
    next = addBond(next, ids[x.a]!, ids[x.b]!, order).doc;
  });
  return { doc: next, atoms: ids.slice(2) };
}

function perpendicular(u: Vec3): Vec3 {
  const ref: Vec3 = Math.abs(u[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const v: Vec3 = [u[1] * ref[2] - u[2] * ref[1], u[2] * ref[0] - u[0] * ref[2], u[0] * ref[1] - u[1] * ref[0]];
  const n = Math.hypot(...v) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
}
/** Unit vector at right angles to `axis`, pointing away from the given neighbours. */
function awayFrom(axis: Vec3, others: Vec3[]): Vec3 {
  const n2 = axis[0] ** 2 + axis[1] ** 2 + axis[2] ** 2 || 1;
  const sum = others.reduce<Vec3>((s, v) => {
    const k = (v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2]) / n2;
    return [s[0] - v[0] + axis[0] * k, s[1] - v[1] + axis[1] * k, s[2] - v[2] + axis[2] * k];
  }, [0, 0, 0]);
  const n = Math.hypot(...sum);
  return n > 0.2 ? [sum[0] / n, sum[1] / n, sum[2] / n] : perpendicular([axis[0] / Math.sqrt(n2), axis[1] / Math.sqrt(n2), axis[2] / Math.sqrt(n2)]);
}
