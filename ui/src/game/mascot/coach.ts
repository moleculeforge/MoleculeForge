/** What Orbit says about a drawing: the most useful next step, never an alarm. */
import type { Analysis } from "@shared/canonical.ts";
import { elementGap, stereoDifferences } from "@shared/compare.ts";
import type { Snapshot } from "@shared/graph.ts";
import type { ChemIssue, IssueCode, Validation } from "@shared/precision.ts";
import { canonicalHash, displayFormula, hillFormula } from "@shared/canonical.ts";
import type { CatalogEntry } from "@shared/catalog.ts";

export interface Advice {
  /** Text in game:coach.<key>. */
  readonly key: string;
  readonly params: Readonly<Record<string, string | number>>;
  readonly atoms: readonly number[];
  /** Geometry that has to be turned over to reach the target. */
  readonly flip?: { readonly atoms: readonly number[]; readonly bonds: readonly number[] };
}

/** Mistakes come before unfinished work, and unfinished valences before the odd electron they leave behind. */
const ORDER: readonly IssueCode[] = [
  "UNKNOWN_ELEMENT", "TOO_COMPLEX", "KEKULE_INVALID", "HYDROGEN_DUET", "OCTET_EXCEEDED", "VALENCE_EXCEEDED", "COORDINATION", "CHARGE_UNUSUAL",
  "VALENCE_INCOMPLETE", "RADICAL", "DISCONNECTED", "CHARGE_UNBALANCED", "IONS_TOO_FAR", "EMPTY",
];

export const say = (issue: ChemIssue): Advice => ({ key: issue.code, params: issue.params, atoms: issue.atoms });

/** "2 C and 1 O" as symbols with counts, largest gap first. */
const list = (gap: Readonly<Record<string, number>>, sign: 1 | -1): string =>
  Object.entries(gap).filter(([, n]) => n * sign > 0).sort(([, a], [, b]) => (b - a) * sign).map(([el, n]) => `${Math.abs(n)} ${el}`).join(", ");

/** Advice while a drawing is in progress. */
export function adviceFor(report: Validation, analysis: Analysis | null, snapshot: Snapshot, target: { entry: CatalogEntry; structure: Snapshot } | null): Advice {
  const issue = [...report.issues].sort((a, b) => ORDER.indexOf(a.code) - ORDER.indexOf(b.code))[0];
  if (issue && issue.code !== "VALENCE_INCOMPLETE" && issue.code !== "RADICAL" && issue.code !== "DISCONNECTED" && issue.code !== "EMPTY") return say(issue);
  if (target && snapshot.atoms.length > 0) {
    const gap = elementGap(snapshot, target.structure);
    const heavy = Object.fromEntries(Object.entries(gap).filter(([el]) => el !== "H"));
    const [missing, extra] = [list(heavy, 1), list(heavy, -1)];
    if (extra) return { key: "tooMany", params: { list: extra }, atoms: [] };
    if (missing) return { key: "stillToAdd", params: { list: missing }, atoms: [] };
    if (!issue && Object.keys(gap).length > 0) return { key: "otherFormula", params: { drawn: displayFormula(hillFormula(snapshot.atoms)), wanted: displayFormula(target.entry.formula) }, atoms: [] };
    if (!issue && analysis) {
      const hash = canonicalHash(analysis).full;
      if (hash === target.entry.hash || target.entry.aliases.includes(hash)) return { key: "ready", params: {}, atoms: [] };
      const flip = stereoDifferences(snapshot, target.structure);
      if (flip && flip.atoms.length + flip.bonds.length > 0) return { key: "mirror", params: { count: flip.atoms.length + flip.bonds.length }, atoms: flip.atoms, flip };
      return { key: "isomer", params: { formula: displayFormula(target.entry.formula) }, atoms: [] };
    }
  }
  return issue ? say(issue) : { key: "ready", params: {}, atoms: [] };
}
