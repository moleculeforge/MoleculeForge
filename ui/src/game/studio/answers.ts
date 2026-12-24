/** The player's calculation answer: how a draft becomes the numbers that are graded, here and on the server. */
import { type CalcAnswer, type CalcFacts, type ProField, proFields, visualPassed } from "@shared/calculations.ts";

/** What has been entered so far. Numbers of the formula mode stay text until they are sent. */
export interface Draft {
  readonly counts: Readonly<Record<string, number>>;
  readonly charge: number | null;
  readonly rings: number;
  readonly extra: number;
  readonly pull: string | null;
  readonly polar: boolean | null;
  readonly fields: Readonly<Partial<Record<ProField, string>>>;
}
export const EMPTY_DRAFT: Draft = { counts: {}, charge: null, rings: 0, extra: 0, pull: null, polar: null, fields: {} };

/** "18.015", "18,015", " 1 234.5 " and "−2" are all numbers people type. */
export function readNumber(text: string | undefined): number | undefined {
  if (!text) return undefined;
  let plain = text.replace(/[\s\u00a0\u202f]/g, "").replace(/[−–]/g, "-");
  // A comma is a decimal sign unless the text already has a point, or it groups thousands ("1,234").
  plain = plain.includes(".") || /^\d{1,3}(,\d{3})+$/.test(plain) ? plain.replace(/,/g, "") : plain.replace(",", ".");
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(plain)) return undefined;
  return Number(plain);
}

export function visualAnswer(facts: CalcFacts, draft: Draft): CalcAnswer {
  switch (facts.topic) {
    case "MOLAR_MASS":
    case "ENTHALPY": return { mode: "COZY_VISUAL", counts: draft.counts };
    case "FORMAL_CHARGE": return { mode: "COZY_VISUAL", ...(draft.charge === null ? {} : { formalChargeAnswer: draft.charge }) };
    case "UNSATURATION": return { mode: "COZY_VISUAL", unsaturationAnswer: draft.rings + draft.extra };
    case "POLARITY": return { mode: "COZY_VISUAL", ...(draft.pull === null ? {} : { pullAnswer: draft.pull }), ...(draft.polar === null ? {} : { isPolarAnswer: draft.polar }) };
  }
}
export function proAnswer(draft: Draft): CalcAnswer {
  const numbers = (["molarMassAnswer", "formalChargeAnswer", "unsaturationAnswer", "enthalpyAnswer"] as const).flatMap((field) => {
    const value = readNumber(draft.fields[field]);
    return value === undefined ? [] : [[field, value] as const];
  });
  return { mode: "PRO_FORMULA", ...Object.fromEntries(numbers), ...(draft.polar === null ? {} : { isPolarAnswer: draft.polar }) };
}

/** Whether there is an answer to check at all; an empty form is not a wrong answer. */
export function answered(facts: CalcFacts, draft: Draft, pro: boolean): boolean {
  if (pro) return proFields(facts).every((field) => (field === "isPolarAnswer" ? draft.polar !== null : readNumber(draft.fields[field]) !== undefined));
  switch (facts.topic) {
    case "MOLAR_MASS":
    case "ENTHALPY": return Object.values(draft.counts).some((n) => n > 0);
    case "FORMAL_CHARGE": return draft.charge !== null;
    case "UNSATURATION": return true;
    case "POLARITY": return draft.pull !== null && draft.polar !== null;
  }
}

/** Grade on this device first: a wrong puzzle answer needs no round trip. Formula answers always go to the referee. */
export const puzzleSolved = (facts: CalcFacts, draft: Draft): boolean => visualPassed(facts, visualAnswer(facts, draft));
