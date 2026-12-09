/**
 * The engine-written parts of a repair report, in the reader's language. Both engines send English
 * text plus keys (methodKey, detailsKey + detailsParams, residualEnergy.kind + model, reasonKey);
 * the English is the fallback when a key is missing or unknown.
 */
import i18next from "i18next";
import type { RepairReport } from "@/ipc/schema";
import { issueText } from "./actions";

type Method = NonNullable<RepairReport["methods"]>[number];
type Energy = NonNullable<RepairReport["residualEnergy"]>;

/** ICU `select` matches strings, so true/false become "true"/"false"; counts stay numbers for plurals. */
function icuParams(params: Record<string, string | number | boolean> = {}): Record<string, string | number> {
  return Object.fromEntries(Object.entries(params).map(([k, v]) => [k, typeof v === "boolean" ? String(v) : v]));
}

export function methodName(m: Method): string {
  return m.methodKey ? i18next.t(`repair.methodName.${m.methodKey}`, { defaultValue: m.method }) : m.method;
}

export function methodDetails(m: Method): string {
  return m.detailsKey ? i18next.t(`repair.details.${m.detailsKey}`, { defaultValue: m.details, ...icuParams(m.detailsParams) }) : m.details;
}

/** "GFN2-xTB total energy", "MMFF94s potential energy", … */
export function energyMethod(e: Energy): string {
  return e.kind && e.model ? i18next.t(`repair.energy.${e.kind}`, { defaultValue: e.method, model: e.model }) : e.method;
}

/** Why a repair failed: a known reason, else the first remaining error (the engines' `reason` is its English text). */
export function failureText(report: RepairReport): string {
  if (report.reasonKey) return i18next.t(`repair.reason.${report.reasonKey}`, { defaultValue: report.reason ?? "" });
  const first = report.remainingIssues?.[0];
  return first ? issueText(first.code, first.params, report.reason ?? first.message) : (report.reason ?? "");
}
