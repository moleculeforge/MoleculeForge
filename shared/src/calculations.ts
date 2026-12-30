/**
 * Dual-mode calculations: molar mass, formal charge, degrees of unsaturation, polarity and bond
 * enthalpy. Each topic has a visual puzzle and a formula question about the same facts, and a worked
 * solution whose steps are data (text lives in the interface's locale files).
 */
import type { Analysis } from "./canonical.ts";
import { type ElementInfo, elementBySymbol, elementByZ, enthalpyOf, isMetal } from "./chemistryConstants.ts";
import { type Mol, bondOrderSum, neighbors } from "./graph.ts";
import { POLAR_THRESHOLD, dipoleMagnitude, lonePairs, valenceElectrons } from "./precision.ts";
import { relaxPositions } from "./physics.ts";

export const TOPICS = ["MOLAR_MASS", "FORMAL_CHARGE", "UNSATURATION", "POLARITY", "ENTHALPY"] as const;
export type Topic = (typeof TOPICS)[number];
export type CalcMode = "COZY_VISUAL" | "PRO_FORMULA" | "SKIPPED";

/** Answers within half a percent count as right. */
export const TOLERANCE = 0.005;

export interface Composition {
  readonly element: ElementInfo;
  readonly count: number;
}

/** Elements in Hill order with their counts. */
export function composition(mol: Mol): Composition[] {
  const counts = new Map<number, number>();
  for (const a of mol.atoms) counts.set(a.z, (counts.get(a.z) ?? 0) + 1);
  const carbon = counts.has(6);
  const rank = (e: ElementInfo) => (carbon && e.symbol === "C" ? "0" : carbon && e.symbol === "H" ? "1" : `2${e.symbol}`);
  return [...counts].map(([z, count]) => ({ element: elementByZ(z)!, count })).sort((x, y) => (rank(x.element) < rank(y.element) ? -1 : 1));
}

export const molarMass = (mol: Mol): number => composition(mol).reduce((sum, { element, count }) => sum + element.weight * count, 0);

const HALOGENS = new Set([9, 17, 35, 53]);
/** Rings plus π bonds from the formula; null where the formula does not apply (metals, ions, no carbon). */
export function unsaturation(mol: Mol): number | null {
  let twice = 2;
  let carbon = false;
  for (const a of mol.atoms) {
    if (a.z === 6 || a.z === 14) twice += 2;
    else if (a.z === 7 || a.z === 15 || a.z === 5) twice += 1;
    else if (a.z === 1 || HALOGENS.has(a.z)) twice -= 1;
    else if (a.z !== 8 && a.z !== 16) return null;
    if (a.z === 6) carbon = true;
  }
  return carbon && twice >= 0 && twice % 2 === 0 ? twice / 2 : null;
}

/** Key into the enthalpy table for a bond, or null when the table has no value for it. */
export function enthalpyKey(analysis: Analysis, bond: number): string | null {
  const { mol, rings, aromatic } = analysis;
  const b = mol.bonds[bond]!;
  if (b.kind !== "covalent") return null;
  const [lo, hi] = [mol.atoms[b.a]!.z, mol.atoms[b.b]!.z].sort((x, y) => x - y) as [number, number];
  const inAromatic = rings.ringBonds.some((r, k) => aromatic[k] && r.includes(bond));
  if (lo === 6 && hi === 6 && inAromatic && b.delocalized) return "6-6-ar";
  if (b.delocalized || b.oxo) return null; // no tabulated average fits a bond that is neither single nor double
  const co2 = mol.atoms.length === 3 && mol.atoms.filter((a) => a.z === 8).length === 2 && lo === 6;
  const key = `${lo}-${hi}-${b.order}${co2 && b.order === 2 ? "-co2" : ""}`;
  return enthalpyOf(key) === undefined ? null : key;
}

export interface BondCensus {
  readonly key: string;
  readonly count: number;
  readonly kj: number;
}
/** Bond types with their counts, or null unless every bond is in the table. */
export function bondCensus(analysis: Analysis): BondCensus[] | null {
  const counts = new Map<string, number>();
  for (let i = 0; i < analysis.mol.bonds.length; i++) {
    const key = enthalpyKey(analysis, i);
    if (key === null) return null;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts.size === 0 ? null : [...counts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, count]) => ({ key, count, kj: enthalpyOf(key)! }));
}
/** Energy to take the molecule apart into atoms, kJ/mol. */
export const atomizationEnthalpy = (census: BondCensus[]): number => census.reduce((sum, b) => sum + b.count * b.kj, 0);

/** Net dipole of the relaxed shape: a drawing's bent CO₂ must not make carbon dioxide polar. */
export function relaxedDipole(analysis: Analysis): number {
  const positions = relaxPositions(analysis, analysis.mol.atoms.length <= 12 ? 900 : 240);
  return dipoleMagnitude({ ...analysis.mol, atoms: analysis.mol.atoms.map((a, i) => ({ ...a, pos: positions[i]! })) });
}
export const isPolar = (dipole: number): boolean => dipole > POLAR_THRESHOLD;

/** The atom the charge question is about: the most strongly charged one, else the busiest. */
export function chargeFocus(mol: Mol): number {
  let best = 0;
  let bestScore = -1;
  mol.atoms.forEach((a, i) => {
    if (isMetal(a.z) || a.coordinate.length > 0) return;
    const score = Math.abs(a.charge) * 1000 + (a.charge > 0 ? 100 : 0) + bondOrderSum(mol, i) * 10 + (a.z === 6 ? 0 : 5);
    if (score > bestScore) {
      best = i;
      bestScore = score;
    }
  });
  return best;
}

/** The two atoms of the most polar covalent bond, electron-poor atom first; null without polar bonds. */
export function strongestPull(mol: Mol): { from: number; to: number; delta: number } | null {
  let best: { from: number; to: number; delta: number } | null = null;
  for (const b of mol.bonds) {
    const [x, y] = [elementByZ(mol.atoms[b.a]!.z)!.en, elementByZ(mol.atoms[b.b]!.z)!.en];
    if (x === null || y === null) continue;
    const delta = Math.round(Math.abs(x - y) * 100) / 100;
    if (delta > (best?.delta ?? 0)) best = x < y ? { from: b.a, to: b.b, delta } : { from: b.b, to: b.a, delta };
  }
  return best;
}

/** Which calculation suits a molecule best. Larger molecules rotate through three topics by their size. */
export function topicFor(analysis: Analysis): Topic {
  const { mol, parts } = analysis;
  const chargeable = mol.atoms.some((a) => a.charge !== 0 && !isMetal(a.z) && a.coordinate.length === 0);
  if (chargeable && (parts.length > 1 || mol.atoms.length <= 40)) return "FORMAL_CHARGE";
  const heavy = mol.atoms.flatMap((a, i) => (a.z > 1 ? [i] : []));
  const centre = mol.atoms.findIndex((_a, i) => neighbors(mol, i).length >= 2);
  if (centre >= 0 && neighbors(mol, centre).length === mol.atoms.length - 1 && strongestPull(mol)) return "POLARITY";
  if ((unsaturation(mol) ?? 0) > 0 && heavy.length >= 3) return (["UNSATURATION", "POLARITY", "MOLAR_MASS"] as const)[mol.atoms.length % 3]!;
  if (heavy.length <= 6 && bondCensus(analysis)) return "ENTHALPY";
  return "MOLAR_MASS";
}

export interface CalcFacts {
  readonly topic: Topic;
  readonly molarMass: number;
  readonly composition: Readonly<Record<string, number>>;
  readonly polar: boolean;
  /** |Σ Δχ·û| of the bond arrows. */
  readonly dipole: number;
  /** Two or more ions: the charges themselves are apart, whatever the bond arrows say. */
  readonly ionic: boolean;
  /** Measured gas-phase dipole (D) of the few molecules whose lone pairs outweigh their bond arrows. */
  readonly measured: number | null;
  readonly pull: { from: string; to: string; delta: number } | null;
  readonly charge: { atom: number; element: string; valence: number; lonePairs: number; bonds: number; value: number };
  readonly unsaturation: number | null;
  readonly census: BondCensus[] | null;
  readonly enthalpy: number | null;
}

/** What the catalogue already knows about a molecule. */
export interface KnownFacts {
  readonly dipole: number;
  readonly measured?: number | null | undefined;
  readonly topic?: Topic | undefined;
}

/** Everything the five topics ask about, computed once per molecule. */
export function calcFacts(analysis: Analysis, known?: KnownFacts): CalcFacts {
  const { mol } = analysis;
  const dipole = known?.dipole ?? relaxedDipole(analysis);
  const measured = known?.measured ?? null;
  const ionic = analysis.parts.length > 1;
  const pull = strongestPull(mol);
  const focus = chargeFocus(mol);
  const atom = mol.atoms[focus]!;
  const census = bondCensus(analysis);
  const symbol = (i: number) => elementByZ(mol.atoms[i]!.z)!.symbol;
  return {
    topic: known?.topic ?? topicFor(analysis),
    molarMass: Math.round(molarMass(mol) * 1000) / 1000,
    composition: Object.fromEntries(composition(mol).map(({ element, count }) => [element.symbol, count])),
    polar: ionic || isPolar(measured ?? dipole),
    dipole: Math.round(dipole * 100) / 100,
    ionic,
    measured,
    pull: pull && { from: symbol(pull.from), to: symbol(pull.to), delta: pull.delta },
    charge: { atom: focus, element: symbol(focus), valence: valenceElectrons(atom.z), lonePairs: lonePairs(mol, focus), bonds: bondOrderSum(mol, focus), value: atom.charge },
    unsaturation: unsaturation(mol),
    census,
    enthalpy: census && atomizationEnthalpy(census),
  };
}

/** What a player answers. Only the fields of the current topic matter; everything is untrusted input. */
export interface CalcAnswer {
  readonly mode: CalcMode;
  readonly molarMassAnswer?: number;
  readonly isPolarAnswer?: boolean;
  readonly formalChargeAnswer?: number;
  readonly unsaturationAnswer?: number;
  readonly enthalpyAnswer?: number;
  /** Mass balance: atoms per element put on the scale. Energy bricks: bonds per type. */
  readonly counts?: Readonly<Record<string, number>>;
  /** Tug of war: element symbol that wins the electrons, "=" when nobody does. */
  readonly pullAnswer?: string;
}

const close = (given: number | undefined, expected: number): boolean =>
  typeof given === "number" && Number.isFinite(given) && Math.abs(given - expected) <= Math.abs(expected) * TOLERANCE + 1e-9;
const exact = (given: number | undefined, expected: number | null): boolean => typeof given === "number" && given === expected;
const sameCounts = (given: Readonly<Record<string, number>> | undefined, expected: Readonly<Record<string, number>>): boolean => {
  if (!given) return false;
  const keys = new Set([...Object.keys(given), ...Object.keys(expected)]);
  return [...keys].every((k) => (Object.hasOwn(given, k) ? given[k]! : 0) === (Object.hasOwn(expected, k) ? expected[k]! : 0));
};

/** Grade the visual puzzle of the molecule's topic. */
export function visualPassed(facts: CalcFacts, answer: CalcAnswer): boolean {
  switch (facts.topic) {
    case "MOLAR_MASS": return sameCounts(answer.counts, facts.composition);
    case "FORMAL_CHARGE": return exact(answer.formalChargeAnswer, facts.charge.value);
    case "UNSATURATION": return exact(answer.unsaturationAnswer, facts.unsaturation);
    case "POLARITY": return answer.isPolarAnswer === facts.polar && answer.pullAnswer === (facts.pull?.to ?? "=");
    case "ENTHALPY": return sameCounts(answer.counts, Object.fromEntries((facts.census ?? []).map((b) => [b.key, b.count])));
  }
}

/** Questions of the formula mode: molar mass and polarity always, plus the topic's own number. */
export type ProField = "molarMassAnswer" | "isPolarAnswer" | "formalChargeAnswer" | "unsaturationAnswer" | "enthalpyAnswer";
export function proFields(facts: CalcFacts): ProField[] {
  const extra: Partial<Record<Topic, ProField>> = { FORMAL_CHARGE: "formalChargeAnswer", UNSATURATION: "unsaturationAnswer", ENTHALPY: "enthalpyAnswer" };
  const own = extra[facts.topic];
  return ["molarMassAnswer", "isPolarAnswer", ...(own ? [own] : [])];
}

/** The formula answers that are wrong; empty when all are right. */
export function proMistakes(facts: CalcFacts, answer: CalcAnswer): ProField[] {
  return proFields(facts).filter((field) => {
    switch (field) {
      case "molarMassAnswer": return !close(answer.molarMassAnswer, facts.molarMass);
      case "isPolarAnswer": return answer.isPolarAnswer !== facts.polar;
      case "formalChargeAnswer": return !exact(answer.formalChargeAnswer, facts.charge.value);
      case "unsaturationAnswer": return !exact(answer.unsaturationAnswer, facts.unsaturation);
      case "enthalpyAnswer": return !close(answer.enthalpyAnswer, facts.enthalpy ?? Number.NaN);
    }
  });
}

export interface SolutionStep {
  /** Key of the explanation in the interface's locale files (game:solution.<key>). */
  readonly key: string;
  readonly params: Readonly<Record<string, string | number>>;
  /** The arithmetic itself, which reads the same in every language. */
  readonly math: string;
}

const round = (v: number, digits = 3) => String(Math.round(v * 10 ** digits) / 10 ** digits);
/** "C–H", "C=O" …: hydrogen is written last. */
export function enthalpyLabel(key: string): string {
  const [a, b, order] = key.split("-") as [string, string, string];
  const mark = order === "2" ? "=" : order === "3" ? "≡" : order === "ar" ? "⋯" : "–";
  const [first, second] = a === "1" && b !== "1" ? [b, a] : [a, b];
  return `${elementByZ(Number(first))!.symbol}${mark}${elementByZ(Number(second))!.symbol}`;
}

/** The worked solution: the topic's own reasoning first, then molar mass and polarity. */
export function workedSolution(facts: CalcFacts): SolutionStep[] {
  const steps: SolutionStep[] = [];
  const mass = (): void => {
    const terms = Object.entries(facts.composition).map(([symbol, count]) => ({ symbol, count }));
    steps.push({ key: "massCount", params: { atoms: terms.reduce((s, t) => s + t.count, 0) }, math: terms.map((t) => `${t.count} ${t.symbol}`).join(" + ") });
    steps.push({ key: "massSum", params: {}, math: `${terms.map((t) => `${t.count} × ${elementWeight(t.symbol)}`).join(" + ")} = ${facts.molarMass.toFixed(3)} g/mol` });
  };
  const polarity = (): void => {
    if (!facts.pull) {
      steps.push({ key: "polarityNone", params: {}, math: "Δχ = 0" });
      return;
    }
    const { from, to, delta } = facts.pull;
    steps.push({ key: "polarityPull", params: { from, to }, math: `Δχ(${from}–${to}) = |${electronegativity(from)} − ${electronegativity(to)}| = ${delta.toFixed(2)}` });
    if (facts.ionic) steps.push({ key: "polarityIonic", params: {}, math: "δ⁺ → δ⁻" });
    else if (facts.measured !== null) steps.push({ key: facts.polar ? "polarityLonePair" : "polarityWeak", params: {}, math: `μ = ${facts.measured.toFixed(2)} D` });
    else steps.push({ key: facts.polar ? "polarityAdds" : "polarityCancels", params: {}, math: `|Σ Δχ·û| = ${facts.dipole.toFixed(2)}` });
  };
  if (facts.topic === "FORMAL_CHARGE") {
    const { element, valence, lonePairs: pairs, bonds, value } = facts.charge;
    steps.push({ key: "chargeRule", params: { element }, math: "FC = V − (2·LP + B)" });
    steps.push({ key: "chargeValue", params: { element, valence, pairs, bonds }, math: `${valence} − (2·${pairs} + ${bonds}) = ${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value)}` });
  }
  if (facts.topic === "UNSATURATION" && facts.unsaturation !== null) {
    const get = (symbols: string[]) => symbols.reduce((s, x) => s + (facts.composition[x] ?? 0), 0);
    const [c, n, h] = [get(["C", "Si"]), get(["N", "P", "B"]), get(["H", "F", "Cl", "Br", "I"])];
    steps.push({ key: "unsaturationRule", params: {}, math: "IHD = (2C + 2 + N − H − X) / 2" });
    steps.push({ key: "unsaturationValue", params: { count: facts.unsaturation }, math: `(2·${c} + 2 + ${n} − ${h}) / 2 = ${facts.unsaturation}` });
  }
  if (facts.topic === "ENTHALPY" && facts.census && facts.enthalpy !== null) {
    steps.push({ key: "enthalpyCount", params: { bonds: facts.census.reduce((s, b) => s + b.count, 0) }, math: facts.census.map((b) => `${b.count} × ${enthalpyLabel(b.key)}`).join(" + ") });
    steps.push({ key: "enthalpySum", params: {}, math: `${facts.census.map((b) => `${b.count} × ${b.kj}`).join(" + ")} = ${round(facts.enthalpy, 0)} kJ/mol` });
  }
  if (facts.topic === "POLARITY") {
    polarity();
    mass();
  } else {
    mass();
    polarity();
  }
  return steps;
}

const elementWeight = (symbol: string) => String(elementBySymbol(symbol)!.weight);
const electronegativity = (symbol: string) => elementBySymbol(symbol)!.en!.toFixed(2);
