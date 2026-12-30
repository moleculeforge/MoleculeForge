/**
 * Editor store: the open document, selection, tool, and an undo/redo history implemented with the
 * command pattern over immutable snapshots, bounded by the memory its snapshots hold.
 */
import { create } from "zustand";
import type { BondOrderT, Molecule } from "@/ipc/schema";
import { type Doc, emptyDoc, type Vec2 } from "@/lib/molecule";
import { readPreference, writePreference } from "@/lib/preferences";

/** `move` drags atoms in the 3D view; `fragment` adds the fragment chosen in the build palette. */
export type Tool = "select" | "atom" | "bond" | "erase" | "charge" | "measure" | "move" | "fragment";

export interface Selection {
  atoms: number[];
  bonds: number[];
}

export interface Command {
  label: string;
  before: Doc;
  after: Doc;
  at: number;
  /** About how much memory the step's document adds to the one before it (stepBytes). */
  bytes: number;
}

/**
 * The most memory the undo history may hold, by stepBytes' estimate. Its documents share what an edit leaves alone,
 * but an opened structure is all new and a relaxed one moves every atom, so a session of opening large structures
 * or relaxing held more and more memory, without end (a 20,000-atom structure is about 3 MB). Beyond this, the
 * oldest steps are let go: a 20,000-atom structure can be opened about thirty times over and still be undone, a
 * 500-atom one relaxed about 1,500 times. The step made last can always be undone, whatever its size.
 */
export const HISTORY_BYTES = 96 * 1024 * 1024;

/**
 * What a document's parts take in Chromium (as in Edge WebView2 and Android WebView), measured with V8's heap: an
 * atom with its coordinates, a bond, a 2D point, a place in a list, and a step's other objects.
 */
const ATOM_BYTES = 90;
const BOND_BYTES = 36;
const POINT_BYTES = 32;
const SLOT_BYTES = 4;
const STEP_BYTES = 300;

function listBytes<T>(list: readonly T[], base: readonly T[], item: number): number {
  if (list === base) return 0;
  let bytes = list.length * SLOT_BYTES;
  for (let i = 0; i < list.length; i++) if (list[i] !== base[i]) bytes += item;
  return bytes;
}

/** About how much memory `doc` adds to `base`, the document it was made from: the parts it does not share with it. */
export function stepBytes(doc: Doc, base: Doc): number {
  return (
    STEP_BYTES +
    listBytes(doc.molecule.atoms, base.molecule.atoms, ATOM_BYTES) +
    listBytes(doc.molecule.bonds, base.molecule.bonds, BOND_BYTES) +
    listBytes(doc.layout, base.layout, POINT_BYTES)
  );
}

/** `past` less its oldest steps beyond `budget` bytes, counting `future`'s too; the last step is always kept. */
export function boundHistory(past: Command[], future: Command[], budget = HISTORY_BYTES): Command[] {
  let total = 0;
  for (const step of future) total += step.bytes;
  for (let i = past.length - 1; i >= 0; i--) {
    total += past[i]!.bytes;
    if (total > budget && i < past.length - 1) return past.slice(i + 1);
  }
  return past;
}

function step(label: string, before: Doc, after: Doc): Command {
  return { label, before, after, at: Date.now(), bytes: stepBytes(after, before) };
}

interface EditorState {
  doc: Doc;
  /** `doc` as it was recorded last: the two differ while a drag or a relaxation shows what is not recorded yet (`preview`). */
  recorded: Doc;
  past: Command[];
  future: Command[];
  selection: Selection;
  tool: Tool;
  element: string;
  bondOrder: BondOrderT;
  /** The build palette's fragment (a fragments3d key) and the fragment atom it attaches by
   * (null: its default attachment point). */
  fragment: string | null;
  fragmentAtom: number | null;
  /** Fill every edited atom's valence with explicit hydrogens in VSEPR positions. */
  autoH: boolean;
  dirty: boolean;
  /** Apply a change as one undoable command. */
  execute: (label: string, next: Doc, selection?: Selection) => void;
  /** Replace coordinates without recording history (streamed minimisation frames). */
  preview: (next: Doc) => void;
  /** Fold a follow-up result (e.g. relaxed coordinates) into the most recent command. */
  amend: (next: Doc) => void;
  undo: () => void;
  redo: () => void;
  /**
   * Replace the document (a new molecule, an opened file, a library molecule) as one undoable step: undo brings
   * back the one before, with its own history before it. The new document has nothing unsaved.
   */
  replace: (label: string, next: Doc) => void;
  /** Start afresh with `doc` and no history (the document kept from the last session). */
  load: (doc: Doc, options?: { dirty?: boolean }) => void;
  setSelection: (selection: Selection) => void;
  setTool: (tool: Tool) => void;
  setElement: (element: string) => void;
  setBondOrder: (order: BondOrderT) => void;
  setFragment: (key: string, atom?: number | null) => void;
  setAutoH: (on: boolean) => void;
  rename: (name: string) => void;
  /**
   * The document was saved. With `molecule` (as the library stored it: its id, InChIKey, category) saved from
   * `savedFrom`: if the document is still `savedFrom`, it becomes `molecule`; if it was edited meanwhile, the
   * edits are kept, unsaved, and only the library id is taken, so that the next save updates the same entry.
   */
  markSaved: (molecule?: Molecule, savedFrom?: Doc) => void;
}

const EMPTY_SELECTION: Selection = { atoms: [], bonds: [] };

const NOTHING_OPEN = emptyDoc();

export const useEditor = create<EditorState>((set, get) => ({
  doc: NOTHING_OPEN,
  recorded: NOTHING_OPEN,
  past: [],
  future: [],
  selection: EMPTY_SELECTION,
  tool: "atom",
  element: "C",
  bondOrder: "single",
  fragment: null,
  fragmentAtom: null,
  autoH: readPreference("autoHydrogens") !== "off",
  dirty: false,
  execute: (label, next, selection) => {
    const before = get().doc;
    if (before === next) return;
    set((s) => ({
      doc: next,
      recorded: next,
      past: boundHistory([...s.past, step(label, before, next)], []),
      future: [],
      selection: selection ?? clampSelection(s.selection, next),
      dirty: true,
    }));
  },
  preview: (next) => set({ doc: next }),
  amend: (next) =>
    set((s) => {
      const last = s.past[s.past.length - 1];
      if (!last) return { doc: next, recorded: next };
      return { doc: next, recorded: next, past: boundHistory([...s.past.slice(0, -1), { ...last, after: next, bytes: stepBytes(next, last.before) }], s.future) };
    }),
  undo: () => {
    const { past } = get();
    const last = past[past.length - 1];
    if (!last) return;
    set((s) => ({
      doc: last.before,
      recorded: last.before,
      past: s.past.slice(0, -1),
      future: [last, ...s.future],
      selection: clampSelection(s.selection, last.before),
      dirty: true,
    }));
  },
  redo: () => {
    const { future } = get();
    const next = future[0];
    if (!next) return;
    set((s) => ({
      doc: next.after,
      recorded: next.after,
      past: [...s.past, next],
      future: s.future.slice(1),
      selection: clampSelection(s.selection, next.after),
      dirty: true,
    }));
  },
  replace: (label, next) =>
    set((s) => ({
      doc: next,
      recorded: next,
      past: boundHistory([...s.past, step(label, s.doc, next)], []),
      future: [],
      selection: EMPTY_SELECTION,
      dirty: false,
    })),
  load: (doc, { dirty = false } = {}) => set({ doc, recorded: doc, past: [], future: [], selection: EMPTY_SELECTION, dirty }),
  setSelection: (selection) => set({ selection }),
  setTool: (tool) => set({ tool }),
  setElement: (element) => set({ element, tool: "atom" }),
  setBondOrder: (bondOrder) => set({ bondOrder, tool: "bond" }),
  setFragment: (fragment, atom = null) => set({ fragment, fragmentAtom: atom, tool: "fragment" }),
  setAutoH: (autoH) => {
    writePreference("autoHydrogens", autoH ? "on" : "off");
    set({ autoH });
  },
  rename: (name) => {
    const doc = get().doc;
    get().execute("rename", { ...doc, molecule: { ...doc.molecule, name } });
  },
  markSaved: (molecule, savedFrom) =>
    set((s) => {
      if (!molecule) return { dirty: false };
      const edited = savedFrom !== undefined && s.doc !== savedFrom;
      const doc = { ...s.doc, molecule: edited ? { ...s.doc.molecule, id: molecule.id } : { ...molecule } };
      return { doc, ...(s.doc === s.recorded && { recorded: doc }), ...(!edited && { dirty: false }) };
    }),
}));

function clampSelection(selection: Selection, doc: Doc): Selection {
  return {
    atoms: selection.atoms.filter((i) => i < doc.molecule.atoms.length),
    bonds: selection.bonds.filter((i) => i < doc.molecule.bonds.length),
  };
}

export const layoutOf = (doc: Doc): Vec2[] => doc.layout;
