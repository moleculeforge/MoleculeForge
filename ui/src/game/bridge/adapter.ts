/**
 * GameSimulationBridge: the only door between the game and the workbench.
 *
 * When the studio opens, the open document, its undo history, the selection, the tool and the
 * validation results are set aside and the editor is lent to the game; when it closes, everything
 * is put back exactly as it was. Meanwhile the bridge listens to the editor store and has every
 * change checked by the shared chemistry core instead of the workbench's engine. The simulator's
 * own functions are neither replaced nor changed.
 */
import { create } from "zustand";
import { type EditReviewer, setEditReviewer, validate } from "@/features/canvas/actions";
import type { Issue } from "@/ipc/schema";
import { addAtom, addBondedAtom, bondIndex, type Doc, emptyDoc, removeAtoms, removeBonds, setBondOrder, updateAtom } from "@/lib/molecule";
import { useEditor } from "@/state/editor";
import { useValidation } from "@/state/validation";
import { type Analysis, analyze } from "@shared/canonical.ts";
import { elementBySymbol, isMetal } from "@shared/chemistryConstants.ts";
import type { Snapshot, Vec3 } from "@shared/graph.ts";
import { fillHydrogens, flipDoubleBond, invertCentre, Relaxer } from "@shared/physics.ts";
import { type ChemIssue, type IssueCode, type Validation, validateMolecule } from "@shared/precision.ts";
import { MAX_ATOMS } from "@shared/submission.ts";
import { mapNativeStateToCanonicalSnapshot, sameGraph, wedgesFor, withSnapshot } from "./snapshot";
import { placeTemplate, type Template } from "./templates";

const EDITOR_KEYS = ["doc", "past", "future", "selection", "tool", "element", "bondOrder", "dirty"] as const;
const VALIDATION_KEYS = ["status", "issues", "implicitH", "hybridization", "lastLatencyMs", "showCarbon", "hideCarbonH", "wedges", "relaxing"] as const;
type Kept<T, K extends keyof T> = Pick<T, K>;
interface Borrowed {
  editor: Kept<ReturnType<typeof useEditor.getState>, (typeof EDITOR_KEYS)[number]>;
  validation: Kept<ReturnType<typeof useValidation.getState>, (typeof VALIDATION_KEYS)[number]>;
}
const pick = <T extends object, K extends keyof T>(source: T, keys: readonly K[]): Pick<T, K> => Object.fromEntries(keys.map((k) => [k, source[k]])) as Pick<T, K>;

/** Mistakes that cannot be finished into something valid; everything else is just work in progress. */
const OVERFULL = new Set<IssueCode>(["HYDROGEN_DUET", "OCTET_EXCEEDED", "VALENCE_EXCEEDED", "COORDINATION", "CHARGE_UNUSUAL", "KEKULE_INVALID", "UNKNOWN_ELEMENT"]);
export const isOverfull = (issue: ChemIssue): boolean => OVERFULL.has(issue.code);

export interface StudioState {
  open: boolean;
  snapshot: Snapshot;
  /** What the fifteen rules say about the drawing right now. */
  report: Validation;
  /** Structure of the drawing even while it is unfinished; null when it is empty or too complex. */
  analysis: Analysis | null;
  /** Counts changes of atoms, charges and bonds. Movement alone does not count. */
  revision: number;
  relaxing: boolean;
}

const nothing: Pick<StudioState, "snapshot" | "report" | "analysis"> = {
  snapshot: { atoms: [], bonds: [] }, report: { ok: false, issues: [{ code: "EMPTY", atoms: [], params: {} }], analysis: null }, analysis: null,
};
export const useStudio = create<StudioState>(() => ({ open: false, ...nothing, revision: 0, relaxing: false }));

export interface StudioEdit {
  doc: Doc;
  bondFormed: boolean;
  atomsAdded: number;
  snapshot: Snapshot;
  /** Ionic mode was used on two atoms that do not make ions; they were joined by an ordinary bond. */
  notIonic: boolean;
}
type EditListener = (edit: StudioEdit) => void;

/** Move one electron from a metal to its partner instead of sharing it; null when the pair does not make ions. */
function ionsFrom(doc: Doc, a: number, b: number): Doc | null {
  const [x, y] = [doc.molecule.atoms[a], doc.molecule.atoms[b]];
  if (!x || !y) return null;
  const [first, second] = [x, y].map((atom) => isMetal(elementBySymbol(atom.el)?.z ?? 0));
  if (first === second) return null;
  const [cation, anion] = first ? [a, b] : [b, a];
  let next = updateAtom(doc, cation, { charge: Math.min(4, doc.molecule.atoms[cation]!.charge + 1) });
  next = updateAtom(next, anion, { charge: Math.max(-4, doc.molecule.atoms[anion]!.charge - 1) });
  const bond = bondIndex(next.molecule, a, b);
  return bond < 0 ? next : removeBonds(next, new Set([bond]));
}

class GameSimulationBridge {
  private borrowed: Borrowed | null = null;
  private stopListening: (() => void) | null = null;
  private frame = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<EditListener>();
  /** Document written by the bridge itself while atoms move. */
  private ownFrame: Doc | null = null;
  /** Atoms added by the change that is being reviewed. */
  private added = 0;
  /** Settle the drawing by itself after an edit. */
  autoRelax = true;
  /** The bond tool makes ions: Na–Cl becomes Na⁺ Cl⁻. */
  ionicMode = false;

  get isOpen(): boolean {
    return this.borrowed !== null;
  }

  /** Lend the editor to the game. Opening twice keeps the first (real) workbench state. */
  open(doc: Doc = emptyDoc()): void {
    if (!this.borrowed) {
      this.borrowed = { editor: pick(useEditor.getState(), EDITOR_KEYS), validation: pick(useValidation.getState(), VALIDATION_KEYS) };
      setEditReviewer(this.review);
      this.stopListening = useEditor.subscribe((state, before) => {
        if (state.doc !== before.doc) this.changed(state.doc, before.doc);
      });
    }
    useValidation.getState().set({ status: "idle", issues: [], implicitH: [], hybridization: [], showCarbon: true, hideCarbonH: false, wedges: [], relaxing: false });
    this.start(doc);
    useEditor.setState({ tool: "atom", element: "C", bondOrder: "single" });
  }

  /** Give the workbench back exactly what it had. */
  close(): void {
    if (!this.borrowed) return;
    this.stopSettling();
    this.stopListening?.();
    this.stopListening = null;
    setEditReviewer(null);
    const { editor, validation } = this.borrowed;
    this.borrowed = null;
    useEditor.setState(editor);
    useValidation.getState().set({ ...validation, relaxing: false });
    // Opening the studio cancelled a check that was still running; it is asked for again.
    if (validation.status === "checking") void validate({ atoms: [], bonds: [] }, false, { relax: false });
    useStudio.setState({ open: false, ...nothing, relaxing: false });
  }

  /** Start over with another drawing and an empty history. */
  start(doc: Doc = emptyDoc()): void {
    if (!this.borrowed) return;
    this.stopSettling();
    useEditor.getState().load(doc);
    this.evaluate(doc);
    useStudio.setState((s) => ({ open: true, revision: s.revision + 1 }));
  }

  onEdit(listener: EditListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private readonly review: EditReviewer = ({ focus, bondFormed }) => {
    const atomsAdded = this.added;
    const pair = this.ionicMode && bondFormed ? useEditor.getState().doc.molecule.bonds[focus.bonds[0] ?? -1] : undefined;
    let refused = false;
    if (pair) {
      const ions = ionsFrom(useEditor.getState().doc, pair.a, pair.b);
      if (ions) useEditor.getState().amend(ions);
      else refused = true;
    }
    const { doc } = useEditor.getState();
    const { snapshot } = useStudio.getState();
    for (const listener of this.listeners) listener({ doc, bondFormed, atomsAdded, snapshot, notIonic: refused });
    this.added = 0;
    if (this.autoRelax && doc.molecule.bonds.length > 0) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.relax(), 260);
    }
  };

  private changed(doc: Doc, before: Doc): void {
    if (doc === this.ownFrame) return;
    if (doc.molecule.atoms === before.molecule.atoms && sameGraph(doc.molecule, before.molecule)) {
      // Only the flat drawing moved: its wedges may have to change, the chemistry has not. (Undoing a
      // mirrored centre keeps the graph too, but replaces the atoms, and is looked at again below.)
      const { analysis } = useStudio.getState();
      if (analysis && doc.layout !== before.layout) useValidation.getState().set({ wedges: wedgesFor(doc, analysis) });
      return;
    }
    this.stopSettling();
    this.added = Math.max(0, doc.molecule.atoms.length - before.molecule.atoms.length);
    this.evaluate(doc);
    useStudio.setState((s) => ({ revision: s.revision + 1 }));
  }

  /** Have the shared rules look at the drawing and show what they find on the canvas. */
  private evaluate(doc: Doc): void {
    const snapshot = mapNativeStateToCanonicalSnapshot(doc.molecule);
    const report = validateMolecule(snapshot);
    let { analysis } = report;
    if (!analysis && snapshot.atoms.length > 0 && snapshot.atoms.every((a) => a.z > 0) && report.issues[0]?.code !== "TOO_COMPLEX") analysis = analyze(snapshot);
    useStudio.setState({ snapshot, report, analysis });
    const issues: Issue[] = report.issues.filter(isOverfull).map((i) => ({ code: i.code, severity: "error", message: i.code, atoms: [...i.atoms], bonds: [], params: { ...i.params } }));
    useValidation.getState().set({ status: report.ok ? "valid" : snapshot.atoms.length ? "invalid" : "idle", issues, wedges: analysis ? wedgesFor(doc, analysis) : [] });
  }

  /** Let the molecule settle into its three-dimensional shape (VSEPR), a few physics steps per animation frame. */
  relax(onSettled?: () => void): void {
    this.stopSettling();
    const { analysis } = useStudio.getState();
    if (!this.borrowed || !analysis || analysis.mol.atoms.length < 2) return;
    const relaxer = new Relaxer(analysis);
    const perFrame = analysis.mol.atoms.length > 120 ? 6 : 12;
    let left = 720;
    useStudio.setState({ relaxing: true });
    useValidation.getState().set({ relaxing: true });
    const settle = (): void => {
      let move = Infinity;
      for (let i = 0; i < perFrame && left > 0; i++, left--) move = relaxer.step();
      this.place(relaxer.positions, "preview");
      if (left > 0 && move > 4e-5) this.frame = requestAnimationFrame(settle);
      else {
        this.place(relaxer.positions, "amend");
        this.stopSettling();
        this.evaluate(useEditor.getState().doc);
        onSettled?.();
      }
    };
    this.frame = requestAnimationFrame(settle);
  }

  /** Finish a running relaxation at once, so that what is submitted is what will be seen. */
  settleNow(): void {
    clearTimeout(this.timer);
    const { analysis, relaxing } = useStudio.getState();
    if (!relaxing || !analysis || !this.borrowed) return;
    this.stopSettling();
    const { doc } = useEditor.getState();
    this.place(new Relaxer(analyze(mapNativeStateToCanonicalSnapshot(doc.molecule))).run(600).positions, "amend");
    this.evaluate(useEditor.getState().doc);
  }

  private place(positions: readonly Vec3[], how: "preview" | "amend"): void {
    const { doc, preview, amend } = useEditor.getState();
    if (positions.length !== doc.molecule.atoms.length) return;
    const atoms = doc.molecule.atoms.map((a, i) => ({ ...a, x: positions[i]![0], y: positions[i]![1], z: positions[i]![2] }));
    this.ownFrame = { ...doc, molecule: { ...doc.molecule, atoms } };
    (how === "preview" ? preview : amend)(this.ownFrame);
  }

  private stopSettling(): void {
    cancelAnimationFrame(this.frame);
    clearTimeout(this.timer);
    if (!useStudio.getState().relaxing) return;
    useStudio.setState({ relaxing: false });
    useValidation.getState().set({ relaxing: false });
  }

  /** Commit an edit made by one of the studio's own tools. */
  private edit(label: string, next: Doc, bondFormed = false, bonds: number[] = []): void {
    if (!this.borrowed || next === useEditor.getState().doc || next.molecule.atoms.length > MAX_ATOMS) return;
    useEditor.getState().execute(label, next);
    this.review({ focus: { atoms: [], bonds }, bondFormed });
  }

  /** Add the hydrogens every unfinished atom still needs. Returns how many. */
  addHydrogens(): number {
    const { doc } = useEditor.getState();
    const snapshot = mapNativeStateToCanonicalSnapshot(doc.molecule);
    if (snapshot.atoms.length === 0 || snapshot.atoms.some((a) => a.z === 0)) return 0;
    const filled = fillHydrogens(snapshot);
    const added = filled.atoms.length - snapshot.atoms.length;
    if (added > 0) this.edit("hydrogens", withSnapshot(doc, filled), true);
    return added;
  }

  insert(template: Template): void {
    const { doc, selection } = useEditor.getState();
    const target = selection.bonds.length === 1 && template.ring ? { bond: selection.bonds[0] } : selection.atoms.length === 1 ? { atom: selection.atoms[0] } : {};
    const placed = placeTemplate(doc, template, target);
    this.edit("template", placed.doc, true);
    useEditor.getState().setSelection({ atoms: [], bonds: [] });
  }

  /** Mirror one stereocentre (R ↔ S). */
  invert(atom: number): void {
    const { doc } = useEditor.getState();
    this.reshape(doc, invertCentre(mapNativeStateToCanonicalSnapshot(doc.molecule), atom));
  }

  /** Swap E and Z of a double bond. */
  turnDouble(bond: number): void {
    const { doc } = useEditor.getState();
    this.reshape(doc, flipDoubleBond(mapNativeStateToCanonicalSnapshot(doc.molecule), bond));
  }

  private reshape(doc: Doc, snapshot: Snapshot): void {
    this.stopSettling();
    const next = withSnapshot(doc, snapshot);
    this.ownFrame = next;
    useEditor.getState().execute("stereo", next);
    this.evaluate(next);
    useStudio.setState((s) => ({ revision: s.revision + 1 }));
  }

  changeCharge(atoms: readonly number[], delta: number): void {
    let { doc } = useEditor.getState();
    for (const i of atoms) doc = updateAtom(doc, i, { charge: Math.max(-4, Math.min(4, doc.molecule.atoms[i]!.charge + delta)) });
    this.edit("charge", doc);
  }

  setOrder(bonds: readonly number[], order: "single" | "double" | "triple"): void {
    let { doc } = useEditor.getState();
    for (const i of bonds) doc = setBondOrder(doc, i, order).doc;
    this.edit("bond", doc, true);
  }

  /** Grow a bond from an atom, or attach the chosen element to it, as the flat drawing does on a click. */
  clickAtom(atom: number, extend = false): void {
    const { doc, tool, element, bondOrder, selection, setSelection } = useEditor.getState();
    const target = doc.molecule.atoms[atom];
    if (!target) return;
    if (tool === "atom" && target.el !== element && doc.molecule.bonds.every((b) => b.a !== atom && b.b !== atom) && element !== "H" && target.el === "H") {
      this.edit("element", updateAtom(doc, atom, { el: element, hCount: null }));
    } else if (tool === "atom" || tool === "bond") {
      const grown = addBondedAtom(doc, atom, tool === "atom" ? element : "C", tool === "bond" ? bondOrder : "single");
      this.edit("atom", grown.doc, true, [grown.bond]);
    } else if (tool === "erase") this.edit("erase", removeAtoms(doc, new Set([atom])).doc);
    else if (tool === "charge") this.changeCharge([atom], extend ? -1 : 1);
    else setSelection({ atoms: extend ? [...selection.atoms.filter((i) => i !== atom), atom] : [atom], bonds: [] });
  }

  /** Put the first atom on an empty stage. */
  placeFirst(): boolean {
    const { doc, tool, element } = useEditor.getState();
    if (doc.molecule.atoms.length > 0 || tool !== "atom") return false;
    this.edit("atom", addAtom(doc, element, [0, 0], [0, 0, 0]).doc);
    return true;
  }

  removeSelection(): void {
    const { doc, selection } = useEditor.getState();
    if (selection.atoms.length + selection.bonds.length === 0) return;
    const next = selection.bonds.length ? removeBonds(doc, new Set(selection.bonds)) : doc;
    this.edit("erase", selection.atoms.length ? removeAtoms(next, new Set(selection.atoms)).doc : next);
  }

  clear(): void {
    if (useEditor.getState().doc.molecule.atoms.length > 0) this.edit("clear", emptyDoc());
  }

  undo(): void {
    this.stopSettling();
    useEditor.getState().undo();
  }
  redo(): void {
    this.stopSettling();
    useEditor.getState().redo();
  }
}

export const bridge = new GameSimulationBridge();
