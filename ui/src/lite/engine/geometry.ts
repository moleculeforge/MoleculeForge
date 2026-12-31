/**
 * One-click structure repair (chem.repairGeometry), live relaxation (chem.relax) and geometric
 * analysis: a port of compute/mfcompute/chem/geometry.py. Lite runs the same pipeline with the
 * MMFF94 force field (OpenChemLib); the GFN2-xTB and B3LYP refinements of the desktop app are
 * listed in the report as skipped.
 */
import type { Molecule } from "@/ipc/schema";
import { flatLonePairs, fused, saturatedRings, toChairs, undecided } from "./conformers";
import { annotate, drawingOf, embedDrawing, heldFlat, moleculeFromExplicit, toRDKitStereo, toRDKitStrict, withExplicitHydrogens, EMBED_SEED, LARGEST_BUILT, type ExplicitH } from "./convert";
import { asDrawn, rules } from "./embed";
import { CHEMISTRY_ERROR, RpcFailure } from "./errors";
import { formsCompared, generate, settleBy } from "./generate";
import type { JobContext } from "./jobs";
import { build, descend, ForceField, GRADIENT_TOLERANCES, LARGE, mmffCovers, positions, ROUGHLY, setPositions, type Variant, type Vec3 } from "./ocl";
import { isThreeD, perceive, pyRound, unlessCrashed, withMol, type Perception } from "./rdkit";
import { isMetal } from "./elements";
import { ANGLE_MARGIN, angleReference, BOND_MARGIN, twoDoubles, typeOfBond, vseprClass, type BondRef, type Neighbour } from "./reference";
import { electronPairs, expectedBond, misshapen, toGraph, type Graph } from "./shapes";
import { VSEPR_ANGLES } from "./tables.generated";
import { detect, geometryIssues, validate } from "./validate";
import { say } from "./progress";
import { breakSymmetry, closePairs, dihedral, dot, jumbled, laidOn, norm, sub, superpose } from "./vectors";

const OPTIMAL_RMSD = 0.005;
const OPTIMAL_DE = 0.05;
const MAX_LISTED_CHANGES = 2000;
const OVERLAPS = new Set<string>(["ATOMS_OVERLAP", "CLASH"]);
const HYBRID_STERIC: Record<string, number> = { sp: 2, sp2: 3, sp3: 4, sp3d: 5, sp3d2: 6 };

/**
 * The methods a Lite repair report names, in English, by key. Each methods entry carries
 * `methodKey` and, for its details, `detailsKey` with `detailsParams`, so the interface shows them
 * in the reader's language (common.json repair.methodName.<key>, repair.details.<key>); a test
 * keeps both in step. Mirrors METHOD_NAMES and DETAILS in compute/mfcompute/chem/geometry.py.
 */
export const METHOD_NAMES: Record<string, string> = {
  sanitize: "RDKit sanitisation + MoleculeForge minimal-fix rules",
  perceive: "RDKit hybridisation + VSEPR (Gillespie) domain counting",
  refineDesktop: "GFN2-xTB or B3LYP",
  oclEmbed: "OpenChemLib conformer generator + MMFF94s",
};
type DetailParams = Record<string, string | number | boolean>;
const countOf = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
export const DETAILS: Record<string, (p: DetailParams) => string> = {
  corrections: (p) => countOf(Number(p["count"]), "automatic correction"),
  seed: (p) => `random seed ${p["seed"]}`,
  lowestForm: (p) => `lowest in energy of up to ${countOf(Number(p["count"]), "structure")}, random seed ${p["seed"]}`,
  convergence: (p) => (p["converged"] ? "converged" : "not converged"),
  isomerLost: () => "not used: its forces turn a double bond or a stereocentre over",
  desktopOnly: () => "skipped: available in the MoleculeForge desktop app",
};
/** Why a repair could not run, by key (common.json repair.reason.<key>). */
export const REASONS: Record<string, string> = {
  noMmff: "MMFF94 lacks parameters for some atoms in this structure. The MoleculeForge desktop app repairs it with UFF or GFN2-xTB.",
};

interface MethodEntry {
  stage: string;
  method: string;
  details: string;
  methodKey?: string;
  detailsKey?: string;
  detailsParams?: DetailParams;
}

/** One methods-list entry: `name` is a METHOD_NAMES key; `method` a proper name shown as it is (MMFF94s). */
function methodEntry(stage: string, by: { name?: string; method?: string }, details?: [string, DetailParams]): MethodEntry {
  const entry: MethodEntry = { stage, method: by.name ? METHOD_NAMES[by.name]! : String(by.method), details: "" };
  if (by.name) entry.methodKey = by.name;
  if (details) Object.assign(entry, { details: DETAILS[details[0]]!(details[1]), detailsKey: details[0], detailsParams: details[1] });
  return entry;
}

// ---------------------------------------------------------------------------
// Measurement
// ---------------------------------------------------------------------------

const deg = (rad: number) => (rad * 180) / Math.PI;

function angle(a: Vec3, b: Vec3, c: Vec3): number {
  const u = sub(a, b);
  const v = sub(c, b);
  const cos = dot(u, v) / (norm(u) * norm(v) + 1e-12);
  return deg(Math.acos(Math.max(-1, Math.min(1, cos))));
}

export interface Measured {
  atoms: number[];
  elements: string[];
  value: number;
  order?: string;
}

export interface Measurements {
  bonds: Measured[];
  angles: Measured[];
  dihedrals: Measured[];
}

/** Bonds, angles and dihedrals. `orders` gives each bond's order (perceived aromaticity) when known. */
export function measure(m: Molecule, orders?: string[]): Measurements {
  const pos: Vec3[] = m.atoms.map((a) => [a.x, a.y, a.z]);
  const symbols = m.atoms.map((a) => a.el);
  const neighbours = m.atoms.map(() => [] as number[]);
  for (const b of m.bonds) {
    neighbours[b.a]!.push(b.b);
    neighbours[b.b]!.push(b.a);
  }
  const bonds: Measured[] = m.bonds.map((b, i) => ({
    atoms: [b.a, b.b], elements: [symbols[b.a]!, symbols[b.b]!], order: orders?.[i] ?? b.order, value: norm(sub(pos[b.a]!, pos[b.b]!)),
  }));
  const angles: Measured[] = [];
  m.atoms.forEach((_, j) => {
    const nbrs = [...neighbours[j]!].sort((x, y) => x - y);
    for (let x = 0; x < nbrs.length; x++)
      for (let y = x + 1; y < nbrs.length; y++) {
        const i = nbrs[x]!;
        const k = nbrs[y]!;
        angles.push({ atoms: [i, j, k], elements: [symbols[i]!, symbols[j]!, symbols[k]!], value: angle(pos[i]!, pos[j]!, pos[k]!) });
      }
  });
  const dihedrals: Measured[] = [];
  for (const b of m.bonds) {
    const j = b.a;
    const k = b.b;
    for (const i of neighbours[j]!) {
      if (i === k) continue;
      for (const l of neighbours[k]!) {
        if (l === j || l === i) continue;
        dihedrals.push({ atoms: [i, j, k, l], elements: [symbols[i]!, symbols[j]!, symbols[k]!, symbols[l]!], value: dihedral(pos[i]!, pos[j]!, pos[k]!, pos[l]!) });
      }
    }
  }
  return { bonds, angles, dihedrals };
}

export interface HybridRow {
  atom: number;
  element: string;
  hybridization: string;
  stericNumber: number | null;
  sigmaBonds: number;
  lonePairs: number;
  vsepr: string | null;
  idealAngle: number | null;
  aromatic: boolean;
  smallestRing: number | null;
}

const graphOf = (m: Molecule, perception: Perception): Graph =>
  toGraph(perception.atoms, m.bonds.map((b, k) => ({ a: b.a, b: b.b, order: perception.kekule[k] ?? 1 })), perception.rings);

/**
 * RDKit's hybridisation, but for three kinds of atom it has as others: a carbon with an unpaired electron is flat (CH₃, benzyl;
 * CF₃ is a pyramid), and so is a nitrogen or an oxygen whose lone pair fills an empty orbital beside it (`flat`: borazine). The
 * phosphorus of a phosphole is a pyramid, though its ring counts as aromatic.
 */
function hybridization(g: Graph, { atoms }: Perception, flat: Set<number>, i: number): string {
  const { z, radicals, hybridization: by } = atoms[i]!;
  const near = g.near[i]!;
  if (by === "sp3") {
    const radical = z === 6 && near.length === 3 && radicals === 1 && near.filter((n) => [7, 8, 9, 17].includes(g.z[n.atom]!)).length < 2;
    return radical || ((z === 7 || z === 8) && flat.has(i)) ? "sp2" : by;
  }
  return by === "sp2" && (z === 15 || z === 33) && near.length === 3 && electronPairs(g, i) === 4 ? "sp3" : by;
}

/** Hybridisation, steric number, lone pairs and VSEPR class for every heavy atom (no class for a metal or a terminal atom). */
export function perceiveHybridization(m: Molecule, perception: Perception): HybridRow[] {
  const graph = graphOf(m, perception);
  const flat = flatLonePairs(graph, perception.atoms.map((a) => a.hybridization));
  const degree = new Array<number>(m.atoms.length).fill(0);
  for (const b of m.bonds) {
    degree[b.a]! += 1;
    degree[b.b]! += 1;
  }
  const rows: HybridRow[] = [];
  m.atoms.forEach((atom, i) => {
    const p = perception.atoms[i]!;
    if (p.z === 1) return;
    const sigma = degree[i]!;
    const hybrid = hybridization(graph, perception, flat, i);
    const steric = HYBRID_STERIC[hybrid] ?? null;
    const lonePairs = steric !== null ? Math.max(0, steric - sigma) : 0;
    const vclass = sigma >= 2 && !isMetal(atom.el) ? vseprClass(sigma, lonePairs) : null;
    const ideal = vclass ? VSEPR_ANGLES[vclass] : undefined;
    rows.push({
      atom: i, element: atom.el, hybridization: hybrid || "unspecified", stericNumber: steric, sigmaBonds: sigma,
      lonePairs, vsepr: vclass, idealAngle: ideal ? ideal[0] : null, aromatic: p.aromatic, smallestRing: p.smallestRing || null,
    });
  });
  return rows;
}

/** The root-mean-square distance between two sets of points laid on each other as well as a rotation can. */
export function kabschRmsd(a: Vec3[], b: Vec3[]): number {
  const n = Math.min(a.length, b.length);
  return n ? Math.sqrt(superpose(a.slice(0, n), b.slice(0, n)).left / n) : 0;
}

/** Whether a structure's coordinates are a flat drawing's, no structure at all, or give some atom nothing like its shape. */
const unshaped = (m: Molecule, explicit: ExplicitH, perception: Perception): boolean => {
  const at = m.atoms.map((a): Vec3 => [a.x, a.y, a.z]);
  return heldFlat(m, explicit, perception) || jumbled(m.bonds, at) || misshapen(toGraph(explicit.atoms, explicit.bonds, perception.rings), at);
};

function usableGeometry(m: Molecule): boolean {
  if (!isThreeD(m)) return false;
  const issues = geometryIssues(m);
  if (issues.some((i) => OVERLAPS.has(i.code))) return false;
  return !issues.some((i) => i.code === "BOND_TOO_LONG" || i.code === "BOND_TOO_SHORT");
}

interface Change {
  atoms: number[];
  elements: string[];
  old: number;
  new: number;
  delta: number;
  unit: string;
  rule: string;
  order?: string;
}

const r4 = (x: number) => pyRound(x, 4);

function diff(before: Measurements, after: Measurements, mapping: Map<number, number>, method: string) {
  const keyed = (items: Measured[], remap: boolean) => {
    const out = new Map<string, Measured>();
    for (const item of items) {
      const atoms = remap ? item.atoms.map((a) => mapping.get(a) ?? -1) : item.atoms;
      if (atoms.includes(-1)) continue;
      const forward = atoms[0]! <= atoms[atoms.length - 1]!;
      const key = forward ? atoms : [...atoms].reverse();
      // Read from the other end, its elements too, so each atom number keeps its own element.
      out.set(key.join(","), forward ? item : { ...item, elements: [...item.elements].reverse() });
    }
    return out;
  };
  const result: Record<string, unknown> = {};
  for (const [kind, unit, threshold] of [["bonds", "Å", 0.005], ["angles", "°", 0.5], ["dihedrals", "°", 2.0]] as const) {
    const old = keyed(before[kind], true);
    const fresh = keyed(after[kind], false);
    const changes: Change[] = [];
    for (const [key, item] of fresh) {
      const prior = old.get(key);
      if (!prior) continue;
      let delta = item.value - prior.value;
      if (kind === "dihedrals") delta = ((((delta + 180) % 360) + 360) % 360) - 180;
      if (Math.abs(delta) >= threshold) {
        changes.push({
          atoms: key.split(",").map(Number), elements: item.elements, old: r4(prior.value), new: r4(item.value), delta: r4(delta), unit, rule: method,
          ...(kind === "bonds" ? { order: item.order } : {}),
        });
      }
    }
    changes.sort((p, q) => Math.abs(q.delta) - Math.abs(p.delta));
    result[kind] = changes.slice(0, MAX_LISTED_CHANGES);
    result[`${kind}Total`] = changes.length;
  }
  return result as { bonds: Change[]; angles: Change[]; dihedrals: Change[]; bondsTotal: number; anglesTotal: number; dihedralsTotal: number };
}

/** Bond orders as RDKit perceives them (aromatic where RDKit finds aromaticity). */
export function perceivedOrders(m: Molecule, perception: Perception): string[] {
  return m.bonds.map((_, i) => {
    if (perception.aromaticBonds.has(i)) return "aromatic";
    const k = perception.kekule[i] ?? 1;
    return k === 2 ? "double" : k === 3 ? "triple" : "single";
  });
}

const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
const r3 = (x: number) => pyRound(x, 3);

/** These take part of the lone pair of a nitrogen beside them: silicon, phosphorus, sulfur and the elements below. */
const TAKES_PART = new Set([14, 15, 16, 32, 33, 34, 50, 51, 52]);

/** An angle that bends easily: at an oxygen bound to a heavier atom or boron, at the nitrogen of X=C=N–R or of a phosphazene, or
 * at one with three neighbours beside silicon, phosphorus or sulfur. */
function isSoft(perception: Perception, around: Neighbour[][], i: number): boolean {
  const z = (k: number) => perception.atoms[k]!.z;
  const near = around[i]!;
  if (z(i) === 8) return near.some((n) => z(n.atom) > 10 || z(n.atom) === 5);
  if (z(i) !== 7) return false;
  return near.some((n) => (near.length === 3 ? TAKES_PART.has(z(n.atom)) : [14, 15].includes(z(n.atom)) || twoDoubles(around[n.atom]!)));
}

/**
 * The least and the widest angle that rings of five leave between two of an atom's neighbours: 94 to 98° at an atom that bridges
 * a ring of six (C7 of norbornane), and all that two such rings leave outside them, 144°.
 */
function byRings(rings: number[][], neighbours: number, i: number, j: number, k: number): [least: number, widest: number] {
  const fives = rings.filter((r) => r.length === 5 && r.includes(j));
  const inside = fives.filter((r) => r.includes(i) && r.includes(k)).length;
  return [inside > 1 ? 93 : 180, fives.length > 1 && !inside && neighbours === 3 ? 147 : 0];
}

const byKey = <T>(groups: Map<string, T>) => [...groups.entries()].sort(([p], [q]) => (p < q ? -1 : p > q ? 1 : 0)).map(([, g]) => g);
/** How many, their mean, the smallest and the largest. */
const spread = (v: number[], round: (x: number) => number) => ({ count: v.length, mean: round(mean(v)), min: round(Math.min(...v)), max: round(Math.max(...v)) });

/** The bonds by type and the angles by atom, against their expected ranges, and the closest contact. */
export function geometryTables(m: Molecule, perception: Perception) {
  const orders = perceivedOrders(m, perception);
  const data = measure(m, orders);
  const around: Neighbour[][] = m.atoms.map(() => []);
  m.bonds.forEach((b, k) => {
    around[b.a]!.push({ atom: b.b, order: orders[k]! });
    around[b.b]!.push({ atom: b.a, order: orders[k]! });
  });
  const graph = graphOf(m, perception);
  const atoms = m.atoms.map(({ el, charge }, i) => ({ el, charge, hs: perception.atoms[i]!.hs }));
  const bonds = new Map<string, { type: string; aromatic: boolean; refs: BondRef[]; values: number[] }>();
  for (const bond of data.bonds) {
    const [a, b] = bond.atoms as [number, number];
    const kind = typeOfBond(atoms, around, [a, b], bond.order!);
    const key = `${kind.type} ${kind.aromatic}`;
    if (!bonds.has(key)) bonds.set(key, { type: kind.type, aromatic: kind.aromatic, refs: [], values: [] });
    bonds.get(key)!.values.push(bond.value);
    bonds.get(key)!.refs.push(expectedBond(graph, a, b, kind.reference));
  }
  const bondTable = byKey(bonds).map(({ type, aromatic, refs, values }) => ({
    type, aromatic, ...spread(values, r4), unit: "Å",
    reference: { typical: r3(mean(refs.map((r) => r.typical))), low: Math.min(...refs.map((r) => r.low)), high: Math.max(...refs.map((r) => r.high)), source: refs[0]!.source },
    withinRange: values.every((x, k) => x >= refs[k]!.low * (1 - BOND_MARGIN) && x <= refs[k]!.high * (1 + BOND_MARGIN)),
  }));
  const perceived = new Map(perceiveHybridization(m, perception).map((p) => [p.atom, p]));
  const angles = new Map<string, { element: string; class: string; ideal: number; range: [number, number]; values: number[]; withinRange: boolean }>();
  for (const { atoms, value } of data.angles) {
    const info = perceived.get(atoms[1]!);
    if (!info || info.vsepr === null || (info.smallestRing ?? 9) <= 4) continue; // in small rings the ring sets the angles
    const expected = angleReference(info.element, info.vsepr, isSoft(perception, around, info.atom));
    if (!expected) continue;
    const [least, widest] = byRings(perception.rings, around[info.atom]!.length, atoms[0]!, info.atom, atoms[2]!);
    const [ideal, low, high] = [expected[0], Math.min(expected[1], least), Math.max(expected[2], widest)];
    const key = `${info.element} ${info.vsepr}`;
    const g = angles.get(key) ?? { element: info.element, class: info.vsepr, ideal, range: [low, high], values: [], withinRange: true };
    g.range = [Math.min(g.range[0], low), Math.max(g.range[1], high)];
    g.values.push(value);
    g.withinRange &&= value >= low - ANGLE_MARGIN && value <= high + ANGLE_MARGIN;
    angles.set(key, g);
  }
  const angleTable = byKey(angles).map(({ values, ...g }) => ({ ...g, ...spread(values, r3), unit: "°" }));
  const minNb: { value: number | null; unit: string; atoms: number[] | null } = { value: null, unit: "Å", atoms: null };
  if (m.atoms.length > 1) {
    const excluded = new Set<string>();
    const neighbours = m.atoms.map(() => [] as number[]);
    for (const b of m.bonds) {
      excluded.add(`${Math.min(b.a, b.b)},${Math.max(b.a, b.b)}`);
      neighbours[b.a]!.push(b.b);
      neighbours[b.b]!.push(b.a);
    }
    for (const nbrs of neighbours)
      for (let x = 0; x < nbrs.length; x++) for (let y = x + 1; y < nbrs.length; y++) excluded.add(`${Math.min(nbrs[x]!, nbrs[y]!)},${Math.max(nbrs[x]!, nbrs[y]!)}`);
    const pts: Vec3[] = m.atoms.map((a) => [a.x, a.y, a.z]);
    let best = Infinity;
    for (const [i, j] of closePairs(pts, 3.0)) {
      if (excluded.has(`${i},${j}`)) continue;
      const d = norm(sub(pts[i]!, pts[j]!));
      if (d < best) {
        best = d;
        minNb.atoms = [i, j];
      }
    }
    if (Number.isFinite(best)) minNb.value = r4(best);
  }
  return { bondTable, angleTable, minNonBondedDistance: minNb };
}

// ---------------------------------------------------------------------------
// Force field
// ---------------------------------------------------------------------------

export interface MinimizationResult {
  method: string;
  converged: boolean;
  /** How the last run ended: 0 converged, 1 out of iterations, 2 line search failed (ForceField.minimise). */
  stopCode: number;
  energyInitial: number;
  energyFinal: number;
  durationMs: number;
  frames: number;
  coords: Vec3[];
  /** The forces turn a double bond or a stereocentre over: the structure is a generated one, or the one that came in, not minimised. */
  isomerLost: boolean;
}

export function minimizationDict(r: MinimizationResult) {
  const r6 = (x: number) => pyRound(x, 6);
  return {
    // OpenChemLib does not say how many iterations its minimiser took.
    method: r.method, converged: r.converged, iterations: null, energyInitial: r6(r.energyInitial), energyFinal: r6(r.energyFinal),
    energyUnit: "kcal/mol", gradientRms: null, gradientUnit: "kcal/(mol·Å)", durationMs: r.durationMs, notes: [] as string[],
  };
}

/**
 * Which MMFF variant covers the structure (MoleculeForge Lite has no UFF), or null. Only the atom
 * typing decides (mmffCovers), so placeholder coordinates do not matter.
 */
export function chooseForceField(explicit: ExplicitH, preference: string = "auto"): Variant | null {
  const variants: Variant[] = preference === "MMFF94s" ? ["MMFF94s", "MMFF94"] : ["MMFF94", "MMFF94s"];
  const built = build(explicit.atoms, explicit.bonds);
  const variant = variants.find((v) => mmffCovers(built, v));
  if (!variant) return null;
  return preference === "auto" || preference === "UFF" ? "MMFF94" : variant;
}

const r5 = (x: number) => pyRound(x, 5);

/** Atoms; a larger structure is minimised as it is (forcefield.LARGE_SYSTEM). */
const LARGE_SYSTEM = 300;
/** kcal/mol, as on the desktop (forcefield.CHAIR_FAVOUR). */
const CHAIR_FAVOUR = 5;

/**
 * Minimise down GRADIENT_TOLERANCES, or ROUGHLY (see descend), at most `maxSteps` iterations a run, streaming a
 * frame after each run that converges. OpenChemLib cannot hand back the positions of an unfinished
 * run (ForceField.minimise), so frames come per run rather than every 25 steps as in the desktop
 * engine, and when the last run fails the structure is where the last converged one left it.
 *
 * As on the desktop, the result is the isomer of `m`, the structure whose atoms and hydrogens `explicit`
 * holds: where the forces turned a double bond or a stereocentre over, it starts over from a generated
 * 3D form. If they turn it over again, the result is that form as generated, or what came in where there is
 * none (`isomerLost`). A saturated six-membered ring that came in flat is made a chair unless a boat is much lower.
 */
export async function minimize(
  m: Molecule,
  explicit: ExplicitH,
  coords: Vec3[],
  variant: Variant,
  ctx: JobContext,
  options: { maxSteps?: number; roughly?: boolean; stream?: boolean; stage?: string; percentFrom?: number; percentTo?: number; frameAtoms?: number } = {},
): Promise<MinimizationResult> {
  const started = performance.now();
  const tolerances: readonly number[] = options.roughly ? ROUGHLY : GRADIENT_TOLERANCES;
  const maxSteps = options.maxSteps ?? 2000;
  const stage = options.stage ?? "minimize";
  const from = options.percentFrom ?? 0;
  const to = options.percentTo ?? 100;
  const built = build(explicit.atoms.map((a, i) => ({ ...a, pos: coords[i]! })), explicit.bonds);
  const input = new ForceField(built, variant).energy();
  let energy = input;
  let frames = 0;
  /** From a structure to the minimum below it; how the last run ended. */
  const downhill = async (start: Vec3[]): Promise<number> => {
    // An exactly straight angle that should be bent has no side to bend to. Moving each atom by about
    // 0.001 Å bends it by some 0.1°.
    setPositions(built, breakSymmetry(start, 1e-3));
    const ff = new ForceField(built, variant);
    energy = ff.energy();
    // A lone atom has nothing to optimise. OpenChemLib's line search fails on its zero gradient
    // (RDKit's reports convergence), so the minimiser is not run.
    if (explicit.atoms.length < 2) return 0;
    const runs = descend(ff, maxSteps, options.roughly);
    for (;;) {
      await ctx.tick();
      const run = runs.next();
      if (run.done) return run.value;
      if (run.value.code !== 0) continue;
      energy = ff.energy(); // the run converged, so its positions are now the molecule's
      let data: Record<string, unknown> | undefined;
      if (options.stream !== false) {
        const frame = positions(built).slice(0, options.frameAtoms ?? explicit.atoms.length).map((p) => p.map(r5));
        data = { frame, energy: r5(energy), unit: "kcal/mol", method: variant };
        frames += 1;
      }
      const tolerance = run.value.tolerance;
      const fraction = tolerances.filter((t) => t >= tolerance).length / tolerances.length;
      ctx.progress(from + (to - from) * fraction, stage, say("gradientTolerance", { method: variant, tolerance: +tolerance.toPrecision(2) }), data);
    }
  };
  const sketch = explicit.atoms.length <= LARGE_SYSTEM ? drawingOf(m) : null;
  const held = sketch && rules(sketch.drawing, []);
  const another = () => sketch !== null && !asDrawn(sketch.drawing, held!, positions(built));
  const flatRings = sketch ? undecided(coords, saturatedRings(sketch.drawing)) : [];

  let stopCode = await downhill(coords);
  const e0 = Number.isFinite(input) ? input : energy;
  let isomerLost = false;
  if (sketch && another()) {
    const made = generate(sketch.drawing, sketch.partial, EMBED_SEED);
    const right = made ? laidOn(made, coords) : coords;
    if (made) stopCode = await downhill(right);
    isomerLost = another();
    if (isomerLost) {
      setPositions(built, right);
      energy = new ForceField(built, variant).energy();
    }
  }
  if (sketch && flatRings.length && !isomerLost) {
    const relaxed = { at: positions(built), energy };
    const best = toChairs(flatRings, relaxed, settleBy(sketch.drawing, variant), CHAIR_FAVOUR);
    if (best !== relaxed) stopCode = await downhill(best.at);
  }
  return {
    method: variant, converged: stopCode === 0 && !isomerLost, stopCode, energyInitial: e0, energyFinal: energy,
    durationMs: Math.round(performance.now() - started), frames, coords: positions(built), isomerLost,
  };
}

export function energyOf(explicit: ExplicitH, coords: Vec3[], variant: Variant): number {
  return new ForceField(build(explicit.atoms.map((a, i) => ({ ...a, pos: coords[i]! })), explicit.bonds), variant).energy();
}

// ---------------------------------------------------------------------------
// Repair pipeline
// ---------------------------------------------------------------------------

export async function repair(molecule: Molecule, refine: string, forceField: string, ctx: JobContext): Promise<Record<string, unknown>> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const methods: MethodEntry[] = [];
  ctx.progress(2, "detect", say("detect"), undefined, true);
  const initial = detect(molecule);
  initial.mol?.delete();
  const initialIssues = initial.issues;
  const fix = validate(molecule, [], [], true);
  const fixed = fix.molecule;
  // Atoms on top of each other are what a repair is for: it builds a new geometry (usableGeometry).
  const blocking = fix.issues.filter((i) => i.severity === "error" && !OVERLAPS.has(i.code));
  if (blocking.length) {
    return {
      status: "failed", reason: blocking[0]!.message, issuesFound: initialIssues, fixesApplied: fix.fixes,
      remainingIssues: blocking, molecule: fixed, durationMs: elapsed(),
    };
  }
  methods.push(methodEntry("sanitize", { name: "sanitize" }, ["corrections", { count: fix.fixes.length }]));
  const atomMap = new Map<number, number>();
  fix.atomMap.forEach((n, old) => n >= 0 && atomMap.set(old, n));

  ctx.progress(8, "perceive", say("perceive"), undefined, true);
  const rd = toRDKitStrict(fixed);
  const perception = withMol(rd, (mol) => perceive(mol));
  let beforeMeasure: Measurements = { bonds: [], angles: [], dihedrals: [] };
  if (molecule.atoms.length && !initialIssues.some((i) => ["SELF_BOND", "DUPLICATE_BOND", "UNKNOWN_ELEMENT"].includes(i.code))) {
    try {
      beforeMeasure = measure(molecule);
    } catch (error) {
      unlessCrashed(error);
      /* an unmeasurable input simply yields no "before" values */
    }
  }
  const threeD = isThreeD(fixed);
  const explicit = withExplicitHydrogens(fixed, perception, threeD ? undefined : fixed.atoms.map(() => [0, 0, 0]));
  const usable = usableGeometry(fixed) && !unshaped(fixed, explicit, perception);
  const added = explicit.parents.map((_, k) => explicit.nOriginal + k);
  methods.push(methodEntry("perceive", { name: "perceive" }));
  const chemicallyClean = !initialIssues.some((i) => i.severity === "error");
  const ffName = chooseForceField(explicit, forceField);
  if (ffName === null) {
    return {
      status: "failed",
      reason: REASONS["noMmff"],
      reasonKey: "noMmff",
      issuesFound: initialIssues, fixesApplied: fix.fixes, remainingIssues: [], molecule: fixed, durationMs: elapsed(),
    };
  }
  if (refine === "gfn2-xtb" || refine === "auto") {
    methods.push(methodEntry("refine", { name: "refineDesktop" }, ["desktopOnly", {}]));
  }
  let coords: Vec3[] = explicit.atoms.map((a) => [...a.pos] as Vec3);
  const startCoords = coords.map((p) => [...p] as Vec3);
  let embedded = false;
  if (!(usable && !added.length) && (!usable || !threeD)) {
    ctx.progress(15, "embed", say("embed", { method: "OpenChemLib" }), undefined, true);
    const sketch = drawingOf(fixed);
    coords = embedDrawing(sketch);
    embedded = true;
    const forms = formsCompared(sketch.drawing);
    methods.push(methodEntry("embed", { name: "oclEmbed" }, forms > 1 ? ["lowestForm", { count: forms, seed: EMBED_SEED }] : ["seed", { seed: EMBED_SEED }]));
  }
  const candidateOptimal = chemicallyClean && usable && !added.length && !embedded;
  const ffResult = await minimize(fixed, explicit, coords, ffName, ctx, { maxSteps: 5000, stage: "minimize", percentFrom: 25, percentTo: 70 });
  coords = ffResult.coords;
  methods.push(methodEntry("minimize", { method: ffName }, ffResult.isomerLost ? ["isomerLost", {}] : ["convergence", { converged: ffResult.converged }]));
  const common = Math.min(startCoords.length, coords.length);
  const rmsd = embedded ? null : kabschRmsd(startCoords.slice(0, common), coords.slice(0, common));
  const energyChange = Math.abs(ffResult.energyFinal - ffResult.energyInitial);
  const alreadyOptimal = candidateOptimal && !ffResult.isomerLost && rmsd !== null && (rmsd < OPTIMAL_RMSD || energyChange < OPTIMAL_DE);
  let finalMolecule: Molecule;
  let reportMolecule: Molecule;
  let reportCoords: Vec3[];
  if (alreadyOptimal) {
    finalMolecule = molecule;
    reportMolecule = molecule;
    reportCoords = startCoords;
  } else {
    const built = moleculeFromExplicit(fixed, explicit, coords, { keepHCount: true });
    const kept = fix.fixes.length ? "" : molecule.meta.stereo;
    finalMolecule = { ...built, id: molecule.id, name: molecule.name, props: molecule.props, meta: { ...built.meta, source: molecule.meta.source, category: molecule.meta.category, stereo: kept } };
    reportMolecule = finalMolecule;
    reportCoords = coords;
  }
  ctx.progress(97, "report", say("report"), undefined, true);
  const reportPerception = withMol(toRDKitStrict(reportMolecule), (mol) => perceive(mol));
  const afterMeasure = measure(reportMolecule, perceivedOrders(reportMolecule, reportPerception));
  let changes = { bonds: [] as Change[], angles: [] as Change[], dihedrals: [] as Change[], bondsTotal: 0, anglesTotal: 0, dihedralsTotal: 0 };
  if (!alreadyOptimal && beforeMeasure.bonds.length) changes = diff(beforeMeasure, afterMeasure, atomMap, ffName);
  const tables = geometryTables(reportMolecule, reportPerception);
  const finalDetect = detect(finalMolecule);
  finalDetect.mol?.delete();
  const residualExplicit = alreadyOptimal ? withExplicitHydrogens(reportMolecule, reportPerception) : explicit;
  let residualValue: number | null = null;
  try {
    residualValue = pyRound(energyOf(residualExplicit, alreadyOptimal ? residualExplicit.atoms.map((a) => a.pos) : reportCoords, ffName), 6);
  } catch {
    residualValue = null;
  }
  const report = {
    status: alreadyOptimal ? "already-optimal" : "repaired",
    molecule: finalMolecule,
    issuesFound: initialIssues,
    fixesApplied: fix.fixes,
    hybridization: perceiveHybridization(reportMolecule, reportPerception),
    changes: {
      ...changes,
      addedAtoms: alreadyOptimal ? [] : added.filter((i) => i < reportMolecule.atoms.length).map((i) => ({ atom: i, element: reportMolecule.atoms[i]!.el, reason: "implicit hydrogen made explicit" })),
      removedAtoms: fix.atomMap.map((n, old) => [old, n] as const).filter(([, n]) => n < 0).map(([old]) => ({ atom: old, reason: "removed by valence fix" })),
    },
    methods,
    convergence: { forceField: minimizationDict(ffResult), xtb: null, dft: null },
    residualEnergy: { value: residualValue, unit: "kcal/mol", method: `${ffName} potential energy`, kind: "potential", model: ffName },
    rmsd: {
      value: rmsd !== null ? r4(rmsd) : null, unit: "Å",
      note: rmsd !== null ? "Kabsch-aligned RMSD between input and output coordinates" : "new coordinates generated",
    },
    geometryCheck: tables,
    finalIssues: finalDetect.issues,
    atomMap: fix.atomMap,
    durationMs: elapsed(),
  };
  ctx.progress(100, "done", say("repairDone"), undefined, true);
  return report;
}

/**
 * Fast local relaxation for live editing (no report). Implicit hydrogens take part in the force
 * field so heavy-atom geometry is realistic, then are dropped again unless `addHydrogens` is set,
 * so the document's atom list never changes underneath the editor. What MMFF94 does not know (SF₆,
 * cisplatin) stays where it is, but gets its shape if it is a drawing or its bonds are far from their lengths.
 * A flat drawing with a saturated atom in two rings or more is built anew too: the forces on it would join the
 * rings anyhow.
 */
export async function quickRelax(molecule: Molecule, ctx: JobContext, maxSteps = 300, addHydrogens = false): Promise<Molecule> {
  const nOriginal = molecule.atoms.length;
  const rd = toRDKitStrict(molecule);
  const perception = withMol(rd, (mol) => perceive(mol));
  const hasCoords = isThreeD(molecule);
  const explicit = withExplicitHydrogens(molecule, perception, hasCoords ? undefined : molecule.atoms.map(() => [0, 0, 0]));
  let coords: Vec3[] = explicit.atoms.map((a) => [...a.pos] as Vec3);
  const variant = chooseForceField(explicit);
  const joined = () => fused(perception.rings, perception.atoms.map((a) => a.hybridization)) && heldFlat(molecule, explicit, perception);
  if (!hasCoords) coords = embedDrawing(drawingOf(molecule));
  else if (explicit.atoms.length <= LARGEST_BUILT && (variant === null ? unshaped(molecule, explicit, perception) || !usableGeometry(molecule) : joined())) {
    coords = laidOn(embedDrawing(drawingOf(molecule)), molecule.atoms.map((a) => [a.x, a.y, a.z])); // as near what is on screen as it can be
  }
  if (variant !== null) {
    const result = await minimize(molecule, explicit, breakSymmetry(coords), variant, ctx, { maxSteps, roughly: explicit.atoms.length > LARGE, stage: "relax", frameAtoms: addHydrogens ? undefined : nOriginal });
    coords = result.coords;
  }
  if (!addHydrogens) {
    const r6 = (x: number) => pyRound(x, 6);
    return { ...molecule, atoms: molecule.atoms.map((a, i) => ({ ...a, x: r6(coords[i]![0]), y: r6(coords[i]![1]), z: r6(coords[i]![2]) })) };
  }
  const built = moleculeFromExplicit(molecule, explicit, coords, { keepHCount: true });
  return { ...built, id: molecule.id, name: molecule.name, props: molecule.props, meta: { ...built.meta, source: molecule.meta.source, category: molecule.meta.category } };
}

export { annotate, toRDKitStereo };
export function assertCovered(variant: Variant | null): asserts variant is Variant {
  if (variant === null) throw new RpcFailure(CHEMISTRY_ERROR, "MMFF94 has no parameters for every atom in this structure", { code: "NO_FF_PARAMS" });
}
