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
import { type EditReviewer, redoEdit, setEditReviewer, undoEdit, validate } from "@/features/canvas/actions";
import { checkOpenDocument } from "@/features/canvas/io";
import type { BondOrderT, Issue } from "@/ipc/schema";
import { deleteAtoms, deleteBonds, growAtom, isFailure, sitesOf, trimHydrogens } from "@/lib/build3d";
import { builtAsDrawn, drawnAsBuilt } from "@/lib/isomer";
import { addAtom, addBond, addBondedAtom, bondIndex, type Doc, emptyDoc, NEXT_ORDER, pos3, removeBonds, setBondOrder, updateAtom, type Vec3 as Point } from "@/lib/molecule";
import { useApp } from "@/state/app";
import { type Selection, useEditor } from "@/state/editor";
import { keepInstead } from "@/state/lastDocument";
import { useValidation } from "@/state/validation";
import { type Analysis, analyze } from "@shared/canonical.ts";
import { elementBySymbol, isMetal } from "@shared/chemistryConstants.ts";
import { add, cross, dist, dot, norm, scale, type Snapshot, sub, unit, type Vec3 } from "@shared/graph.ts";
import { fillHydrogens, flipDoubleBond, invertCentre, Relaxer, screenAxes } from "@shared/physics.ts";
import { type ChemIssue, type IssueCode, type Validation, validateMolecule } from "@shared/precision.ts";
import { MAX_ATOMS } from "@shared/submission.ts";
import { mapNativeStateToCanonicalSnapshot, sameGraph, wedgesFor, withSnapshot } from "./snapshot";
import { placeTemplate, type Template } from "./templates";

const EDITOR_KEYS = ["doc", "recorded", "past", "future", "selection", "tool", "element", "bondOrder", "fragment", "fragmentAtom", "autoH", "dirty"] as const;
const VALIDATION_KEYS = ["status", "issues", "implicitH", "hybridization", "unpaired", "lastLatencyMs", "showCarbon", "hideCarbonH", "wedges", "relaxing"] as const;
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

export const BOND_MODES = ["single", "double", "triple", "ionic"] as const;
export type BondMode = (typeof BOND_MODES)[number];
/** Elements that only ever hold one covalent bond: a new bond to them stays single whatever the mode. */
const SINGLE_ONLY = new Set(["H", "F", "Cl", "Br", "I"]);

export interface StudioEdit {
  doc: Doc;
  bondFormed: boolean;
  /** Order of the bond that was formed or changed, as a number (1.5 when delocalised). */
  order: number;
  atomsAdded: number;
  /** Hydrogens that left to make room for a bond. */
  gaveWay: number;
  /** Atoms or bonds were taken away. */
  removed: boolean;
  snapshot: Snapshot;
  /** Ionic mode was used on two atoms that do not make ions; they were joined by an ordinary bond. */
  notIonic: boolean;
}
type EditListener = (edit: StudioEdit) => void;

/** A drawing with one bond more: where that bond is (null when none was needed) and how many hydrogens left for it. */
interface Grown {
  doc: Doc;
  bond: number | null;
  gaveWay: number;
}

/** The one atom (element, charge) or bond (order) that differs between two drawings with the same atoms and bonds; -1 when there is no such one. */
function changedOne(now: Doc, before: Doc): { atom: number; bond: number } {
  const [a, b] = [now.molecule, before.molecule];
  if (a.atoms.length !== b.atoms.length || a.bonds.length !== b.bonds.length) return { atom: -1, bond: -1 };
  const atoms = a.atoms.flatMap((x, i) => (x.el !== b.atoms[i]!.el || x.charge !== b.atoms[i]!.charge ? [i] : []));
  const bonds = a.bonds.flatMap((x, i) => (x.order !== b.bonds[i]!.order ? [i] : []));
  return { atom: atoms.length === 1 && bonds.length === 0 ? atoms[0]! : -1, bond: bonds.length === 1 && atoms.length === 0 ? bonds[0]! : -1 };
}

/**
 * Let hydrogens go where the given bonds need their place, as the workbench's own builder does. A hydrogen never
 * makes room for another hydrogen: that atom is simply too full, and Orbit says so.
 */
function makeRoom(doc: Doc, bonds: readonly number[]): { doc: Doc; map: (atom: number) => number; gaveWay: number } {
  const pairs = bonds.map((k) => doc.molecule.bonds[k]!).filter((b) => doc.molecule.atoms[b.a]!.el !== "H" && doc.molecule.atoms[b.b]!.el !== "H");
  const { doc: next, map } = trimHydrogens(doc, pairs.flatMap((b) => [b.a, b.b]), pairs.flatMap((b) => [b.b, b.a]));
  return { doc: next, map: (atom) => map[atom] ?? -1, gaveWay: doc.molecule.atoms.length - next.molecule.atoms.length };
}

/**
 * The flat drawing and the structure show one molecule, and each shows a double bond as one isomer, E or Z. Whichever of the two
 * was edited (`drawn`: the drawing) says which. A double bond of the `edited` atoms that is still twisted, as single bonds are,
 * is made flat, so that no settling can take it to the other isomer; where it is neither yet, the drawing says which.
 */
function inStep(doc: Doc, { drawn = false, edited = [] }: { drawn?: boolean; edited?: readonly number[] } = {}): Doc {
  return builtAsDrawn(drawn ? doc : (drawnAsBuilt(doc, true) ?? doc), edited, 0.95);
}

/** Points in every direction: 24 around the drawing, 26 around an atom in space. */
const AROUND = Array.from({ length: 24 }, (_v, k) => [Math.cos((k * Math.PI) / 12), Math.sin((k * Math.PI) / 12)] as const);
const SPHERE = [-1, 0, 1].flatMap((x) => [-1, 0, 1].flatMap((y) => [-1, 0, 1].map((z): Point => [x, y, z]))).filter((v) => v.some(Boolean)).map((v): Point => {
  const n = Math.hypot(...v);
  return [v[0] / n, v[1] / n, v[2] / n];
});

/** The point as far from `centre` as `own` with the most room between `others`, unless `own` has enough. */
function roomyPlace(own: readonly number[], centre: readonly number[], others: readonly (readonly number[])[], ways: readonly (readonly number[])[]): readonly number[] {
  const gap = (p: readonly number[]) => Math.min(...others.map((o) => Math.hypot(...o.map((v, k) => v - p[k]!))));
  const reach = Math.hypot(...own.map((v, k) => v - centre[k]!));
  if (gap(own) > reach * 0.8) return own;
  return ways.map((w) => w.map((v, k) => centre[k]! + v * reach)).reduce((best, p) => (gap(p) > gap(best) + 1e-6 ? p : best), own);
}

/** Ions have no bond that keeps them apart: one that landed on another atom goes round its partner to where there is most room. */
function besideOthers(doc: Doc, atom: number, partner: number): Doc {
  const others = doc.molecule.atoms.map((_a, i) => i).filter((i) => i !== atom && i !== partner);
  const place = (points: readonly (readonly number[])[], ways: readonly (readonly number[])[]) => roomyPlace(points[atom]!, points[partner]!, others.map((i) => points[i]!), ways);
  const [u, v] = place(doc.layout, AROUND);
  const [x, y, z] = place(doc.molecule.atoms.map(pos3), SPHERE);
  return { ...updateAtom(doc, atom, { x: x!, y: y!, z: z! }), layout: doc.layout.map((p, i) => (i === atom ? [u!, v!] : p)) };
}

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
  /** Settle the drawing by itself after an edit. */
  autoRelax = true;
  /** While a molecule is being scored its drawing can be turned and looked at, but not changed; a closed studio changes nothing. */
  locked = true;
  /** Order of the bonds drawn from now on. "ionic" moves electrons instead: Na–Cl becomes Na⁺ Cl⁻. */
  bondMode: BondMode = "single";
  /** What a tap with the charge tool does. */
  chargeStep: 1 | -1 = 1;
  /** Where the player looks from: a unit vector from the stage towards them. */
  eye: () => Vec3 = () => [0, 0, 1];

  get isOpen(): boolean {
    return this.borrowed !== null;
  }

  /** Lend the editor to the game. Opening twice keeps the first (real) workbench state. */
  open(doc: Doc = emptyDoc()): void {
    if (!this.borrowed) {
      this.borrowed = { editor: pick(useEditor.getState(), EDITOR_KEYS), validation: pick(useValidation.getState(), VALIDATION_KEYS) };
      // Until the canvas is given back, the document kept for the next start is still the workbench's.
      keepInstead(this.borrowed.editor);
      setEditReviewer(this.review);
      this.stopListening = useEditor.subscribe((state, before) => {
        if (state.doc !== before.doc) this.changed(state.doc, before.doc);
      });
    }
    this.locked = false;
    this.bondMode = "single";
    this.chargeStep = 1;
    useValidation.getState().set({ status: "idle", issues: [], implicitH: [], hybridization: [], unpaired: null, showCarbon: true, hideCarbonH: false, wedges: [], relaxing: false });
    this.start(doc);
    // Hydrogens are the player's to place (or to fill in with one key), so the builder's own do not appear by themselves.
    useEditor.setState({ tool: "atom", element: "C", bondOrder: "single", autoH: false });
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
    this.locked = true;
    useEditor.setState(editor);
    keepInstead(null);
    useValidation.getState().set({ ...validation, relaxing: false });
    // Opening the studio cancelled a check that was still running, and an engine that became ready in the meantime
    // found the canvas on loan: the check is asked for now.
    if (validation.status === "checking") void validate({ atoms: [], bonds: [] }, false, { relax: false });
    else if (useApp.getState().sidecar === "ready") checkOpenDocument();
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

  /** Edits made in the flat drawing arrive here. */
  private readonly review: EditReviewer = ({ focus, bondFormed }) => {
    const { doc, past, amend } = useEditor.getState();
    const before = past.at(-1)?.before ?? emptyDoc();
    const read = this.reinterpret(doc, before);
    if (read) amend(read.doc);
    this.finish(read ? read.bond : bondFormed ? (focus.bonds[0] ?? null) : null, read?.gaveWay ?? 0, true);
  };

  /**
   * A tap means the same in the flat drawing as on the stage: the chosen element is attached to the atom (the
   * workbench would replace the atom), charges follow the chosen sign, and a bond takes the chosen order.
   */
  private reinterpret(doc: Doc, before: Doc): Grown | null {
    const { tool, element } = useEditor.getState();
    const { atom, bond } = changedOne(doc, before);
    if (bond >= 0 && this.bondMode !== "ionic") return { doc: setBondOrder(before, bond, this.nextOrder(before.molecule.bonds[bond]!.order)).doc, bond, gaveWay: 0 };
    if (atom < 0) return null;
    const [now, old] = [doc.molecule.atoms[atom]!, before.molecule.atoms[atom]!];
    if (tool === "charge" && this.chargeStep < 0) return { doc: updateAtom(before, atom, { charge: Math.max(-4, Math.min(4, old.charge - (now.charge - old.charge))) }), bond: null, gaveWay: 0 };
    return tool === "atom" && now.el !== old.el ? this.tapped(before, atom, element) : null;
  }

  /** The order a tap gives a bond: the chosen one, or the next one when it has that already. */
  private nextOrder(order: BondOrderT): BondOrderT {
    const { bondMode } = this;
    return (bondMode === "double" || bondMode === "triple") && order !== bondMode ? bondMode : NEXT_ORDER[order];
  }

  /**
   * What a tap on an atom with an element in hand makes. The element grows into free space first, on the side that
   * was tapped, and otherwise in the place of a hydrogen; tapping a hydrogen puts the element in its place. A lonely
   * hydrogen gives way altogether. An atom with neither room nor a hydrogen to give takes the bond all the same:
   * then Orbit explains what is wrong with it.
   */
  private tapped(doc: Doc, atom: number, element: string, normal?: Point): Grown {
    const { atoms, bonds } = doc.molecule;
    const towards = normal && this.aside(doc, atom, normal);
    const hydrogen = atoms[atom]!.el === "H";
    const alone = bonds.every((b) => b.a !== atom && b.b !== atom);
    if (hydrogen && alone && element !== "H") return { doc: updateAtom(doc, atom, { el: element, hCount: null }), bond: null, gaveWay: 0 };
    const sites = hydrogen && !alone ? [] : sitesOf(doc, atom, towards);
    const site = sites.find((x) => x.hydrogen === null) ?? sites[0];
    // A hydrogen that replaced a hydrogen would look as if nothing had happened.
    if (element !== "H" || site?.hydrogen === null) {
      const grown = growAtom(doc, atom, element, "single", false, towards, site);
      if (!isFailure(grown)) {
        const [anchor, added] = grown.atoms as [number, number];
        return { doc: grown.doc, bond: bondIndex(grown.doc.molecule, anchor, added), gaveWay: atoms.length + 1 - grown.doc.molecule.atoms.length };
      }
    }
    return { ...addBondedAtom(doc, atom, element, "single"), gaveWay: 0 };
  }

  /**
   * The side of an atom that a tap means, as the player sees it: across the line of sight and never along it, where the
   * new atom would hide the old one. A tap in the middle means wherever there is most room.
   */
  private aside(doc: Doc, atom: number, normal: Point): Point {
    const eye = this.eye();
    const { right, up } = screenAxes(eye);
    const across = (v: Vec3) => sub(v, scale(eye, dot(v, eye)));
    const side = across(normal);
    // The length of `side` is 0 in the middle of the ball and 1 at its rim.
    if (norm(side) > 0.35) return [...unit(side)];
    const { atoms, bonds } = doc.molecule;
    const here = pos3(atoms[atom]!);
    const partners = bonds.flatMap((b) => (b.a === atom ? [b.b] : b.b === atom ? [b.a] : []));
    const taken = partners.reduce<Vec3>((sum, j) => add(sum, unit(across(sub(pos3(atoms[j]!), here)))), [0, 0, 0]);
    // Lower right on a lone atom: a second one, lower left, then makes the picture of water everybody knows.
    if (partners.length === 0) return [...unit(sub(scale(right, 1.3), up))];
    // Neighbours all round leave only the front and the back.
    if (norm(taken) < 0.3) return partners.length === 1 ? [...right] : [...eye];
    if (partners.length > 1) return [...unit(scale(taken, -1))];
    // One neighbour: at an angle to it, on the emptier side, so that a chain runs on in a zigzag.
    const beside = unit(cross(eye, taken));
    const others = atoms.filter((_a, j) => j !== atom && j !== partners[0]).map(pos3);
    const choices = [beside, scale(beside, -1)].map((v) => unit(sub(v, scale(taken, 0.35))));
    const room = (v: Vec3) => others.reduce((least, o) => Math.min(least, dist(add(here, scale(v, 1.4)), o)), 5) - 0.1 * dot(v, up);
    return [...(room(choices[0]!) >= room(choices[1]!) ? choices[0]! : choices[1]!)];
  }

  /**
   * Complete an edit that has been recorded: ions, bond orders, room for new bonds, the same isomer in both views, then tell
   * the studio. `bond` was formed or changed; `drawn`: in the flat drawing.
   */
  private finish(bond: number | null, made = 0, drawn = false): void {
    const { doc: recorded, past, selection, amend, setSelection } = useEditor.getState();
    const before = past.at(-1)?.before ?? emptyDoc();
    const mode = this.bondMode;
    let [doc, index, gaveWay, refused] = [recorded, bond, made, false];
    const pair = index === null ? undefined : doc.molecule.bonds[index];
    const isNew = doc.molecule.bonds.length + made > before.molecule.bonds.length;
    const grew = doc.molecule.atoms.length + made > before.molecule.atoms.length;
    if (pair && mode === "ionic") {
      const ions = ionsFrom(doc, pair.a, pair.b);
      if (ions) [doc, index] = [grew ? besideOthers(ions, Math.max(pair.a, pair.b), Math.min(pair.a, pair.b)) : ions, null];
      else refused = isNew;
    } else if (pair && (mode === "double" || mode === "triple") && isNew && pair.order === "single") {
      const ends = [pair.a, pair.b].map((i) => doc.molecule.atoms[i]!.el);
      if (!ends.some((el) => SINGLE_ONLY.has(el) || isMetal(elementBySymbol(el)?.z ?? 0))) doc = setBondOrder(doc, index!, mode).doc;
    }
    if (pair && index !== null) {
      const room = makeRoom(doc, [index]);
      if (room.gaveWay > 0) {
        [doc, gaveWay] = [room.doc, gaveWay + room.gaveWay];
        index = bondIndex(doc.molecule, room.map(pair.a), room.map(pair.b));
        setSelection({ atoms: selection.atoms.map(room.map).filter((i) => i >= 0), bonds: selection.bonds.length ? [index] : [] });
      }
    }
    const ends = index === null ? undefined : doc.molecule.bonds[index];
    doc = inStep(doc, { drawn, edited: ends ? [ends.a, ends.b] : [] });
    if (doc !== recorded) amend(doc);
    const { snapshot } = useStudio.getState();
    const [atoms, bonds] = [doc.molecule.atoms.length + gaveWay - before.molecule.atoms.length, doc.molecule.bonds.length + gaveWay - before.molecule.bonds.length];
    const edit: StudioEdit = {
      doc, bondFormed: bond !== null, order: index === null ? 1 : (snapshot.bonds[index]?.order ?? 1),
      atomsAdded: Math.max(0, atoms), gaveWay, removed: atoms < 0 || bonds < 0, snapshot, notIonic: refused,
    };
    for (const listener of this.listeners) listener(edit);
    if (this.autoRelax && doc.molecule.bonds.length > 0) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.relax(), 260);
    }
  }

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

  /** Finish a relaxation that is running or about to start at once, so that what is submitted is what will be seen. */
  settleNow(): void {
    const { analysis, relaxing } = useStudio.getState();
    const due = relaxing || this.timer !== undefined;
    this.stopSettling();
    if (!due || !analysis || !this.borrowed) return;
    const { doc } = useEditor.getState();
    this.place(new Relaxer(analyze(mapNativeStateToCanonicalSnapshot(doc.molecule))).run(600).positions, "amend");
    this.evaluate(useEditor.getState().doc);
  }

  private place(positions: readonly Vec3[], how: "preview" | "amend"): void {
    const { doc, preview, amend } = useEditor.getState();
    if (positions.length !== doc.molecule.atoms.length) return;
    const atoms = doc.molecule.atoms.map((a, i) => ({ ...a, x: positions[i]![0], y: positions[i]![1], z: positions[i]![2] }));
    const next = { ...doc, molecule: { ...doc.molecule, atoms } };
    this.ownFrame = how === "preview" ? next : inStep(next);
    (how === "preview" ? preview : amend)(this.ownFrame);
  }

  private stopSettling(): void {
    cancelAnimationFrame(this.frame);
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!useStudio.getState().relaxing) return;
    useStudio.setState({ relaxing: false });
    useValidation.getState().set({ relaxing: false });
  }

  /** Commit an edit made by one of the studio's own tools; `bond` is the one it formed or changed. */
  private edit(label: string, next: Doc, { bond = null, gaveWay = 0, selection }: { bond?: number | null; gaveWay?: number; selection?: Selection } = {}): void {
    if (this.locked || next === useEditor.getState().doc || next.molecule.atoms.length > MAX_ATOMS) return;
    useEditor.getState().execute(label, next, selection);
    this.finish(bond, gaveWay);
  }

  /** Add the hydrogens every unfinished atom still needs. Returns how many. */
  addHydrogens(): number {
    const { doc } = useEditor.getState();
    const snapshot = mapNativeStateToCanonicalSnapshot(doc.molecule);
    if (this.locked || snapshot.atoms.length === 0 || snapshot.atoms.some((a) => a.z === 0)) return 0;
    const filled = fillHydrogens(snapshot, this.eye());
    const added = filled.atoms.length - snapshot.atoms.length;
    if (added > 0) this.edit("hydrogens", withSnapshot(doc, filled), { bond: doc.molecule.bonds.length });
    return added;
  }

  insert(template: Template): void {
    if (this.locked) return;
    const { doc, selection } = useEditor.getState();
    const target = selection.bonds.length === 1 && template.ring ? { bond: selection.bonds[0] } : selection.atoms.length === 1 ? { atom: selection.atoms[0] } : {};
    const placed = placeTemplate(doc, template, target).doc;
    // The atoms of the drawing that got a new bond give up hydrogens for it.
    const joints = placed.molecule.bonds.flatMap((b, k) => (k >= doc.molecule.bonds.length && Math.min(b.a, b.b) < doc.molecule.atoms.length ? [k] : []));
    const room = makeRoom(placed, joints);
    const last = room.doc.molecule.bonds.length - 1;
    this.edit("template", room.doc, { bond: last < 0 ? null : last, gaveWay: room.gaveWay, selection: { atoms: [], bonds: [] } });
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
    if (this.locked) return;
    this.stopSettling();
    const next = inStep(withSnapshot(doc, snapshot));
    this.ownFrame = next;
    useEditor.getState().execute("stereo", next);
    this.evaluate(next);
    useStudio.setState((s) => ({ revision: s.revision + 1 }));
  }

  changeCharge(atoms: readonly number[], delta: number): void {
    if (this.locked) return;
    let { doc } = useEditor.getState();
    // A choice made before the drawing changed can name an atom that is no longer there.
    for (const i of atoms.filter((i) => doc.molecule.atoms[i])) doc = updateAtom(doc, i, { charge: Math.max(-4, Math.min(4, doc.molecule.atoms[i]!.charge + delta)) });
    this.edit("charge", doc);
  }

  /** Turn the chosen atoms into another element. They keep their bonds, and the hydrogens they still have room for. */
  changeElement(atoms: readonly number[], el: string): void {
    if (this.locked) return;
    const { doc, selection } = useEditor.getState();
    const others = atoms.filter((i) => doc.molecule.atoms[i] && doc.molecule.atoms[i]!.el !== el);
    if (others.length === 0) return;
    const { doc: next, map } = trimHydrogens(others.reduce((d, i) => updateAtom(d, i, { el, hCount: null }), doc), [...others]);
    this.edit("element", next, { selection: { atoms: selection.atoms.map((i) => map[i]!).filter((i) => i >= 0), bonds: [] } });
  }

  /** Give the chosen bonds the bond mode in use, or join the two chosen atoms with it. False when nothing fitting is chosen. */
  joinSelection(): boolean {
    if (this.locked) return false;
    const { doc, selection } = useEditor.getState();
    const pair = selection.atoms.filter((i) => doc.molecule.atoms[i]);
    const [a, b] = pair;
    const between = pair.length === 2 ? bondIndex(doc.molecule, a!, b!) : -1;
    const bonds = pair.length === 2 ? (between >= 0 ? [between] : []) : selection.bonds;
    if (bonds.length === 0 && pair.length !== 2) return false;
    const mode = this.bondMode;
    if (bonds.length === 0) this.edit("bond", addBond(doc, a!, b!, "single").doc, { bond: doc.molecule.bonds.length });
    else if (mode === "ionic") {
      const pair = doc.molecule.bonds[bonds[0]!]!;
      this.edit("bond", ionsFrom(doc, pair.a, pair.b) ?? doc);
    } else {
      const changed = bonds.reduce((d, i) => setBondOrder(d, i, mode).doc, doc);
      const room = makeRoom(changed, bonds);
      const ends = bonds.map((i) => changed.molecule.bonds[i]!).map((x) => bondIndex(room.doc.molecule, room.map(x.a), room.map(x.b)));
      this.edit("bond", room.doc, { bond: ends[0]!, gaveWay: room.gaveWay, selection: { atoms: selection.atoms.map(room.map).filter((i) => i >= 0), bonds: selection.bonds.length ? ends : [] } });
    }
    return true;
  }

  /** A tap on an atom of the stage; `towards` points to the side that was tapped. */
  clickAtom(atom: number, { towards, extend = false }: { towards?: Point; extend?: boolean } = {}): void {
    if (this.locked) return;
    const { doc, tool, element, selection, setSelection } = useEditor.getState();
    if (!doc.molecule.atoms[atom]) return;
    if (tool === "atom") {
      const { doc: next, bond, gaveWay } = this.tapped(doc, atom, element, towards);
      this.edit("atom", next, { bond, gaveWay });
    } else if (tool === "erase") this.edit("erase", deleteAtoms(doc, [atom], false).doc, { selection: { atoms: [], bonds: [] } });
    else if (tool === "charge") this.changeCharge([atom], extend ? -this.chargeStep : this.chargeStep);
    else {
      const chosen = selection.atoms.includes(atom);
      setSelection({ atoms: extend ? (chosen ? selection.atoms.filter((i) => i !== atom) : [...selection.atoms, atom]) : [atom], bonds: [] });
    }
  }

  /** A tap on a bond: with an element in hand it takes the chosen order, or the next one; in ionic mode its electrons move over. */
  clickBond(bond: number): void {
    if (this.locked) return;
    const { doc, tool, setSelection } = useEditor.getState();
    const pair = doc.molecule.bonds[bond];
    if (!pair) return;
    if (tool === "erase") this.edit("erase", deleteBonds(doc, [bond], false).doc, { selection: { atoms: [], bonds: [] } });
    else if (tool === "select") setSelection({ atoms: [], bonds: [bond] });
    else if (tool === "atom") this.edit("bond", this.bondMode === "ionic" ? (ionsFrom(doc, pair.a, pair.b) ?? doc) : setBondOrder(doc, bond, this.nextOrder(pair.order)).doc, { bond: this.bondMode === "ionic" ? null : bond });
  }

  /** The atom that the next tap on `atom` would add, for the ghost on the stage; null when it would add none. */
  preview(atom: number, towards: Point): { from: Point; to: Point; el: string } | null {
    const { doc, tool, element } = useEditor.getState();
    if (this.locked || tool !== "atom" || !doc.molecule.atoms[atom]) return null;
    const { doc: next, bond } = this.tapped(doc, atom, element, towards);
    const pair = bond === null ? undefined : next.molecule.bonds[bond];
    return pair ? { from: pos3(next.molecule.atoms[pair.a]!), to: pos3(next.molecule.atoms[pair.b]!), el: element } : null;
  }

  /** Put the first atom on an empty stage. */
  placeFirst(): boolean {
    if (this.locked) return true;
    const { doc, tool, element } = useEditor.getState();
    if (doc.molecule.atoms.length > 0 || tool !== "atom") return false;
    this.edit("atom", addAtom(doc, element, [0, 0], [0, 0, 0]).doc);
    return true;
  }

  removeSelection(): void {
    if (this.locked) return;
    const { doc, selection } = useEditor.getState();
    const atoms = selection.atoms.filter((i) => doc.molecule.atoms[i]);
    const bonds = selection.bonds.filter((i) => doc.molecule.bonds[i]);
    if (atoms.length + bonds.length === 0) return;
    this.edit("erase", (atoms.length ? deleteAtoms(doc, atoms, false) : deleteBonds(doc, bonds, false)).doc, { selection: { atoms: [], bonds: [] } });
  }

  clear(): void {
    if (!this.locked && useEditor.getState().doc.molecule.atoms.length > 0) this.edit("clear", emptyDoc());
  }

  undoEdit(): void {
    if (this.locked) return;
    this.stopSettling();
    undoEdit();
  }
  redoEdit(): void {
    if (this.locked) return;
    this.stopSettling();
    redoEdit();
  }
}

export const bridge = new GameSimulationBridge();
