/** The player's calculation answer: how a draft becomes the numbers that are graded, here and on the server. */
import { type CalcAnswer, type CalcFacts, type ProField, proFields, visualPassed } from "@shared/calculations.ts";
import { readDecimalReadings } from "@/lib/i18n";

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

/**
 * A number the way people type it: "18.015", "18,015", " 1 234.5 ", "1,234.5", "1.234,5" and "−2". Where one mark could
 * be a decimal sign or group thousands ("1,234" in English), the reading nearer to `like` counts: a number of the
 * size that is asked for, so nobody loses a right answer to a comma.
 */
export function readNumber(text: string | undefined, lng: string, like = 1): number | undefined {
  let plain = (text ?? "").replace(/\s/g, "").replace("–", "-");
  const [point, comma] = [plain.lastIndexOf("."), plain.lastIndexOf(",")];
  const groups = point >= 0 && comma >= 0 ? (point > comma ? "," : ".") : /^[^.,]*([.,])\d{3}(\1\d{3})+$/.exec(plain)?.[1];
  if (groups) {
    const whole = plain.split(groups === "," ? "." : ",")[0]!;
    // Thousands are groups of three; anything else is a slip that nobody should guess at.
    if (!new RegExp(`^[-+−]?\\d{1,3}(\\${groups}\\d{3})+$`).test(whole)) return undefined;
    plain = plain.replaceAll(groups, "");
  }
  const far = (value: number) => Math.abs(Math.log(Math.abs(value) || 1e-9) - Math.log(Math.abs(like) || 1e-9));
  return (groups ? readDecimalReadings(plain, lng).slice(0, 1) : readDecimalReadings(plain, lng)).sort((a, b) => far(a) - far(b))[0];
}

/** The size of number a field asks for. */
const sizeOf = (facts: CalcFacts, field: ProField): number =>
  (field === "molarMassAnswer" ? facts.molarMass : field === "enthalpyAnswer" ? facts.enthalpy : null) ?? 1;

export function visualAnswer(facts: CalcFacts, draft: Draft): CalcAnswer {
  switch (facts.topic) {
    case "MOLAR_MASS":
    case "ENTHALPY": return { mode: "COZY_VISUAL", counts: draft.counts };
    case "FORMAL_CHARGE": return { mode: "COZY_VISUAL", ...(draft.charge === null ? {} : { formalChargeAnswer: draft.charge }) };
    case "UNSATURATION": return { mode: "COZY_VISUAL", unsaturationAnswer: draft.rings + draft.extra };
    case "POLARITY": return { mode: "COZY_VISUAL", ...(draft.pull === null ? {} : { pullAnswer: draft.pull }), ...(draft.polar === null ? {} : { isPolarAnswer: draft.polar }) };
  }
}
export function proAnswer(facts: CalcFacts, draft: Draft, lng: string): CalcAnswer {
  const numbers = (["molarMassAnswer", "formalChargeAnswer", "unsaturationAnswer", "enthalpyAnswer"] as const).flatMap((field) => {
    const value = readNumber(draft.fields[field], lng, sizeOf(facts, field));
    return value === undefined ? [] : [[field, value] as const];
  });
  return { mode: "PRO_FORMULA", ...Object.fromEntries(numbers), ...(draft.polar === null ? {} : { isPolarAnswer: draft.polar }) };
}

/** Whether there is an answer to check at all; an empty form is not a wrong answer. */
export function answered(facts: CalcFacts, draft: Draft, pro: boolean, lng: string): boolean {
  if (pro) return proFields(facts).every((field) => (field === "isPolarAnswer" ? draft.polar !== null : readNumber(draft.fields[field], lng) !== undefined));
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
