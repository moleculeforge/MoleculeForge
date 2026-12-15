/**
 * Audit loop 45: the memory the undo history holds. It kept every step without limit. Its documents share what an
 * edit leaves alone, but an opened structure is all new and a relaxed one moves every atom: measured in Chromium, about
 * 165 bytes an atom for each structure opened and 130 for each relaxation, so twenty 20,000-atom structures opened one
 * after another held 64 MB, and a long session of relaxed edits hundreds, until the app ran out of memory (soonest on
 * phones). The history now lets go of its oldest steps beyond HISTORY_BYTES; the step made last can always be undone.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { Molecule } from "@/ipc/schema";
import { type Doc, emptyDoc } from "@/lib/molecule";
import { boundHistory, type Command, HISTORY_BYTES, stepBytes, useEditor } from "@/state/editor";

/** A chain of `n` atoms with its 2D drawing, every object new (as an opened file's). */
function structure(n: number, seed = 0): Doc {
  const molecule: Molecule = {
    id: `user-${seed}`,
    name: `structure ${seed}`,
    formula: "",
    atoms: Array.from({ length: n }, (_, i) => ({ i, el: i % 3 ? "H" : "C", x: Math.sin(i + seed) * 9, y: Math.cos(i + seed) * 9, z: (i % 7) * 0.3, charge: 0, isotope: null, hCount: null })),
    bonds: Array.from({ length: n - 1 }, (_, i) => ({ a: i, b: i + 1, order: "single" as const, stereo: "none" as const })),
    props: {},
    meta: { smiles: "", inchi: "", inchikey: "", category: "", source: "user", created: "2026-12-15T00:00:00Z", stereo: "" },
  };
  return { molecule, layout: molecule.atoms.map((a) => [a.x, a.y] as [number, number]) };
}

/** `doc` with atom `k` charged: the other atoms, the bonds and the drawing are shared. */
const charged = (doc: Doc, k: number): Doc => ({
  ...doc,
  molecule: { ...doc.molecule, atoms: doc.molecule.atoms.map((a) => (a.i === k ? { ...a, charge: a.charge + 1 } : a)) },
});

/** `doc` relaxed: every atom moved, the bonds and the drawing shared. */
const relaxed = (doc: Doc): Doc => ({
  ...doc,
  molecule: { ...doc.molecule, atoms: doc.molecule.atoms.map((a) => ({ ...a, x: a.x + 0.01, y: a.y - 0.01, z: a.z + 0.01 })) },
});

const held = () => {
  const { past, future } = useEditor.getState();
  return [...past, ...future].reduce((sum, step) => sum + step.bytes, 0);
};

beforeEach(() => {
  useEditor.getState().load(emptyDoc());
});

describe("what a step's document adds to memory", () => {
  it("is what it does not share with the document it was made from", () => {
    const opened = structure(20_000);
    const perAtom = stepBytes(opened, emptyDoc()) / 20_000;
    // Measured in Chromium: about 165 bytes an atom for a structure opened.
    expect(perAtom).toBeGreaterThan(140);
    expect(perAtom).toBeLessThan(190);
    // Twice the atoms, twice the memory.
    expect(stepBytes(structure(40_000), emptyDoc()) / stepBytes(opened, emptyDoc())).toBeCloseTo(2, 1);
    // A relaxation moves every atom but shares the bonds and the drawing.
    const relaxation = stepBytes(relaxed(opened), opened) / stepBytes(opened, emptyDoc());
    expect(relaxation).toBeGreaterThan(0.5);
    expect(relaxation).toBeLessThan(0.75);
    // A change to one atom copies only the list of atoms; a rename shares every list.
    expect(stepBytes(charged(opened, 5), opened)).toBeLessThan(stepBytes(opened, emptyDoc()) / 20);
    expect(stepBytes({ ...opened, molecule: { ...opened.molecule, name: "renamed" } }, opened)).toBeLessThan(1_000);
  });
});

describe("the undo history", () => {
  it("lets go of the oldest structures opened beyond its budget; the latest can be undone, back to the oldest kept", () => {
    const opened: Doc[] = [];
    for (let k = 1; k <= 40; k++) {
      const doc = structure(20_000, k);
      opened.push(doc);
      useEditor.getState().replace("open", doc);
      expect(held()).toBeLessThanOrEqual(HISTORY_BYTES);
    }
    const { past } = useEditor.getState();
    // About 3.3 MB a structure: some thirty of the forty openings are kept, the latest ones.
    expect(past.length).toBeGreaterThanOrEqual(25);
    expect(past.length).toBeLessThan(40);
    expect(past[past.length - 1]!.after).toBe(opened[39]);
    expect(past[0]!.after).toBe(opened[40 - past.length]);
    // Undo goes back through every step kept, to the structure before the oldest of them.
    const steps = past.length;
    for (let k = 0; k < steps; k++) useEditor.getState().undo();
    expect(useEditor.getState().doc).toBe(opened[39 - steps]);
    expect(useEditor.getState().past).toEqual([]);
    // Redo brings them all back.
    for (let k = 0; k < steps; k++) useEditor.getState().redo();
    expect(useEditor.getState().doc).toBe(opened[39]);
  });

  it("lets go of the oldest edits that make a large structure anew (a large fragment inserted again and again)", () => {
    for (let k = 1; k <= 35; k++) {
      useEditor.getState().execute("insert", structure(20_000, k));
      expect(held()).toBeLessThanOrEqual(HISTORY_BYTES);
    }
    expect(useEditor.getState().past.length).toBeLessThan(35);
  });

  it("lets go of the oldest edits of a long session of relaxed edits (each edit, then its relaxation)", () => {
    useEditor.getState().replace("open", structure(2_000));
    for (let k = 0; k < 600; k++) {
      useEditor.getState().execute("charge", charged(useEditor.getState().doc, k));
      expect(held()).toBeLessThanOrEqual(HISTORY_BYTES);
      useEditor.getState().amend(relaxed(useEditor.getState().doc));
      expect(held()).toBeLessThanOrEqual(HISTORY_BYTES);
    }
    // About 190 kB an edit: some five hundred of the six hundred are kept, the latest ones.
    const { past, doc } = useEditor.getState();
    expect(past.length).toBeGreaterThan(400);
    expect(past.length).toBeLessThan(600);
    expect(past[past.length - 1]!.after).toBe(doc);
  });

  it("keeps a long history of edits that share the structure", () => {
    useEditor.getState().replace("open", structure(20_000));
    for (let k = 0; k < 200; k++) useEditor.getState().execute("charge", charged(useEditor.getState().doc, k));
    expect(useEditor.getState().past).toHaveLength(201);
  });

  it("counts a relaxation folded into its step in full", () => {
    useEditor.getState().replace("open", structure(2_000));
    useEditor.getState().execute("charge", charged(useEditor.getState().doc, 1));
    const edit = useEditor.getState().past[1]!.bytes;
    useEditor.getState().amend(relaxed(useEditor.getState().doc));
    const step = useEditor.getState().past[1]!;
    expect(step.bytes).toBeGreaterThan(edit * 10);
    expect(step.bytes).toBe(stepBytes(step.after, step.before));
  });

  it("lets go of the oldest steps first, counts the steps to redo, and always keeps the last", () => {
    const empty = emptyDoc();
    const at = (bytes: number, label = String(bytes)): Command => ({ label, before: empty, after: empty, at: 0, bytes });
    const past = [at(40, "a"), at(30, "b"), at(20, "c"), at(10, "d")];
    expect(boundHistory(past, [], 100).map((s) => s.label)).toEqual(["a", "b", "c", "d"]);
    expect(boundHistory(past, [], 99).map((s) => s.label)).toEqual(["b", "c", "d"]);
    expect(boundHistory(past, [at(50)], 99).map((s) => s.label)).toEqual(["c", "d"]);
    // A step larger than the whole budget can still be undone.
    expect(boundHistory([at(10, "a"), at(500, "huge")], [], 100).map((s) => s.label)).toEqual(["huge"]);
    expect(boundHistory([], [], 100)).toEqual([]);
  });
});
