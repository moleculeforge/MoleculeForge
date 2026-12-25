/**
 * 2D depiction coordinates (chem.layout2d) and stereo wedges (chem.wedges): a port of
 * compute/mfcompute/chem/depict.py on RDKit's WebAssembly build (CoordGen, WedgeMolBonds).
 */
import type { Molecule } from "@/ipc/schema";
import { draw, labelledAsPlaced, toRDKitStrict } from "./convert";
import { moleculesOf } from "./generate";
import { molfileAtoms, molfileBonds } from "./molfile";
import { fromJson, isThreeD, isWedgeSketch, parseWithLog, pyRound, roundHalfEven, toMolfile, withMol, type RDMol } from "./rdkit";
import { METALS } from "./shapes";
import { defining, partsOf, structureOf, type Structure } from "./stereocentres";
import { centroid, closePairs, dot, eigen, sub, type Vec3 } from "./vectors";

type XY = [number, number];

/** The most atoms, hydrogen aside, that are drawn as a chemist would draw them, counted over the pieces with more than SMALL
 * atoms. CoordGen takes minutes over a protein whose disulfide bonds close rings of hundreds of atoms. */
const LARGEST = 500;
const SMALL = 50;

const r4 = (x: number) => pyRound(x, 4);

function finite(points: XY[]): boolean {
  return points.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
}

/** Whether a molecule has too many atoms for a drawing that could be read, or made in time. */
function tooLarge(m: Molecule): boolean {
  if (m.atoms.length <= LARGEST) return false;
  const near = m.atoms.map((): { atom: number }[] => []);
  for (const { a, b } of m.bonds) for (const [i, atom] of [[a, b], [b, a]] as const) near[i]!.push({ atom });
  const sizes = moleculesOf(near).map((piece) => piece.filter((i) => m.atoms[i]!.el !== "H").length);
  return sizes.reduce((sum, size) => sum + (size > SMALL ? size : 0), 0) > LARGEST;
}

/** The 3D structure as it looks where it is widest. */
function seenFromTheSide(m: Molecule): XY[] {
  const at = m.atoms.map((a): Vec3 => [a.x, a.y, a.z]);
  const centre = centroid(at);
  const around = at.map((p) => sub(p, centre));
  const spread = [0, 1, 2].map((i) => [0, 1, 2].map((j) => around.reduce((sum, p) => sum + p[i]! * p[j]!, 0)));
  const [wide, high] = eigen(spread).sort((p, q) => q.value - p.value).map(({ vector }) => {
    const sign = Math.sign(vector.reduce((p, q) => (Math.abs(q) > Math.abs(p) ? q : p))); // an axis has none of its own
    return vector.map((v) => v * sign) as Vec3;
  });
  return around.map((p) => [r4(dot(p, wide!)), r4(dot(p, high!))]);
}

/** The molecule as RDKit reads it, its double bonds labelled as its coordinates have them. What is not chemically valid gets a
 * drawing all the same. */
function read(m: Molecule): RDMol | null {
  const block = toMolfile(m);
  for (const sanitize of [true, false]) {
    const parsed = parseWithLog(block, JSON.stringify({ removeHs: false, sanitize }));
    if (parsed.ok) return parsed.mol;
  }
  return null;
}

/** Between the hydrogens of a methyl or methylene group, in degrees: at 90° those of two methyl groups on one atom would meet. */
const BESIDE = 65;
/** Hydrogens nearer than this to another atom, in bonds, are turned aside if there is more room, by the least of these angles. */
const [NEAR, TURNS] = [0.6, [0, 15, -15, 30, -30, 45, -45]];

const between = (p: XY, q: XY) => Math.hypot(p[0] - q[0], p[1] - q[1]);

/** The first of the largest, by one number or by several, the first of them first. */
function best<T>(all: T[], by: (one: T) => number[]): T {
  const values = all.map(by);
  const less = (p: number[], q: number[]) => {
    const k = p.findIndex((x, i) => x !== q[i]);
    return k >= 0 && p[k]! < q[k]!;
  };
  return all[values.reduce((top, value, i) => (less(values[top]!, value) ? i : top), 0)]!;
}

/**
 * Places for so many hydrogens of an atom drawn `here`, one bond away, in the widest gaps between the bonds to the atoms it is
 * `bonded` to. With two bonds in all it is bent, as water is, unless it is `straight`, and with three they are 120° apart. Of
 * two places that are equally good the one farther from the `skeleton` is taken: outside a ring rather than in it, and along a
 * chain rather than back over it. The `others` are all atoms that have a place already.
 */
function around(straight: boolean, count: number, here: XY, bonded: XY[], skeleton: XY[], others: XY[]): XY[] {
  const places = (ways: number[]) => ways.map((way): XY => [here[0] + Math.cos((way * Math.PI) / 180), here[1] + Math.sin((way * Math.PI) / 180)]);
  /** How far the nearest atom is from hydrogens in these directions, up to a bond's length, and the skeleton's together. */
  const room = (...ways: number[]) => {
    const at = places(ways);
    const near = Math.min(1, ...at.map((h) => others.reduce((least, p) => Math.min(least, between(p, h)), 1)));
    return [pyRound(near, 3), pyRound(at.reduce((sum, h) => sum + skeleton.reduce((far, p) => far + between(p, h), 0), 0), 3)];
  };
  const bonds = bonded.map(([x, y]) => ((Math.atan2(y - here[1], x - here[0]) * 180) / Math.PI + 360) % 360).sort((p, q) => p - q);
  let ways: number[];
  if (bonds.length + count === 2 && !straight) {
    ways = bonds.length ? [best([bonds[0]! + 120, bonds[0]! - 120], (way) => room(way))] : [210, 330];
  } else if (!bonds.length) {
    ways = Array.from({ length: count }, (_, k) => (count > 2 ? 90 : 0) + (360 * k) / count);
  } else {
    const gaps = bonds.map((way, k) => ({ way, wide: (bonds[(k + 1) % bonds.length]! - way + 360) % 360 || 360, many: 0 }));
    const rooms = new Map(gaps.map((gap) => [gap, room(gap.way + gap.wide / 2)]));
    for (let k = 0; k < count; k++) best(gaps, (gap) => [roundHalfEven(gap.wide / (gap.many + 2)), ...rooms.get(gap)!]).many += 1;
    ways = gaps.flatMap(({ way, wide, many }) => {
      const apart = bonds.length + count < 4 ? wide / (many + 1) : Math.min(BESIDE, wide / (many + 1));
      return Array.from({ length: many }, (_, k) => way + wide / 2 + (k - (many - 1) / 2) * apart);
    });
  }
  return places(best(TURNS.map((turn) => ways.map((way) => way + turn)), (turned) => [Math.min(room(...turned)[0]!, NEAR)]));
}

/** Places for the hydrogens that the drawing of a molecule, these `atoms`, leaves out. */
function addHydrogens(s: Structure, atoms: number[], at: (XY | undefined)[]): void {
  const drawn = new Set(atoms.filter((i) => at[i]));
  const skeleton = [...drawn].map((i) => at[i]!);
  const bonded = new Map([...drawn].map((i) => [i, s.near[i]!.filter((n) => drawn.has(n))]));
  const triple = new Set(s.bonds.flatMap(({ a, b, order }) => (order === 3 ? [a, b] : [])));
  for (const [i, near] of [...bonded].sort((p, q) => q[1].length - p[1].length)) { // those with least choice first
    const left = s.near[i]!.filter((n) => !drawn.has(n)).sort((p, q) => p - q);
    if (!left.length) continue;
    const straight = METALS.has(s.atoms[i]!.z) || s.atoms[i]!.z === 5 || triple.has(i);
    const others = atoms.flatMap((n) => (n !== i && at[n] ? [at[n]] : []));
    around(straight, left.length, at[i]!, near.map((n) => at[n]!), skeleton, others).forEach((place, k) => (at[left[k]!] = place));
  }
}

/** Separate molecules, set in rows with a gap as wide as a bond is long, where they would be nearer to each other: CoordGen
 * leaves no room for their hydrogens, and beyond some hundred molecules it draws them on top of each other. */
function setApart(pieces: number[][], at: XY[]): XY[] {
  const piece = new Map(pieces.flatMap((atoms, k) => atoms.map((i) => [i, k] as const)));
  if (!closePairs(at.map(([x, y]) => [x, y, 0]), 0.99).some(([p, q]) => piece.get(p) !== piece.get(q))) return at;
  const boxes = pieces.map((atoms) => {
    const [xs, ys] = [atoms.map((i) => at[i]![0]), atoms.map((i) => at[i]![1])];
    const [x, y] = [Math.min(...xs), Math.min(...ys)];
    return { atoms, x, y, wide: Math.max(...xs) - x + 1, high: Math.max(...ys) - y + 1 };
  });
  const across = Math.max(...boxes.map((box) => box.wide), 2 * Math.sqrt(boxes.reduce((sum, box) => sum + box.wide * box.high, 0)));
  const rows: (typeof boxes)[] = [[]];
  for (const box of boxes) {
    const row = rows.at(-1)!;
    if (row.length && row.reduce((sum, { wide }) => sum + wide, 0) + box.wide > across) rows.push([box]);
    else row.push(box);
  }
  const out = [...at];
  let down = 0;
  for (const row of rows) {
    const high = Math.max(...row.map((box) => box.high));
    let right = 0;
    for (const box of row) {
      const [x, y] = [right - box.x, down - (high + box.high) / 2 - box.y];
      for (const i of box.atoms) out[i] = [at[i]![0] + x, at[i]![1] + y];
      right += box.wide;
    }
    down -= high;
  }
  return out;
}

/**
 * Textbook 2D layout: depict the heavy-atom skeleton, then place each hydrogen around it (laying
 * out with every hydrogen present lets CoordGen bend the skeleton to make room for them). Double
 * bonds are drawn cis or trans as the molecule's coordinates have them. Index order matches the
 * molecule exactly. A protein is shown as its 3D structure looks from one side.
 */
export function layout2d(m: Molecule): XY[] {
  if (isThreeD(m) && !isWedgeSketch(m) && tooLarge(m)) return seenFromTheSide(m);
  const whole = read(m);
  const s = whole && withMol(whole, (mol) => structureOf(mol));
  const shown = m.atoms.flatMap((_, i) => (s?.spare.has(i) ? [] : [i]));
  const index = new Map(shown.map((i, k) => [i, k]));
  const skeleton = s && read({
    ...m,
    // As many hydrogens as are left out, so that RDKit can tell where the double bonds of a pyrrole go.
    atoms: shown.map((i, k) => ({ ...m.atoms[i]!, i: k, hCount: s.near[i]!.some((n) => s.spare.has(n)) ? (m.atoms[i]!.hCount ?? 0) + s.near[i]!.filter((n) => s.spare.has(n)).length : m.atoms[i]!.hCount })),
    bonds: m.bonds.filter((b) => index.has(b.a) && index.has(b.b)).map((b) => ({ ...b, a: index.get(b.a)!, b: index.get(b.b)! })),
  });
  const points = skeleton ? withMol(skeleton, (mol) => molfileAtoms(draw(mol)).atoms.map((a): XY => [a.x, a.y])) : [];
  if (!s || !points.length || !finite(points)) return m.atoms.map((_, i) => [r4(1.5 * i), 0]);
  const at = new Array<XY | undefined>(m.atoms.length);
  shown.forEach((i, k) => (at[i] = points[k]!));
  const pieces = moleculesOf(s.near.map((near) => near.map((atom) => ({ atom }))));
  for (const atoms of pieces) addHydrogens(s, atoms, at);
  return (pieces.length > 1 ? setApart(pieces, at as XY[]) : (at as XY[])).map(([x, y]) => [r4(x), r4(y)]);
}

/**
 * Wedge/hash bonds showing the 3D structure's tetrahedral stereocentres in a 2D layout, those that define an isomer. Chirality
 * is read from the 3D coordinates; RDKit's WedgeMolBonds then picks the bonds using the given layout, on the
 * hydrogen-suppressed skeleton unless hydrogens are drawn. A structure too large to be drawn gets none.
 */
export function wedges(m: Molecule, layout: XY[], explicitH = false): { bond: number; kind: "wedge" | "hash"; from: number }[] {
  const n = m.atoms.length;
  if (!n || layout.length !== n || tooLarge(m)) return [];
  const s = withMol(toRDKitStrict(m), (mol) => withMol(labelledAsPlaced(mol) ?? mol.copy()!, (labelled) => structureOf(labelled)));
  const centres = defining(s);
  if (!centres.size) return [];
  const shown = m.atoms.flatMap((_, i) => (explicitH || !s.spare.has(i) ? [i] : []));
  const [part] = partsOf({ ...s, atoms: s.atoms.map((a, i) => (centres.has(i) ? a : { ...a, chirality: "" })) }, [shown]);
  const flat = fromJson(part!.atoms, part!.bonds, shown.map((i) => layout[i]!));
  if (!flat) return [];
  const drawn = withMol(flat, (mol) => molfileBonds(mol.get_num_atoms() > 999 ? mol.get_v3Kmolblock() : mol.get_molblock()));
  return drawn.flatMap((b) => {
    const [from, to] = [shown[b.a]!, shown[b.b]!];
    const bond = m.bonds.findIndex((x) => (x.a === from && x.b === to) || (x.a === to && x.b === from));
    return (b.stereo === 1 || b.stereo === 6) && bond >= 0 ? [{ bond, kind: b.stereo === 1 ? "wedge" : "hash", from } as const] : [];
  });
}
