/**
 * Conversion between the canonical molecule schema and file formats: a port of
 * compute/mfcompute/chem/convert.py on RDKit's WebAssembly build. MOL/SDF and SMILES are read and
 * written by RDKit itself; XYZ and PDB are written here. Reading XYZ, PDB and InChI needs RDKit
 * functions the WebAssembly build does not include, so those stay in the desktop app.
 */
import { type Atom, type Bond, MAX_NAME_LENGTH, type Molecule } from "@/ipc/schema";
import { CHEMISTRY_ERROR, RpcFailure } from "./errors";
import { gasteigerCharges } from "./charges";
import { state, stateSmiles, type DonorGraph, type Order } from "./donors";
import { get, isMetal } from "./elements";
import type { Drawn } from "./embed";
import { generate } from "./generate";
import { hydrogenPositions, type Vec3 } from "./ocl";
import { isThreeD, isWedgeSketch, matchAtoms, parseWithLog, perceive, pyRound, rdkit, readJson, toMolfile, unlessCrashed, withMol, type Perception, type RDMol } from "./rdkit";
import { isDrawing, toGraph, type Shown, type Stated } from "./shapes";
import { readSmiles, withoutIdleLabels } from "./smiles";
import { SYMBOLS } from "./tables.generated";
import { cross, dot, jumbled, sub, unit } from "./vectors";

export const EMBED_SEED = 0x5eed;
/** The most atoms of a structure, as on the desktop (models.MAX_ATOMS). */
export const MAX_ATOMS = 20_000;
/** The most, hydrogens included, of a molecule whose 3D structure is built from a SMILES or a drawing: it takes some minutes for
 * so many, and its time grows with the cube of their number (convert.LARGEST_BUILT on the desktop). */
export const LARGEST_BUILT = 1000;

function canBeBuilt(atoms: number): void {
  if (atoms > LARGEST_BUILT) {
    throw new RpcFailure(CHEMISTRY_ERROR, `3D structures of at most ${inEnglish(LARGEST_BUILT)} atoms are built, hydrogens included`, { code: "TOO_LARGE_TO_BUILD", limit: LARGEST_BUILT });
  }
}

const inEnglish = (n: number) => n.toLocaleString("en-US");

/** Refuse a structure with too many atoms before the work, or the memory, that they would take. */
function atMostAtoms(atoms: number): void {
  if (atoms > MAX_ATOMS) {
    throw new RpcFailure(CHEMISTRY_ERROR, `The structure has ${inEnglish(atoms)} atoms; the most is ${inEnglish(MAX_ATOMS)}`, { code: "TOO_MANY_ATOMS", limit: MAX_ATOMS, atomCount: atoms });
  }
}

let counter = 0;
export function newId(prefix = "mol"): string {
  counter = (counter + 1) % 0xffff;
  const random = Array.from({ length: 8 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  return `${prefix}-${random}${counter.toString(16).padStart(4, "0")}`;
}

export function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00");
}

// ---------------------------------------------------------------------------------------------
// Annotation: formula, canonical SMILES, InChI and InChIKey
// ---------------------------------------------------------------------------------------------

/** RDKit CalcMolFormula: Hill order (C, H, then alphabetical; alphabetical without carbon) and charge. */
export function formulaOf(m: Molecule, perception: Perception): string {
  const counts = new Map<string, number>();
  const bump = (el: string, n: number) => counts.set(el, (counts.get(el) ?? 0) + n);
  m.atoms.forEach((atom, i) => {
    bump(atom.el, 1);
    const hs = perception.atoms[i]?.hs ?? 0;
    if (hs) bump("H", hs);
  });
  const keys = [...counts.keys()].sort();
  // RDKit lists carbon first, then hydrogen, then the rest alphabetically (H first without carbon).
  const ordered = [...(counts.has("C") ? ["C"] : []), ...(counts.has("H") ? ["H"] : []), ...keys.filter((k) => k !== "C" && k !== "H")];
  let formula = ordered.map((k) => `${k}${counts.get(k)! > 1 ? counts.get(k) : ""}`).join("");
  const charge = perception.atoms.reduce((s, a) => s + a.charge, 0);
  if (charge > 0) formula += `+${charge > 1 ? charge : ""}`;
  else if (charge < 0) formula += `-${charge < -1 ? -charge : ""}`;
  return formula;
}

/**
 * RDKit's own RemoveHsParameters defaults, as Chem.RemoveHs uses them on the desktop (MinimalLib's
 * remove_hs would otherwise also drop isotopic hydrogens and H2).
 */
export const REMOVE_HS = JSON.stringify({
  removeDegreeZero: false, removeHigherDegrees: false, removeOnlyHNeighbors: false, removeIsotopes: false,
  removeAndTrackIsotopes: false, removeDummyNeighbors: false, removeDefiningBondStereo: false, removeWithWedgedBond: true,
  removeWithQuery: false, removeMapped: true, removeInSGroups: false, showWarnings: false, removeNonimplicit: true,
  updateExplicitCount: false, removeHydrides: true, removeNontetrahedralNeighbors: false,
});

/** Puts a molecule into 2D coordinates, by CoordGen, or by RDKit's own depictor where CoordGen gives none (H₂) or draws another
 * isomer, as it does of a trans double bond in a ring of eight or nine atoms. Returns the drawing as a molfile. */
export function draw(mol: RDMol): string {
  const block = () => (mol.get_num_atoms() > 999 ? mol.get_v3Kmolblock() : mol.get_molblock());
  const { ends, cisTrans, labelled } = readJson(mol);
  mol.set_new_coords(true);
  const drawing = block();
  const at = molfileAtoms(drawing).atoms;
  const side = (a: number, b: number, i: number) => Math.sign((at[b]!.x - at[a]!.x) * (at[i]!.y - at[a]!.y) - (at[b]!.y - at[a]!.y) * (at[i]!.x - at[a]!.x));
  const asLabelled = ends.every(([a, b], k) => {
    const [p, q] = labelled[k] ?? [];
    return !cisTrans[k] || p === undefined || q === undefined || (side(a, b, p) === side(a, b, q)) === (cisTrans[k] === "cis");
  });
  if (asLabelled && at.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y))) return drawing;
  mol.set_new_coords(false);
  mol.normalize_depiction(0, 2 / 3); // CoordGen's bonds are 1 long, RDKit's 1.5
  return block();
}

/** Atoms that RDKit takes for stereocentres in a text or by a drawing's wedges, but not by coordinates in space: the phosphorus
 * of a phosphine, the arsenic of an arsine, the nitrogen of an aziridine or oxaziridine. That of a phosphole, which RDKit takes
 * for aromatic, turns over freely. InChI sees them all. */
const PYRAMIDS = ["[#15,#33;A;D3;X3]", "[#7;A;D3;X3;H0;r3]"];
/** Atoms whose own label may rest on that of one of those: the carbon across the ring from a phosphorus. */
const RESTING = "[#6,#7,#14,#32;A;X4;H0,H1]";
/** Below this volume of the directions of an atom's three bonds it is flat (a phosphine's is 0.95, an aziridine's 0.6). */
const FLAT_VOLUME = 0.1;

/** A molecule in space with labels on those atoms too, as a drawing that shows them (for the caller to delete); null where it
 * has none. */
export function labelledAsPlaced(mol: RDMol): RDMol | null {
  const centres = mol.get_num_atoms() > 999 ? [] : PYRAMIDS.flatMap((smarts) => matchAtoms(mol, smarts));
  if (!centres.length) return null;
  const block = mol.get_molblock();
  const at = molfileAtoms(block).atoms.map((a): Vec3 => [a.x, a.y, a.z]);
  const near = (bonds: { a: number; b: number }[], i: number) => bonds.flatMap(({ a, b }) => (a === i ? [b] : b === i ? [a] : []));
  /** The volume that the directions of three bonds span; with four, that of each three, in the orders that agree. */
  const volume = (points: Vec3[], i: number, others: number[]) => {
    const [p, q, r, s] = others.map((k) => unit(sub(points[k]!, points[i]!))) as [Vec3, Vec3, Vec3, Vec3?];
    const three = dot(p, cross(q, r));
    return s ? three + dot(p, cross(s, q)) + dot(p, cross(r, s)) + dot(q, cross(s, r)) : three;
  };
  const inSpace = molfileBonds(block);
  const shown = (atoms: number[]) => atoms.map((i) => [i, volume(at, i, near(inSpace, i))] as const).filter(([, v]) => Math.abs(v) > FLAT_VOLUME);
  const placed = new Map(shown(centres));
  const copy = placed.size ? mol.copy() : null;
  if (!copy) return null;
  const { atoms: known } = readJson(mol);
  for (const [i, v] of shown(matchAtoms(mol, RESTING).filter((i) => !known[i]!.chirality))) placed.set(i, v);
  const lines = withMol(copy, draw).split("\n");
  const drawing = lines.join("\n");
  const flat = molfileAtoms(drawing).atoms;
  const bonds = molfileBonds(drawing);
  const marks = new Map<number, { line: number; wedge: number }>();
  for (const [i, wanted] of placed) {
    const cost = (k: number) => {
      const other = bonds[k]!.a === i ? bonds[k]!.b : bonds[k]!.a;
      return (placed.has(other) ? 4 : 0) + near(bonds, other).length;
    };
    const free = bonds.flatMap((b, k) => ((b.a === i || b.b === i) && b.type === 1 && !b.stereo && ![...marks.values()].some((m) => m.line === k) ? [k] : []));
    const k = free.sort((p, q) => cost(p) - cost(q))[0];
    if (k === undefined) continue;
    const other = bonds[k]!.a === i ? bonds[k]!.b : bonds[k]!.a;
    const up = volume(flat.map((a, j): Vec3 => [a.x, a.y, j === other ? 1 : 0]), i, near(bonds, i));
    marks.set(i, { line: k, wedge: up * wanted > 0 ? 1 : 6 });
    const row = lines[4 + flat.length + k]!;
    lines[4 + flat.length + k] = String(i + 1).padStart(3) + String(other + 1).padStart(3) + row.slice(6);
  }
  const read = () => {
    for (const { line, wedge } of marks.values()) lines[4 + flat.length + line] = lines[4 + flat.length + line]!.slice(0, 9) + String(wedge).padStart(3) + lines[4 + flat.length + line]!.slice(12);
    const parsed = parseWithLog(lines.join("\n"));
    return parsed.ok ? parsed.mol : null;
  };
  const first = read();
  if (!first) return null;
  // Three bonds within half a turn can read the other way round.
  const seen = readJson(first).atoms;
  const wrong = [...marks].filter(([i]) => seen[i]!.chirality && seen[i]!.chirality !== (placed.get(i)! > 0 ? "ccw" : "cw"));
  if (!wrong.length) return first;
  first.delete();
  for (const [, mark] of wrong) mark.wedge = 7 - mark.wedge;
  return read();
}

export function canonicalSmiles(mol: RDMol): string {
  const copy = labelledAsPlaced(mol) ?? mol.copy();
  if (!copy) return "";
  return withMol(copy, (c) => {
    try {
      c.remove_hs_in_place(REMOVE_HS);
      const smiles = c.get_smiles();
      const plain = withoutIdleLabels(smiles);
      const again = plain === smiles ? null : parseWithLog(plain);
      return again?.ok ? withMol(again.mol, (m) => m.get_smiles()) : smiles;
    } catch (error) {
      unlessCrashed(error);
      return "";
    }
  });
}

/** InChI names no molecule with more atoms than this, those hydrogens among them that are atoms. */
const INCHI_LIMIT = 1024;

export function inchiOf(mol: RDMol, options = "-w"): { inchi: string; inchikey: string } {
  try {
    if (mol.get_num_atoms() > INCHI_LIMIT && mol.get_num_atoms(true) <= INCHI_LIMIT) return withMol(mol.copy()!, (bare) => {
      bare.remove_hs_in_place(REMOVE_HS); // they say nothing it does not know
      return bare.get_num_atoms() <= INCHI_LIMIT ? inchiOf(bare, options) : { inchi: "", inchikey: "" };
    });
    const inchi = mol.get_num_atoms() <= INCHI_LIMIT ? mol.get_inchi(options) || "" : "";
    const inchikey = inchi ? rdkit().get_inchikey_for_inchi(inchi) : "";
    return { inchi, inchikey };
  } catch (error) {
    unlessCrashed(error);
    return { inchi: "", inchikey: "" };
  }
}

/** Fill formula, SMILES, InChI and InChIKey from the structure (best effort, like the desktop). */
export function annotate(m: Molecule, mol?: RDMol | null): Molecule {
  const own = mol ? null : toRDKitStereo(m);
  const rd = mol ?? own;
  if (!rd) return m;
  try {
    const perception = perceive(rd);
    const formula = formulaOf(m, perception);
    const smiles = canonicalSmiles(rd);
    const { inchi, inchikey } = inchiOf(rd);
    return { ...m, formula, meta: { ...m.meta, smiles, inchi, inchikey } };
  } finally {
    own?.delete();
  }
}

/** RDKit molecule with stereo taken from the 3D coordinates (or from wedges in a flat sketch). */
export function toRDKitStereo(m: Molecule): RDMol | null {
  const parsed = parseWithLog(toMolfile(m));
  return parsed.ok ? parsed.mol : null;
}

export function toRDKitStrict(m: Molecule): RDMol {
  const parsed = parseWithLog(toMolfile(m));
  if (!parsed.ok) {
    const detail = parsed.errors.at(-1) ?? "RDKit rejected it";
    throw new RpcFailure(CHEMISTRY_ERROR, `Structure is not chemically valid: ${detail}`, { code: "SANITIZE_FAILED", detail });
  }
  return parsed.mol;
}

// ---------------------------------------------------------------------------------------------
// RDKit molecule -> canonical schema
// ---------------------------------------------------------------------------------------------

interface MolfileAtom {
  el: string;
  x: number;
  y: number;
  z: number;
}

/** Atom symbols and coordinates from an RDKit-written molfile (V2000 or V3000). */
export function molfileAtoms(block: string): { atoms: MolfileAtom[]; wedges: Map<string, number>; threeD: boolean } {
  const lines = block.split("\n");
  const threeD = (lines[1] ?? "").slice(20, 22) === "3D";
  const atoms: MolfileAtom[] = [];
  const wedges = new Map<string, number>();
  const counts = lines[3] ?? "";
  if (counts.includes("V3000")) {
    let section = "";
    for (const line of lines) {
      if (!line.startsWith("M  V30 ")) continue;
      const body = line.slice(7).trim();
      if (body.startsWith("BEGIN ")) section = body.slice(6);
      else if (body.startsWith("END ")) section = "";
      else if (section === "ATOM") {
        const f = body.split(/\s+/);
        atoms.push({ el: f[1]!, x: Number(f[2]), y: Number(f[3]), z: Number(f[4]) });
      } else if (section === "BOND") {
        const f = body.split(/\s+/);
        const cfg = /CFG=(\d)/.exec(body);
        if (cfg) wedges.set(`${Number(f[2]) - 1}-${Number(f[3]) - 1}`, cfg[1] === "1" ? 1 : 6);
      }
    }
    return { atoms, wedges, threeD };
  }
  const nAtoms = Number(counts.slice(0, 3));
  const nBonds = Number(counts.slice(3, 6));
  for (let i = 0; i < nAtoms; i++) {
    const line = lines[4 + i] ?? "";
    atoms.push({ x: Number(line.slice(0, 10)), y: Number(line.slice(10, 20)), z: Number(line.slice(20, 30)), el: line.slice(31, 34).trim() });
  }
  for (let i = 0; i < nBonds; i++) {
    const line = lines[4 + nAtoms + i] ?? "";
    const stereo = Number(line.slice(9, 12));
    if (stereo === 1 || stereo === 6) wedges.set(`${Number(line.slice(0, 3)) - 1}-${Number(line.slice(3, 6)) - 1}`, stereo);
  }
  return { atoms, wedges, threeD };
}

export interface FromRDKitOptions {
  id?: string;
  name?: string;
  source?: "prebuilt" | "user";
  props?: Record<string, unknown>;
  category?: string;
  /** Atoms whose hydrogens the source states (bracket atoms in SMILES, a molfile's valence field). */
  noImplicit?: boolean[];
}

const r6 = (x: number) => pyRound(x, 6);

export function fromRDKit(mol: RDMol, options: FromRDKitOptions = {}): Molecule {
  const block = mol.get_num_atoms() > 999 ? mol.get_v3Kmolblock() : mol.get_molblock();
  const { atoms: raw, wedges } = molfileAtoms(block);
  const perception = perceive(mol);
  // A coordinate bond (NH₃→Pt), which molecules here have no kind of their own for: + on the donor and - on the metal.
  const given = new Array<number>(raw.length).fill(0);
  for (const k of perception.dative) {
    given[perception.ends[k]![0]]! += 1;
    given[perception.ends[k]![1]]! -= 1;
  }
  const bonded = new Set(perception.ends.flat());
  const atoms: Atom[] = raw.map((a, i) => {
    const p = perception.atoms[i]!;
    // Hydrogens follow from the valence but where the source states them, on radicals and on the nitrogen of pyrrole.
    const fixed = (options.noImplicit?.[i] || p.radicals > 0 || (p.aromatic && p.z !== 6 && p.hs > 0)) && (p.z !== 1 || !bonded.has(i));
    return {
      i, el: SYMBOLS[p.z] ?? a.el, x: r6(a.x), y: r6(a.y), z: r6(a.z), charge: p.charge + given[i]!,
      isotope: p.isotope || null, hCount: fixed ? p.hs : null,
    };
  });
  const bonds: Bond[] = perception.ends.map(([a, c], i) => {
    const wedge = wedges.get(`${a}-${c}`);
    const stereo: Bond["stereo"] = wedge === 1 ? "wedge" : wedge === 6 ? "hash" : perception.cisTrans[i] || "none";
    const kek = perception.kekule[i] ?? 1;
    const order: Bond["order"] = perception.aromaticBonds.has(i) ? "aromatic" : kek === 2 ? "double" : kek === 3 ? "triple" : "single";
    return { a, b: c, order, stereo };
  });
  const molecule: Molecule = {
    id: options.id ?? newId(), name: moleculeName(options.name ?? ""), formula: "", atoms, bonds, props: { ...(options.props ?? {}) },
    meta: { smiles: "", inchi: "", inchikey: "", category: options.category ?? "", source: options.source ?? "user", created: nowIso(), stereo: "" },
  };
  return annotate(molecule, mol);
}

// ---------------------------------------------------------------------------------------------
// 3D coordinates
// ---------------------------------------------------------------------------------------------

export interface ExplicitH {
  /** All atoms with hydrogens explicit: the input atoms first, then added hydrogens. */
  atoms: { z: number; charge: number; isotope: number; pos: Vec3 }[];
  bonds: { a: number; b: number; order: number }[];
  /** For each added hydrogen, the atom it is attached to. */
  parents: number[];
  nOriginal: number;
}

/** Make RDKit's implicit hydrogens explicit, seeding their positions around the parent atom. */
export function withExplicitHydrogens(m: Molecule, perception: Perception, coords?: Vec3[]): ExplicitH {
  const pos: Vec3[] = coords ?? m.atoms.map((a) => [a.x, a.y, a.z]);
  const atoms = m.atoms.map((a, i) => ({ z: perception.atoms[i]!.z, charge: perception.atoms[i]!.charge, isotope: a.isotope ?? 0, pos: pos[i]! }));
  const bonds = m.bonds.map((b, i) => ({ a: b.a, b: b.b, order: perception.kekule[i] ?? 1 }));
  const neighbours = m.atoms.map(() => [] as number[]);
  for (const b of m.bonds) {
    neighbours[b.a]!.push(b.b);
    neighbours[b.b]!.push(b.a);
  }
  const parents: number[] = [];
  perception.atoms.forEach((p, i) => {
    if (!p.hs) return;
    const placed = hydrogenPositions(pos[i]!, neighbours[i]!.map((n) => pos[n]!), p.hs);
    for (const h of placed) {
      const k = atoms.length;
      atoms.push({ z: 1, charge: 0, isotope: 0, pos: h });
      bonds.push({ a: i, b: k, order: 1 });
      parents.push(i);
    }
  });
  return { atoms, bonds, parents, nOriginal: m.atoms.length };
}

/** Molfile bonds as written by RDKit: atoms, Kekulé type and wedge flag (1 wedge, 6 hash). */
export function molfileBonds(block: string): { a: number; b: number; type: number; stereo: number }[] {
  const lines = block.split("\n");
  const counts = lines[3] ?? "";
  const out: { a: number; b: number; type: number; stereo: number }[] = [];
  if (counts.includes("V3000")) {
    let inBonds = false;
    for (const line of lines) {
      if (line.startsWith("M  V30 BEGIN BOND")) inBonds = true;
      else if (line.startsWith("M  V30 END BOND")) inBonds = false;
      else if (inBonds && line.startsWith("M  V30 ")) {
        const f = line.slice(7).trim().split(/\s+/);
        const cfg = /CFG=(\d)/.exec(line);
        out.push({ a: Number(f[2]) - 1, b: Number(f[3]) - 1, type: Number(f[1]), stereo: cfg ? (cfg[1] === "1" ? 1 : cfg[1] === "3" ? 6 : 0) : 0 });
      }
    }
    return out;
  }
  const nAtoms = Number(counts.slice(0, 3));
  const nBonds = Number(counts.slice(3, 6));
  for (let i = 0; i < nBonds; i++) {
    const line = lines[4 + nAtoms + i] ?? "";
    out.push({ a: Number(line.slice(0, 3)) - 1, b: Number(line.slice(3, 6)) - 1, type: Number(line.slice(6, 9)), stereo: Number(line.slice(9, 12)) || 0 });
  }
  return out;
}

/** Replace the coordinates in an RDKit-written molfile and mark it 3D. */
export function setMolfileCoords(block: string, coords: Vec3[]): string {
  const lines = block.split("\n");
  lines[1] = (lines[1] ?? "").padEnd(22).slice(0, 20) + "3D" + (lines[1] ?? "").slice(22);
  if ((lines[3] ?? "").includes("V3000")) {
    let inAtoms = false;
    return lines
      .map((line) => {
        if (line.startsWith("M  V30 BEGIN ATOM")) inAtoms = true;
        else if (line.startsWith("M  V30 END ATOM")) inAtoms = false;
        else if (inAtoms && line.startsWith("M  V30 ")) {
          const f = line.slice(7).trim().split(/\s+/);
          const [x, y, z] = coords[Number(f[0]) - 1]!;
          f.splice(2, 3, x.toFixed(4), y.toFixed(4), z.toFixed(4));
          return `M  V30 ${f.join(" ")}`;
        }
        return line;
      })
      .join("\n");
  }
  const nAtoms = Number((lines[3] ?? "").slice(0, 3));
  for (let i = 0; i < nAtoms; i++) {
    const line = lines[4 + i] ?? "";
    const [x, y, z] = coords[i]!;
    lines[4 + i] = x.toFixed(4).padStart(10) + y.toFixed(4).padStart(10) + z.toFixed(4).padStart(10) + line.slice(30);
  }
  return lines.join("\n");
}

/** How the source says the ligands of a centre with more than four of them, or a square, are arranged, and the labels of a text
 * that RDKit leaves out. */
export interface Arrangement {
  stated?: Map<number, Stated>;
  shown?: Map<number, Shown>;
  hands?: Map<number, "cw" | "ccw">;
}

/** A structure as the 3D generator takes it: a drawing, and the partial charge of each atom. */
export interface Sketch {
  drawing: Drawn;
  partial: number[];
}

/** What the 3D generator needs of an RDKit molecule whose hydrogens are all atoms, with a drawing of it that shows its
 * stereochemistry. */
export function drawn(mol: RDMol, { stated = new Map(), shown = new Map(), hands = new Map() }: Arrangement = {}): Sketch {
  canBeBuilt(mol.get_num_atoms());
  const copy = labelledAsPlaced(mol) ?? mol.copy();
  if (!copy) throw embedFailure();
  const { block, perception } = withMol(copy, (c) => ({ block: draw(c), perception: perceive(c) }));
  const bonds = molfileBonds(block).map((b, i): Drawn["bonds"][number] => {
    const [x, y] = perception.labelled[i] ?? [];
    const label = perception.cisTrans[i];
    const [p, q] = b.a === perception.ends[i]![0] ? [x, y] : [y, x];
    return {
      a: b.a, b: b.b, order: Math.max(1, Math.min(3, b.type)), aromatic: perception.aromaticBonds.has(i), wedge: b.stereo,
      cis: label && p !== undefined && q !== undefined ? [p, q, label === "cis"] : null,
    };
  });
  const { atoms } = perception;
  const charges = gasteigerCharges({ atoms: atoms.map(() => ({ hCount: 0 })), bonds }, perception);
  return {
    drawing: {
      ...toGraph(atoms, bonds, perception.rings), isotope: atoms.map((a) => a.isotope), hybrid: atoms.map((a) => a.hybridization),
      hand: atoms.map((a, i) => a.chirality || (hands.get(i) ?? "")), at: molfileAtoms(block).atoms.map((a) => [a.x, a.y]), bonds, stated, shown,
    },
    partial: charges.map((q, i) => q ?? atoms[i]!.charge),
  };
}

/** `why` is RDKit's own complaint about the structure built, where it had one: without it a reader is left guessing. */
const embedFailure = (why = "") =>
  new RpcFailure(CHEMISTRY_ERROR, `Could not generate 3D coordinates for this structure${why ? `: ${why}` : ""}`, { code: "EMBED_FAILED" });

/** Why a drawing has no 3D form: often its labels ask for what cannot be, such as a bridge across the outside of a cage. */
function noForm(d: Drawn, partial: number[], seed: number): RpcFailure {
  const labelled = d.hand.some(Boolean) || d.bonds.some((b) => b.cis);
  const bare = { ...d, hand: d.hand.map(() => "" as const), bonds: d.bonds.map((b) => ({ ...b, wedge: 0, cis: null })), stated: new Map(), shown: new Map() };
  if (!labelled || !generate(bare, partial, seed)) return embedFailure();
  return new RpcFailure(CHEMISTRY_ERROR, "No 3D structure with the stated stereochemistry could be built", { code: "EMBED_STEREO_FAILED" });
}

/** 3D coordinates for every atom of a drawing (the role of ETKDGv3 and a force-field polish in the desktop engine). */
export function embedDrawing({ drawing, partial }: Sketch, seed = EMBED_SEED): Vec3[] {
  const coords = generate(drawing, partial, seed);
  if (!coords) throw noForm(drawing, partial, seed);
  return coords;
}

/** A structure held in the app as a drawing, its hydrogens in the order of withExplicitHydrogens. The labels are those it has
 * itself: hydrogens put around the atoms of a flat drawing would give it others by chance. */
export function drawingOf(m: Molecule): Sketch {
  return withMol(toRDKitStrict(m), (mol) => {
    mol.add_hs_in_place();
    return drawn(mol, shownBy(m));
  });
}

/** A molecule rebuilt from explicit-hydrogen coordinates, annotated (stereo read from the 3D structure). */
export function moleculeFromExplicit(m: Molecule, explicit: ExplicitH, coords: Vec3[], options: { keepHCount?: boolean } = {}): Molecule {
  const atoms: Atom[] = explicit.atoms.map((a, i) => ({
    i, el: SYMBOLS[a.z] ?? "C", x: r6(coords[i]![0]), y: r6(coords[i]![1]), z: r6(coords[i]![2]), charge: a.charge,
    isotope: a.isotope || null,
    hCount: i < explicit.nOriginal ? (options.keepHCount && m.atoms[i]!.hCount !== null && m.atoms[i]!.hCount !== undefined ? 0 : null) : null,
  }));
  const bonds: Bond[] = [...m.bonds.map((b) => ({ ...b, stereo: "none" as const })), ...explicit.parents.map((p, k) => ({ a: p, b: explicit.nOriginal + k, order: "single" as const, stereo: "none" as const }))];
  const draft: Molecule = { ...m, atoms, bonds };
  const rd = toRDKitStereo(draft);
  if (!rd) return draft;
  return withMol(rd, (mol) => {
    const { cisTrans } = readJson(mol);
    return annotate({ ...draft, bonds: draft.bonds.map((b, i) => ({ ...b, stereo: cisTrans[i] || "none" })) }, mol);
  });
}

// ---------------------------------------------------------------------------------------------
// File formats
// ---------------------------------------------------------------------------------------------

const MOL_ORDER: Record<number, Order> = { 0: "any", 1: "single", 2: "double", 3: "triple", 4: "aromatic", 5: "any", 6: "any", 7: "any", 8: "any", 9: "dative", 10: "hydrogen" };

/** The atoms of a molfile that state their valence, and with it their hydrogens. */
function statedValences(block: string): boolean[] {
  const rows = block.split("\n");
  if (!(rows[3] ?? "").includes("V3000")) return rows.slice(4, 4 + Number((rows[3] ?? "").slice(0, 3))).map((row) => Number(row.slice(48, 51)) > 0);
  const from = rows.findIndex((row) => row.startsWith("M  V30 BEGIN ATOM"));
  return rows.slice(from + 1, rows.findIndex((row) => row.startsWith("M  V30 END ATOM"))).map((row) => /\sVAL=(?!0\b)/.test(row));
}

/** A molfile with its bonds to metals as molecules here hold them; the file itself where it has none. */
function stateMolfile(block: string, threeD: boolean): string {
  const { atoms: at, wedges } = molfileAtoms(block);
  const bonds = molfileBonds(block).map((b) => ({ a: b.a, b: b.b, order: MOL_ORDER[b.type]! }));
  if (!at.some(({ el }) => el === "B" || isMetal(el)) && !bonds.some((b) => b.order === "hydrogen")) return block;
  const raw = parseWithLog(block, JSON.stringify({ sanitize: false, removeHs: false }));
  if (!raw.ok) return block;
  const { atoms } = withMol(raw.mol, readJson);
  const stated = statedValences(block);
  const g: DonorGraph = { atoms: atoms.map((a, i) => ({ z: a.z, charge: a.charge, hydrogens: stated[i] ? a.hs : 0 })), bonds };
  if (atoms.length !== at.length || bonds.some((b) => !b.order) || !state(g)) return block;
  const molecule: Molecule = {
    id: "", name: "", formula: "", props: {}, meta: { smiles: "", inchi: "", inchikey: "", category: "", source: "user", created: "", stereo: "" },
    atoms: atoms.map((a, i) => ({
      i, el: SYMBOLS[a.z]!, x: at[i]!.x, y: at[i]!.y, z: at[i]!.z, charge: g.atoms[i]!.charge, isotope: a.isotope || null, hCount: stated[i] || a.radicals ? a.hs : null,
    })),
    bonds: g.bonds.filter((b) => !b.gone).map(({ a, b, order }) => {
      const wedge = wedges.get(`${a}-${b}`);
      return { a, b, order: order === "any" ? ("single" as const) : (order as Bond["order"]), stereo: wedge === 1 ? "wedge" : wedge === 6 ? "hash" : "none" };
    }),
  };
  return toMolfile(molecule, { dimension: threeD ? "3D" : "2D" });
}

function stereoOrigin(mol: RDMol, threeD: boolean): Molecule["meta"]["stereo"] {
  if (threeD) return "coordinates";
  try {
    const d = JSON.parse(mol.get_descriptors()) as Record<string, number>;
    const centres = d["NumAtomStereoCenters"] ?? 0;
    if (!centres) return "none";
    return (d["NumUnspecifiedAtomStereoCenters"] ?? 0) > 0 ? "partial" : "defined";
  } catch (error) {
    unlessCrashed(error);
    return "";
  }
}

function finish(mol: RDMol, name: string, embed: boolean, threeD: boolean, noImplicit?: boolean[], arrangement?: Arrangement): Molecule {
  atMostAtoms(mol.get_num_atoms());
  if (!threeD && embed) withMol(mol.copy()!, (whole) => (whole.add_hs_in_place(), canBeBuilt(whole.get_num_atoms())));
  const origin = stereoOrigin(mol, threeD);
  if (!embed && !mol.has_coords()) draw(mol);
  let molecule = fromRDKit(mol, { name, noImplicit });
  if (!threeD && embed) molecule = embedMolecule(mol, { name, noImplicit, keepIds: molecule, arrangement });
  return { ...molecule, meta: { ...molecule.meta, stereo: origin } };
}

/** The arrangements a SMILES states (@SP1, @TB5, @OH12), by the atom, with its neighbours as they are numbered once every
 * hydrogen is an atom: RDKit adds those after all others, atom by atom. And the label of an aziridine's nitrogen, which RDKit's
 * WebAssembly build drops: here for its neighbours in the order of its bonds. */
function statedArrangements(smiles: string, mol: RDMol): Arrangement {
  const atoms = readSmiles(smiles)?.atoms ?? [];
  if (!atoms.some((a) => /^@[STO]/.test(a.label) || (a.label && a.symbol === "N"))) return {};
  const { atoms: read, ends } = readJson(mol);
  const stated = new Map(atoms.flatMap((atom, i) => {
    if (!/^@(SP|TB|OH)/.test(atom.label)) return [];
    let next = atoms.length + read.slice(0, i).reduce((sum, a) => sum + a.hs, 0);
    return [[i, { label: atom.label.slice(1), neighbours: atom.neighbours.map((n) => (n < 0 ? next++ : n)) }] as [number, Stated]];
  }));
  const hands = new Map(matchAtoms(mol, PYRAMIDS[1]!).flatMap((i) => {
    const [label, inText] = [atoms[i]!.label, atoms[i]!.neighbours];
    if (!/^@@?$/.test(label) || read[i]!.chirality) return [];
    const [p, q, r] = ends.flatMap(([a, b]) => (a === i ? [b] : b === i ? [a] : [])).map((n) => inText.indexOf(n)) as [number, number, number];
    const even = [p > q, p > r, q > r].filter(Boolean).length % 2 === 0;
    return [[i, (label === "@") === even ? "ccw" : "cw"] as [number, "cw" | "ccw"]];
  }));
  return { stated, hands };
}

/** The direction in which a flat drawing shows each atom's neighbours. A wedge's narrow end is at the centre it is about. */
function shownIn(atoms: { x: number; y: number }[], bonds: { a: number; b: number; stereo: number | Bond["stereo"] }[]): Map<number, Shown> {
  const shown = new Map<number, Shown>();
  for (const { a, b, stereo } of bonds) {
    const [x, y] = [atoms[b]!.x - atoms[a]!.x, atoms[b]!.y - atoms[a]!.y];
    const long = Math.hypot(x, y);
    if (long < 1e-3) continue;
    const z = stereo === 1 || stereo === "wedge" ? 1 : stereo === 6 || stereo === "hash" ? -1 : 0;
    shown.set(a, (shown.get(a) ?? new Map()).set(b, unit([x / long, y / long, z])));
    shown.set(b, (shown.get(b) ?? new Map()).set(a, [-x / long, -y / long, 0]));
  }
  return shown;
}

/** The same for a structure held in the app, if it is flat. */
export function shownBy(m: Molecule): Arrangement {
  return m.atoms.every((a) => Math.abs(a.z - m.atoms[0]!.z) < 1e-3) ? { shown: shownIn(m.atoms, m.bonds) } : {};
}

/** Whether a structure held in the app has a drawing's coordinates only (see isDrawing). */
export function heldFlat(m: Molecule, explicit: ExplicitH, perception: Perception): boolean {
  const bonds = explicit.bonds.slice(0, m.bonds.length).map((b, k) => ({ ...b, aromatic: perception.aromaticBonds.has(k) }));
  return isDrawing(toGraph(explicit.atoms, explicit.bonds, perception.rings), m.atoms.map((a) => [a.x, a.y, a.z]), perception.atoms.map((a) => a.hybridization), bonds);
}

/** The molecule with every hydrogen an atom, for a calculation: where it is, or in new coordinates if it has none, only a
 * drawing's, or some that are no structure. */
export function withHydrogens(m: Molecule): Molecule {
  const perception = withMol(toRDKitStrict(m), (mol) => perceive(mol));
  const explicit = withExplicitHydrogens(m, perception);
  const unusable = !isThreeD(m) || heldFlat(m, explicit, perception) || jumbled(m.bonds, m.atoms.map((a) => [a.x, a.y, a.z]));
  if (unusable) return withMol(toRDKitStrict(m), (mol) => embedMolecule(mol, { keepIds: m, arrangement: shownBy(m) }));
  return explicit.parents.length ? moleculeFromExplicit(m, explicit, explicit.atoms.map((a) => a.pos), { keepHCount: true }) : m;
}

/** Embed an RDKit molecule in 3D (hydrogens made explicit) and convert it, stereo read from the result. */
export function embedMolecule(mol: RDMol, options: { name?: string; noImplicit?: boolean[]; keepIds?: Molecule; seed?: number; arrangement?: Arrangement } = {}): Molecule {
  const h = mol.copy();
  if (!h) throw embedFailure();
  return withMol(h, (withH) => {
    withH.add_hs_in_place();
    const coords = embedDrawing(drawn(withH, options.arrangement), options.seed);
    const block = withH.get_num_atoms() > 999 ? withH.get_v3Kmolblock() : withH.get_molblock();
    const parsed = parseWithLog(setMolfileCoords(block, coords));
    if (!parsed.ok) throw embedFailure(parsed.errors.at(-1) ?? (coords.flat().every(Number.isFinite) ? "" : "the coordinates built are not all finite"));
    const base = options.keepIds;
    return withMol(parsed.mol, (mol3d) =>
      fromRDKit(mol3d, {
        id: base?.id, name: options.name ?? base?.name ?? "", source: base?.meta.source, props: base?.props, category: base?.meta.category,
        noImplicit: options.noImplicit,
      }),
    );
  });
}

function failure(errors: string[], what: string): RpcFailure {
  const chemistry = errors.some((e) => /valence|kekulize|aromatic/i.test(e));
  return chemistry
    ? new RpcFailure(CHEMISTRY_ERROR, `${what} record is not chemically valid: ${errors.at(-1)}`, { code: "SANITIZE_FAILED", detail: errors.at(-1) ?? "" })
    : new RpcFailure(CHEMISTRY_ERROR, `Could not parse ${what}`, { code: "PARSE_FAILED", format: what.toLowerCase() });
}

function lines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
}

/**
 * A label that stays a single line in every file format (security review F-26): names and metadata
 * are written into SDF/MOL title lines and data fields, SMILES and XYZ lines and PDB headers, where
 * a line break could add records, atoms or data fields. Control characters become spaces, whitespace
 * runs collapse, and a leading "$$$$" (the SDF record separator) is escaped. Same rule as the
 * desktop's single_line (compute/mfcompute/models.py).
 */
export function singleLine(text: string): string {
  // eslint-disable-next-line no-control-regex
  const flat = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").split(/\s+/).filter(Boolean).join(" ");
  return flat.startsWith("$$$$") ? `_${flat}` : flat;
}

/**
 * A molecule's name as kept: one line (singleLine) of at most MAX_NAME_LENGTH characters, a longer one
 * cut short with "…". Same rule as the desktop's molecule_name (compute/mfcompute/models.py), which
 * counts characters, not UTF-16 units.
 */
export function moleculeName(text: string): string {
  const flat = singleLine(text);
  const chars = Array.from(flat);
  return chars.length <= MAX_NAME_LENGTH ? flat : `${chars.slice(0, MAX_NAME_LENGTH - 1).join("").trimEnd()}…`;
}

const DESKTOP_ONLY_FORMATS = new Set(["xyz", "pdb", "inchi"]);

/** Most molecules read from one file or text, as on the desktop (security review F-13). */
export const MAX_RECORDS = 10_000;

function tooManyRecords(fmt: string): RpcFailure {
  return new RpcFailure(CHEMISTRY_ERROR, `The file has more than ${inEnglish(MAX_RECORDS)} molecules; split it into smaller files`,
    { code: "TOO_MANY_RECORDS", format: fmt, limit: MAX_RECORDS });
}

/** A data field of an SDF record (">  <NAME>", then its lines up to a blank line), as one line, or "". */
function sdfField(fields: string, field: string): string {
  const rows = fields.split(/\r?\n/);
  const start = rows.findIndex((row) => row.startsWith(">") && /<([^>]*)>/.exec(row)?.[1] === field);
  if (start < 0) return "";
  const value: string[] = [];
  for (const row of rows.slice(start + 1)) {
    if (!row.trim()) break;
    value.push(row);
  }
  return singleLine(value.join(" "));
}

/** A MOL record begins with three lines that may be empty. Copied text often has one too few or too many. */
function wholeHeader(record: string): string {
  const rows = record.split("\n");
  const counts = rows.slice(0, 9).flatMap((row, i) => (/V[23]000\s*$/.test(row) ? [i] : []));
  if (!counts.length || counts.includes(3)) return record;
  if (counts[0]! < 3) return "\n".repeat(3 - counts[0]!) + record;
  const surplus = counts[0]! - 3;
  return rows.slice(0, surplus).some((row) => row.trim()) ? record : rows.slice(surplus).join("\n");
}

export function parse(fmt: string, data: string, options: { charge?: number; embed3d?: boolean; name?: string } = {}): Molecule[] {
  const text = data.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const embed = options.embed3d ?? true;
  const name = options.name ?? "";
  if (!text.trim()) throw new RpcFailure(CHEMISTRY_ERROR, "No input data", { code: "EMPTY_INPUT" });
  if (DESKTOP_ONLY_FORMATS.has(fmt)) {
    throw new RpcFailure(CHEMISTRY_ERROR, `Opening ${fmt.toUpperCase()} files needs the MoleculeForge desktop app`, { code: "DESKTOP_ONLY", feature: "formats", format: fmt });
  }
  const out: Molecule[] = [];
  if (fmt === "sdf" || fmt === "mol") {
    const records = text.split(/^\$\$\$\$.*\n?/m).map(wholeHeader).filter((r) => r.includes("M  END"));
    if (records.length > MAX_RECORDS) throw tooManyRecords(fmt);
    for (const record of records) {
      const end = record.indexOf("M  END") + 6;
      const block = record.slice(0, end);
      const threeD = molfileAtoms(block).threeD && !block.split("\n").slice(4).every((l) => !/\S/.test(l.slice(20, 30)) || Number(l.slice(20, 30)) === 0);
      const given = stateMolfile(block, threeD);
      const parsed = parseWithLog(given);
      if (!parsed.ok) throw failure(parsed.errors, fmt.toUpperCase());
      const title = block.split("\n")[0]?.trim() ?? "";
      const molecule = withMol(parsed.mol, (mol) => finish(mol, title || name, embed, threeD, statedValences(block), { shown: shownIn(molfileAtoms(given).atoms, molfileBonds(given)) }));
      // The category a library export wrote (">  <CATEGORY>"); the library keeps it when it is one of its own.
      const category = Array.from(sdfField(record.slice(end), "CATEGORY")).slice(0, 64).join("");
      out.push(category ? { ...molecule, meta: { ...molecule.meta, category } } : molecule);
    }
    if (!out.length) throw new RpcFailure(CHEMISTRY_ERROR, "No molecules found in file", { code: "PARSE_FAILED", format: fmt });
  } else if (fmt === "smiles") {
    const entries = lines(text);
    if (entries.length > MAX_RECORDS) throw tooManyRecords(fmt);
    for (const line of entries) {
      const [smiles, ...rest] = line.split(/\s+/);
      const bracket = readSmiles(smiles!)?.atoms.map((a) => a.bracket);
      if (bracket) atMostAtoms(bracket.length); // RDKit's web build crashes on chains of some 5,000 atoms
      if (embed && bracket) canBeBuilt(bracket.length);
      const given = stateSmiles(smiles!);
      const parsed = parseWithLog(given, JSON.stringify({ removeHs: false }));
      if (!parsed.ok) throw failure(parsed.errors, "SMILES");
      out.push(withMol(parsed.mol, (mol) => finish(mol, rest.join(" ") || name, embed, false, bracket, statedArrangements(given, mol))));
    }
  } else {
    throw new RpcFailure(CHEMISTRY_ERROR, `Unsupported input format ${fmt}`, { code: "UNSUPPORTED_FORMAT", format: fmt });
  }
  return out;
}

/** As in xyz.py: a charge the second line of an XYZ file states. */
const STATED_CHARGE = /(?<![\p{L}\p{N}_.-])(?:total_)?charge\s*[=:]\s*"?[+-]?\d{1,2}(?![\d.])/iu;

/** The second line of an XYZ file, as in xyz.py: the name, and the charge unless it is 0, the name says nothing of the kind and
 *  the number of electrons is even. */
function xyzTitle(m: Molecule): string {
  const name = singleLine(m.name || m.id);
  const charge = m.atoms.reduce((sum, a) => sum + a.charge, 0);
  const odd = (m.atoms.reduce((sum, a) => sum + get(null, a.el).Z, 0) - charge) % 2 !== 0;
  return charge || odd || STATED_CHARGE.test(name) ? `${name} charge=${charge}` : name;
}

function pdbBlock(m: Molecule): string {
  const counts = new Map<string, number>();
  const rows = m.atoms.map((a, i) => {
    const n = (counts.get(a.el) ?? 0) + 1;
    counts.set(a.el, n);
    const atomName = `${a.el}${n}`.slice(0, 4);
    const name = a.el.length === 1 && atomName.length < 4 ? ` ${atomName.padEnd(3)}` : atomName.padEnd(4);
    const charge = a.charge ? `${Math.abs(a.charge)}${a.charge > 0 ? "+" : "-"}` : "  ";
    return `HETATM${String(i + 1).padStart(5)} ${name} UNL     1    ${a.x.toFixed(3).padStart(8)}${a.y.toFixed(3).padStart(8)}${a.z.toFixed(3).padStart(8)}  1.00  0.00          ${a.el.toUpperCase().padStart(2)}${charge}`;
  });
  const conect = m.atoms.map((_, i) => {
    const partners: number[] = [];
    for (const b of m.bonds) {
      if (b.a !== i && b.b !== i) continue;
      const other = b.a === i ? b.b : b.a;
      const times = b.order === "double" ? 2 : b.order === "triple" ? 3 : 1;
      for (let t = 0; t < times; t++) partners.push(other + 1);
    }
    const out: string[] = [];
    for (let k = 0; k < partners.length; k += 4) {
      out.push(`CONECT${String(i + 1).padStart(5)}${partners.slice(k, k + 4).map((p) => String(p).padStart(5)).join("")}`);
    }
    return out.join("\n");
  });
  return [`COMPND    ${singleLine(m.name || m.id)}`, ...rows, ...conect.filter(Boolean), "END", ""].join("\n");
}

export function write(fmt: string, molecules: Molecule[]): string {
  if (!molecules.length) throw new RpcFailure(CHEMISTRY_ERROR, "Nothing to export", { code: "EMPTY_INPUT" });
  if (fmt === "sdf" || fmt === "mol") {
    let buf = "";
    for (const molecule of fmt === "sdf" ? molecules : molecules.slice(0, 1)) {
      buf += withMol(toRDKitStrict(molecule), (mol) => {
        mol.set_prop("_Name", singleLine(molecule.name || molecule.id));
        let block = mol.get_num_atoms() > 999 ? mol.get_v3Kmolblock() : mol.get_molblock();
        if (!block.endsWith("\n")) block += "\n";
        if (fmt === "sdf") {
          const named = annotate(molecule, mol).meta; // of the structure written: what it was opened with may since have been edited
          for (const key of ["smiles", "inchikey", "category"] as const) {
            const value = singleLine(String(named[key] ?? ""));
            if (value) block += `>  <${key.toUpperCase()}>\n${value}\n\n`;
          }
          block += "$$$$\n";
        }
        return block;
      });
    }
    return buf;
  }
  if (fmt === "smiles") {
    return molecules.map((m) => withMol(toRDKitStrict(m), (mol) => `${canonicalSmiles(mol)} ${singleLine(m.name)}`.trimEnd() + "\n")).join("");
  }
  if (fmt === "inchi") {
    return molecules.map((m) => {
      const { inchi } = withMol(toRDKitStrict(m), (mol) => inchiOf(mol, ""));
      if (!inchi) throw new RpcFailure(CHEMISTRY_ERROR, `InChI covers at most ${inEnglish(INCHI_LIMIT)} atoms`, { code: "INCHI_TOO_LARGE", limit: INCHI_LIMIT });
      return inchi + "\n";
    }).join("");
  }
  if (fmt === "xyz") {
    return molecules
      .map((m) => `${m.atoms.length}\n${xyzTitle(m)}\n${m.atoms.map((a) => `${a.el.padEnd(3)}${a.x.toFixed(8).padStart(15)}${a.y.toFixed(8).padStart(15)}${a.z.toFixed(8).padStart(15)}`).join("\n")}\n`)
      .join("");
  }
  if (fmt === "pdb") return molecules.map(pdbBlock).join("");
  throw new RpcFailure(CHEMISTRY_ERROR, `Unsupported output format ${fmt}`, { code: "UNSUPPORTED_FORMAT", format: fmt });
}

export { isThreeD, isWedgeSketch };
