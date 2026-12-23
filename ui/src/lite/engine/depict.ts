/**
 * 2D depiction coordinates (chem.layout2d) and stereo wedges (chem.wedges): a port of
 * compute/mfcompute/chem/depict.py on RDKit's WebAssembly build (CoordGen, WedgeMolBonds).
 */
import type { Molecule } from "@/ipc/schema";
import { draw, labelledAsPlaced, molfileAtoms, molfileBonds, REMOVE_HS, toRDKitStrict } from "./convert";
import { moleculesOf } from "./generate";
import { isThreeD, isWedgeSketch, parseWithLog, pyRound, rdkit, readJson, toMolfile, withMol, type RDMol } from "./rdkit";
import { centroid, dot, eigen, sub, type Vec3 } from "./vectors";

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

/** The molecule as RDKit reads it, its double bonds labelled as its coordinates, or these, have them. What is not chemically
 * valid gets a drawing all the same. */
function read(m: Molecule, drawing?: XY[]): RDMol | null {
  const block = toMolfile(m, drawing && { coords: drawing.map(([x, y]) => [x, y, 0]), dimension: "2D" });
  for (const sanitize of [true, false]) {
    const parsed = parseWithLog(block, JSON.stringify({ removeHs: false, sanitize }));
    if (parsed.ok) return parsed.mol;
  }
  return null;
}

/**
 * Textbook 2D layout: depict the heavy-atom skeleton, then place each hydrogen around it (laying
 * out with every hydrogen present lets CoordGen bend the skeleton to make room for them). Double
 * bonds are drawn cis or trans as the molecule's coordinates have them. Index order matches the
 * molecule exactly. A protein is shown as its 3D structure looks from one side.
 */
export function layout2d(m: Molecule): XY[] {
  const n = m.atoms.length;
  if (isThreeD(m) && !isWedgeSketch(m) && tooLarge(m)) return seenFromTheSide(m);
  const whole = read(m);
  if (!whole) return m.atoms.map((_, i) => [r4(1.5 * i), 0]);
  return withMol(whole, (mol) => {
    // A hydrogen that says whether a double bond is cis or trans (HN=C) is part of the skeleton.
    const { cisTrans, labelled } = readJson(mol);
    const telling = new Set(labelled.flatMap((ends, k) => (ends && cisTrans[k] ? ends : [])));
    const heavy = m.atoms.flatMap((a, i) => (a.el !== "H" || telling.has(i) ? [i] : []));
    const layout = heavy.length < n && m.atoms.some((a) => a.el !== "H") ? around(m, heavy) : null;
    if (layout) return layout;
    const points = molfileAtoms(draw(mol)).atoms.map((a): XY => [r4(a.x), r4(a.y)]);
    return finite(points) ? points : m.atoms.map((_, i) => [r4(1.5 * i), 0]);
  });
}

/** The drawing of these atoms, and the hydrogens around them; null where RDKit would put another number of those. */
function around(m: Molecule, heavy: number[]): XY[] | null {
  const index = new Map(heavy.map((i, k) => [i, k]));
  const taken = new Map<number, number[]>();
  for (const { a, b } of m.bonds) {
    for (const [atom, h] of [[a, b], [b, a]] as const) if (index.has(atom) && !index.has(h)) taken.set(atom, [...(taken.get(atom) ?? []), h]);
  }
  const skeleton: Molecule = {
    ...m,
    atoms: heavy.map((i, k) => {
      const a = m.atoms[i]!;
      const off = taken.get(i)?.length ?? 0; // as many are put back, also on an atom with too many bonds
      return { ...a, i: k, hCount: off ? (a.hCount ?? 0) + off : a.hCount };
    }),
    bonds: m.bonds.filter((b) => index.has(b.a) && index.has(b.b)).map((b) => ({ ...b, a: index.get(b.a)!, b: index.get(b.b)! })),
  };
  const mol = read(skeleton);
  if (!mol) return null;
  const points = withMol(mol, (s) => molfileAtoms(draw(s)).atoms.map((a) => [a.x, a.y] as XY));
  const placed = finite(points) ? read(skeleton, points) : null;
  if (!placed) return null;
  const block = withMol(placed, (p) => {
    p.add_hs_in_place();
    return p.get_num_atoms() > 999 ? p.get_v3Kmolblock() : p.get_molblock();
  });
  const all = molfileAtoms(block).atoms;
  const coords = new Map(heavy.map((i, k): [number, XY] => [i, [r4(points[k]![0]), r4(points[k]![1])]]));
  for (const b of molfileBonds(block)) {
    const [h, parent] = b.a >= heavy.length ? [b.a, b.b] : [b.b, b.a];
    if (h < heavy.length || parent >= heavy.length) continue;
    const original = taken.get(heavy[parent]!)?.sort((p, q) => p - q).find((i) => !coords.has(i));
    if (original !== undefined) coords.set(original, [r4(all[h]!.x), r4(all[h]!.y)]);
  }
  return coords.size === m.atoms.length && finite([...coords.values()]) ? m.atoms.map((_, i) => coords.get(i)!) : null;
}

type JsonAtom = Record<string, unknown>;

interface JsonMol {
  molecules: { atoms: JsonAtom[]; bonds: { atoms: [number, number]; stereo?: string }[]; conformers?: unknown }[];
}

/** The atoms of a molecule given as RDKit's JSON whose tetrahedral label defines an isomer: inverting it gives another compound.
 * In a ring with three such centres (1,3,5-cyclohexanetriol) inverting one can give the same compound seen from another side,
 * but not when another one is inverted as well. The bridgeheads of a cage such as adamantane's never matter. */
function stereogenic(json: JsonMol): JsonAtom[] {
  const tagged = json.molecules[0]!.atoms.filter((a) => a["stereo"] === "cw" || a["stereo"] === "ccw");
  const invert = (atoms: JsonAtom[]) => atoms.forEach((a) => (a["stereo"] = a["stereo"] === "cw" ? "ccw" : "cw"));
  const smiles = (...inverted: JsonAtom[]) => {
    invert(inverted);
    const mol = rdkit().get_mol(JSON.stringify(json), JSON.stringify({ removeHs: false }));
    invert(inverted);
    if (!mol) return "";
    return withMol(mol, (m) => {
      m.remove_hs_in_place(REMOVE_HS);
      return m.get_smiles();
    });
  };
  const reference = smiles();
  const alone = new Map(tagged.map((a) => [a, smiles(a)]));
  return tagged.filter((a) => alone.get(a) !== reference || tagged.some((b) => b !== a && smiles(a, b) !== alone.get(b)));
}

/**
 * Wedge/hash bonds showing the 3D structure's tetrahedral stereocentres in a 2D layout. Chirality is
 * read from the 3D coordinates; RDKit's WedgeMolBonds then picks the bonds using the given layout,
 * on the hydrogen-suppressed skeleton unless hydrogens are drawn. A structure too large to be drawn gets none.
 */
export function wedges(m: Molecule, layout: XY[], explicitH = false): { bond: number; kind: "wedge" | "hash"; from: number }[] {
  const n = m.atoms.length;
  if (!n || layout.length !== n || tooLarge(m)) return [];
  const json = withMol(toRDKitStrict(m), (mol) => withMol(labelledAsPlaced(mol) ?? mol.copy()!, (labelled) => JSON.parse(labelled.get_json()) as JsonMol));
  const record = json.molecules[0]!;
  // On reading this back, RDKit drops the labels of double bonds: the atoms of a cis one get an isotope that no atom has, so
  // that a cis and a trans group on one centre stay two different ones.
  for (const { atoms, stereo } of record.bonds) if (stereo === "cis") for (const i of atoms) record.atoms[i]!["isotope"] = 900;
  delete record.conformers;
  const centres = new Set(stereogenic(json));
  if (!centres.size) return [];
  for (const atom of record.atoms) if (!centres.has(atom)) delete atom["stereo"];
  // RDKit refuses a coordinate without a decimal point, as JavaScript writes a whole number. A name cannot hold the text that is
  // replaced: its quotation marks would be escaped.
  record.conformers = "drawing";
  const drawing = `[{"dim":2,"coords":[${layout.map(([x, y]) => `[${x.toFixed(6)},${y.toFixed(6)}]`).join(",")}]}]`;
  const flat = rdkit().get_mol(JSON.stringify(json).replace('"conformers":"drawing"', `"conformers":${drawing}`), JSON.stringify({ removeHs: false }));
  if (!flat) return [];
  return withMol(flat, (f) => {
    if (!explicitH) f.remove_hs_in_place(REMOVE_HS);
    const block = f.get_num_atoms() > 999 ? f.get_v3Kmolblock() : f.get_molblock();
    // Some hydrogens stay (isotopes, for one). The atoms left are in their old order, and where they were.
    let i = -1;
    const original = molfileAtoms(block).atoms.map(({ x, y }) => {
      do i += 1; while (i < n && Math.hypot(x - layout[i]![0], y - layout[i]![1]) > 1e-3);
      return i;
    });
    return molfileBonds(block).flatMap((b) => {
      const [from, to] = [original[b.a]!, original[b.b]!];
      const bond = m.bonds.findIndex((x) => (x.a === from && x.b === to) || (x.a === to && x.b === from));
      return (b.stereo === 1 || b.stereo === 6) && bond >= 0 ? [{ bond, kind: b.stereo === 1 ? "wedge" : "hash", from } as const] : [];
    });
  });
}
