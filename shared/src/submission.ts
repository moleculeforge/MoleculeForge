/**
 * The one path from a drawn molecule to a score. The server runs it on every submission; the
 * offline game runs the same function on the device.
 */
import { analyze, canonicalHash, type CanonicalHash } from "./canonical.ts";
import type { Catalog, CatalogEntry } from "./catalog.ts";
import { type CalcAnswer, type CalcFacts, type CalcMode, type ProField, calcFacts, proMistakes, visualPassed } from "./calculations.ts";
import { elementByZ } from "./chemistryConstants.ts";
import type { BondOrder, SnapAtom, SnapBond, Snapshot } from "./graph.ts";
import { type ChemIssue, validateMolecule } from "./precision.ts";
import { type CalcOutcome, type ScoreBreakdown, finalScore, heuristicBase, measure, safeCount } from "./scoring.ts";
import { hillFormula } from "./canonical.ts";

export const MAX_ATOMS = 400;
export const MAX_BONDS = 480;
/** Coordinates beyond this (Å) are not a molecule. */
const MAX_COORDINATE = 500;

export const GAME_MODES = ["ZEN_SANDBOX", "STORY_CLINIC", "DAILY_MYSTERY", "STICKER_ALBUMS", "RANKED_ARENA"] as const;
export type GameMode = (typeof GAME_MODES)[number];
export const isGameMode = (value: unknown): value is GameMode => GAME_MODES.includes(value as GameMode);

export interface Submission {
  readonly gameMode: GameMode;
  readonly challengeNonce: string;
  readonly snapshot: Snapshot;
  readonly calc: CalcAnswer;
  readonly invalidRetries: number;
  readonly hintsUsed: number;
}

export type ParseResult = { readonly ok: true; readonly value: Submission } | { readonly ok: false; readonly error: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const finite = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

function parseCalc(raw: unknown): CalcAnswer {
  if (!isRecord(raw)) return { mode: "SKIPPED" };
  const mode: CalcMode = raw.mode === "PRO_FORMULA" || raw.mode === "COZY_VISUAL" ? raw.mode : "SKIPPED";
  const counts: Record<string, number> = {};
  if (isRecord(raw.counts)) {
    for (const [key, value] of Object.entries(raw.counts).slice(0, 32)) {
      const n = finite(value);
      if (/^[\w-]{1,16}$/.test(key) && n !== undefined && Number.isInteger(n) && n >= 0) counts[key] = n;
    }
  }
  const number = (key: string) => {
    const v = finite(raw[key]);
    return v === undefined ? {} : { [key]: v };
  };
  return {
    mode,
    ...number("molarMassAnswer"), ...number("formalChargeAnswer"), ...number("unsaturationAnswer"), ...number("enthalpyAnswer"),
    ...(typeof raw.isPolarAnswer === "boolean" ? { isPolarAnswer: raw.isPolarAnswer } : {}),
    ...(typeof raw.pullAnswer === "string" ? { pullAnswer: raw.pullAnswer.slice(0, 3) } : {}),
    counts,
  };
}

/** Atoms and bonds of a request, or the reason they are not a graph. Sizes are checked before anything is read. */
export function parseGraph(rawAtoms: unknown, rawBonds: unknown): { snapshot: Snapshot } | { error: string } {
  if (!Array.isArray(rawAtoms) || !Array.isArray(rawBonds)) return { error: "atoms and bonds must be lists" };
  if (rawAtoms.length === 0) return { error: "there are no atoms" };
  if (rawAtoms.length > MAX_ATOMS || rawBonds.length > MAX_BONDS) return { error: `at most ${MAX_ATOMS} atoms and ${MAX_BONDS} bonds` };
  const index = new Map<string, number>();
  const atoms: SnapAtom[] = [];
  for (const raw of rawAtoms as unknown[]) {
    if (!isRecord(raw) || typeof raw.id !== "string" || raw.id.length === 0 || raw.id.length > 40) return { error: "every atom needs an id" };
    if (index.has(raw.id)) return { error: "atom ids must be unique" };
    const z = finite(raw.atomicNumber);
    if (z === undefined || !elementByZ(z)) return { error: "unknown element" };
    const charge = raw.formalCharge === undefined ? 0 : finite(raw.formalCharge);
    if (charge === undefined || !Number.isInteger(charge) || Math.abs(charge) > 4) return { error: "formal charges are whole numbers from -4 to 4" };
    const p = isRecord(raw.position3D) ? [finite(raw.position3D.x), finite(raw.position3D.y), finite(raw.position3D.z)] : [];
    if (p.length !== 3 || p.some((v) => v === undefined || Math.abs(v) > MAX_COORDINATE)) return { error: "every atom needs finite coordinates" };
    index.set(raw.id, atoms.length);
    atoms.push({ z, charge: charge || 0, pos: [p[0]!, p[1]!, p[2]!] });
  }
  const bonds: SnapBond[] = [];
  const seen = new Set<number>();
  for (const raw of rawBonds as unknown[]) {
    if (!isRecord(raw)) return { error: "a bond is not an object" };
    const a = typeof raw.sourceAtomId === "string" ? index.get(raw.sourceAtomId) : undefined;
    const b = typeof raw.targetAtomId === "string" ? index.get(raw.targetAtomId) : undefined;
    if (a === undefined || b === undefined || a === b) return { error: "a bond points to a missing atom" };
    const key = Math.min(a, b) * MAX_ATOMS + Math.max(a, b);
    if (seen.has(key)) return { error: "two atoms are bonded twice" };
    seen.add(key);
    if (raw.order !== 1 && raw.order !== 2 && raw.order !== 3 && raw.order !== 1.5) return { error: "bond orders are 1, 1.5, 2 or 3" };
    bonds.push({ a, b, order: raw.order as BondOrder });
  }
  return { snapshot: { atoms, bonds } };
}

/** Read an untrusted request body. Fields that are not listed here (scores, timestamps) are never looked at. */
export function parseSubmission(raw: unknown): ParseResult {
  if (!isRecord(raw)) return { ok: false, error: "the body must be an object" };
  if (!isGameMode(raw.gameMode)) return { ok: false, error: "unknown game mode" };
  if (typeof raw.challengeNonce !== "string" || !/^[\w-]{8,96}$/.test(raw.challengeNonce)) return { ok: false, error: "a challenge nonce is required" };
  const graph = parseGraph(raw.atoms, raw.bonds);
  if ("error" in graph) return { ok: false, error: graph.error };
  return {
    ok: true,
    value: {
      gameMode: raw.gameMode, challengeNonce: raw.challengeNonce, snapshot: graph.snapshot, calc: parseCalc(raw.calculationSubmission),
      invalidRetries: safeCount(raw.invalidSubmitRetries), hintsUsed: safeCount(raw.hintsUsed),
    },
  };
}

/** The request body for a molecule: ids are positions, coordinates are rounded to a thousandth of an ångström. */
export function encodeGraph(snapshot: Snapshot): { atoms: object[]; bonds: object[] } {
  const r = (v: number) => Math.round(v * 1000) / 1000;
  return {
    atoms: snapshot.atoms.map((a, i) => ({ id: `a${i}`, atomicNumber: a.z, formalCharge: a.charge, position3D: { x: r(a.pos[0]), y: r(a.pos[1]), z: r(a.pos[2]) } })),
    bonds: snapshot.bonds.map((b, i) => ({ id: `b${i}`, sourceAtomId: `a${b.a}`, targetAtomId: `a${b.b}`, order: b.order })),
  };
}

export interface Identified {
  readonly hash: CanonicalHash;
  readonly formula: string;
  readonly entry: CatalogEntry | null;
  /** A catalogue molecule with the same bonds but another handedness or double-bond geometry. */
  readonly near: CatalogEntry | null;
  readonly heavyAtoms: number;
  readonly base: number;
  readonly facts: CalcFacts;
}

/** Recognise and rate a molecule that has passed validation. */
export function identify(snapshot: Snapshot, catalog: Catalog): Identified {
  const analysis = analyze(snapshot);
  const hash = canonicalHash(analysis);
  const formula = hillFormula(analysis.mol.atoms);
  const { exact, near } = catalog.match(hash);
  const entry = exact && exact.formula === formula ? exact : null;
  return {
    hash, formula, entry, near,
    heavyAtoms: snapshot.atoms.filter((a) => a.z > 1).length,
    base: entry?.score ?? heuristicBase(measure(analysis)),
    facts: calcFacts(analysis, entry ? { dipole: entry.dipole, measured: entry.measured, topic: entry.topic } : undefined),
  };
}

export interface EvaluationContext {
  readonly catalog: Catalog;
  /** Failed submissions and hints the server itself counted; the larger of its and the client's number applies. */
  readonly invalidRetries: number;
  readonly hintsUsed: number;
  /** Wrong calculation answers already given for this challenge. */
  readonly calcAttempts: number;
}

export type Evaluation =
  | { readonly status: "INVALID"; readonly issues: readonly ChemIssue[] }
  | { readonly status: "CALC_RETRY"; readonly molecule: Identified; readonly mistakes: readonly ProField[]; readonly mode: CalcMode }
  | {
      readonly status: "SCORED"; readonly molecule: Identified; readonly score: ScoreBreakdown; readonly calcMode: CalcMode;
      readonly calcPassed: boolean; readonly firstTryPro: boolean;
    };

export function evaluateSubmission(submission: Submission, context: EvaluationContext): Evaluation {
  const { ok, issues } = validateMolecule(submission.snapshot);
  if (!ok) return { status: "INVALID", issues };
  const molecule = identify(submission.snapshot, context.catalog);
  const { calc } = submission;
  let outcome: CalcOutcome = "OTHER";
  let calcPassed = false;
  if (calc.mode === "COZY_VISUAL") {
    if (!visualPassed(molecule.facts, calc)) return { status: "CALC_RETRY", molecule, mistakes: [], mode: calc.mode };
    outcome = "VISUAL_PASSED";
    calcPassed = true;
  } else if (calc.mode === "PRO_FORMULA") {
    const mistakes = proMistakes(molecule.facts, calc);
    if (mistakes.length > 0) return { status: "CALC_RETRY", molecule, mistakes, mode: calc.mode };
    if (context.calcAttempts === 0) outcome = "PRO_FIRST_TRY";
    calcPassed = true;
  }
  const score = finalScore({
    base: molecule.base, calc: outcome,
    invalidRetries: Math.max(context.invalidRetries, submission.invalidRetries),
    hintsUsed: Math.max(context.hintsUsed, submission.hintsUsed),
  });
  return { status: "SCORED", molecule, score, calcMode: calc.mode, calcPassed, firstTryPro: outcome === "PRO_FIRST_TRY" };
}

/** The Zen Sandbox only fills the Codex; every other mode also counts for the month. */
export const isRankedMode = (mode: GameMode): boolean => mode !== "ZEN_SANDBOX";
