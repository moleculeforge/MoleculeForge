/**
 * A result's warnings in the reader's language. Both engines send each warning twice: as an English
 * sentence (`warnings`: exports, the assistant) and as a code with its parameters (`warningCodes`),
 * shown here as `<family>.<code>`. The English sentence stands in for a code this version does not know,
 * and for a result saved before warnings had codes.
 */
import i18next from "i18next";
import type { WarningCode } from "@/ipc/schema";

/** simWarning: simulations (sim/notes.py, src/lite/engine/properties.ts); qcWarning: quantum chemistry (qc/notes.py). */
export type WarningFamily = "simWarning" | "qcWarning";

export function warningLines(family: WarningFamily, result: { warnings: string[]; warningCodes: WarningCode[] }): string[] {
  if (result.warningCodes.length !== result.warnings.length) return result.warnings;
  return result.warningCodes.map((w, i) => i18next.t(`${family}.${w.code}`, { ...w.params, defaultValue: result.warnings[i] }));
}
