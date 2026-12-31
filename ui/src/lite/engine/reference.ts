/**
 * Reference geometry for repair reports: a port of compute/mfcompute/chem/reference.py, whose tables
 * (Allen et al. 1987 / CRC Handbook bond lengths; Gillespie & Hargittai VSEPR angles) are generated.
 */
import { expectedBondLength, isMetal, record } from "./elements";
import { pyRound } from "./rdkit";
import {
  AMMONIUM, AT_A_JUNCTION, BESIDE_DONORS, BETWEEN_DONORS, BETWEEN_THIONYLS, BOND_REFERENCES, CARBENE_BONDS, CLOSER_ON_BORON, CONJUGATED, CUMULATED_BONDS, DIATOMICS,
  FOUR_ON_BORON, FURTHEST_DONOR, OXIDES, SHARED_BONDS, TWO_ON_BORON, VSEPR_ANGLES,
} from "./tables.generated";

export interface BondRef {
  typical: number;
  low: number;
  high: number;
  source: string;
}

/** How far outside its range (as a share of it) a bond may lie, and an angle (degrees), before the report marks it. */
export const BOND_MARGIN = 0.05;
export const ANGLE_MARGIN = 2;
const FIRST_ROW = new Set(["B", "C", "N", "O", "F"]);

const ref = ([typical, low, high]: [number, number, number], source = "Allen et al. 1987 / CRC Handbook"): BondRef => ({ typical, low, high, source });
const r3 = (x: number) => pyRound(x, 3);
const radii = (typical: number, low: number, high: number) => ref([r3(typical), r3(typical * low), r3(typical * high)], "Pyykkö covalent radii");

/** Python's sorted() order for element symbols (code-point order, as the desktop sorts them). */
export function sortedPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

/** Whether double bonds of these elements have their own lengths at an atom with two (CO₂, a carbodiimide, an azide). */
const cumulates = (elA: string, elB: string) => sortedPair(elA, elB).join("|") in CUMULATED_BONDS;

/** The measured length of the bond of a molecule that is two atoms and no more, or undefined. */
export const twoAtoms = (elA: string, elB: string): number | undefined => DIATOMICS[sortedPair(elA, elB).join("|")];

/**
 * The expected length of a bond. `anion`: a bond drawn single to an anion whose charge is shared, as in a carboxylate, a
 * nitro group or perchlorate; it lies between a double and a single one. `onBoron`: how many neighbours the boron has whose bond
 * it is.
 */
export function bondReference(elA: string, elB: string, order: string, { cumulated = false, anion = false, onBoron = 3 } = {}): BondRef {
  const [a, b] = sortedPair(elA, elB);
  const key = `${a}|${b}`;
  const special = onBoron === 4 && order === "single" ? FOUR_ON_BORON[key] : order === "double" ? (onBoron === 2 ? TWO_ON_BORON[key] : undefined) ?? (cumulated ? CUMULATED_BONDS[key] : undefined) : undefined;
  if (special) return ref(special);
  if (onBoron === 2 && order === "single" && a !== "H" && b !== "H") {
    const usual = bondReference(a, b, order);
    return { ...usual, typical: r3(usual.typical - CLOSER_ON_BORON), low: r3(usual.low - CLOSER_ON_BORON) };
  }
  if (anion) {
    const [double, single] = [bondReference(a, b, "double"), bondReference(a, b, "single")];
    return { typical: r3((double.typical + single.typical) / 2), low: double.low, high: single.high, source: single.source };
  }
  const known = BOND_REFERENCES[`${a}|${b}|${order}`];
  if (known) return ref(known);
  const expected = expectedBondLength(elA, elB, order);
  if (isMetal(a) || isMetal(b)) return radii(expected, 0.85, 1.15);
  // Schomaker and Stevenson (1941): the more polar a bond, the shorter (Si–F 1.55 Å, where the radii add up to 1.80);
  // hydrogen's radius is fitted to such bonds already.
  const [x, y] = [a, b].map((el) => record(el)?.electronegativityPauling.value ?? null);
  const polar = order === "single" && a !== "H" && b !== "H" && x != null && y != null ? 0.09 * Math.abs(x - y) : 0;
  return radii(expected - polar, 0.95, 1.05);
}

const BOND_SIGN: Record<string, string> = { single: "–", double: "=", triple: "≡", aromatic: "–" };
export type Neighbour = { atom: number; order: string };
/** `hs`: hydrogens that are no atoms of their own here. */
export type Bonded = { el: string; charge: number; hs?: number };
const ORDER: Record<string, number> = { double: 2, triple: 3, aromatic: 1.5 };

/**
 * The length of the bond of a halogen or xenon (`x`) to an oxygen (`o`). Those that hold nothing else, or only a metal, share
 * the ion's charge: by a bond of order 1¾ each in ClO₄⁻, 1⅔ in ClO₃⁻. An unpaired electron counts half (ClO₂ 1.47, IO 1.87).
 */
function oxide(atoms: Bonded[], around: Neighbour[][], x: number, o: number): BondRef | null {
  const lengths = OXIDES[atoms[x]!.el];
  if (atoms[o]!.el !== "O" || !lengths) return null;
  const [double, single, loose] = lengths;
  const { charge } = atoms[x]!;
  const share = new Map<number, number>();
  for (const { atom, order } of around[x]!) {
    const others = around[atom]!.filter((n) => n.atom !== x);
    if (atoms[atom]!.el !== "O" || atoms[atom]!.hs || !others.every((n) => isMetal(atoms[n.atom]!.el))) continue;
    share.set(atom, order === "double" ? 0 : others.length || atoms[atom]!.charge ? 1 : 0.5);
  }
  const unshared = charge + around[x]!.reduce((sum, n) => sum + (ORDER[n.order] ?? 1), 0) < 4; // of its 7 electrons 4 or more
  const shares = [...share.values()];
  let length = around[x]!.length === 1 ? loose : single;
  if (share.has(o)) {
    let missing = Math.min(1, Math.max(0, (shares.reduce((sum, s) => sum + s, 0) - charge) / share.size));
    if (unshared && !shares.includes(0.5)) missing = Math.max(0.5, missing);
    length = double + missing * ((unshared ? loose : single) - double);
  }
  return ref([r3(length), r3(length * 0.96), r3(length * 1.06)], "NIST CCCBDB");
}

/**
 * The length of a bond in an ion whose charge is on several atoms of one element that the atom `x` alone holds, or shares with
 * a metal: the same for all of them, whichever is drawn with the double bond or the charge.
 */
function sharedLength(atoms: Bonded[], around: Neighbour[][], x: number, end: number): BondRef | null {
  const lengths = SHARED_BONDS[`${atoms[x]!.el}|${atoms[end]!.el}`];
  if (!lengths) return null;
  const { charge } = atoms[x]!;
  const missing = new Map<number, number>(); // from a double bond
  for (const { atom, order } of around[x]!) {
    const rest = around[atom]!.filter((n) => n.atom !== x);
    if (atoms[atom]!.el !== atoms[end]!.el || atoms[atom]!.hs || !rest.every((n) => isMetal(atoms[n.atom]!.el))) continue;
    if (order === "double" || rest.length || atoms[atom]!.charge < 0) missing.set(atom, 2 - (ORDER[order] ?? 1));
  }
  const all = [...missing.values()];
  if (!missing.has(end) || all.length < 2 || Math.max(...all) < 1 || (Math.min(...all) > 0 && charge <= 0)) return null;
  const [double, single] = lengths;
  const length = double + Math.min(1, Math.max(0, (all.reduce((sum, m) => sum + m, 0) - charge) / all.length)) * (single - double);
  return ref([r3(length), r3(double * 0.96), r3(single * 1.06)]);
}

/**
 * The length of the single bond of a carbene (`x`), a carbon with two of them and nothing else, to an atom whose lone pair
 * fills its empty orbital, which makes the bond partly double.
 */
function toCarbene(atoms: Bonded[], around: Neighbour[][], x: number, other: number): BondRef | null {
  const lends = (i: number) => atoms[i]!.el in CARBENE_BONDS && !atoms[i]!.charge;
  const carbene = atoms[x]!.el === "C" && !atoms[x]!.charge && around[x]!.length + (atoms[x]!.hs ?? 0) === 2 && around[x]!.every((n) => n.order === "single");
  if (!lends(other) || !carbene) return null;
  const length = CARBENE_BONDS[atoms[other]!.el]![around[x]!.filter((n) => lends(n.atom)).length > 1 ? 0 : 1];
  return ref([length, r3(length * 0.95), r3(length * 1.08)]);
}

const DONORS = new Set(["N", "O", "S", "Se"]);
const onAMetal = (atoms: Bonded[], around: Neighbour[][], x: number) => around[x]!.some((n) => isMetal(atoms[n.atom]!.el));

/**
 * Whether single and double bonds in turn lead on from the atom `x`, which a bond of this order leads to, to a donor of a metal:
 * one that holds its ligand by a double bond, drawn with a charge, or one by single bonds only.
 */
function leads(atoms: Bonded[], around: Neighbour[][], x: number, met: number[], order: string, charged: boolean): boolean {
  if (onAMetal(atoms, around, x)) return DONORS.has(atoms[x]!.el) && order === (charged ? "double" : "single") && atoms[x]!.charge > 0 === charged;
  if (met.length > FURTHEST_DONOR) return false;
  const turn = order === "double" ? "single" : "double";
  return around[x]!.some((n) => n.order === turn && !met.includes(n.atom) && leads(atoms, around, n.atom, [...met, x], turn, charged));
}

/** The length of a bond in a ligand whose two ends could change places at their metal or metals. */
function betweenDonors(atoms: Bonded[], around: Neighbour[][], i: number, j: number, order: string): BondRef | null {
  const known = BETWEEN_DONORS[sortedPair(atoms[i]!.el, atoms[j]!.el).join("|")];
  if (!known || (order !== "single" && order !== "double")) return null;
  const between = [[i, j], [j, i]].some(([a, b]) => leads(atoms, around, a!, [b!], order, false) && leads(atoms, around, b!, [a!], order, true));
  return between ? ref(known) : null;
}

/** The length of the bond of a dithiocarbamate's nitrogen or a xanthate's oxygen (`x`) to the carbon between the two donors. */
function besideDonors(atoms: Bonded[], around: Neighbour[][], x: number, carbon: number): BondRef | null {
  const known = BESIDE_DONORS[atoms[x]!.el];
  if (!known || atoms[carbon]!.el !== "C" || atoms[x]!.charge || onAMetal(atoms, around, x) || around[x]!.some((n) => n.order !== "single")) return null;
  const others = around[carbon]!.filter((n) => n.atom !== x);
  return others.length === 2 && others.every((n) => ["O", "S", "Se"].includes(atoms[n.atom]!.el) && betweenDonors(atoms, around, carbon, n.atom, n.order)) ? ref(known) : null;
}

/** An atom's neighbours are both doubly bonded to it, as at the middle of X=C=Y. */
export const twoDoubles = (nbrs: Neighbour[]) => nbrs.length === 2 && nbrs.every((n) => n.order === "double");

/**
 * How a report names the bond between two atoms, and its expected length. A double bond of an atom with two shows that
 * (`=C=O`); one drawn single to an anion whose charge is shared shows the charge (`N–O⁻` in a nitro group). `alike`: it is
 * as long as others of its atom because they share a charge, or a carbene's empty orbital.
 */
export function typeOfBond(atoms: Bonded[], around: Neighbour[][], [i, j]: [number, number], order: string): { type: string; aromatic: boolean; reference: BondRef; alike: boolean } {
  // By symbol, in the bond's own order where both are the same element (Python's stable sort).
  const ends = atoms[i]!.el > atoms[j]!.el ? [j, i] : [i, j];
  const [a, b] = ends.map((k) => atoms[k]!.el) as [string, string];
  const measured = ends.every((k) => around[k]!.length === 1 && !atoms[k]!.hs) && atoms[i]!.charge + atoms[j]!.charge === 0 ? twoAtoms(a, b) : undefined;
  if (measured !== undefined) return { type: `${a}${BOND_SIGN[order]}${b}`, aromatic: false, reference: ref([measured, r3(measured - 0.05), r3(measured + 0.05)], "NIST"), alike: false };
  const other = (k: number) => ends[k === ends[0] ? 1 : 0]!;
  const middle = ends.find((k) => (atoms[k]!.el === "C" || atoms[k]!.el === "N") && twoDoubles(around[k]!));
  if (order === "double" && middle !== undefined && cumulates(a, b)) {
    return { type: `=${atoms[middle]!.el}=${atoms[other(middle)]!.el}`, aromatic: false, reference: bondReference(a, b, order, { cumulated: true }), alike: false };
  }
  const donors = betweenDonors(atoms, around, i, j, order) ?? besideDonors(atoms, around, i, j) ?? besideDonors(atoms, around, j, i);
  const orders = ends.map((k) => around[k]!.map((n) => n.order));
  if (a === "C" && b === "C" && !donors) {
    const conjugated = order === "single" && orders.every((of) => of.some((o) => o !== "single"));
    const junction = order === "aromatic" && orders.some((of) => of.length === 3 && !of.includes("single"));
    if (conjugated || junction) return { type: `C${BOND_SIGN[order]}C`, aromatic: junction, reference: ref(junction ? AT_A_JUNCTION : CONJUGATED), alike: false };
  }
  const ammonium = a === "C" && b === "N" && atoms[ends[1]!]!.charge === 1 && around[ends[1]!]!.length + (atoms[ends[1]!]!.hs ?? 0) === 4;
  const thionyls = a === "S" && b === "S" && ends.every((k) => around[k]!.some((n) => n.order === "double" && atoms[n.atom]!.el === "O"));
  if (!donors && (ammonium || thionyls)) return { type: `${a}${BOND_SIGN[order]}${b}`, aromatic: false, reference: ref(ammonium ? AMMONIUM : BETWEEN_THIONYLS), alike: false };
  const shared = donors ?? oxide(atoms, around, i, j) ?? oxide(atoms, around, j, i) ?? sharedLength(atoms, around, i, j) ?? sharedLength(atoms, around, j, i) ?? toCarbene(atoms, around, i, j) ?? toCarbene(atoms, around, j, i);
  const anions = ends.filter((k) => atoms[k]!.charge < 0 && around[k]!.length === 1);
  if (order === "single" && anions.length === 1) {
    const centre = other(anions[0]!);
    if (atoms[centre]!.charge > 0 || around[centre]!.some((n) => n.order !== "single")) {
      return { type: `${atoms[centre]!.el}–${atoms[anions[0]!]!.el}⁻`, aromatic: false, reference: shared ?? bondReference(a, b, order, { anion: true }), alike: shared !== null };
    }
  }
  const borons = ends.filter((k) => atoms[k]!.el === "B").map((k) => around[k]!.length + (atoms[k]!.hs ?? 0));
  const onBoron = borons.includes(4) ? 4 : Math.min(...borons, 3);
  return { type: `${a}${BOND_SIGN[order]}${b}`, aromatic: order === "aromatic", reference: shared ?? bondReference(a, b, order, { onBoron }), alike: shared !== null };
}

export function vseprClass(stericBonds: number, lonePairs: number): string {
  return `AX${stericBonds}${lonePairs === 1 ? "E" : lonePairs > 1 ? `E${lonePairs}` : ""}`;
}

/**
 * Ideal angle and range at an atom, or null for a class with several ideal angles. `soft`: an oxygen at a heavier atom (a
 * siloxane's) or the nitrogen of an isocyanate, which bend anywhere up to straight, or a nitrogen with three neighbours, one of
 * which takes part of its lone pair (a silazane's), which is anything from a pyramid to flat.
 */
export function angleReference(element: string, vsepr: string, soft: boolean): [ideal: number, low: number, high: number] | null {
  const known = VSEPR_ANGLES[vsepr];
  if (!known) return null;
  const [ideal, light, heavy] = known;
  const [low, high] = FIRST_ROW.has(element) ? light : heavy;
  return [ideal, low, !soft ? high : vsepr === "AX3E" ? VSEPR_ANGLES["AX3"]![1][1] : 180];
}
