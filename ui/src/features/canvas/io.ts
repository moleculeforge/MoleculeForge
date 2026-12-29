/** Document-level commands shared by the Build view, the library and the command palette. */
import i18next from "i18next";
import { api } from "@/ipc/api";
import { RpcError } from "@/ipc/client";
import type { Molecule } from "@/ipc/schema";
import { errorText } from "@/lib/errors";
import { fileStem, formatFromName, moleculeFilters, openTextFile, saveFile } from "@/lib/files";
import { joinSentences } from "@/lib/i18n";
import { applyCorrected, type Doc, emptyDoc, insertFragment, layoutFrom3D, newId, normalizeLayout, stereoKnown, toRdkitLayout, type Vec2 } from "@/lib/molecule";
import { type Toast, useApp } from "@/state/app";
import { useEditor } from "@/state/editor";
import { readLastDocument } from "@/state/lastDocument";
import { useValidation } from "@/state/validation";
import { cancelRelax, commit, undoBackTo, validate } from "./actions";

const toast = (...args: Parameters<ReturnType<typeof useApp.getState>["pushToast"]>) => useApp.getState().pushToast(...args);

/**
 * Put `next` in place of the open document as one undoable step (`label` names it in the history). When that
 * puts a molecule away, returns the Undo for the notice that reports the step: it brings the molecule back.
 */
function replaceDocument(label: string, next: Doc): Toast["action"] {
  const before = useEditor.getState().doc;
  cancelRelax();
  useEditor.getState().replace(label, next);
  const step = useEditor.getState().past.at(-1)!;
  return before.molecule.atoms.length > 0 ? { label: i18next.t("action.undo"), run: () => undoBackTo(step) } : undefined;
}

/** Start a new, empty molecule. The one on the canvas is put away as one undoable step, and the notice says so. */
export function newDocument(): void {
  const undo = replaceDocument(i18next.t("palette.new"), emptyDoc());
  useValidation.getState().set({ status: "idle", issues: [], implicitH: [], hybridization: [], unpaired: null, hideCarbonH: false });
  useApp.getState().setView("build");
  if (undo) toast({ tone: "info", title: i18next.t("palette.new"), action: undo });
}

/**
 * The way out an error panel offers in a part that shows the open molecule, while one is open: starting a new
 * one (`ErrorBoundary`'s `recover`).
 */
export function newMoleculeWayOut(): { label: string; run: () => void } | undefined {
  return useEditor.getState().doc.molecule.atoms.length > 0 ? { label: i18next.t("palette.new"), run: newDocument } : undefined;
}

/** Opened structures usually carry every hydrogen explicitly; draw them skeletal by default. */
function hasExplicitCarbonH(molecule: Molecule): boolean {
  return molecule.bonds.some((b) => {
    const a = molecule.atoms[b.a]?.el;
    const c = molecule.atoms[b.b]?.el;
    return (a === "H" && c === "C") || (a === "C" && c === "H");
  });
}

/**
 * Open `molecule` as the document (a file, a library entry, a calculation's structure) and check it; with
 * `show`, the Build view opens on it. Opening is one undoable step, its 2D drawing included: when it puts a
 * molecule away, the returned Undo, for the notice that reports the opening, brings that molecule back.
 */
export function loadMolecule(molecule: Molecule, layout: Vec2[] | null, { show = true }: { show?: boolean } = {}): Toast["action"] {
  const doc: Doc = { molecule, layout: normalizeLayout(molecule, layout && layout.length === molecule.atoms.length ? layout : layoutFrom3D(molecule)) };
  const undo = replaceDocument(i18next.t("io.opened", { name: molecule.name }), doc);
  useValidation.getState().set({ hideCarbonH: hasExplicitCarbonH(molecule) });
  if (show) useApp.getState().setView("build");
  void validate({ atoms: [], bonds: [] }, false, { relax: false });
  if (!layout) void relayout({ amend: true });
  return undo;
}

/**
 * Open the document kept from the last session (`state/lastDocument.ts`), as it was left: its unsaved changes
 * still marked, with no history. Returns whether there was one; `checkOpenDocument` checks it once the engine
 * is ready.
 */
export function restoreLastDocument(): boolean {
  const kept = readLastDocument();
  if (!kept) return false;
  useEditor.getState().load(kept.doc, { dirty: kept.dirty });
  useValidation.getState().set({ hideCarbonH: hasExplicitCarbonH(kept.doc.molecule) });
  return true;
}

/**
 * Check the open document if nothing has checked it yet (one restored before the engine was ready). It is
 * reported, not fixed: the structure is as the user left it.
 */
export function checkOpenDocument(): void {
  if (useEditor.getState().doc.molecule.atoms.length === 0 || useValidation.getState().status !== "idle") return;
  void validate({ atoms: [], bonds: [] }, false, { relax: false, fix: false });
}

/**
 * Lay the 2D drawing out afresh. With `amend`, the new drawing is folded into the latest edit
 * instead of being an undoable step of its own (the sketch catching up with edits made in 3D).
 */
export async function relayout({ amend = false }: { amend?: boolean } = {}): Promise<void> {
  const doc = useEditor.getState().doc;
  if (doc.molecule.atoms.length === 0) return;
  const { layout2d } = await api.layout2d(doc.molecule);
  const current = useEditor.getState().doc;
  // Only for the structure it was computed for (an edit meanwhile has its own drawing).
  if (current.molecule.bonds !== doc.molecule.bonds || current.molecule.atoms.length !== layout2d.length) return;
  const flipped = layout2d.map(([x, y]) => [x, -y] as Vec2);
  const next = { ...current, layout: normalizeLayout(current.molecule, flipped) };
  if (amend) useEditor.getState().amend(next);
  else useEditor.getState().execute(i18next.t("history.cleanLayout"), next);
  window.dispatchEvent(new Event("mf:fit2d"));
}

/**
 * Make every hydrogen explicit, placed by the force field. The hydrogens are for the structure as it is when
 * they arrive: an edit made while they were computed (an atom added, a bond, a move) is kept, and they are
 * computed again for it, up to `attempts` times, after which the edits win and nothing is added.
 */
export async function addHydrogens({ attempts = 3 }: { attempts?: number } = {}): Promise<void> {
  cancelRelax(); // live physics would move the atoms these hydrogens are placed around
  try {
    for (let attempt = 0; attempt < attempts; attempt++) {
      const doc = useEditor.getState().doc;
      if (doc.molecule.atoms.length === 0) return;
      const { molecule } = await api.relax(doc.molecule, { addHydrogens: true });
      if (useEditor.getState().doc !== doc) continue; // edited meanwhile: these hydrogens are for the structure before
      const next = applyCorrected(doc, molecule, doc.molecule.atoms.map((_a, i) => i));
      commit(i18next.t("history.addHydrogens"), next, { atoms: [], bonds: [] }, false, { sameCompound: true });
      return;
    }
  } catch (err) {
    toast({ tone: "danger", title: i18next.t("canvas.addHydrogensFailed"), body: errorText(err) });
  }
}

export async function openMoleculeFile(): Promise<void> {
  try {
    const file = await openTextFile(moleculeFilters());
    if (!file) return;
    const format = formatFromName(file.name);
    if (!format) {
      toast({ tone: "warning", title: i18next.t("io.unsupported"), body: file.name });
      return;
    }
    const { molecules, assumed } = await api.convert({ source: format, target: "molecule", data: file.text, name: file.name.replace(/\.[^.]+$/, "") });
    const first = molecules?.[0];
    if (!first) throw new RpcError(-32002, `No molecule could be read from ${file.name}`, { code: "PARSE_FAILED", format });
    const undo = loadMolecule({ ...first, id: newId(), name: first.name || file.name.replace(/\.[^.]+$/, "") }, null);
    const notes = molecules!.length > 1 ? [i18next.t("io.openedFirstOf", { count: molecules!.length })] : [];
    if (assumed) notes.push(i18next.t(assumed.stated === undefined ? "io.chargeAssumed" : "io.chargeNotMet", assumed));
    toast({ tone: assumed ? "warning" : "success", title: i18next.t("io.opened", { name: file.name }), body: joinSentences(...notes) || undefined, action: undo });
  } catch (err) {
    toast({ tone: "danger", title: i18next.t("io.openFailed"), body: errorText(err) });
  }
}

/** The longest SMILES the inspector's field builds: some hundred times that of a drug, and more than the engines build a 3D
 * structure of (convert.LARGEST_BUILT). */
export const MAX_SMILES_LENGTH = 20_000;

/**
 * Build the structure a SMILES string describes, in 3D, in place of the open one: one undoable step, whose notice's
 * Undo brings the open one back, as opening a file is. Text after the SMILES names the molecule, as in a .smi file
 * ("CCO ethanol"). This is the keyboard's and the screen reader's way to build and change a structure, since the
 * canvas needs a pointer (SmilesField). Rejects with the engine's error, or PARSE_FAILED when nothing could be read.
 */
export async function buildFromSmiles(smiles: string): Promise<void> {
  const text = smiles.trim();
  const { molecules } = await api.convert({ source: "smiles", target: "molecule", data: text, name: "" });
  const first = molecules?.[0];
  if (!first) throw new RpcError(-32002, `No molecule could be read from the SMILES`, { code: "PARSE_FAILED", format: "smiles" });
  const undo = loadMolecule({ ...first, id: newId(), name: first.name || "" }, null);
  toast({ tone: "success", title: i18next.t("canvas.smilesBuilt"), action: undo });
}

/** The SMILES of `molecule` (hydrogens drawn or not), as the engine writes it, or "" when it cannot. */
export async function smilesOf(molecule: Molecule): Promise<string> {
  if (molecule.atoms.length === 0) return "";
  const { data } = await api.convert({ source: "molecule", target: "smiles", molecule });
  // The engine writes "SMILES name": the SMILES is what comes before the first space, and when it could not write
  // one the line starts with the space (" phenol"), which must not make the name pass for the SMILES.
  return (data ?? "").split("\n")[0]!.split(/[ \t]/)[0]!.trim();
}

/** Formats with no place for an isotope label: a labelled atom is written as its element (audit loop 56). */
export const NO_ISOTOPE_FORMATS: ReadonlySet<string> = new Set(["xyz", "pdb"]);

export async function exportMolecule(format: "sdf" | "mol" | "smiles" | "inchi" | "xyz" | "pdb"): Promise<void> {
  const { molecule } = useEditor.getState().doc;
  if (molecule.atoms.length === 0) return;
  try {
    const { data } = await api.convert({ source: "molecule", target: format, molecule });
    const ext = format === "smiles" ? "smi" : format;
    const name = `${fileStem(molecule.name)}.${ext}`;
    if (await saveFile(name, data ?? "", [{ name: format.toUpperCase(), extensions: [ext] }])) {
      // Heavy water saved as XYZ is water to whatever reads it: say so rather than let the labels vanish.
      const lost = NO_ISOTOPE_FORMATS.has(format) && molecule.atoms.some((a) => a.isotope);
      toast(lost
        ? { tone: "warning", title: i18next.t("io.exported", { name }), body: i18next.t("io.isotopesNotKept", { format: format.toUpperCase() }) }
        : { tone: "success", title: i18next.t("io.exported", { name }) });
    }
  } catch (err) {
    toast({ tone: "danger", title: i18next.t("io.exportFailed"), body: errorText(err) });
  }
}

export async function saveToLibrary(overwrite = false): Promise<void> {
  const { doc } = useEditor.getState();
  if (doc.molecule.atoms.length === 0) return;
  try {
    const layout = toRdkitLayout(doc.layout);
    // Thumbnails are skeletal, so store the wedges chosen for implicit hydrogens.
    const wedges = stereoKnown(doc.molecule) ? (await api.wedges(doc.molecule, layout, false).catch(() => ({ wedges: [] }))).wedges : [];
    const result = await api.librarySave(doc.molecule, layout, overwrite, [], wedges);
    if (!result.saved && result.duplicateOf) {
      toast({
        tone: "warning",
        title: i18next.t("library.duplicateTitle"),
        body: i18next.t("library.duplicateBody", { name: result.duplicateOf.name }),
        action: { label: i18next.t("library.saveAnyway"), run: () => void saveToLibrary(true) },
      });
      return;
    }
    // The saved molecule (its library id, InChIKey and category) replaces the open one only if that is still
    // what was saved; edits made while saving are kept, and the next save updates the same entry.
    if (result.molecule) useEditor.getState().markSaved({ ...result.molecule }, doc);
    toast({
      tone: "success",
      title: i18next.t("library.saved"),
      body: i18next.t("library.savedInto", { category: i18next.t(`library.category.${result.category ?? "other"}`) }),
    });
  } catch (err) {
    toast({ tone: "danger", title: i18next.t("library.saveFailed"), body: errorText(err) });
  }
}

export async function openFromLibrary(id: string, asFragment: boolean): Promise<void> {
  const entry = await api.libraryLoad(id);
  const layout = entry.layout2d?.map(([x, y]) => [x, -y] as Vec2) ?? null;
  if (asFragment) {
    const doc = useEditor.getState().doc;
    commit(i18next.t("history.insertFragment", { name: entry.name }), insertFragment(doc, entry.molecule, layout), { atoms: [], bonds: [] });
    useApp.getState().setView("build");
    window.dispatchEvent(new Event("mf:fit2d"));
    window.dispatchEvent(new Event("mf:fit3d"));
    return;
  }
  const undo = loadMolecule({ ...entry.molecule, id: entry.source === "user" ? entry.molecule.id : newId() }, layout);
  // Opening from the library is a single click: when it puts a molecule away, the notice offers it back.
  if (undo) toast({ tone: "success", title: i18next.t("io.opened", { name: entry.name }), action: undo });
}
