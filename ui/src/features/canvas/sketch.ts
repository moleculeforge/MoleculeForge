/**
 * The 2D sketch beside the 3D structure. The two show one molecule, and the one that is edited decides which isomer its double bonds
 * are: an edit in the sketch turns the structure to what is drawn (`commitSketchEdit`), while an edit in 3D, a relaxation or a
 * result turns the sketch to what the structure is (`followStructure`, once the canvas is at rest).
 */
import i18next from "i18next";
import { api } from "@/ipc/api";
import type { Molecule } from "@/ipc/schema";
import { centroidOf, fragmentOf, inRing } from "@/lib/build3d";
import { drawnAsBuilt, drawnOtherwise } from "@/lib/isomer";
import { BOND_2D, type Doc, normalizeLayout, toRdkitLayout, type Vec2 } from "@/lib/molecule";
import { useEditor } from "@/state/editor";

/** Whether the sketch is on screen (the canvas keeps this up to date). */
let shown = true;
export const sketchShown = (): boolean => shown;
export function setSketchShown(visible: boolean): void {
  shown = visible;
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
  const next: Doc = { molecule: current.molecule, layout: normalizeLayout(current.molecule, flipped) };
  if (amend) useEditor.getState().amend(next);
  else useEditor.getState().execute(i18next.t("history.cleanLayout"), next);
  window.dispatchEvent(new Event("mf:fit2d"));
}

/** The structure whose sketch was laid out afresh to show its isomer. Once: where that does not do it, a second time would not. */
let laidOut: Molecule | null = null;

/**
 * Bring the sketch in line with the structure: laid out afresh where edits made in 3D left it rough, and turned to the isomer that
 * the structure is where it shows another. This is folded into the latest edit.
 */
export async function followStructure({ hidden = !shown }: { hidden?: boolean } = {}): Promise<void> {
  const { doc, amend } = useEditor.getState();
  if (doc.rough) return hidden ? undefined : relayout({ amend: true });
  const next = drawnAsBuilt(doc);
  if (next === doc || doc.molecule === laidOut) return;
  if (next) return amend(next);
  laidOut = doc.molecule;
  return relayout({ amend: true });
}

/**
 * After an edit in the sketch: the atoms of `doc` with those molecules built afresh from their drawing in which a double bond of a
 * ring is not as it is drawn, since a ring cannot be turned at one bond. (A ring closed in the sketch may have its ends far apart
 * in the structure.) Wedges in the drawing keep the hand of every stereocentre. Null where there is none to build; the engine's
 * error where it cannot be built as drawn.
 */
export async function ringsAsDrawn(doc: Doc): Promise<Molecule["atoms"] | null> {
  const { molecule: m, layout } = doc;
  const others = new Set(drawnOtherwise(doc, true).filter((k) => inRing(m, m.bonds[k]!.a, m.bonds[k]!.b)));
  if (!others.size) return null;
  const atoms = [...m.atoms];
  while (others.size) {
    const members = [...fragmentOf(m, m.bonds[[...others][0]!]!.a)].sort((a, b) => a - b);
    const index = new Map(members.map((i, k) => [i, k]));
    for (const k of others) if (index.has(m.bonds[k]!.a)) others.delete(k);
    const own: Molecule = {
      ...m,
      atoms: members.map((i, k) => ({ ...m.atoms[i]!, i: k })),
      bonds: m.bonds.filter((b) => index.has(b.a)).map((b) => ({ ...b, a: index.get(b.a)!, b: index.get(b.b)!, stereo: "none" as const })),
    };
    const places = toRdkitLayout(members.map((i) => layout[i]!));
    const { wedges } = await api.wedges(own, places, true);
    const drawing: Molecule = {
      ...own,
      atoms: own.atoms.map((a, k) => ({ ...a, x: (places[k]![0] * 1.4) / BOND_2D, y: (places[k]![1] * 1.4) / BOND_2D, z: 0 })),
      bonds: own.bonds.map((b, k) => {
        const wedge = wedges.find((w) => w.bond === k);
        return wedge ? { ...b, a: wedge.from, b: b.a === wedge.from ? b.b : b.a, stereo: wedge.kind } : b;
      }),
    };
    const { data } = await api.convert({ source: "molecule", target: "mol", molecule: drawing });
    const built = (await api.convert({ source: "mol", target: "molecule", data })).molecules?.[0];
    if (!built || built.atoms.length < members.length) return null;
    // The file's atoms come first, in its order, and the hydrogens that were not drawn after them.
    const [from, to] = [centroidOf(built, own.atoms.map((a) => a.i)), centroidOf(m, members)];
    members.forEach((i, k) => {
      const { x, y, z } = built.atoms[k]!;
      atoms[i] = { ...m.atoms[i]!, x: x - from[0] + to[0], y: y - from[1] + to[1], z: z - from[2] + to[2] };
    });
  }
  return atoms;
}

/**
 * The document that is open now with its sketch as it should be, to be saved: without what is edited while a new drawing is made.
 * Where none can be had, the drawing there is does.
 */
export async function withCurrentSketch(): Promise<Doc> {
  const { doc } = useEditor.getState();
  await followStructure({ hidden: false }).catch(() => undefined);
  const now = useEditor.getState().doc;
  return now.molecule === doc.molecule ? now : doc;
}
