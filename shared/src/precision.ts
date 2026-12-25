/**
 * The fifteen precision rules. `validateMolecule` decides whether a drawing is a real, complete
 * molecule and, when it is not, says which atoms are wrong and why, in codes the interface turns
 * into Orbit's coaching.
 *
 *  1 hydrogen's duet            6 ionic formula units          11 constitutional isomers (canonical.ts)
 *  2 period-2 octet ceiling     7 aromatic/oxo resonance       12 E/Z and cis/trans (stereo.ts)
 *  3 period-3+ hypervalency     8 zwitterion aliases (catalog) 13 R/S (stereo.ts)
 *  4 odd-electron radicals      9 VSEPR relaxation (physics)   14 vector dipole
 *  5 metal coordination        10 NaN-safe physics (physics)   15 shared constants
 */
import { elementByZ, isMetal } from "./chemistryConstants.ts";
import { type Mol, type Snapshot, type Vec3, add, bondOrderSum, components, dist, norm, scale, sub, totalCharge, unit } from "./graph.ts";
import { type Analysis, TooComplexError, analyze } from "./canonical.ts";

/** Opposite charges closer than this (Å) belong to one ionic formula unit. */
export const IONIC_CONTACT = 3.8;

export type IssueCode =
  | "EMPTY" | "UNKNOWN_ELEMENT" | "TOO_COMPLEX" | "KEKULE_INVALID"
  | "HYDROGEN_DUET" | "OCTET_EXCEEDED" | "VALENCE_EXCEEDED" | "VALENCE_INCOMPLETE" | "CHARGE_UNUSUAL"
  | "RADICAL" | "COORDINATION" | "DISCONNECTED" | "IONS_TOO_FAR" | "CHARGE_UNBALANCED";

export interface ChemIssue {
  readonly code: IssueCode;
  readonly atoms: number[];
  /** Values for the message: element symbol, bond counts, missing hydrogens … */
  readonly params: Readonly<Record<string, string | number>>;
}

export interface Validation {
  readonly ok: boolean;
  readonly issues: ChemIssue[];
  readonly analysis: Analysis | null;
}

const PERIOD_2 = new Set([5, 6, 7, 8, 9]);

/** Valence electrons of a neutral main-group atom. */
export function valenceElectrons(z: number): number {
  if (z <= 2) return z;
  if (z <= 10) return z - 2;
  if (z <= 18) return z - 10;
  if (z <= 20) return z - 18;
  return z === 35 || z === 53 ? 7 : 0;
}

/** Lone pairs on a main-group atom (metals: 0). */
export function lonePairs(mol: Mol, atom: number): number {
  const { z, charge, covalent } = mol.atoms[atom]!;
  if (isMetal(z)) return 0;
  const electrons = valenceElectrons(z) - charge - bondOrderSum(mol, atom);
  // A delocalised bond is stored as one Kekulé form, so the count is the same in every form.
  return covalent.length === 0 && z === 1 ? Math.max(0, Math.floor((1 - charge) / 2)) : Math.max(0, Math.floor(electrons / 2));
}

/** Stable molecules with an unpaired electron that the catalogue accepts: NO and NO₂. */
function isKnownRadical(mol: Mol, part: number[]): boolean {
  const zs = part.map((i) => mol.atoms[i]!.z).sort((a, b) => a - b).join(",");
  return (zs === "7,8" || zs === "7,8,8") && totalCharge(part.map((i) => mol.atoms[i]!)) === 0;
}

/** Hydrogens still needed at an atom before its valence is complete (0 when complete or not applicable). */
export function missingBonds(mol: Mol, atom: number): number {
  const { z, charge, covalent, coordinate } = mol.atoms[atom]!;
  const info = elementByZ(z);
  if (!info || isMetal(z)) return 0;
  if (covalent.length === 0 && info.ions.includes(charge)) return 0;
  const allowed = info.valence[charge];
  if (!allowed) return 0;
  const sum = bondOrderSum(mol, atom);
  const target = allowed.find((v) => v >= sum);
  if (target === undefined || target === sum) return 0;
  return Math.max(0, target - sum - coordinate.length);
}

function checkAtom(mol: Mol, i: number): ChemIssue | null {
  const atom = mol.atoms[i]!;
  const info = elementByZ(atom.z)!;
  const el = info.symbol;
  const sum = bondOrderSum(mol, i);
  if (isMetal(atom.z)) {
    const count = atom.coordinate.length;
    if (count > 0) {
      return info.coordination.includes(count) ? null : { code: "COORDINATION", atoms: [i], params: { el, count, allowed: info.coordination.join("/") } };
    }
    return info.ions.includes(atom.charge) ? null : { code: "CHARGE_UNUSUAL", atoms: [i], params: { el, charge: atom.charge, ion: info.ions[0] ?? 0 } };
  }
  if (atom.z === 1 && atom.covalent.length > 1) return { code: "HYDROGEN_DUET", atoms: [i], params: { el, count: atom.covalent.length } };
  // Bare ions (Cl⁻, O²⁻, H⁺) and aluminium's Al³⁺.
  if (atom.covalent.length === 0 && atom.charge !== 0 && info.ions.includes(atom.charge)) return null;
  const allowed = info.valence[atom.charge];
  if (!allowed) return { code: "CHARGE_UNUSUAL", atoms: [i], params: { el, charge: atom.charge, ion: 0 } };
  const max = Math.max(...allowed);
  if (sum > max) return { code: PERIOD_2.has(atom.z) ? "OCTET_EXCEEDED" : "VALENCE_EXCEEDED", atoms: [i], params: { el, count: sum, max } };
  if (allowed.includes(sum)) return null;
  const missing = allowed.find((v) => v > sum)! - sum;
  // A donor whose bond is to a metal may be one electron pair short of its usual valence (Cl–Pt, porphyrin N–Fe).
  if (atom.coordinate.length >= missing) return null;
  return { code: "VALENCE_INCOMPLETE", atoms: [i], params: { el, count: sum, missing } };
}

/** Parts (molecules or ions) that touch through opposite charges form one formula unit. */
function checkParts(analysis: Analysis): ChemIssue | null {
  const { mol, parts } = analysis;
  if (parts.length === 1) return null;
  const charges = parts.map((part) => totalCharge(part.map((i) => mol.atoms[i]!)));
  const neutral = parts.filter((_p, k) => charges[k] === 0);
  if (neutral.length > 0) {
    const stray = [...neutral].sort((a, b) => a.length - b.length)[0]!;
    return { code: "DISCONNECTED", atoms: stray, params: { count: parts.length } };
  }
  const net = charges.reduce((a, b) => a + b, 0);
  if (net !== 0) return { code: "CHARGE_UNBALANCED", atoms: [], params: { charge: net } };
  const links: { a: number; b: number }[] = [];
  parts.forEach((p, x) => parts.forEach((q, y) => {
    if (y <= x || charges[x]! * charges[y]! > 0) return;
    const touching = p.some((i) => mol.atoms[i]!.charge !== 0 && q.some((j) => mol.atoms[i]!.charge * mol.atoms[j]!.charge < 0 && dist(mol.atoms[i]!.pos, mol.atoms[j]!.pos) <= IONIC_CONTACT));
    if (touching) links.push({ a: x, b: y });
  }));
  if (components(parts.length, links).length === 1) return null;
  return { code: "IONS_TOO_FAR", atoms: parts[1]!, params: { limit: IONIC_CONTACT } };
}

export function validateMolecule(snapshot: Snapshot): Validation {
  const fail = (code: IssueCode, atoms: number[] = [], params: ChemIssue["params"] = {}): Validation => ({ ok: false, issues: [{ code, atoms, params }], analysis: null });
  if (snapshot.atoms.length === 0) return fail("EMPTY");
  const unknown = snapshot.atoms.findIndex((a) => !elementByZ(a.z));
  if (unknown >= 0) return fail("UNKNOWN_ELEMENT", [unknown], { z: snapshot.atoms[unknown]!.z });
  let analysis: Analysis;
  try {
    analysis = analyze(snapshot);
  } catch (error) {
    if (error instanceof TooComplexError) return fail("TOO_COMPLEX");
    throw error;
  }
  const { mol, parts } = analysis;
  const issues: ChemIssue[] = [];
  if (!mol.kekulized) {
    const atoms = [...new Set(snapshot.bonds.filter((b) => b.order === 1.5).flatMap((b) => [b.a, b.b]))];
    issues.push({ code: "KEKULE_INVALID", atoms, params: {} });
  }
  for (const part of parts) {
    if (isKnownRadical(mol, part)) {
      const over = part.map((i) => checkAtom(mol, i)).find((x) => x?.code === "OCTET_EXCEEDED");
      if (over) issues.push(over);
      continue;
    }
    const found = part.map((i) => checkAtom(mol, i)).filter((x): x is ChemIssue => x !== null);
    const hasMetal = part.some((i) => isMetal(mol.atoms[i]!.z));
    const electrons = part.reduce((sum, i) => sum + mol.atoms[i]!.z - mol.atoms[i]!.charge, 0);
    if (mol.kekulized && !hasMetal && electrons % 2 !== 0 && !found.some((x) => x.code === "OCTET_EXCEEDED" || x.code === "VALENCE_EXCEEDED" || x.code === "HYDROGEN_DUET")) {
      const open = found.find((x) => x.code === "VALENCE_INCOMPLETE");
      issues.push({ code: "RADICAL", atoms: open?.atoms ?? [part[0]!], params: { el: open?.params.el ?? elementByZ(mol.atoms[part[0]!]!.z)!.symbol, missing: open?.params.missing ?? 1 } });
    }
    issues.push(...found);
  }
  // Loose atoms come first: joining them up is the most helpful thing to say, whatever else is unfinished.
  const partIssue = checkParts(analysis);
  if (partIssue && (issues.length === 0 || partIssue.code === "DISCONNECTED")) issues.unshift(partIssue);
  return { ok: issues.length === 0, issues, analysis };
}

/* ------------------------------------------------------------------ Shape and polarity (rules 9, 14) */

/** Ideal VSEPR angle (degrees) for a steric number and its lone pairs. */
export function vseprAngle(steric: number, pairs: number): number {
  if (steric <= 2) return 180;
  if (steric === 3) return pairs === 0 ? 120 : 117;
  if (steric === 4) return pairs === 0 ? 109.5 : pairs === 1 ? 107 : 104.5;
  return 90;
}

/**
 * Net bond-dipole vector: Σ Δχ·û over every shared electron pair (so a double bond pulls twice), plus
 * formal charges about their centre. Pauling noticed that Δχ is close to a bond moment in debye, so
 * the length reads as "about that many D".
 */
export function dipoleVector(mol: Mol): Vec3 {
  let sum: Vec3 = [0, 0, 0];
  for (const bond of mol.bonds) {
    if (bond.kind === "ionic") continue;
    const [x, y] = [elementByZ(mol.atoms[bond.a]!.z)?.en, elementByZ(mol.atoms[bond.b]!.z)?.en];
    if (typeof x !== "number" || typeof y !== "number") continue;
    const pairs = bond.delocalized || bond.oxo ? 1.5 : bond.order;
    sum = add(sum, scale(unit(sub(mol.atoms[bond.b]!.pos, mol.atoms[bond.a]!.pos)), (y - x) * pairs));
  }
  const n = mol.atoms.length || 1;
  const centre = scale(mol.atoms.reduce<Vec3>((s, a) => add(s, a.pos), [0, 0, 0]), 1 / n);
  for (const a of mol.atoms) if (a.charge) sum = add(sum, scale(sub(a.pos, centre), -a.charge));
  return sum;
}
export const dipoleMagnitude = (mol: Mol): number => norm(dipoleVector(mol));

/** Above this the vector sum counts as a polar molecule. Hydrocarbons stay below 0.2 even as the studio draws them. */
export const POLAR_THRESHOLD = 0.25;
