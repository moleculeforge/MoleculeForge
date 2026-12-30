/** Building the normalised molecule and its Weisfeiler–Lehman canonical hash. */
import { type BondKind, type Mol, type Snapshot, classifyBonds, components, other } from "./graph.ts";
import { aromaticRings, kekulize, markDelocalized, markOxoResonance } from "./aromatic.ts";
import { elementBySymbol, elementByZ, isMetal } from "./chemistryConstants.ts";
import { MAX_RINGS, type RingInfo, perceiveRings, ringCount } from "./rings.ts";
import { type StereoInfo, perceiveStereo } from "./stereo.ts";

export interface Analysis {
  readonly mol: Mol;
  readonly rings: RingInfo;
  readonly aromatic: boolean[];
  readonly stereo: StereoInfo;
  /** Parts joined by covalent or coordinate bonds. */
  readonly parts: number[][];
}

/** Thrown for graphs too tangled to analyse; the caller reports it as an invalid molecule. */
export class TooComplexError extends Error {}

export function buildMol(snapshot: Snapshot): Mol {
  const kinds: BondKind[] = classifyBonds(snapshot);
  const mol: Mol = {
    atoms: snapshot.atoms.map((a) => ({ z: a.z, charge: a.charge, pos: a.pos, covalent: [], coordinate: [] })),
    bonds: snapshot.bonds.map((b, i) => ({
      a: b.a, b: b.b, kind: kinds[i]!, delocalized: false, oxo: false,
      order: kinds[i] === "covalent" && b.order !== 1.5 ? b.order : 1,
    })),
    kekulized: true,
  };
  const aromatic = new Set<number>();
  snapshot.bonds.forEach((b, i) => {
    const kind = kinds[i]!;
    if (kind === "ionic") {
      // Drawn as a line, but the electrons have moved: Na–Cl becomes Na⁺ and Cl⁻.
      const [metal, partner] = isMetal(mol.atoms[b.a]!.z) ? [b.a, b.b] : [b.b, b.a];
      if (snapshot.atoms[metal]!.charge === 0 && snapshot.atoms[partner]!.charge === 0) {
        mol.atoms[metal]!.charge += Math.round(b.order);
        mol.atoms[partner]!.charge -= Math.round(b.order);
      }
      return;
    }
    const list = kind === "covalent" ? "covalent" : "coordinate";
    mol.atoms[b.a]![list].push(i);
    mol.atoms[b.b]![list].push(i);
    if (kind === "covalent" && b.order === 1.5) aromatic.add(i);
  });
  mol.kekulized = kekulize(mol, aromatic);
  return mol;
}

export function analyze(snapshot: Snapshot): Analysis {
  const mol = buildMol(snapshot);
  const parts = components(mol.atoms.length, mol.bonds.filter((b) => b.kind !== "ionic"));
  if (ringCount(mol) > MAX_RINGS) throw new TooComplexError(`more than ${MAX_RINGS} rings`);
  const rings = perceiveRings(mol);
  markOxoResonance(mol);
  markDelocalized(mol, rings);
  return { mol, rings, aromatic: aromaticRings(mol, rings), stereo: perceiveStereo(mol, rings), parts };
}

/** 53-bit string hash (cyrb53); two of them with different seeds make one 106-bit label. */
function hash53(text: string, seed: number): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36).padStart(11, "0");
}
const hash106 = (text: string): string => hash53(text, 0) + hash53(text, 0x9e3779b9);

/** At least the specified six rounds; more when a long molecule still separates into finer classes. */
const MIN_ROUNDS = 6;
const MAX_ROUNDS = 64;

function refine(labels: string[], edges: { to: number; label: string }[][]): string[] {
  let classes = new Set(labels).size;
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    labels = labels.map((own, i) => hash53(`${own}(${edges[i]!.map((e) => `${e.label}${labels[e.to]!}`).sort().join()})`, round));
    const next = new Set(labels).size;
    if (round >= MIN_ROUNDS && next === classes) break;
    classes = next;
  }
  return labels;
}

/** Electrically charged atoms whose charge is only a convention: metals in complexes, their donors, and resonant oxygens. */
function labelledCharge(mol: Mol, atom: number): string {
  const { charge, coordinate, covalent } = mol.atoms[atom]!;
  if (coordinate.length > 0) return "m";
  if (covalent.length === 1 && mol.bonds[covalent[0]!]!.oxo) return "r";
  return String(charge);
}

export interface CanonicalHash {
  /** Identity of the constitution (what is bonded to what). */
  readonly constitution: string;
  /** Constitution plus R/S, E/Z and cis/trans descriptors. */
  readonly full: string;
}

interface Edge {
  to: number;
  label: string;
}

/** Bond labels per atom, and a label per atom that is equal exactly for atoms in equal surroundings (stereo aside). */
export function constitutionLabels({ mol, rings }: Analysis): { labels: string[]; edges: Edge[][] } {
  const edges: Edge[][] = mol.atoms.map(() => []);
  const ringSignature: number[][] = mol.atoms.map(() => []);
  mol.bonds.forEach((b, i) => {
    if (b.kind === "ionic") return;
    const label = b.kind === "coordinate" ? "c" : b.oxo ? "o" : b.delocalized ? "d" : String(b.order);
    edges[b.a]!.push({ to: b.b, label });
    edges[b.b]!.push({ to: b.a, label });
    if (rings.smallest[i]) {
      ringSignature[b.a]!.push(rings.smallest[i]!);
      ringSignature[b.b]!.push(rings.smallest[i]!);
    }
  });
  const base = mol.atoms.map((a, i) => `${a.z}|${labelledCharge(mol, i)}|${edges[i]!.length}|${ringSignature[i]!.sort((x, y) => x - y).join(".")}`);
  return { labels: refine(base, edges), edges };
}

/**
 * The canonical identity of a molecule. Each separately bonded part is hashed on its own and the
 * sorted parts are combined, so a salt is the same whichever way its ions lie.
 */
export function canonicalHash(analysis: Analysis): CanonicalHash {
  const { mol, stereo, parts } = analysis;
  const { labels: atomLabels, edges } = constitutionLabels(analysis);
  const combine = (labels: string[]) =>
    hash106(parts.map((part) => hash106(part.map((i) => labels[i]!).sort().join())).sort().join("+"));
  const constitution = `WL1:${combine(atomLabels)}`;

  const marks = mol.atoms.map((_a, i) => stereo.centers.get(i) ?? "");
  const stereoEdges = edges.map((list) => list.map((e) => ({ ...e })));
  for (const [index, label] of stereo.doubles) {
    const b = mol.bonds[index]!;
    for (const [from, to] of [[b.a, b.b], [b.b, b.a]] as const) {
      for (const e of stereoEdges[from]!) if (e.to === to) e.label += label;
    }
  }
  if (marks.every((m) => m === "") && stereo.doubles.size === 0) return { constitution, full: `${constitution}.0` };
  const full = refine(atomLabels.map((label, i) => `${label}${marks[i]}`), stereoEdges);
  return { constitution, full: `${constitution}.${combine(full).slice(0, 14)}` };
}

/** Molecular formula in Hill order, with the net charge (e.g. "C2H6O", "H4N+"). */
export function hillFormula(atoms: readonly { z: number; charge: number }[]): string {
  const counts = new Map<string, number>();
  for (const a of atoms) {
    const symbol = elementByZ(a.z)?.symbol ?? "?";
    counts.set(symbol, (counts.get(symbol) ?? 0) + 1);
  }
  const carbon = counts.has("C");
  const rank = (s: string) => (carbon && s === "C" ? "0" : carbon && s === "H" ? "1" : `2${s}`);
  const body = [...counts.keys()].sort((x, y) => (rank(x) < rank(y) ? -1 : 1)).map((s) => s + (counts.get(s)! > 1 ? counts.get(s) : "")).join("");
  const charge = atoms.reduce((sum, a) => sum + a.charge, 0);
  return charge === 0 ? body : `${body}${charge > 0 ? "+" : "-"}${Math.abs(charge) > 1 ? Math.abs(charge) : ""}`;
}

/** Atoms at the far end of a bond list, for callers outside the chemistry core. */
export const bondedAtoms = (mol: Mol, atom: number): number[] => mol.atoms[atom]!.covalent.map((i) => other(mol.bonds[i]!, atom));

/** The formula as people write it: NaCl, H2SO4, NH3, NaHCO3; carbon compounds stay in Hill order. */
export function displayFormula(hill: string): string {
  const parts = [...hill.matchAll(/([A-Z][a-z]?)(\d*)/g)].map((m) => ({ symbol: m[1]!, text: m[0] }));
  const charge = hill.match(/[+-]\d*$/)?.[0] ?? "";
  const has = (s: string) => parts.some((p) => p.symbol === s);
  const metal = (s: string) => ["Li", "Na", "K", "Ca", "Mg"].includes(s);
  const chelate = has("N") && has("Mg") && has("C");
  if (has("C") && !(parts.some((p) => metal(p.symbol)) && !chelate) && hill !== "CHN") return hill;
  const hydride = parts.length === 2 && has("H") && ["N", "P", "Si"].some(has);
  const rank = (s: string) => (metal(s) || (elementBySymbol(s)?.coordination.length ?? 0) > 0 ? -2 : s === "H" ? (hydride ? 9 : -1) : (elementBySymbol(s)?.en ?? 8));
  return parts.sort((x, y) => rank(x.symbol) - rank(y.symbol)).map((p) => p.text).join("") + charge;
}
