/**
 * Progress details in two forms, as in the desktop engine (compute/mfcompute/progress.py): each
 * progress notification says what the engine is doing as a code with parameters (`detail`), which
 * the UI renders in the user's language (`progress.<code>` in src/locales/<locale>/common.json), and
 * as English text (`message`). A code both engines send has the same English template in both
 * (scripts/check-i18n.mjs checks this).
 */
const TEXT = {
  // Repair
  detect: "Checking valence, charges and aromaticity",
  perceive: "Perceiving hybridisation and VSEPR geometry",
  embed: "Generating 3D coordinates ({method})",
  report: "Writing the repair report",
  repairDone: "Repair complete",
  // Properties
  prepare: "Preparing the structure",
  descriptors: "Cheminformatics descriptors",
  forcefield: "Force-field optimisation",
  surfaceShape: "Surface area and shape",
  propertiesDone: "Properties complete",
  // Methods
  gradientTolerance: "{method}: gradient tolerance {tolerance}",
  minimizeDone: "Minimisation complete",
  // Library
  importing: "{name}",
} as const;

export type ProgressCode = keyof typeof TEXT;
export type ProgressParams = Record<string, string | number>;

/** What a job is doing: a code and the values of its template's placeholders. */
export interface Say {
  code: ProgressCode;
  params: ProgressParams;
}

export function say(code: ProgressCode, params: ProgressParams = {}): Say {
  return { code, params };
}

/** The English text of a detail. */
export function sayText({ code, params }: Say): string {
  return TEXT[code].replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));
}
