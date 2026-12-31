/**
 * OpenChemLib (BSD-3-Clause) supplies what RDKit's WebAssembly build lacks: 3D conformers and the
 * MMFF94/MMFF94s force fields. Molecules are handed over with every hydrogen explicit and with
 * heavy atoms first, because OpenChemLib moves hydrogens to the end of its atom list; the index
 * maps below translate between the two orders.
 */
import * as OCL from "openchemlib";
import { ringsFollow } from "./embed";
import { twoAtoms } from "./reference";
import { crowded, inLine, lonePairShape, openCarbon, ownAngle, tears, toGraph, trigonal, unsaturatedSilicon, type Graph } from "./shapes";
import {
  BESIDE_THREE, BETWEEN_DOUBLE, IN_ARYNE, IN_THREE, MMFF_ANGLES, MMFF_BONDS, MMFF_TORSIONS, NITRONATE, ON_FOUR, ON_SILICON, SYMBOLS, THIOCYANATE, YLIDES,
} from "./tables.generated";
import { chainsOf, restOf, turnedTo, twistEnergy, type Chain } from "./torsions";
import { add, cross, norm, perpendicular, scale, sub, unit, type Vec3 } from "./vectors";

declare module "openchemlib" {
  /** What the force fields set up from now on take for MMFF94's rest lengths (Å) and angles (°), by the indices of their atoms
   * ("0,1", "0,1,2", either way round). A bond is as much stiffer as MMFF94's rule for that has it. `springs`: those that hold a bond
   * besides, by where they set in (Å) and their force (kcal/mol/Å²). ui/vite.config.ts adds this. */
  export function setRests(bonds: Map<string, number>, angles: Map<string, number>, springs: Map<string, [from: number, spring: number]>): void;
}

type OclMolecule = InstanceType<typeof OCL.Molecule>;

interface NodeModules {
  "node:fs": { readFileSync(path: string, encoding: "utf8"): string };
  "node:module": { createRequire(from: string): { resolve(name: string): string } };
}
type NodeProcess = { versions?: { node?: string }; getBuiltinModule<K extends keyof NodeModules>(name: K): NodeModules[K] };

/** OpenChemLib's resources.json: in Node from the package, in the browser the copy the build emits for the library. */
async function resources(): Promise<string> {
  const process = (globalThis as { process?: NodeProcess }).process;
  if (process?.versions?.node) {
    const library = process.getBuiltinModule("node:module").createRequire(import.meta.url).resolve("openchemlib");
    return process.getBuiltinModule("node:fs").readFileSync(library.replace(/[^/\\]+$/, "resources.json"), "utf8");
  }
  const response = await fetch(new URL("../../../node_modules/openchemlib/dist/resources.json", import.meta.url));
  if (!response.ok) throw new Error(`could not load the force field's tables (${response.status})`);
  return response.text();
}

const TABLES = "/resources/forcefield/mmff94/";

/** The rows that MMFF94's tables lack or that take the place of theirs, and the columns OpenChemLib's binary search goes by: the
 * first of them are what a row is for. */
const OWN: { files: string[]; rows: number[][]; search: number[] }[] = [
  { files: ["bond.csv"], rows: MMFF_BONDS, search: [1, 2, 0] },
  { files: ["angle.csv"], rows: MMFF_ANGLES, search: [2, 1, 3, 0] },
  { files: ["torsion.csv", "94s/torsion.csv", "94s/torsionPlus.csv"], rows: MMFF_TORSIONS, search: [2, 3, 1, 4, 0] },
];

/** A table with these rows in it, in the order the search needs. */
export function completed(csv: string, own: number[][], search: number[]): string {
  const [, columns, ...lines] = csv.trim().split("\n");
  const key = (row: number[]) => search.map((column) => row[column]).join();
  const rows = new Map([...lines.map((line) => line.split(",").map(Number)), ...own].map((row) => [key(row), row]));
  const sorted = [...rows.values()].sort((p, q) => search.reduce((order, column) => order || p[column]! - q[column]!, 0));
  return [sorted.length, columns, ...sorted.map((row) => row.join(","))].join("\n") + "\n";
}

/** OpenChemLib's tables with the rows of ours. */
export function completeTables(tables: Record<string, string>): Record<string, string> {
  const ours = OWN.flatMap(({ files, rows, search }) => files.map((file) => [TABLES + file, completed(tables[TABLES + file]!, rows, search)]));
  return { ...tables, ...Object.fromEntries(ours) };
}

let ready: Promise<void> | null = null;

/** Register OpenChemLib's force-field and torsion tables. */
export function loadOCL(): Promise<void> {
  ready ??= resources().then((text) => {
    OCL.Resources.register(completeTables(JSON.parse(text) as Record<string, string>));
  });
  return ready;
}

export type { Vec3 };

export interface OclAtom {
  z: number;
  charge: number;
  isotope: number;
  pos: Vec3;
}

export interface OclBond {
  a: number;
  b: number;
  /** Kekulé order: 1, 2 or 3. */
  order: number;
}

export interface OclBuild {
  mol: OclMolecule;
  /** input atom index -> OpenChemLib atom index */
  toOcl: number[];
  /** Whether MMFF94 knows the shape of every atom it has a type for: it takes the sulfur of SF₄ for a sulfate's, that of SO₃
   * for a sulfoxide's and the carbon of a methyl anion for an alkene's. */
  shaped: boolean;
  graph: Graph;
  /** Double bonds one after the other, whose ends MMFF94 does not hold (torsions.ts). */
  chains: Chain[];
  rests: Rests;
}

/** Where bonds (Å) and angles (°) rest that MMFF94 has wrong, by the indices of their atoms in OpenChemLib. */
interface Rests {
  bonds: Map<string, number>;
  angles: Map<string, number>;
  springs: Map<string, [from: number, spring: number]>;
}

const orderOf = (g: Graph, i: number, j: number) => g.near[i]!.find((b) => b.atom === j)?.order ?? 0;

/** What MMFF94 has wrong, by the rules of the desktop engine (compute/mfcompute/sim/mmff.py, which says why). */
function restsOf(g: Graph, toOcl: number[], mol: OclMolecule): Rests {
  const bondOf = (i: number, j: number) => mol.getBond(toOcl[i]!, toOcl[j]!);
  const inOneRing = (bond: number) => {
    const rings = mol.getRingSet();
    return [...new Array(rings.getSize()).keys()].filter((r) => rings.isBondMember(r, bond)).length === 1;
  };
  const rests: Rests = { bonds: new Map(), angles: new Map(), springs: new Map() };
  const both = <T>(at: Map<string, T>, atoms: number[], value: T | undefined) => {
    if (value === undefined) return;
    const keys = atoms.map((i) => toOcl[i]!);
    at.set(keys.join(), value);
    at.set([...keys].reverse().join(), value);
  };
  const symbols = (...atoms: number[]) => atoms.map((i) => ({ 6: "C", 7: "N" })[g.z[i]!] ?? "?").sort().join("");
  if (g.z.length === 2 && g.near[0]!.length && g.charge[0]! + g.charge[1]! === 0) both(rests.bonds, [0, 1], twoAtoms(SYMBOLS[g.z[0]!]!, SYMBOLS[g.z[1]!]!));
  for (const [j, near] of g.near.entries()) {
    if (near.length < 4) near.forEach(({ atom: a }, k) => near.slice(k + 1).forEach(({ atom: b }) => both(rests.angles, [a, j, b], ownAngle(g, j, a, b) ?? undefined)));
    if (g.z[j] !== 6) continue;
    for (const { atom } of near) if (g.z[atom] === 14) both(rests.springs, [j, atom], ON_SILICON);
    const pairs = near.flatMap((p, k) => near.slice(k + 1).map((q) => [p.atom, q.atom] as const));
    const inThree = new Set(pairs.filter(([p, q]) => orderOf(g, p, q)).flat());
    for (const { atom, order } of near) if (!inThree.has(atom) && !mol.isAromaticBond(bondOf(j, atom))) both(rests.bonds, [j, atom], ownLength(g, j, atom, order));
    if (!inThree.size) continue;
    if (near.length === 3 && (g.charge[j]! > 0 || near.some((b) => b.order === 2))) {
      for (const [p, q] of pairs) if (inThree.has(p) !== inThree.has(q)) both(rests.angles, [p, j, q], BESIDE_THREE);
    }
    for (const [p, q] of near.length === 4 ? pairs : []) {
      if (orderOf(g, p, q) !== 2) continue;
      for (const [a, b, kind] of [[p, q, "="], [j, p, symbols(j, p)], [j, q, symbols(j, q)]] as const) both(rests.bonds, [a, b], IN_THREE[`${symbols(p, q)}|${kind}`]);
    }
  }
  for (const ring of arynes(g)) {
    ring.forEach((i, k) => {
      const next = ring[(k + 1) % ring.length]!;
      if (g.z[i] === 6 && g.z[next] === 6 && inOneRing(bondOf(i, next))) both(rests.bonds, [i, next], IN_ARYNE[[0, 1, 2, 2, 2, 1][k]!]);
    });
  }
  for (const [n, near] of g.near.entries()) {
    const carbon = near.find((b) => g.z[b.atom] === 6 && b.order === 2);
    const oxygens = near.filter((b) => g.z[b.atom] === 8 && b.order === 1 && g.charge[b.atom] === -1);
    if (g.z[n] !== 7 || near.length !== 3 || !carbon || oxygens.length !== 2) continue;
    both(rests.bonds, [n, carbon.atom], NITRONATE.C);
    for (const { atom } of oxygens) both(rests.bonds, [n, atom], NITRONATE.O);
  }
  return rests;
}

/** The length of the bond of a carbon atom to one that is as heavy or heavier, if their types are those of another bond's too. */
function ownLength(g: Graph, a: number, b: number, order: number): number | undefined {
  const [p, q] = [g.near[a]!, g.near[b]!];
  if (p.length === 3) {
    const ylide = YLIDES[`${{ 15: "P", 16: "S" }[g.z[b]!] ?? ""}${q.length}`];
    if (!ylide || (order !== 2 && !(g.charge[a] === -1 && g.charge[b] === 1))) return undefined;
    return ylide[p.some((n) => n.atom !== b && g.z[n.atom] === 6 && g.near[n.atom]!.some((further) => further.order > 1)) ? 1 : 0];
  }
  if (p.length === 4 && g.z[b] === 53) {
    const around = p.map((n) => g.near[n.atom]!.map((further) => further.atom).filter((atom) => atom !== a));
    const inThree = p.some((n, k) => around[k]!.some((atom) => atom !== n.atom && p.some((other) => other.atom === atom)));
    const ringsOfFour = around.flatMap((one, k) => around.slice(k + 1).flatMap((other) => one.filter((atom) => other.includes(atom)))).length;
    return !inThree && ringsOfFour === 1 ? ON_FOUR : undefined;
  }
  if (p.length !== 2) return undefined;
  if (g.z[b] === 6) return q.length === 2 && order === 2 ? BETWEEN_DOUBLE : undefined;
  const ion = p.some((end) => g.charge[end.atom]! < 0 && g.near[end.atom]!.length === 1);
  return g.z[b] === 16 && q.length === 1 && ion ? THIOCYANATE : undefined;
}

/** The rings of benzynes, however they are drawn: six unsaturated atoms, of which the first two alone have no further neighbour. */
function arynes(g: Graph): number[][] {
  const sharp = (i: number) => g.z[i] === 6 && g.near[i]!.length === 2;
  const rings: number[][] = [];
  const grow = (path: number[]) => {
    if (path.length < 6) {
      for (const { atom } of g.near[path.at(-1)!]!) if (!sharp(atom) && !path.includes(atom)) grow([...path, atom]);
      return;
    }
    const inside = (k: number) => orderOf(g, path[k]!, path[(k + 1) % 6]!);
    if (inside(5) && path.every((_, k) => inside(k) > 1 || inside((k + 5) % 6) > 1)) rings.push(path);
  };
  for (const [i, near] of g.near.entries()) for (const { atom } of near) if (i < atom && sharp(i) && sharp(atom)) grow([i, atom]);
  return rings;
}

const BOND_TYPE = () => [OCL.Molecule.cBondTypeSingle, OCL.Molecule.cBondTypeSingle, OCL.Molecule.cBondTypeDouble, OCL.Molecule.cBondTypeTriple];

export function build(atoms: OclAtom[], bonds: OclBond[]): OclBuild {
  const mol = new OCL.Molecule(atoms.length, bonds.length);
  const order = [...atoms.keys()].sort((i, j) => Number(atoms[i]!.z === 1) - Number(atoms[j]!.z === 1) || i - j);
  const toOcl = new Array<number>(atoms.length);
  for (const i of order) {
    const a = atoms[i]!;
    const k = mol.addAtom(a.z);
    toOcl[i] = k;
    mol.setAtomX(k, a.pos[0]);
    mol.setAtomY(k, a.pos[1]);
    mol.setAtomZ(k, a.pos[2]);
    if (a.charge) mol.setAtomCharge(k, a.charge);
    if (a.isotope) mol.setAtomMass(k, a.isotope);
  }
  const types = BOND_TYPE();
  for (const b of bonds) {
    const k = mol.addBond(toOcl[b.a]!, toOcl[b.b]!);
    mol.setBondType(k, types[b.order] ?? OCL.Molecule.cBondTypeSingle);
  }
  closeValences(mol);
  const graph = toGraph(atoms, bonds);
  const odd = [crowded, lonePairShape, trigonal, tears, inLine, unsaturatedSilicon];
  const shaped = atoms.every((_, i) => !odd.some((isOdd) => isOdd(graph, i)) && (mol.isAromaticAtom(toOcl[i]!) || !openCarbon(graph, i)));
  hideLargeRings(mol);
  return { mol, toOcl, shaped, graph, chains: chainsOf(graph), rests: restsOf(graph, toOcl, mol) };
}

/** OpenChemLib takes the seven-membered ring of an azulene for aromatic, where MMFF94 has aromatic rings of five and six atoms
 * only, and gives two bonds of the ten 1.54 Å. It asks each atom of a ring whether it can be part of an aromatic one: an atom
 * with a list of elements to choose from cannot where none of them can. */
function hideLargeRings(mol: OclMolecule): void {
  const rings = mol.getRingSet();
  const aromatic = [...new Array(rings.getSize()).keys()].filter((r) => rings.isAromatic(r));
  const shared = (r: number, atom: number) => aromatic.some((other) => other !== r && rings.isAtomMember(other, atom));
  const hidden = aromatic.flatMap((r) => {
    const atoms = rings.getRingSize(r) > 6 ? rings.getRingAtoms(r) : [];
    return atoms.some((atom) => shared(r, atom)) ? atoms.filter((atom) => !shared(r, atom)).slice(0, 1) : [];
  });
  if (!hidden.length) return; // the list makes OpenChemLib take the molecule for a pattern to search for, with no other effect
  for (const atom of hidden) mol.setAtomList(atom, [9, 17], false);
  mol.ensureHelperArrays(OCL.Molecule.cHelperRings);
}

/** Say of every atom with an open valence that it is meant: OpenChemLib fills them with hydrogens, and its MMFF94 refuses a
 * molecule with any missing. */
export function closeValences(mol: OclMolecule): void {
  mol.ensureHelperArrays(OCL.Molecule.cHelperRings);
  for (let k = 0; k < mol.getAllAtoms(); k++) {
    const open = () => mol.getImplicitHydrogens(k) > 0 || mol.getFreeValence(k) < 0;
    if (!open()) continue;
    const used = mol.getOccupiedValence(k);
    mol.setAtomAbnormalValence(k, used);
    if (open()) mol.setAtomAbnormalValence(k, 2 * used - mol.getMaxValence(k)); // it allows a charged atom more or less
  }
  mol.ensureHelperArrays(OCL.Molecule.cHelperRings);
}

export function positions(b: OclBuild): Vec3[] {
  return b.toOcl.map((k) => [b.mol.getAtomX(k), b.mol.getAtomY(k), b.mol.getAtomZ(k)]);
}

export function setPositions(b: OclBuild, pos: Vec3[]): void {
  pos.forEach(([x, y, z], i) => {
    const k = b.toOcl[i]!;
    b.mol.setAtomX(k, x);
    b.mol.setAtomY(k, y);
    b.mol.setAtomZ(k, z);
  });
}

export type Variant = "MMFF94" | "MMFF94s";

/**
 * The gradient tolerances a minimisation runs to in turn (descend). A run that converges hands its
 * geometry to the next, so one that fails loses only its own work. The loose first rung clears
 * clashes cheaply and gives a live view its first frame; the last is RDKit's default force
 * tolerance, the one the desktop engine minimises to.
 */
export const GRADIENT_TOLERANCES = [1, 1e-2, 1e-4] as const;

/**
 * Of a molecule with more atoms than LARGE, what is opened or being edited is only minimised to where no force exceeds these,
 * in kcal/mol/Å (ForceField.settle). Its bonds are then within 0.015 Å of those at the minimum and its angles on average within
 * 1°. The minimum itself would take minutes to reach: a step of OpenChemLib's minimiser takes a time that grows with the square
 * of the number of atoms, and the number of steps grows as well.
 */
export const LARGE = 150;
export const ROUGHLY = [30, 6] as const;
/** Å, see ForceField.settle. */
const ASIDE = 100;

/** Iterations enough for a run to converge, which otherwise is lost (ForceField.minimise). */
export const enough = (atoms: number): number => Math.max(500, 10 * atoms);

export class ForceField {
  private ff: InstanceType<typeof OCL.ForceFieldMMFF94>;

  constructor(
    readonly built: OclBuild,
    readonly variant: Variant,
  ) {
    this.ff = this.start();
  }

  private start(): InstanceType<typeof OCL.ForceFieldMMFF94> {
    OCL.setRests(this.built.rests.bonds, this.built.rests.angles, this.built.rests.springs);
    // Throws when MMFF has no atom type for some atom (e.g. most metals).
    return new OCL.ForceFieldMMFF94(this.built.mol, this.variant === "MMFF94s" ? OCL.ForceFieldMMFF94.MMFF94S : OCL.ForceFieldMMFF94.MMFF94);
  }

  /** The energy at the minimiser's positions: the molecule's when new and after a converged run. */
  energy(): number {
    return this.ff.getTotalEnergy() + (this.built.chains.length ? twistEnergy(this.built.chains, positions(this.built)) : 0);
  }

  /**
   * One run of OpenChemLib's BFGS minimiser (a port of RDKit's): at most `maxIts` iterations, to
   * the relative gradient tolerance `gradTol`. Returns 0 when it converged, 1 when it ran out of
   * iterations and 2 when its line search failed. Unlike RDKit's, every run starts from the
   * molecule's coordinates and writes its result back only when it converged: after 1 or 2 the
   * molecule is where it was, so a run cannot be continued in chunks, and energy() then describes
   * the abandoned positions rather than the molecule. The ends of an allene and its like, which the run leaves anywhere, are
   * turned back to where they rest.
   */
  minimise(maxIts: number, gradTol: number): number {
    const { chains, graph } = this.built;
    const rests = chains.length ? chains.map((chain) => restOf(chain, positions(this.built))) : [];
    const code = this.ff.minimise({ maxIts, gradTol });
    if (code !== 0 || !chains.length) return code;
    const inRings = chains.filter((chain) => !chain.end);
    let at = chains.reduce((now, chain, k) => (chain.end ? turnedTo(chain, now, rests[k]!) : now), positions(this.built));
    if (inRings.length) at = ringsFollow(graph, at, inRings, rests.filter((_, k) => !chains[k]!.end));
    setPositions(this.built, at);
    this.ff = this.start();
    return code;
  }

  /**
   * One run as well, to where no atom feels a force of more than about `force` kcal/mol/Å. OpenChemLib's tolerance is on the
   * force times the atom's coordinate, over the energy, and so tells little of the forces near the origin or in a strained
   * molecule: the run is made where all coordinates are much the same.
   */
  settle(maxIts: number, force: number): number {
    const at = positions(this.built);
    const by = [0, 1, 2].map((k) => ASIDE - at.reduce((sum, p) => sum + p[k]!, 0) / at.length) as Vec3;
    setPositions(this.built, at.map((p) => add(p, by)));
    const code = this.minimise(maxIts, (10 * force) / Math.max(1, this.energy() / 10));
    setPositions(this.built, code === 0 ? positions(this.built).map((p) => sub(p, by)) : at);
    return code;
  }
}

/** Reruns that may be spent rescuing the progress of failed runs (see descend). */
const MAX_RESCUES = 2;
/** The least energy gain, in kcal/mol, worth a rescue: well below thermal energy (RT ≈ 0.6). */
const RESCUE_GAIN = 0.01;

/**
 * Minimise down GRADIENT_TOLERANCES or ROUGHLY, one run (of at most `maxIts` iterations) per step of the
 * iteration, so the caller can yield, check for cancellation and stream a frame in between; the
 * return value is the last run's code (0 when the tightest tolerance was reached).
 *
 * A failed run's work need not be lost. Its path does not depend on the tolerance, and the energy
 * only falls along it, so a rerun to a looser tolerance (halfway, on a log scale, to the last one
 * reached) retraces the path and converges, written back, at the first point that meets it; the
 * failed tolerance is then tried again from there. Such a rescue is made only when the failed run
 * got at least RESCUE_GAIN lower than the molecule, and at most MAX_RESCUES times.
 */
export function* descend(ff: ForceField, maxIts: number, roughly = false): Generator<{ tolerance: number; code: number }, number, void> {
  const pending: number[] = [...(roughly ? ROUGHLY : GRADIENT_TOLERANCES)];
  let reached: number | null = null;
  let energy = ff.energy(); // the molecule's (the force field is new)
  let rescues = 0;
  let code = 0;
  while (pending.length) {
    const tolerance = pending[0]!;
    code = roughly ? ff.settle(maxIts, tolerance) : ff.minimise(maxIts, tolerance);
    yield { tolerance, code };
    if (code === 0) {
      reached = tolerance;
      energy = ff.energy();
      pending.shift();
      continue;
    }
    // energy() is now that of the failed run's last point, the lowest on its path.
    if (rescues === MAX_RESCUES || !(energy - ff.energy() >= RESCUE_GAIN)) break;
    rescues += 1;
    pending.unshift(reached === null ? tolerance * 10 : Math.sqrt(reached * tolerance));
  }
  return code;
}

/** descend() without pauses. */
export function minimiseFully(ff: ForceField, maxIts: number): number {
  const runs = descend(ff, maxIts);
  for (;;) {
    const run = runs.next();
    if (run.done) return run.value;
  }
}

/**
 * Whether MMFF has a type for every atom of the structure. Only the typing decides: the energy at
 * the coordinates given may be NaN where they are placeholders (a flat drawing's atoms all at the
 * origin, before 3D coordinates exist) or where an angle is exactly linear.
 */
export function mmffCovers(b: OclBuild, variant: Variant = "MMFF94"): boolean {
  if (!b.shaped) return false;
  try {
    return new ForceField(b, variant).variant === variant; // the constructor throws for an untyped atom
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------------------------

/**
 * Starting positions for hydrogens added to an atom: spread away from its existing bonds at
 * roughly tetrahedral angles. They only seed the force field, which then places them properly
 * (RDKit's AddHs(addCoords=True) plays the same role in the desktop engine).
 */
export function hydrogenPositions(center: Vec3, neighbours: Vec3[], count: number, length = 1.05): Vec3[] {
  if (count <= 0) return [];
  const dirs = neighbours.map((p) => unit(sub(p, center)));
  let base: Vec3;
  if (!dirs.length) base = [0, 0, 1];
  else {
    const sum = dirs.reduce(add, [0, 0, 0] as Vec3);
    base = norm(sum) > 1e-3 ? unit(scale(sum, -1)) : perpendicular(dirs[0]!);
  }
  if (count === 1 && dirs.length) return [add(center, scale(base, length))];
  const u = perpendicular(base);
  const v = cross(base, u);
  const cone = dirs.length === 0 ? (count === 1 ? 0 : (109.47 * Math.PI) / 180 / 2 + 0.6) : (70.5 * Math.PI) / 180;
  const out: Vec3[] = [];
  for (let k = 0; k < count; k++) {
    const phi = (2 * Math.PI * k) / count + 0.137;
    const around = add(scale(u, Math.cos(phi)), scale(v, Math.sin(phi)));
    const dir = unit(add(scale(base, Math.cos(cone)), scale(around, Math.sin(cone))));
    out.push(add(center, scale(dir, length)));
  }
  return out;
}
