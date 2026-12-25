/**
 * Conjugation and Gasteiger–Marsili charges: ports of RDKit's ConjugHybrid.cpp and GasteigerCharges.cpp.
 */
import type { Atom, Bond } from "@/ipc/schema";
import { pyRound, type Perception } from "./rdkit";
import { DEFAULT_VALENCE, GASTEIGER_PARAMS, OUTER_ELECTRONS, SYMBOLS, VALENCE_LISTS } from "./tables.generated";

export interface Graph {
  n: number;
  neighbours: number[][];
  bondOf: Map<string, number>;
  bonds: { a: number; b: number; order: number; aromatic: boolean }[];
  /** Atoms with a fixed hydrogen count (RDKit counts those hydrogens as explicit valence). */
  fixedH: boolean[];
}

/** What the charges need of a molecule: its bonds, and which atoms hold a fixed number of hydrogens. */
export type Bonded = { atoms: Pick<Atom, "hCount">[]; bonds: Pick<Bond, "a" | "b">[] };

export function graphOf(m: Bonded, perception: Perception): Graph {
  const neighbours = m.atoms.map(() => [] as number[]);
  const bondOf = new Map<string, number>();
  m.bonds.forEach((b, i) => {
    neighbours[b.a]!.push(b.b);
    neighbours[b.b]!.push(b.a);
    bondOf.set(`${b.a}-${b.b}`, i);
    bondOf.set(`${b.b}-${b.a}`, i);
  });
  return {
    n: m.atoms.length, neighbours, bondOf,
    bonds: m.bonds.map((b, i) => ({ a: b.a, b: b.b, order: perception.kekule[i] ?? 1, aromatic: perception.aromaticBonds.has(i) })),
    fixedH: m.atoms.map((a) => a.hCount !== null && a.hCount !== undefined),
  };
}

// ---------------------------------------------------------------------------------------------
// Conjugation (RDKit ConjugHybrid.cpp setConjugation) for the Gasteiger charge split
// ---------------------------------------------------------------------------------------------

function valenceContrib(g: Graph, bond: number): number {
  const b = g.bonds[bond]!;
  return b.aromatic ? 1.5 : b.order;
}

function countAtomElec(g: Graph, p: Perception, i: number): number {
  const a = p.atoms[i]!;
  const dv = DEFAULT_VALENCE[a.z] ?? -1;
  if (dv <= 1) return -1;
  const degree = g.neighbours[i]!.length + a.hs;
  if (degree > 3) return -1;
  const nlp = Math.max((OUTER_ELECTRONS[a.z] ?? 0) - dv - a.charge, 0);
  let res = dv - degree + nlp - a.radicals;
  if (res > 1) {
    const explicitValence = a.totalValence - (g.fixedH[i] ? 0 : a.hs);
    const unsaturations = explicitValence - g.neighbours[i]!.length;
    if (unsaturations > 1) res = 1;
  }
  return res;
}

function isConjugationCandidate(g: Graph, p: Perception, i: number): boolean {
  const a = p.atoms[i]!;
  const vals = VALENCE_LISTS[a.z] ?? [-1];
  if (!a.charge && vals[0]! >= 0 && a.totalValence > vals[0]!) return false;
  const nouter = OUTER_ELECTRONS[a.z] ?? 0;
  const totalDegree = g.neighbours[i]!.length + a.hs;
  return (a.z <= 10 || (nouter !== 5 && nouter !== 6) || (nouter === 6 && totalDegree < 2)) && countAtomElec(g, p, i) > 0;
}

export function conjugatedBonds(g: Graph, p: Perception): boolean[] {
  const conj = g.bonds.map((b) => b.aromatic);
  const info = p.atoms.map((a, i) => {
    const candidate = isConjugationCandidate(g, p, i);
    return { candidate, substituents: candidate ? g.neighbours[i]!.length + a.hs : 0 };
  });
  p.atoms.forEach((_, i) => {
    const me = info[i]!;
    if (!me.candidate || me.substituents < 2 || me.substituents > 3) return;
    const incident = g.neighbours[i]!.map((n) => g.bondOf.get(`${i}-${n}`)!);
    for (const b1 of incident) {
      const other1 = g.bonds[b1]!.a === i ? g.bonds[b1]!.b : g.bonds[b1]!.a;
      if (valenceContrib(g, b1) < 1.5 || !info[other1]!.candidate) continue;
      for (const b2 of incident) {
        if (b1 === b2) continue;
        const other2 = g.bonds[b2]!.a === i ? g.bonds[b2]!.b : g.bonds[b2]!.a;
        if (info[other2]!.substituents > 3) continue;
        if (info[other2]!.candidate) {
          conj[b1] = true;
          conj[b2] = true;
        }
      }
    }
  });
  return conj;
}

// ---------------------------------------------------------------------------------------------
// Gasteiger–Marsili PEOE (RDKit GasteigerCharges.cpp)
// ---------------------------------------------------------------------------------------------

const IONXH = 20.02;
const DAMP = 0.5;
const DAMP_SCALE = 0.5;

function gasteigerParams(element: string, mode: string): [number, number, number] {
  return GASTEIGER_PARAMS[`${element}|${mode}`] ?? GASTEIGER_PARAMS["X|*"]!;
}

export function gasteigerCharges(m: Bonded, p: Perception, nIter = 12): (number | null)[] {
  const g = graphOf(m, p);
  const n = g.n;
  const charges = new Array<number>(n).fill(0);
  const conj = conjugatedBonds(g, p);
  // splitChargeConjugated
  p.atoms.forEach((atom, aix) => {
    let formal = atom.charge;
    if (Math.abs(formal) > 1e-12 && Math.abs(charges[aix]!) < 1e-12) {
      const marker = [aix];
      for (const aax of g.neighbours[aix]!) {
        const b1 = g.bondOf.get(`${aix}-${aax}`)!;
        if (!conj[b1]) continue;
        for (const yax of g.neighbours[aax]!) {
          const b2 = g.bondOf.get(`${aax}-${yax}`)!;
          if (b2 === b1 || !conj[b2]) continue;
          if (p.atoms[yax]!.z === atom.z) {
            formal += p.atoms[yax]!.charge;
            marker.push(yax);
          }
        }
      }
      for (const mci of marker) charges[mci] = formal / marker.length;
    }
  });
  const params = p.atoms.map((atom, i) => {
    const elem = SYMBOLS[atom.z] ?? "X";
    let mode = atom.hybridization === "sp3" ? "sp3" : atom.hybridization === "sp2" ? "sp2" : atom.hybridization === "sp" ? "sp" : "";
    if (!mode) {
      if (atom.z === 1) mode = "*";
      else if (atom.z === 16) {
        const no = g.neighbours[i]!.filter((nb) => p.atoms[nb]!.z === 8).length;
        mode = no === 2 ? "so2" : no === 1 ? "so" : "sp3";
      }
    }
    return gasteigerParams(elem, mode);
  });
  const ionX = p.atoms.map((atom, i) => (atom.z === 1 ? IONXH : params[i]![0] + params[i]![1] + params[i]![2]));
  const hParams = gasteigerParams("H", "*");
  const hChrg = new Array<number>(n).fill(0);
  const energ = new Array<number>(n).fill(0);
  let damp = DAMP;
  for (let it = 0; it < nIter; it++) {
    for (let a = 0; a < n; a++) energ[a] = params[a]![0] + charges[a]! * (params[a]![1] + params[a]![2] * charges[a]!);
    for (let aix = 0; aix < n; aix++) {
      let dq = 0;
      for (const nbr of g.neighbours[aix]!) {
        const dx = energ[nbr]! - energ[aix]!;
        const sgn = dx < 0 ? 0 : 1;
        dq += dx / (sgn * (ionX[aix]! - ionX[nbr]!) + ionX[nbr]!);
      }
      const niHs = p.atoms[aix]!.hs;
      if (niHs > 0) {
        const qHs = hChrg[aix]! / niHs;
        const enr = hParams[0] + qHs * (hParams[1] + hParams[2] * qHs);
        const dx = enr - energ[aix]!;
        const sgn = dx < 0 ? 0 : 1;
        const dqH = dx / (sgn * (ionX[aix]! - IONXH) + IONXH);
        dq += niHs * dqH;
        hChrg[aix]! -= niHs * dqH * damp;
      }
      charges[aix]! += damp * dq;
    }
    damp *= DAMP_SCALE;
  }
  return charges.map((q) => (Number.isFinite(q) ? pyRound(q, 4) : null));
}
