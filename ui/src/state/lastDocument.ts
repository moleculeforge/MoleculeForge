/**
 * The open document is kept on the device, in local storage beside the preferences, so that closing the app,
 * reloading the web trial or the system ending the Android app in the background loses nothing: the next start
 * opens it again (`restoreLastDocument` in features/canvas/io.ts). Kept: the molecule, its 2D drawing and whether
 * it has changes not saved to the library; not its undo history. Nothing leaves the device.
 *
 * Each window also keeps its own copy in session storage, which lasts as long as the window: reloaded, a window
 * opens its own molecule (an update of the web trial reloads all its windows at once), and a new one opens the
 * molecule of the window left last.
 */
import { z } from "@/lib/zod";
import { MoleculeSchema } from "@/ipc/schema";
import type { Doc } from "@/lib/molecule";
import { useEditor } from "./editor";

const KEY = "moleculeforge.document";
const VERSION = 1;
/**
 * The largest document kept, in characters of JSON (about 9,000 atoms). Browsers allow a site about five million
 * characters of local storage, which the preferences share; a larger structure is not kept.
 */
export const MAX_KEPT_CHARS = 2_000_000;
/** Each atom takes at least this many characters (its record and its drawing position). */
const MIN_CHARS_PER_ATOM = 80;
/** The document is written this long after the latest change (at once when the app is hidden or closed)... */
export const KEEP_DELAY_MS = 300;
/** ...and, while changes keep coming (a long relaxation), at least this often. */
export const KEEP_MAX_WAIT_MS = 3_000;

const KeptSchema = z.object({
  version: z.literal(VERSION),
  /** Null in a window's own copy when its canvas is empty or its molecule too large to keep. */
  doc: z.object({ molecule: MoleculeSchema, layout: z.array(z.tuple([z.number(), z.number()])), rough: z.boolean().optional() }).nullable(),
  dirty: z.boolean(),
});

type Kept = { doc: Doc; dirty: boolean };

const NOTHING = JSON.stringify({ version: VERSION, doc: null, dirty: false });

const local = () => window.localStorage;
const session = () => window.sessionStorage;

/** Whether `doc` is whole: one drawing position per atom, atoms numbered in order, bonds between two of them. */
function intact(doc: Doc): boolean {
  const n = doc.molecule.atoms.length;
  return (
    doc.layout.length === n &&
    doc.molecule.atoms.every((atom, i) => atom.i === i) &&
    doc.molecule.bonds.every((bond) => bond.a < n && bond.b < n && bond.a !== bond.b)
  );
}

/**
 * The document `storage` keeps; null when it keeps no usable one (an empty canvas, a molecule too large, or
 * anything that cannot be read as a whole document); undefined when nothing was written there, or it cannot be read.
 */
function readFrom(storage: () => Storage): Kept | null | undefined {
  let raw: string | null;
  try {
    raw = storage().getItem(KEY);
  } catch {
    return undefined;
  }
  if (raw === null) return undefined;
  try {
    const kept = KeptSchema.safeParse(JSON.parse(raw));
    if (!kept.success || !kept.data.doc) return null;
    const { molecule, layout, rough } = kept.data.doc;
    const doc: Doc = { molecule, layout, rough };
    return doc.molecule.atoms.length > 0 && intact(doc) ? { doc, dirty: kept.data.dirty } : null;
  } catch {
    return null;
  }
}

/**
 * The document to open at this start: the window's own when it is reloaded, otherwise the one kept last; null
 * when there is none (or it cannot be read as one).
 */
export function readLastDocument(): Kept | null {
  const own = readFrom(session);
  return own !== undefined ? own : (readFrom(local) ?? null);
}

/** Write the first of `texts` that `storage` takes (null: remove the key). */
function store(storage: () => Storage, texts: (string | null)[]): void {
  for (const text of texts) {
    try {
      if (text === null) storage().removeItem(KEY);
      else storage().setItem(KEY, text);
      return;
    } catch {
      // Full, or unavailable (private mode): try the next, smaller, way.
    }
  }
}

/**
 * Keep `doc` for the next session. An empty canvas keeps nothing; and when `doc` cannot be kept (too large, or
 * storage full or unavailable), neither is an older one, which would otherwise come back in its place.
 */
export function writeLastDocument(doc: Doc, dirty: boolean): void {
  // Empty, or certainly too large (without writing out a very large structure to find out).
  const keepable = doc.molecule.atoms.length > 0 && doc.molecule.atoms.length * MIN_CHARS_PER_ATOM <= MAX_KEPT_CHARS;
  let text = keepable ? JSON.stringify({ version: VERSION, doc: { molecule: doc.molecule, layout: doc.layout, rough: doc.rough }, dirty }) : null;
  if (text !== null && text.length > MAX_KEPT_CHARS) text = null;
  store(local, [text, null]);
  // The window's own copy says so when it keeps nothing, so that reloaded it does not open another window's.
  store(session, [text ?? NOTHING, NOTHING, null]);
}

/** The document to keep while the canvas shows another one: the workbench's, when the game has borrowed the canvas. */
let setAside: Kept | null = null;
export function keepInstead(kept: Kept | null): void {
  setAside = kept;
}

/**
 * From now on, keep the open document: shortly after each change, and at once when the app is hidden (a phone
 * switching apps, which may end it) or closed. When the app is hidden it is written even unchanged, so that of
 * two windows of the web trial, the next start opens the molecule of the one left last. Returns a function
 * that stops.
 */
export function keepLastDocument(): () => void {
  let timer: number | undefined;
  /** When the oldest change not yet written was made, or null when everything is written. */
  let pendingSince: number | null = null;
  const write = () => {
    window.clearTimeout(timer);
    pendingSince = null;
    const { doc, dirty } = setAside ?? useEditor.getState();
    writeLastDocument(doc, dirty);
  };
  const stop = useEditor.subscribe((state, previous) => {
    if (setAside || (state.doc === previous.doc && state.dirty === previous.dirty)) return;
    const now = Date.now();
    pendingSince ??= now;
    window.clearTimeout(timer);
    if (now - pendingSince >= KEEP_MAX_WAIT_MS) write();
    else timer = window.setTimeout(write, KEEP_DELAY_MS);
  });
  const onVisibility = () => {
    if (document.visibilityState === "hidden") write();
  };
  window.addEventListener("pagehide", write);
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    stop();
    window.clearTimeout(timer);
    window.removeEventListener("pagehide", write);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}
