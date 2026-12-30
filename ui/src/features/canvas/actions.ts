/**
 * Editor actions: every structural edit is committed as an undoable command, then validated
 * by the sidecar (chem.validateBonds). Invalid edits are auto-corrected as a separate undoable
 * command and announced with localised, non-blocking toasts (spec 7.3). With live physics on,
 * the 3D coordinates are relaxed with a quick force-field pass whose frames stream in live.
 */
import i18next from "i18next";
import { api } from "@/ipc/api";
import { RpcError } from "@/ipc/client";
import type { FixLog, ValidationResult } from "@/ipc/schema";
import { errorText } from "@/lib/errors";
import { trimHydrogens } from "@/lib/build3d";
import { IS_LITE } from "@/lib/edition";
import { builtAsDrawn, drawnOtherwise } from "@/lib/isomer";
import { applyCorrected, type Doc, forgetFamily, forgetStereo, sameStructure, stereoKnown, toRdkitLayout, withCoordinates } from "@/lib/molecule";
import { useApp } from "@/state/app";
import { type Command, useEditor } from "@/state/editor";
import { useValidation } from "@/state/validation";
import { ringsAsDrawn } from "./sketch";

export interface Focus {
  atoms: number[];
  bonds: number[];
}

let validationSeq = 0;
let relaxTimer: number | undefined;
let relaxJob: AbortController | null = null;

/** Localised description of one applied fix ("Changed bond 1–2 from double to single."). */
export function fixText(f: FixLog): string {
  return i18next.t(`issues:fix.${f.fix.op}`, { defaultValue: f.fix.description, ...flatten(f.fix.params) });
}

/** Localised reason for a fix (the issue that triggered it). */
export function fixReasonText(f: FixLog): string {
  return issueText(f.reason, f.reasonParams, f.reason);
}

function describeFixes(result: ValidationResult): string[] {
  return result.fixes.map(fixText);
}

function flatten(record: Record<string, unknown>): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(record)) if (typeof v === "string" || typeof v === "number") out[k] = v;
  return out;
}

export function issueText(code: string, params: Record<string, unknown>, fallback: string): string {
  return i18next.t(`issues:code.${code}`, { defaultValue: fallback, ...flatten(params) });
}

/** Takes over from the engine's validation while the game's studio borrows the canvas (GameSimulationBridge). */
export type EditReviewer = (edit: { focus: Focus; bondFormed: boolean }) => void;
let reviewer: EditReviewer | null = null;
export function setEditReviewer(next: EditReviewer | null): void {
  reviewer = next;
  if (next) {
    // A check, a relaxation or a drawing of wedges still on its way must not write into the borrowed document.
    validationSeq++;
    cancelRelax();
    window.clearTimeout(wedgeTimer);
    wedgeSeq++;
  }
}

/**
 * Commit an edit; ``announce`` shows the success/fix toast for bond-forming edits. Geometry edits
 * (a distance, angle or dihedral set by hand, a dragged group) pass `relax: false`, so live physics
 * does not undo them. `focus` names the atoms and bonds the edit gave other neighbours, charges or orders;
 * `sameCompound`: it only wrote out what the structure had already (its hydrogens); `asDrawn`: it was made in the
 * sketch, which the structure is to follow.
 */
export function commit(label: string, next: Doc, focus: Focus, announce = false, { relax = true, sameCompound = false, asDrawn = false }: { relax?: boolean; sameCompound?: boolean; asDrawn?: boolean } = {}): void {
  // A relaxation of the structure before this edit is out of date.
  cancelRelax();
  const editor = useEditor.getState();
  const same = sameCompound || sameStructure(editor.doc.molecule, next.molecule);
  editor.execute(label, forgetStereo(same ? next : forgetFamily(next)));
  reviewer?.({ focus, bondFormed: announce });
  void validate(focus, announce, { relax, asDrawn });
}

/**
 * Commit an edit made in the 2D sketch. An atom that carries explicit hydrogens (from the 3D builder
 * or a relaxation) first gives up those the edit leaves it too many of, nearest its partner first
 * (`partners[k]` for `atoms[k]`), so the structure stays valid instead of being auto-corrected. Then its double
 * bonds are turned to the isomer that is drawn.
 */
export function commitSketchEdit(label: string, next: Doc, atoms: number[], partners: (number | null)[], announce = false): void {
  // On loan to the game, its bridge sees the edit as it was drawn and makes room itself.
  const { doc, map } = trimHydrogens(next, reviewer ? [] : atoms, partners);
  const kept = atoms.map((i) => map[i] ?? -1).filter((i) => i >= 0);
  const bonds = doc.molecule.bonds.flatMap((b, k) => (kept.includes(b.a) && kept.includes(b.b) ? [k] : []));
  commit(label, builtAsDrawn(doc, kept), { atoms: kept, bonds }, announce, { asDrawn: true });
}

/** Commit atoms moved in the 2D sketch. The structure stays as it is, unless they were moved across a double bond: that draws the
 * other isomer, which it is turned to. */
export function commitSketchMove(next: Doc): void {
  const label = i18next.t("history.moveAtoms");
  if (drawnOtherwise(next).length) commit(label, builtAsDrawn(next), { atoms: [], bonds: [] }, false, { asDrawn: true });
  else useEditor.getState().execute(label, next);
}

let wedgeTimer: number | undefined;
let wedgeSeq = 0;

/** Recompute stereo wedges for the current layout (debounced); cleared when the stereo is not known. */
export function scheduleWedges(delay = 120): void {
  window.clearTimeout(wedgeTimer);
  wedgeTimer = window.setTimeout(() => void refreshWedges(), delay);
}

async function refreshWedges(): Promise<void> {
  const seq = ++wedgeSeq;
  const { doc } = useEditor.getState();
  const store = useValidation.getState();
  if (!stereoKnown(doc.molecule) || doc.molecule.atoms.length === 0 || doc.layout.length !== doc.molecule.atoms.length) {
    if (store.wedges.length) store.set({ wedges: [] });
    return;
  }
  try {
    const { wedges } = await api.wedges(doc.molecule, toRdkitLayout(doc.layout), !store.hideCarbonH);
    if (seq === wedgeSeq) useValidation.getState().set({ wedges });
  } catch {
    if (seq === wedgeSeq) useValidation.getState().set({ wedges: [] });
  }
}

/** Live physics relaxes what the user draws; above this size it would cost seconds per edit (the web edition's force field is
 * slower), so large systems are relaxed only on request ("Relax now", Repair). */
export const LIVE_PHYSICS_MAX_ATOMS = IS_LITE ? 200 : 500;

/** Whether the open structure is still `molecule`: what was checked for it is then still true. */
const stillOpen = (molecule: Doc["molecule"]) => sameStructure(useEditor.getState().doc.molecule, molecule);

/**
 * Validate the document; `relax: false` skips the live-physics relaxation (a loaded file or
 * library entry already has its own 3D coordinates), and `fix: false` only reports what is wrong
 * (a structure the user went back to by undo or redo is theirs to keep). A check describes only the
 * structure it was given: if another is open by the time it answers (an undo, a new document, an
 * opened file), the answer is dropped, and that structure's own check decides. `asDrawn`: rings are then built
 * as the isomer that is drawn.
 */
export async function validate(focus: Focus, announce: boolean, { relax = true, fix = true, asDrawn = false }: { relax?: boolean; fix?: boolean; asDrawn?: boolean } = {}): Promise<void> {
  if (reviewer) return; // on loan to the game, the canvas shows a drawing its own rules look at
  const seq = ++validationSeq;
  const doc = useEditor.getState().doc;
  const store = useValidation.getState();
  if (doc.molecule.atoms.length === 0) {
    store.set({ status: "idle", issues: [], implicitH: [], hybridization: [], unpaired: null });
    return;
  }
  store.set({ status: "checking", unpaired: null });
  const started = performance.now();
  try {
    const result = await api.validateBonds(doc.molecule, focus.atoms, focus.bonds, fix);
    if (seq !== validationSeq || !stillOpen(doc.molecule)) return; // a newer check, or another structure
    const toast = useApp.getState().pushToast;
    let current = useEditor.getState().doc;
    if (result.status === "fixed") {
      const corrected = forgetFamily(applyCorrected(current, result.molecule, result.atomMap));
      useEditor.getState().execute(i18next.t("history.autoFix"), corrected);
      current = corrected;
      toast({
        tone: "success",
        title: i18next.t("validation.fixed"),
        body: describeFixes(result)[0],
        details: describeFixes(result),
        action: { label: i18next.t("action.undo"), run: undoEdit },
      });
    } else if (result.status === "valid" && announce) {
      toast({ tone: "success", title: i18next.t("validation.valid") });
    } else if (result.status === "invalid" && fix) {
      const first = result.issues.find((i) => i.severity === "error");
      toast({
        tone: "danger",
        title: i18next.t("validation.invalid"),
        body: first ? issueText(first.code, first.params, first.message) : result.message,
      });
    }
    const sanitized = await api.sanitize(current.molecule).catch(() => null);
    if (seq !== validationSeq || !stillOpen(current.molecule)) return;
    if (asDrawn && result.status !== "invalid" && current.molecule.atoms.length <= LIVE_PHYSICS_MAX_ATOMS) {
      const atoms = await ringsAsDrawn(current).catch(() => null);
      if (seq !== validationSeq) return;
      const open = useEditor.getState().doc;
      if (atoms && open.molecule.atoms === current.molecule.atoms && open.molecule.bonds === current.molecule.bonds) {
        useEditor.getState().amend({ ...open, molecule: { ...open.molecule, atoms } });
      }
    }
    const implicitH: number[] = [];
    const hybridization: string[] = [];
    sanitized?.atoms.forEach((a) => {
      implicitH[a.atom] = a.implicitH;
      hybridization[a.atom] = a.hybridization;
    });
    useValidation.getState().set({
      status: result.status,
      issues: sanitized ? sanitized.issues : result.issues,
      implicitH,
      hybridization,
      unpaired: sanitized?.unpaired ?? null,
      lastLatencyMs: Math.round(performance.now() - started),
    });
    if (relax && useValidation.getState().livePhysics && result.status !== "invalid" && current.molecule.atoms.length <= LIVE_PHYSICS_MAX_ATOMS) {
      scheduleRelax();
    }
  } catch (err) {
    if (seq !== validationSeq || !stillOpen(doc.molecule)) return;
    useValidation.getState().set({ status: "invalid", unpaired: null });
    if (err instanceof RpcError) {
      useApp.getState().pushToast({ tone: "danger", title: i18next.t("validation.error"), body: errorText(err) });
    }
  }
}

/**
 * Check the structure an undo or redo brought back: hydrogens, hybridisation and issues then describe it, not
 * the structure before. Nothing is fixed or relaxed: the structure and its coordinates are as the user had them.
 */
export function refreshValidation(): void {
  cancelRelax();
  void validate({ atoms: [], bonds: [] }, false, { relax: false, fix: false });
}

/** Undo the latest edit, then check the structure it brings back. Every undo goes through here. */
export function undoEdit(): void {
  const before = useEditor.getState().doc;
  useEditor.getState().undo();
  if (useEditor.getState().doc !== before) refreshValidation();
}

/** Redo the edit undone last, then check the structure it brings back. Every redo goes through here. */
export function redoEdit(): void {
  const before = useEditor.getState().doc;
  useEditor.getState().redo();
  if (useEditor.getState().doc !== before) refreshValidation();
}

/**
 * Undo `step` (a molecule opened in place of another) and every step taken since (a check's automatic fix, edits),
 * bringing back the document before it, then check that: the Undo of the notice that reports the step. Nothing
 * happens once `step` is no longer in the history (undone already, or dropped by an edit made after undoing it).
 * The step is recognised by its time, label and starting document, which a drawing folded into it keeps.
 */
export function undoBackTo(step: Command): void {
  const isStep = (c: Command) => c.at === step.at && c.label === step.label && c.before === step.before;
  const inHistory = () => useEditor.getState().past.some(isStep);
  if (!inHistory()) return;
  while (inHistory()) useEditor.getState().undo();
  refreshValidation();
}

/** How long after a check live physics begins to relax the structure. */
export const RELAX_DELAY_MS = 350;

export function scheduleRelax(delay = RELAX_DELAY_MS): void {
  window.clearTimeout(relaxTimer);
  const scheduledFor = useEditor.getState().doc;
  relaxTimer = window.setTimeout(() => {
    // Not if the document changed meanwhile (an undo, a drag, a hand-set distance): that change decides.
    if (useEditor.getState().doc === scheduledFor) void relaxNow();
  }, delay);
}

/**
 * Relax the 3D coordinates with the force field, streaming its frames into the views. The result is
 * folded into the latest edit (live physics), or with `step` recorded as an undoable step of its own
 * (the user asked for it). It is dropped if anything else changed the structure or its coordinates
 * meanwhile (an edit, an undo, a drag): it describes an older structure.
 */
export async function relaxNow({ step }: { step?: string } = {}): Promise<void> {
  cancelRelax();
  const job = new AbortController();
  relaxJob = job;
  const start = useEditor.getState().doc;
  if (start.molecule.atoms.length < 2) return;
  useValidation.getState().set({ relaxing: true });
  // The coordinates on screen are this relaxation's own while the atoms are these (its frames).
  let shown = start.molecule.atoms;
  const untouched = () => {
    const current = useEditor.getState().doc;
    return current.molecule.atoms === shown && current.molecule.bonds === start.molecule.bonds ? current : null;
  };
  try {
    const result = await api.relax(start.molecule, {
      signal: job.signal,
      onProgress: (progress) => {
        const frame = progress.data?.frame;
        const current = untouched();
        if (Array.isArray(frame) && current) {
          const next = withCoordinates(current, frame as number[][]);
          shown = next.molecule.atoms;
          useEditor.getState().preview(next);
        }
      },
    });
    const current = untouched();
    if (!current) return;
    let next: Doc | null = null;
    if (result.molecule.atoms.length === current.molecule.atoms.length) {
      next = withCoordinates(current, result.molecule.atoms.map((a) => [a.x, a.y, a.z]));
    } else if (result.molecule.atoms.length > current.molecule.atoms.length) {
      // Relaxation made implicit hydrogens explicit: adopt them (2D positions derived from neighbours).
      next = applyCorrected(current, result.molecule, current.molecule.atoms.map((_a, i) => i));
    }
    if (!next) return;
    if (step) {
      useEditor.getState().preview(start);
      useEditor.getState().execute(step, next);
    } else useEditor.getState().amend(next);
  } catch (err) {
    if (!(err instanceof RpcError && err.cancelled)) {
      // A failed relaxation leaves the user's coordinates untouched; nothing else to do.
    }
  } finally {
    if (relaxJob === job) {
      relaxJob = null;
      useValidation.getState().set({ relaxing: false });
    }
  }
}

/** Stop a running relaxation and one that is scheduled. */
export function cancelRelax(): void {
  window.clearTimeout(relaxTimer);
  relaxJob?.abort();
}
