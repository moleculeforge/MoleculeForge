/**
 * RDKit's official WebAssembly build (MinimalLib, the same RDKit release as the desktop sidecar)
 * and the bridge between it and the canonical molecule schema.
 *
 * MinimalLib exposes parsing, canonical SMILES/InChI, descriptors, substructure search and 2D
 * depiction, but not RDKit's internal atom properties. Those are read back exactly instead:
 * implicit hydrogens, radicals, aromaticity and Kekulé bond orders from RDKit's JSON output, and
 * hybridisation, total valence and ring sizes through RDKit's own SMARTS primitives (^n, v, r).
 */
import initRDKitModule, { type MainModule, type Mol } from "@rdkit/rdkit";
import type { Molecule } from "@/ipc/schema";
import { molfileAtoms, molfileBonds } from "./molfile";
import { DEFAULT_VALENCE, SYMBOLS, VALENCE_LISTS } from "./tables.generated";
import { breakSymmetry, folded, type Vec3 } from "./vectors";

export type RDKit = MainModule;
export type RDMol = Mol;

let modulePromise: Promise<RDKit> | null = null;
let instance: RDKit | null = null;
let errorLog: { get_buffer(): string; clear_buffer(): void } | null = null;
let wasm: string | BufferSource = "RDKit_minimal.wasm";

/** RDKit_minimal.wasm, or where it is. */
export function setRDKitWasm(from: string | BufferSource): void {
  wasm = from;
}

async function compiled(imports: WebAssembly.Imports): Promise<WebAssembly.WebAssemblyInstantiatedSource> {
  if (typeof wasm !== "string") return WebAssembly.instantiate(wasm, imports);
  const response = await fetch(wasm, { credentials: "same-origin" });
  if (!response.ok) throw new Error(`could not load ${wasm} (${response.status})`);
  const known = response.headers.get("Content-Type")?.toLowerCase() === "application/wasm"; // else it is not compiled as it arrives
  return known && "instantiateStreaming" in WebAssembly ? WebAssembly.instantiateStreaming(response, imports) : WebAssembly.instantiate(await response.arrayBuffer(), imports);
}

/** What RDKit's build calls its functions that take memory and that say where its stack is (large.test.ts fails where another
 * release of it calls them otherwise). */
interface Own {
  $(bytes: number): number;
  fa(top: number): void;
}
/** Bytes. The stack of RDKit's build holds 64 KB, which it needs for the SMILES of a chain of some 500 atoms, such as a protein's
 * of 170 residues. What does not fit there it writes over its own data. */
const STACK = 2 * 1024 * 1024;
/** Bytes. Compiled code takes the top of its stack for a multiple of this, and puts two variables in one place where it is not. */
const STACK_ALIGNMENT = 16;

/**
 * Give RDKit a stack of STACK bytes. The memory it hands out starts at a multiple of 8 bytes, not of 16: at which depends on what
 * it was given before, such as the name of the browser's language ("zh-Hans-CN" makes the difference) or, in Node, the program's path.
 */
function enlargeStack(own: Own): void {
  const top = own.$(STACK) + STACK;
  own.fa(top - (top % STACK_ALIGNMENT));
}

export function loadRDKit(): Promise<RDKit> {
  modulePromise ??= new Promise<RDKit>((resolve, reject) => {
    let own: Own | undefined;
    initRDKitModule({
      instantiateWasm: (imports: WebAssembly.Imports, use: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) => {
        compiled(imports).then(({ instance, module }) => {
          own = instance.exports as unknown as Own;
          use(instance, module);
        }).catch(reject);
        return {};
      },
    }).then((mod) => {
      enlargeStack(own!);
      instance = mod;
      errorLog = instance.set_log_capture("rdApp.*") as unknown as typeof errorLog;
      resolve(instance);
    }).catch(reject);
  });
  return modulePromise;
}

/** RDKit's captured error log (rdApp.*), for reading why a call failed. */
export function captureLog(): { clear(): void; read(): string } {
  return { clear: () => errorLog?.clear_buffer(), read: () => errorLog?.get_buffer() ?? "" };
}

export function rdkit(): RDKit {
  if (!instance) throw new Error("RDKit is not loaded yet");
  return instance;
}

/** Whether an error says that RDKit's build crashed, which leaves it unusable: a WebAssembly trap, or the browser's own stack was
 * full (a chain of 5,000 atoms), which is a RangeError, in Firefox an InternalError ("too much recursion"). */
const crashed = (error: unknown): boolean =>
  (typeof WebAssembly !== "undefined" && error instanceof WebAssembly.RuntimeError) || (error instanceof Error && /call stack|recursion/i.test(error.message));

/** Whether an error is an exception of RDKit's own that none of its functions caught. Such an object has no message, and says
 * only that it is one. */
export const thrownByRDKit = (error: unknown): boolean => Object.prototype.toString.call(error) === "[object WebAssembly.Exception]";

/** For whoever does without what RDKit could not tell: after a crash there is no going on, and it is the server's to deal with. */
export function unlessCrashed(error: unknown): void {
  if (crashed(error)) throw error;
}

/** Drop the RDKit module if it crashed, so that the next loadRDKit() starts a fresh one. Returns whether it did. */
export function recoverFromTrap(error: unknown): boolean {
  const trap = crashed(error);
  if (trap) {
    instance = null;
    modulePromise = null;
    errorLog = null;
  }
  return trap;
}

export const ATOMIC_NUMBER: Record<string, number> = Object.fromEntries(SYMBOLS.map((s, z) => [s, z]));

export function atomicNumber(symbol: string): number | undefined {
  const z = ATOMIC_NUMBER[symbol];
  return z !== undefined && z >= 1 && z <= 118 ? z : undefined;
}

// ---------------------------------------------------------------------------------------------
// RDKit's valence model (Atom.cpp calculateExplicitValence), needed to write the molfile valence
// field and to report which atom exceeds its valence, exactly as RDKit decides it.
// ---------------------------------------------------------------------------------------------

const CONTRIB: Record<string, number> = { single: 1, double: 2, triple: 3, aromatic: 1.5 };

export interface ValenceInfo {
  /** RDKit's explicit valence (bond order sum incl. aromatic rules, plus explicit H count). */
  explicit: number;
  /** Largest allowed valence for the element and charge, or null when RDKit accepts any. */
  max: number | null;
  /** RDKit's strict check (updatePropertyCache(strict=true)) raises an AtomValenceException. */
  exceeded: boolean;
}

function isAromaticAtom(m: Molecule, idx: number): boolean {
  return m.bonds.some((b) => b.order === "aromatic" && (b.a === idx || b.b === idx));
}

/**
 * Python's round(x, digits): the correctly rounded decimal of the exact binary value, ties to even.
 * (x * 10**d rounding in floating point would disagree in the last digit near halves.)
 */
export function pyRound(x: number, digits = 0): number {
  if (!Number.isFinite(x)) return x;
  const exact = x.toFixed(Math.min(100, digits + 40));
  const [intPart, frac = ""] = exact.split(".");
  const kept = frac.slice(0, digits);
  const rest = frac.slice(digits);
  const tie = rest.length > 0 && rest[0] === "5" && /^5?0*$/.test(rest);
  if (!tie) return Number(x.toFixed(digits));
  const lastDigit = Number((kept || intPart!).slice(-1));
  const truncated = Number(`${intPart}${digits ? "." + kept : ""}`);
  if (lastDigit % 2 === 0) return truncated;
  const step = 10 ** -digits;
  return Number((truncated + (x < 0 ? -step : step)).toFixed(digits));
}

/** Python-style round() (half to even), used where the desktop engine formats valence counts. */
export function roundHalfEven(x: number): number {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

const effectiveZ = (z: number, charge: number) => Math.min(118, Math.max(0, z - charge));
const canBeHypervalent = (z: number, effective: number) => (effective > 16 && (z === 15 || z === 16)) || (effective > 34 && (z === 33 || z === 34));

/** RDKit Atom.cpp calculateExplicitValence(strict=true, checkIt=false). */
function explicitValence(m: Molecule, idx: number): { value: number; violation: boolean; max: number | null } {
  const atom = m.atoms[idx]!;
  const z = atomicNumber(atom.el) ?? 0;
  let accum = atom.hCount ?? 0;
  let minAccum = atom.hCount ?? 0;
  for (const b of m.bonds) {
    if (b.a !== idx && b.b !== idx) continue;
    const contrib = CONTRIB[b.order] ?? 1;
    accum += contrib;
    minAccum += b.order === "aromatic" ? 1 : contrib;
  }
  const ovalens = VALENCE_LISTS[z] ?? [-1];
  const effective = ovalens.length > 1 || ovalens[0] !== -1 ? effectiveZ(z, atom.charge) : z;
  const dv = DEFAULT_VALENCE[effective] ?? -1;
  const valens = VALENCE_LISTS[effective] ?? [-1];
  if (accum > dv && isAromaticAtom(m, idx)) {
    let pval = dv;
    for (const v of valens) {
      if (v === -1 || v > accum) break;
      pval = v;
    }
    if (minAccum - pval <= 0.1 && accum - pval <= 1.5) accum = pval;
  }
  const value = Math.round(accum + 0.1);
  let maxValence = valens[valens.length - 1] ?? -1;
  let offset = 0;
  if (canBeHypervalent(z, effective)) {
    maxValence = ovalens[ovalens.length - 1] ?? -1;
    offset -= atom.charge;
  }
  if (z === 1 && atom.charge === -1) maxValence = 2;
  const limited = maxValence >= 0 && (ovalens[ovalens.length - 1] ?? -1) >= 0;
  return { value, violation: limited && value + offset > maxValence, max: limited ? maxValence : null };
}

/** RDKit Atom.cpp calculateImplicitValence(strict): the implicit H count, or a violation. */
function implicitValence(m: Molecule, idx: number, explicit: number): { value: number; violation: boolean } {
  const atom = m.atoms[idx]!;
  if (atom.hCount !== null && atom.hCount !== undefined) return { value: 0, violation: false };
  const z = atomicNumber(atom.el) ?? 0;
  if (z === 0) return { value: 0, violation: false };
  if (explicit === 0 && z === 1) {
    if (atom.charge === 1 || atom.charge === -1) return { value: 0, violation: false };
    if (atom.charge === 0) return { value: 1, violation: false };
    return { value: 0, violation: true }; // "Unreasonable formal charge"
  }
  let explicitPlusRad = explicit;
  const ovalens = VALENCE_LISTS[z] ?? [-1];
  let effective = ovalens.length > 1 || ovalens[0] !== -1 ? effectiveZ(z, atom.charge) : z;
  if (effective === 0) return { value: 0, violation: false };
  const dv = DEFAULT_VALENCE[effective] ?? -1;
  if (dv === -1) return { value: 0, violation: false };
  if (canBeHypervalent(z, effective)) {
    effective = z;
    explicitPlusRad -= atom.charge;
  }
  const valens = VALENCE_LISTS[effective] ?? [-1];
  if (isAromaticAtom(m, idx)) {
    if (explicitPlusRad <= dv) return { value: dv - explicitPlusRad, violation: false };
    const satisfied = valens.some((v) => v > 0 && v === explicitPlusRad);
    return { value: 0, violation: !satisfied };
  }
  for (const v of valens) {
    if (v < 0) break;
    if (explicitPlusRad <= v) return { value: v - explicitPlusRad, violation: false };
  }
  if ((valens[valens.length - 1] ?? -1) !== -1 && (ovalens[ovalens.length - 1] ?? -1) > 0) return { value: 0, violation: true };
  return { value: 0, violation: false };
}

export function valenceInfo(m: Molecule, idx: number): ValenceInfo {
  const ex = explicitValence(m, idx);
  if (ex.violation) return { explicit: ex.value, max: ex.max, exceeded: true };
  const im = implicitValence(m, idx, ex.value);
  return { explicit: ex.value, max: ex.max, exceeded: im.violation };
}

/** Hydrogens RDKit would attach implicitly (non-strict), for writing explicit SMILES. */
export function implicitHydrogens(m: Molecule, idx: number): number {
  const atom = m.atoms[idx]!;
  if (atom.hCount !== null && atom.hCount !== undefined) return atom.hCount;
  const ex = explicitValence(m, idx);
  return implicitValence(m, idx, ex.value).value;
}

// ---------------------------------------------------------------------------------------------
// Molecule -> MDL molfile
// ---------------------------------------------------------------------------------------------

const BOND_TYPE: Record<string, number> = { single: 1, double: 2, triple: 3, aromatic: 4 };

function f(x: number): string {
  return (Number.isFinite(x) ? x : 0).toFixed(4).padStart(10);
}

export function isThreeD(m: Molecule): boolean {
  if (m.atoms.length === 1) return true;
  const anyNonZero = m.atoms.some((a) => Math.abs(a.x) + Math.abs(a.y) + Math.abs(a.z) > 1e-6);
  const distinct = new Set(m.atoms.map((a) => `${a.x},${a.y},${a.z}`)).size > 1;
  return anyNonZero && distinct;
}

export function isWedgeSketch(m: Molecule): boolean {
  return m.atoms.every((a) => Math.abs(a.z) < 1e-6) && m.bonds.some((b) => b.stereo === "wedge" || b.stereo === "hash");
}

export interface MolfileOptions {
  /** Coordinates to write instead of the molecule's own (e.g. a 2D layout). */
  coords?: [number, number, number][];
  dimension?: "2D" | "3D";
  title?: string;
}

/**
 * Write the molecule as a V2000 molfile (V3000 above 999 atoms or bonds). Atoms with an explicit
 * hydrogen count get the valence field, which RDKit turns into exactly that many hydrogens and no
 * implicit ones, the same as SetNumExplicitHs + SetNoImplicit in the desktop engine.
 */
export function toMolfile(m: Molecule, options: MolfileOptions = {}): string {
  const threeD = options.dimension ? options.dimension === "3D" : isThreeD(m) && !isWedgeSketch(m);
  const stated = options.coords ?? m.atoms.map((a): Vec3 => [a.x, a.y, a.z]);
  // RDKit ends in an error where it needs the direction between two atoms in one place, or puts hydrogens on an atom whose two
  // neighbours lie in the same direction: there every atom is a little to the side.
  const aside = stated.some((p) => p.some(Boolean)) && folded(m.bonds, stated);
  const coords = aside ? breakSymmetry(stated, 0.01).map(([x, y, z]): Vec3 => [x, y, threeD ? z : 0]) : stated;
  const title = (options.title ?? m.name ?? "").replace(/[\r\n]+/g, " ").slice(0, 80);
  const header = [title, `  MFLite          ${threeD ? "3D" : "2D"}`, ""];
  const valence = (idx: number): number => {
    const atom = m.atoms[idx]!;
    if (atom.hCount === null || atom.hCount === undefined) return 0;
    const total = valenceInfo({ ...m, atoms: m.atoms.map((a, i) => (i === idx ? { ...a, hCount: 0 } : a)) }, idx).explicit + atom.hCount;
    return total === 0 ? 15 : total;
  };
  const stereoFlag = (stereo: string) => (threeD ? 0 : stereo === "wedge" ? 1 : stereo === "hash" ? 6 : 0);
  if (m.atoms.length > 999 || m.bonds.length > 999) {
    const lines = [...header, "  0  0  0     0  0            999 V3000", "M  V30 BEGIN CTAB", `M  V30 COUNTS ${m.atoms.length} ${m.bonds.length} 0 0 0`, "M  V30 BEGIN ATOM"];
    m.atoms.forEach((a, i) => {
      const [x, y, z] = coords[i]!;
      let line = `M  V30 ${i + 1} ${a.el} ${x.toFixed(4)} ${y.toFixed(4)} ${z.toFixed(4)} 0`;
      if (a.charge) line += ` CHG=${a.charge}`;
      if (a.isotope) line += ` MASS=${a.isotope}`;
      const v = valence(i);
      if (v) line += ` VAL=${v === 15 ? -1 : v}`;
      lines.push(line);
    });
    lines.push("M  V30 END ATOM", "M  V30 BEGIN BOND");
    m.bonds.forEach((b, i) => {
      const cfg = stereoFlag(b.stereo);
      lines.push(`M  V30 ${i + 1} ${BOND_TYPE[b.order] ?? 1} ${b.a + 1} ${b.b + 1}${cfg ? ` CFG=${cfg === 1 ? 1 : 3}` : ""}`);
    });
    lines.push("M  V30 END BOND", "M  V30 END CTAB", "M  END");
    return lines.join("\n");
  }
  const lines = [...header, `${String(m.atoms.length).padStart(3)}${String(m.bonds.length).padStart(3)}  0  0  0  0  0  0  0  0999 V2000`];
  m.atoms.forEach((a, i) => {
    const [x, y, z] = coords[i]!;
    lines.push(`${f(x)}${f(y)}${f(z)} ${a.el.padEnd(3)} 0  0  0  0  0${String(valence(i)).padStart(3)}  0  0  0  0  0  0`);
  });
  m.bonds.forEach((b) => {
    lines.push(`${String(b.a + 1).padStart(3)}${String(b.b + 1).padStart(3)}${String(BOND_TYPE[b.order] ?? 1).padStart(3)}${String(stereoFlag(b.stereo)).padStart(3)}`);
  });
  const charged = m.atoms.map((a, i) => [i + 1, a.charge] as const).filter(([, c]) => c);
  for (let k = 0; k < charged.length; k += 8) {
    const chunk = charged.slice(k, k + 8);
    lines.push(`M  CHG${String(chunk.length).padStart(3)}${chunk.map(([i, c]) => `${String(i).padStart(4)}${String(c).padStart(4)}`).join("")}`);
  }
  const isotopes = m.atoms.map((a, i) => [i + 1, a.isotope ?? 0] as const).filter(([, iso]) => iso);
  for (let k = 0; k < isotopes.length; k += 8) {
    const chunk = isotopes.slice(k, k + 8);
    lines.push(`M  ISO${String(chunk.length).padStart(3)}${chunk.map(([i, iso]) => `${String(i).padStart(4)}${String(iso).padStart(4)}`).join("")}`);
  }
  lines.push("M  END");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------
// Parsing with RDKit and reading its perception back
// ---------------------------------------------------------------------------------------------

export interface ParseFailure {
  ok: false;
  /** RDKit's own error lines (valence / kekulisation), as the desktop's DetectChemistryProblems sees them. */
  errors: string[];
}

export interface ParseSuccess {
  ok: true;
  mol: RDMol;
}

const MOL_OPTIONS = JSON.stringify({ removeHs: false });

/**
 * RDKit's own RemoveHsParameters defaults, as Chem.RemoveHs uses them on the desktop (MinimalLib's
 * remove_hs would otherwise also drop isotopic hydrogens and H2).
 */
const HYDROGENS = {
  removeDegreeZero: false, removeHigherDegrees: false, removeOnlyHNeighbors: false, removeIsotopes: false,
  removeAndTrackIsotopes: false, removeDummyNeighbors: false, removeDefiningBondStereo: false, removeWithWedgedBond: true,
  removeWithQuery: false, removeMapped: true, removeInSGroups: false, showWarnings: false, removeNonimplicit: true,
  updateExplicitCount: false, removeHydrides: true, removeNontetrahedralNeighbors: false,
};
export const REMOVE_HS = JSON.stringify(HYDROGENS);
/** The same without perceiving the molecule anew: enough for its SMILES, and the atoms of a ring of lone pairs keep their labels. */
export const REMOVE_HS_ONLY = JSON.stringify({ ...HYDROGENS, sanitize: false });

/** In a ring without carbon every atom is between two others. */
const BETWEEN_OTHERS = "[!#6;a](:[!#6;a]):[!#6;a]";

/**
 * RDKit counts the lone pairs of a ring, and takes one of three, five or seven atoms that has nothing else (white phosphorus, P₄S₃,
 * triaziridine, S₇) for aromatic. Without a double bond it is not. A ring with carbon has one, or, as urazole, a tautomer that has.
 * The molecule's JSON without them, and how many aromatic bonds that leaves; null where there are none.
 */
function withoutLonePairRings(mol: RDMol): { json: string; aromatic: number; labelled: boolean } | null {
  if (!matchAtoms(mol, BETWEEN_OTHERS).length) return null;
  const { atoms, ends, orders, cisTrans, ext } = readJson(mol);
  const aromatic = new Set(ext["aromaticBonds"] as number[]);
  const rings = (ext["atomRings"] as number[][]).map((ring) => ends.flatMap((pair, k) => (pair.every((i) => ring.includes(i)) ? [k] : [])))
    .filter((ring) => ring.every((k) => aromatic.has(k)));
  const others = rings.filter((ring) => ring.some((k) => orders[k] !== 1 || ends[k]!.some((i) => atoms[i]!.z === 6)));
  if (others.length === rings.length) return null;
  const left = { Bonds: [...new Set(others.flat())], Atoms: [...new Set(others.flat().flatMap((k) => ends[k]!))] };
  const json = mol.get_json().replace(/"aromatic(Atoms|Bonds)":\[[\d,]*\]/g, (_, kind: keyof typeof left) => `"aromatic${kind}":[${left[kind].join()}]`);
  return { json, aromatic: left.Bonds.length, labelled: cisTrans.some(Boolean) };
}

/** A molecule from its JSON, with the aromatic rings that this names. RDKit drops the labels of double bonds here. */
const asWritten = (json: string) => rdkit().get_mol(json, JSON.stringify({ removeHs: false, kekulize: false, setAromaticity: false }));

/** The molecule in place of this one, without the hydrogens that can be left out, perceived anew: what its descriptors need. Its
 * atoms keep their order. */
export function bareOf(mol: RDMol): RDMol {
  mol.remove_hs_in_place(REMOVE_HS);
  const cleared = withoutLonePairRings(mol);
  const again = cleared && asWritten(cleared.json);
  if (again) mol.delete();
  return again ?? mol;
}

/** Each atom's neighbours, in the order of its bonds. */
export function neighboursOf(count: number, ends: [number, number][]): number[][] {
  const near = Array.from({ length: count }, (): number[] => []);
  for (const [a, b] of ends) {
    near[a]!.push(b);
    near[b]!.push(a);
  }
  return near;
}

type Point = { x: number; y: number };
/** By how much one turns, counterclockwise, from the way to one point to the way to another (0 to 2π). */
const turnOf = (here: Point, from: Point, to: Point): number => {
  const [ax, ay, bx, by] = [from.x - here.x, from.y - here.y, to.x - here.x, to.y - here.y];
  return (Math.atan2(ax * by - ay * bx, ax * bx + ay * by) + 2 * Math.PI) % (2 * Math.PI);
};

/** Whether a drawing shows the labelled atoms of a double bond cis or trans ("": that cannot be told), and whether that is plain
 * to see, as drawn_label does in compute/mfcompute/chem/convert.py, which gives the reasons. */
export function drawnLabel(ends: [number, number], labelled: [number, number], near: number[][], at: Point[]): { label: CisTrans; plain: boolean } {
  let plain = true;
  const left: boolean[] = [];
  for (const k of [0, 1] as const) {
    const [atom, beyond, group] = [ends[k], ends[1 - k]!, labelled[k]];
    const here = at[atom]!;
    if (near[atom]!.some((i) => at[i]!.x === here.x && at[i]!.y === here.y)) return { label: "", plain: false };
    const turn = (i: number) => turnOf(here, at[beyond]!, at[i]!);
    const own = turn(group);
    const others = near[atom]!.filter((i) => i !== beyond && i !== group).map(turn);
    left.push(own < (others.length ? Math.min(...others) : Math.PI));
    plain &&= others.every((other) => other < Math.PI !== own < Math.PI);
  }
  return { label: left[0] === left[1] ? "trans" : "cis", plain };
}

/** Whether both groups at an end of a double bond are drawn on the same side of it. */
const crowded = (atom: number, beyond: number, near: number[][], at: Point[]): boolean => {
  const turns = near[atom]!.filter((i) => i !== beyond).map((i) => turnOf(at[atom]!, at[beyond]!, at[i]!));
  return turns.length === 2 && turns[0]! < Math.PI === turns[1]! < Math.PI;
};

/** Which bonds beside the labelled double bonds go up (1, "/") and which down, from their first atom to their second, for a SMILES
 * to say these labels; null where none can. */
function slopes(ends: [number, number][], labels: CisTrans[], labelled: ([number, number] | undefined)[]): Map<number, number> | null {
  const between = new Map(ends.flatMap(([a, b], k) => [[`${a}-${b}`, k], [`${b}-${a}`, k]] as const));
  /** The bond from an atom to one beside it, and whether it is that way round. */
  const way = (from: number, to: number) => ({ bond: between.get(`${from}-${to}`)!, along: ends[between.get(`${from}-${to}`)!]![0] === from ? 1 : -1 });
  const ties = new Map<number, { to: number; same: number }[]>();
  const tie = (p: ReturnType<typeof way>, q: ReturnType<typeof way>, same: number) => {
    for (const [one, other] of [[p, q], [q, p]] as const) ties.set(one.bond, [...(ties.get(one.bond) ?? []), { to: other.bond, same: same * p.along * q.along }]);
  };
  const sided = labels.flatMap((label, k) => (label && labelled[k] ? [{ label, first: way(ends[k]![0], labelled[k][0]), second: way(ends[k]![1], labelled[k][1]), ends: ends[k]! }] : []));
  for (const { label, first, second } of sided) tie(first, second, label === "cis" ? 1 : -1);
  const marked = [...ties.keys()];
  for (const atom of new Set(sided.flatMap((bond) => bond.ends))) {
    const [p, q] = marked.flatMap((k) => (ends[k]!.includes(atom) ? [way(atom, ends[k]![0] === atom ? ends[k]![1] : ends[k]![0])] : []));
    if (p && q) tie(p, q, -1); // the two groups of an atom lie on different sides
  }
  const slope = new Map<number, number>();
  for (const start of marked) {
    if (slope.has(start)) continue;
    slope.set(start, 1);
    for (const next = [start]; next.length; ) {
      const bond = next.pop()!;
      for (const { to, same } of ties.get(bond)!) {
        const wanted = slope.get(bond)! * same;
        if (!slope.has(to)) next.push(to);
        else if (slope.get(to) !== wanted) return null;
        slope.set(to, wanted);
      }
    }
  }
  return slope;
}

/**
 * A molecule read from a molfile, as it is drawn. Of a drawing with both groups of an atom on one side of its double bond RDKit
 * takes one of them, by their order in the file, for the one on that side, and so perhaps the other isomer. Its web build can be
 * told the right one only by a text: one in which every bond closes a ring of its own keeps the order of the atoms and bonds.
 */
function asDrawn(mol: RDMol, block: string, options: string): RDMol {
  const { atoms: at } = molfileAtoms(block);
  const double = molfileBonds(block).filter(({ type }) => type === 2);
  if (!double.length || at.some(({ z }) => Math.abs(z - at[0]!.z) > 1e-3)) return mol;
  const { atoms, ends, orders, cisTrans, labelled, ext } = readJson(mol);
  const near = neighboursOf(atoms.length, ends);
  if (atoms.length !== at.length || !double.some(({ a, b }) => crowded(a, b, near, at) || crowded(b, a, near, at))) return mol;
  const shown = (of: Pick<Perception, "ends" | "cisTrans" | "labelled">) =>
    of.cisTrans.map((label, k): CisTrans => (label && of.labelled[k] ? drawnLabel(of.ends[k]!, of.labelled[k], near, at).label || label : ""));
  const labels = shown({ ends, cisTrans, labelled });
  const slope = labels.join() === cisTrans.join() ? null : slopes(ends, labels, labelled);
  if (!slope || !orders.every((order) => order in SIGNS)) return mol;

  const closures = Array.from(at, (): string[] => []);
  ends.forEach(([a, b], k) => {
    const [there, back] = slope.has(k) ? (slope.get(k) === 1 ? ["/", "\\"] : ["\\", "/"]) : SIGNS[orders[k]!]!;
    closures[a]!.push(`${a < b ? there : ""}%(${k + 1})`);
    closures[b]!.push(`${b < a ? back : ""}%(${k + 1})`);
  });
  const spots = at.map(({ x, y }) => `${x.toFixed(6)},${y.toFixed(6)},`).join(";");
  const read = (hands: AtomPerception["chirality"][]): RDMol | null => {
    const text = atoms.map(({ z, isotope, hs, charge }, i) =>
      `[${isotope || ""}${SYMBOLS[z]}${{ ccw: "@", cw: "@@", "": "" }[hands[i]!]}${hs ? `H${hs}` : ""}${charge ? (charge > 0 ? "+" : "") + String(charge) : ""}]${closures[i]!.join("")}`);
    return rdkit().get_mol(`${text.join(".")} |(${spots})|`, options);
  };
  let again = read(atoms.map(({ chirality }) => chirality));
  const seen = again && readJson(again).atoms;
  if (again && seen!.some(({ chirality }, i) => chirality !== atoms[i]!.chirality)) { // a hydrogen that is no atom comes first there
    again.delete();
    again = read(atoms.map(({ chirality }, i) => (chirality && seen![i]!.chirality !== chirality ? (chirality === "cw" ? "ccw" : "cw") : chirality)));
  }
  if (!again) return mol;
  const got = readJson(again);
  const same = JSON.stringify(got.atoms) === JSON.stringify(atoms) && got.ends.every((pair, k) => ends[k]!.every((i) => pair.includes(i))) &&
    String(got.ext["aromaticBonds"]) === String(ext["aromaticBonds"]) && got.cisTrans.join() === shown(got).join() && got.cisTrans.every((label, k) => !label === !labels[k]);
  (same ? mol : again).delete();
  return same ? again : mol;
}

/** Parse a molfile/SMILES/InChI with sanitisation; on failure return RDKit's error log. */
export function parseWithLog(input: string, options: string = MOL_OPTIONS): ParseSuccess | ParseFailure {
  const R = rdkit();
  errorLog?.clear_buffer();
  let mol: RDMol | null = null;
  try {
    mol = R.get_mol(input, options);
    const cleared = mol?.is_valid() ? withoutLonePairRings(mol) : null;
    // One that has other aromatic rings and labelled double bonds stays as it is.
    const plain = cleared ? JSON.stringify({ ...JSON.parse(options) as object, setAromaticity: false }) : options;
    const again = !cleared || (cleared.aromatic && cleared.labelled) ? null : cleared.aromatic ? asWritten(cleared.json) : R.get_mol(input, plain);
    if (again) {
      mol?.delete();
      mol = again;
    }
    if (mol?.is_valid() && input.includes("M  END")) mol = asDrawn(mol, input, plain);
  } catch (error) {
    unlessCrashed(error);
    mol = null;
  }
  if (mol && mol.is_valid()) return { ok: true, mol };
  mol?.delete();
  const errors = (errorLog?.get_buffer() ?? "")
    .split("\n")
    .map((l) => l.replace(/^\[[\d:]+\]\s*/, "").trim())
    .filter((l) => /\w/.test(l)); // it puts lines of asterisks around some
  return { ok: false, errors };
}

/** Build an RDKit molecule from the canonical schema, or null if RDKit rejects it. */
export function toRDKit(m: Molecule): RDMol | null {
  const parsed = parseWithLog(toMolfile(m));
  return parsed.ok ? parsed.mol : null;
}

export function withMol<T>(mol: RDMol, fn: (mol: RDMol) => T): T {
  let result: T;
  try {
    result = fn(mol);
  } catch (error) {
    if (!crashed(error)) mol.delete(); // else that may crash as well, with another error
    throw error;
  }
  mol.delete();
  return result;
}

export interface AtomPerception {
  z: number;
  charge: number;
  isotope: number;
  /** Hydrogens RDKit attaches implicitly or as an explicit count (not hydrogen atoms in the graph). */
  hs: number;
  radicals: number;
  aromatic: boolean;
  /** "sp", "sp2", "sp3", "sp3d", "sp3d2", "s" or "" (RDKit's hybridisation). */
  hybridization: string;
  totalValence: number;
  /** Hydrogen neighbours in the graph plus attached hydrogens (RDKit GetTotalNumHs(includeNeighbors)). */
  totalHs: number;
  smallestRing: number;
  chirality: "cw" | "ccw" | "";
}

export interface Perception {
  atoms: AtomPerception[];
  /** The two atoms of each bond, in RDKit's bond order, as is the rest. */
  ends: [number, number][];
  /** Kekulé bond orders (1, 2, 3). */
  kekule: number[];
  /** The bonds RDKit makes coordinate ones, from their first atom to their second. */
  dative: Set<number>;
  /** Without the triple bond of benzyne, which RDKit marks too: benzyne would be benzene. */
  aromaticBonds: Set<number>;
  rings: number[][];
  cip: Map<number, string>;
  /** Each bond's label where it is a double bond that can be either. */
  cisTrans: CisTrans[];
  /** The two atoms such a label is about: a neighbour of the bond's first atom and one of its second. */
  labelled: ([number, number] | undefined)[];
}

export type CisTrans = "cis" | "trans" | "";

interface RdJson {
  defaults?: { atom?: Record<string, unknown>; bond?: Record<string, unknown> };
  molecules: { atoms: Record<string, unknown>[]; bonds: { bo?: number; atoms: [number, number]; stereo?: string; stereoAtoms?: [number, number] }[]; extensions?: Record<string, unknown>[] }[];
}

/** Atom indices matched by a SMARTS query (each match's first atom). */
export function matchAtoms(mol: RDMol, smarts: string): number[] {
  const q = rdkit().get_qmol(smarts);
  if (!q) return [];
  try {
    const raw = JSON.parse(mol.get_substruct_matches(q) || "[]") as { atoms: number[] }[] | Record<string, never>;
    return Array.isArray(raw) ? raw.map((m) => m.atoms[0]!).filter((x) => x !== undefined) : [];
  } finally {
    q.delete();
  }
}

/** Every match of a SMARTS pattern as atom index lists (unique matches, as RDKit's default). */
export function substructMatches(mol: RDMol, smarts: string): number[][] {
  const q = rdkit().get_qmol(smarts);
  if (!q) return [];
  try {
    const raw = JSON.parse(mol.get_substruct_matches(q) || "[]") as { atoms: number[] }[] | Record<string, never>;
    return Array.isArray(raw) ? raw.map((m) => m.atoms) : [];
  } finally {
    q.delete();
  }
}

/** A coordinate bond in RDKit's JSON. */
const DATIVE = 17;
/** The kinds of bonds there as a SMILES has them, from a bond's first atom to its second and the other way. */
const SIGNS: Record<number, [string, string]> = { 1: ["", ""], 2: ["=", "="], 3: ["#", "#"], [DATIVE]: ["->", "<-"] };

export type JsonAtom = Pick<AtomPerception, "z" | "charge" | "isotope" | "hs" | "radicals" | "chirality">;

/** What RDKit's JSON says of a molecule, sanitised or not: its atoms, and the atoms, order and label of each bond. */
export function readJson(mol: RDMol): Pick<Perception, "ends" | "cisTrans" | "labelled"> & { atoms: JsonAtom[]; orders: number[]; ext: Record<string, unknown> } {
  const json = JSON.parse(mol.get_json()) as RdJson;
  const record = json.molecules[0]!;
  const bondDefault = Number(json.defaults?.bond?.["bo"] ?? 1);
  return {
    atoms: record.atoms.map((raw) => {
      const a = { ...json.defaults?.atom, ...raw } as Record<string, unknown>;
      const stereo = String(a["stereo"] ?? "");
      return {
        z: Number(a["z"] ?? 6), charge: Number(a["chg"] ?? 0), isotope: Number(a["isotope"] ?? 0), hs: Number(a["impHs"] ?? 0),
        radicals: Number(a["nRad"] ?? 0), chirality: stereo === "cw" || stereo === "ccw" ? stereo : "",
      };
    }),
    ends: record.bonds.map((b) => b.atoms),
    orders: record.bonds.map((b) => Number(b.bo ?? bondDefault)),
    cisTrans: record.bonds.map(({ stereo }) => (stereo === "cis" || stereo === "trans" ? stereo : "")),
    labelled: record.bonds.map((b) => b.stereoAtoms),
    ext: (record.extensions ?? []).find((e) => e["name"] === "rdkitRepresentation") ?? {},
  };
}

/** What RDKit's JSON takes an atom and a bond for where it does not say; it reads none without this. */
const DEFAULTS = JSON.stringify({ atom: { z: 6, impHs: 0, chg: 0, nRad: 0, isotope: 0, stereo: "unspecified" }, bond: { bo: 1, stereo: "unspecified" } });

/** The way back: a molecule of these atoms and bonds, in one plane where a drawing is given. RDKit drops the labels of double
 * bonds here. */
export function fromJson(atoms: JsonAtom[], bonds: { a: number; b: number; order: number }[], drawing?: [number, number][]): RDMol | null {
  const record = JSON.stringify({
    atoms: atoms.map((a) => ({ z: a.z, impHs: a.hs, chg: a.charge, nRad: a.radicals, isotope: a.isotope, stereo: a.chirality || "unspecified" })),
    bonds: bonds.map(({ a, b, order }) => ({ bo: order, atoms: [a, b] })),
  });
  // RDKit refuses a coordinate without a decimal point, as JavaScript writes a whole number.
  const conformers = drawing ? `,"conformers":[{"dim":2,"coords":[${drawing.map(([x, y]) => `[${x.toFixed(6)},${y.toFixed(6)}]`).join(",")}]}]` : "";
  return rdkit().get_mol(`{"rdkitjson":{"version":12},"defaults":${DEFAULTS},"molecules":[${record.slice(0, -1)}${conformers}}]}`, MOL_OPTIONS);
}

const HYBRID = ["s", "sp", "sp2", "sp3", "sp3d", "sp3d2"];

export function perceive(mol: RDMol): Perception {
  const { atoms: raw, ends, orders, cisTrans, labelled, ext } = readJson(mol);
  const aromaticAtoms = new Set((ext["aromaticAtoms"] as number[] | undefined) ?? []);
  const n = raw.length;
  const valence = new Array<number>(n).fill(0);
  const hyb = new Array<string>(n).fill("");
  const totalH = new Array<number>(n).fill(0);
  const ring = new Array<number>(n).fill(0);
  for (let v = 0; v <= 8; v++) for (const i of matchAtoms(mol, `[v${v}]`)) valence[i] = v;
  for (let h = 0; h < HYBRID.length; h++) for (const i of matchAtoms(mol, `[^${h}]`)) hyb[i] = HYBRID[h]!;
  for (let k = 1; k <= 8; k++) for (const i of matchAtoms(mol, `[*;H${k}]`)) totalH[i] = k;
  const rings = (ext["atomRings"] as number[][] | undefined) ?? [];
  for (const r of rings) for (const i of r) ring[i] = ring[i] ? Math.min(ring[i]!, r.length) : r.length;
  const atoms = raw.map((a, i): AtomPerception => ({
    ...a, aromatic: aromaticAtoms.has(i), hybridization: hyb[i]!, totalValence: valence[i]!, totalHs: totalH[i]!, smallestRing: ring[i]!,
  }));
  return {
    atoms,
    ends,
    kekule: orders.map((order) => (order === 2 || order === 3 ? order : 1)),
    dative: new Set(orders.flatMap((order, i) => (order === DATIVE ? [i] : []))),
    aromaticBonds: new Set(((ext["aromaticBonds"] as number[] | undefined) ?? []).filter((k) => orders[k] !== 3)),
    rings,
    cip: new Map(((ext["cipCodes"] as [number, string][] | undefined) ?? []).map(([i, c]) => [i, c])),
    cisTrans,
    labelled,
  };
}

export function defaultValence(z: number): number {
  return DEFAULT_VALENCE[z] ?? -1;
}
