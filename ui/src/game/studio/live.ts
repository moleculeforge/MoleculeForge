/** What the studio knows about the drawing at any moment, worked out once per change. */
import { useMemo } from "react";
import { canonicalHash, displayFormula, hillFormula, type Analysis } from "@shared/canonical.ts";
import { type CalcFacts, isPolar, molarMass, type ProField, proFields, unsaturation } from "@shared/calculations.ts";
import type { CatalogEntry, LivingEffect } from "@shared/catalog.ts";
import { detectGroups, type FunctionalGroup } from "@shared/functionalGroups.ts";
import { totalCharge } from "@shared/graph.ts";
import { dipoleMagnitude } from "@shared/precision.ts";
import { heuristicBase, measure } from "@shared/scoring.ts";
import type { Identified } from "@shared/submission.ts";
import { useStudio } from "../bridge/adapter";
import { catalog } from "../lib/chem";

export interface Live {
  readonly formula: string;
  readonly mass: number;
  readonly base: number;
  readonly charge: number;
  readonly unsaturation: number | null;
  readonly rings: number;
  readonly aromatic: number;
  /** |Σ Δχ·û| of the bond arrows: the catalogue's value for a molecule it knows, else of the shape as it stands. */
  readonly dipole: number;
  /** Measured dipole (D) of the few molecules whose lone pairs outweigh their bond arrows. */
  readonly measured: number | null;
  readonly ionic: boolean;
  readonly polar: boolean;
  readonly groups: readonly [FunctionalGroup, number][];
  readonly centres: readonly { atom: number; label: string }[];
  readonly doubles: readonly { bond: number; label: string }[];
}

export function liveFacts(analysis: Analysis): Live {
  const { mol, rings, aromatic, stereo, parts } = analysis;
  const exact = catalog.match(canonicalHash(analysis)).exact;
  const dipole = exact?.dipole ?? dipoleMagnitude(mol);
  const measured = exact?.measured ?? null;
  const ionic = parts.length > 1;
  return {
    formula: displayFormula(hillFormula(mol.atoms)),
    mass: molarMass(mol),
    base: exact?.score ?? heuristicBase(measure(analysis)),
    charge: totalCharge(mol.atoms),
    unsaturation: unsaturation(mol),
    rings: rings.rings.length,
    aromatic: aromatic.filter(Boolean).length,
    dipole,
    measured,
    ionic,
    polar: ionic || isPolar(measured ?? dipole),
    groups: Object.entries(detectGroups(analysis).counts) as [FunctionalGroup, number][],
    centres: [...stereo.centers].map(([atom, label]) => ({ atom, label })),
    doubles: [...stereo.doubles].map(([bond, label]) => ({ bond, label })),
  };
}

/** A line of the drawer that would give an answer away. */
export type Asked = "mass" | "charge" | "rings" | "unsaturation" | "polarity";
const GIVES_AWAY: Readonly<Record<ProField, readonly Asked[]>> = {
  molarMassAnswer: ["mass"], isPolarAnswer: ["polarity"], formalChargeAnswer: ["charge"], unsaturationAnswer: ["rings", "unsaturation"], enthalpyAnswer: [],
};
const PUZZLE_ASKS: Readonly<Record<CalcFacts["topic"], ProField>> = {
  MOLAR_MASS: "molarMassAnswer", POLARITY: "isPolarAnswer", FORMAL_CHARGE: "formalChargeAnswer", UNSATURATION: "unsaturationAnswer", ENTHALPY: "enthalpyAnswer",
};
/** What the drawer keeps to itself while the calculation asks for it. */
export const askedFor = (facts: CalcFacts, pro: boolean): ReadonlySet<Asked> =>
  new Set((pro ? proFields(facts) : [PUZZLE_ASKS[facts.topic]]).flatMap((field) => GIVES_AWAY[field]));

/** Facts about the current drawing; null while there is nothing to say. */
export function useLive(): Live | null {
  const analysis = useStudio((s) => s.analysis);
  return useMemo(() => (analysis ? liveFacts(analysis) : null), [analysis]);
}

/** The living effect of a molecule. Discoveries outside the catalogue get one that suits their structure. */
export function effectFor(entry: CatalogEntry | null, molecule: Identified, analysis: Analysis): LivingEffect {
  if (entry) return entry.effect;
  if (molecule.facts.ionic) return "IONIC_CRYSTAL_LATTICE";
  if (analysis.mol.atoms.some((a) => a.coordinate.length > 2)) return "BIOLUMINESCENT_GLOW";
  const groups = detectGroups(analysis).counts;
  if (groups.ESTER || groups.ALDEHYDE) return "AROMA_PASTEL_PLUME";
  if (analysis.aromatic.filter(Boolean).length > 1) return "BIOLUMINESCENT_GLOW";
  if (groups.CARBOXYL) return "EFFERVESCENT_FIZZ";
  return "ENERGETIC_SPARK";
}
