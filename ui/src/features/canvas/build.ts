/**
 * What a click does in the 3D builder (and, for fragments, in the sketch): each edit is computed by
 * lib/build3d and committed as one undoable command, then validated and, with live physics,
 * relaxed with the force field. Hand-set geometry (a distance, angle or dihedral typed in, a dragged
 * group) is committed without the relaxation, which would undo it.
 */
import i18next from "i18next";
import {
  attachFragment,
  type BuildFailure,
  type BuildResult,
  centroidOf,
  changeBondOrder,
  changeCharge,
  changeElement,
  connect,
  deleteAtoms,
  deleteBonds,
  fragmentOf,
  growAtom,
  isFailure,
  leavingHydrogenOf,
  placeAtom,
  placeFragment,
  saturateAll,
  setAngle,
  setDihedral,
  setDistance,
  sitesOf,
} from "@/lib/build3d";
import { type Doc, idealBondLength, NEXT_ORDER, type Vec2, type Vec3 } from "@/lib/molecule";
import { useApp } from "@/state/app";
import { useEditor } from "@/state/editor";
import { commit } from "./actions";
import { fragment3D, type LibraryFragment } from "./fragments3d";

const t = (key: string, options: Record<string, unknown> = {}): string => i18next.t(key, options);

/** Whether the 2D sketch is on screen (the canvas keeps this up to date). Edits made while it is
 * hidden leave its drawing stale; it is redrawn cleanly when it is shown again. */
let sketchShown = true;
let sketchStale = false;
export function setSketchShown(shown: boolean): void {
  sketchShown = shown;
}
/** True once since the last call if the sketch should be laid out again. */
export function takeSketchStale(): boolean {
  const stale = sketchStale;
  sketchStale = false;
  return stale;
}

function label(atom: number, doc: Doc): string {
  const a = doc.molecule.atoms[atom];
  return a ? `${a.el}${atom + 1}` : "";
}

function apply(title: string, r: BuildResult | BuildFailure, announce = false): boolean {
  const doc = useEditor.getState().doc;
  if (isFailure(r)) {
    const atom = label(r.atom, doc);
    useApp.getState().pushToast({ tone: "warning", title: r.failed === "valence" ? t("build.failed.valence", { atom }) : t("build.failed.noSite", { atom }) });
    return false;
  }
  commit(title, r.doc, { atoms: r.atoms, bonds: r.bonds }, announce);
  if (!sketchShown) sketchStale = true;
  return true;
}

export const fragmentName = (f: LibraryFragment) => t(`build.fragment.${f.key}`);

/** The palette's fragment with the hydrogen it leaves by (its chosen attachment atom's). */
function chosenFragment(): { f: LibraryFragment; leaving: number } | null {
  const { fragment, fragmentAtom } = useEditor.getState();
  const f = fragment ? fragment3D(fragment) : undefined;
  if (!f) return null;
  const leaving = fragmentAtom === null ? f.attach : (leavingHydrogenOf(f, fragmentAtom) ?? f.attach);
  return { f, leaving };
}

/** A click on atom `i`; in 3D, `towards` points to the side of the atom that was clicked. */
export function clickAtom(i: number, { towards, shift = false }: { towards?: Vec3; shift?: boolean } = {}): void {
  const { doc, tool, element, bondOrder, autoH, selection } = useEditor.getState();
  const atom = doc.molecule.atoms[i];
  if (!atom) return;
  switch (tool) {
    case "atom":
      // A different element replaces the atom (a hydrogen: grows from its holder); the same element,
      // or Shift, grows a new atom from it.
      if (atom.el !== element && !shift) apply(t("history.changeElement"), changeElement(doc, i, element, autoH));
      else apply(t("history.addBond"), growAtom(doc, i, element, "single", autoH, towards), true);
      return;
    case "bond": {
      // Shift-click bonds the last selected heavy atom (after growing a chain, its newest atom) to
      // this one: closing a ring, or joining two molecules.
      const partner = shift ? [...selection.atoms].reverse().find((j) => j !== i && doc.molecule.atoms[j]?.el !== "H") : undefined;
      if (partner !== undefined) {
        apply(t("history.addBond"), connect(doc, partner, i, bondOrder, autoH), true);
      } else {
        apply(t("history.addBond"), growAtom(doc, i, "C", bondOrder, autoH, towards), true);
      }
      return;
    }
    case "charge": {
      const charge = Math.max(-4, Math.min(4, atom.charge + (shift ? -1 : 1)));
      apply(t("history.setCharge"), changeCharge(doc, i, charge, autoH));
      return;
    }
    case "erase":
      apply(t("history.deleteAtom"), deleteAtoms(doc, [i], autoH));
      return;
    case "fragment": {
      const chosen = chosenFragment();
      if (chosen) apply(t("history.insertFragment", { name: fragmentName(chosen.f) }), attachFragment(doc, chosen.f, i, autoH, towards, chosen.leaving), true);
      return;
    }
    default:
      return;
  }
}

/** A click on bond `k`. */
export function clickBond(k: number): void {
  const { doc, tool, bondOrder, autoH } = useEditor.getState();
  const bond = doc.molecule.bonds[k];
  if (!bond) return;
  if (tool === "bond" || tool === "atom") {
    const order = tool === "bond" && bond.order !== bondOrder ? bondOrder : NEXT_ORDER[bond.order];
    apply(t("history.bondOrder"), changeBondOrder(doc, k, order, autoH), true);
  } else if (tool === "erase") {
    apply(t("history.deleteBond"), deleteBonds(doc, [k], autoH));
  }
}

/** A click on empty space at `at` (Å); from the sketch, `at2d` is where it was in 2D. */
export function clickSpace(at: Vec3, at2d?: Vec2): void {
  const { doc, tool, element, autoH } = useEditor.getState();
  if (tool === "atom" || tool === "bond") {
    apply(t("history.addAtom"), placeAtom(doc, tool === "atom" ? element : "C", at, autoH, at2d));
  } else if (tool === "fragment") {
    const chosen = chosenFragment();
    if (chosen) apply(t("history.insertFragment", { name: fragmentName(chosen.f) }), placeFragment(doc, chosen.f, at, at2d), true);
  }
}

/** Where a fragment dropped on empty space goes in 3D: beside the structure, clear of it. */
export function besideStructure(doc: Doc): Vec3 {
  const atoms = doc.molecule.atoms;
  if (!atoms.length) return [0, 0, 0];
  const right = Math.max(...atoms.map((a) => a.x));
  const centre = centroidOf(doc.molecule, atoms.map((a) => a.i));
  return [right + 4, centre[1], centre[2]];
}

/**
 * Where the current tool would put a new atom if atom `i` were clicked on the side `towards`: the
 * builder's preview while the pointer is over an atom. Null when the click would not grow anything.
 */
export function previewGrowth(i: number, towards?: Vec3): { from: Vec3; to: Vec3; el: string } | null {
  const { doc, tool, element, bondOrder } = useEditor.getState();
  const atom = doc.molecule.atoms[i];
  if (!atom) return null;
  let el: string;
  if (tool === "atom") el = element;
  else if (tool === "bond") el = "C";
  else if (tool === "fragment") {
    const chosen = chosenFragment();
    const holder = chosen?.f.bonds.find((b) => b.a === chosen.leaving || b.b === chosen.leaving);
    if (!chosen || !holder) return null;
    el = chosen.f.atoms[holder.a === chosen.leaving ? holder.b : holder.a]!.el;
  } else return null;
  // Clicking a different element replaces the atom rather than growing from it.
  if (tool === "atom" && atom.el !== element && atom.el !== "H") return null;
  let anchor = i;
  let direction: Vec3 | null = null;
  if (atom.el === "H") {
    const holder = doc.molecule.bonds.find((b) => b.a === i || b.b === i);
    if (!holder) return null;
    anchor = holder.a === i ? holder.b : holder.a;
    const h = doc.molecule.atoms[anchor]!;
    const v: Vec3 = [atom.x - h.x, atom.y - h.y, atom.z - h.z];
    const n = Math.hypot(...v);
    direction = [v[0] / n, v[1] / n, v[2] / n];
  } else {
    direction = sitesOf(doc, i, towards, tool === "bond" ? bondOrder : "single")[0]?.direction ?? null;
  }
  if (!direction) return null;
  const a = doc.molecule.atoms[anchor]!;
  const length = idealBondLength(a.el, el, tool === "bond" ? bondOrder : "single");
  return { from: [a.x, a.y, a.z], to: [a.x + direction[0] * length, a.y + direction[1] * length, a.z + direction[2] * length], el };
}

/** The atoms a drag on atom `i` moves: the selection if `i` is in it, otherwise its whole molecule. */
export function dragGroup(i: number): number[] {
  const { doc, selection } = useEditor.getState();
  if (selection.atoms.includes(i)) return selection.atoms;
  return [...fragmentOf(doc.molecule, i)];
}

export type GeometryKind = "distance" | "angle" | "dihedral";

/** Set a distance (Å), angle or dihedral (degrees) between the selected atoms exactly. */
export function setGeometry(kind: GeometryKind, atoms: number[], value: number): void {
  const doc = useEditor.getState().doc;
  if (!Number.isFinite(value)) return;
  const [a, b, c, d] = atoms;
  let next: Doc = doc;
  if (kind === "distance" && atoms.length === 2) {
    if (!(value > 0.3 && value < 50)) return;
    next = setDistance(doc, a!, b!, value);
  } else if (kind === "angle" && atoms.length === 3) next = setAngle(doc, a!, b!, c!, value);
  else if (kind === "dihedral" && atoms.length === 4) next = setDihedral(doc, a!, b!, c!, d!, value);
  if (next === doc) return;
  // The drawing's topology is unchanged, so the 2D sketch stays as it is.
  const title = kind === "distance" ? t("history.setDistance") : kind === "angle" ? t("history.setAngle") : t("history.setDihedral");
  commit(title, next, { atoms, bonds: [] }, false, { relax: false });
}

/** Set atom `i`'s formal charge, adding or removing its hydrogens to match (with automatic hydrogens). */
export function setCharge(i: number, charge: number): void {
  const { doc, autoH } = useEditor.getState();
  if (!doc.molecule.atoms[i] || doc.molecule.atoms[i]!.charge === charge) return;
  apply(t("history.setCharge"), changeCharge(doc, i, charge, autoH));
}

/** Commit atoms moved by a drag (`next`, previewed from `start`) as one undoable step, unrelaxed. */
export function commitMove(start: Doc, next: Doc, atoms: number[]): void {
  if (next === start) return;
  useEditor.getState().preview(start);
  commit(t("history.moveAtoms"), next, { atoms, bonds: [] }, false, { relax: false });
}

/** Delete the selected atoms (or else the selected bonds); with automatic hydrogens their
 * neighbours get hydrogens back where the bonds were. */
export function deleteSelected(): void {
  const { doc, selection, autoH } = useEditor.getState();
  if (selection.atoms.length) apply(t("history.deleteAtom"), deleteAtoms(doc, selection.atoms, autoH));
  else if (selection.bonds.length) apply(t("history.deleteBond"), deleteBonds(doc, selection.bonds, autoH));
  else return;
  useEditor.getState().setSelection({ atoms: [], bonds: [] });
}

/** Bond the two selected atoms. */
export function connectSelected(): void {
  const { doc, selection, bondOrder, autoH } = useEditor.getState();
  if (selection.atoms.length !== 2) return;
  apply(t("history.addBond"), connect(doc, selection.atoms[0]!, selection.atoms[1]!, bondOrder, autoH), true);
}

/** Give every atom exactly the hydrogens its valence needs (the explicit counterpart of +H). */
export function saturateEverything(): void {
  const doc = useEditor.getState().doc;
  if (!doc.molecule.atoms.length) return;
  apply(t("history.addHydrogens"), saturateAll(doc));
}
