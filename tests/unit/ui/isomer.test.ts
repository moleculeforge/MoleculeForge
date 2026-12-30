/**
 * The 2D sketch and the 3D structure show every double bond as the same isomer (lib/isomer.ts), and the view that is edited
 * decides which. A trans double bond drawn by hand became cis in the structure, whose SMILES, key and properties are the app's
 * answers (up to 1.0.1), and one turned in 3D stayed as it was in the sketch.
 */
import { describe, expect, it } from "vitest";
import type { BondOrderT, Molecule } from "@/ipc/schema";
import { setDihedral } from "@/lib/build3d";
import { builtAsDrawn, drawnAsBuilt, drawnOtherwise } from "@/lib/isomer";
import { dihedral, type Doc, type Vec2 } from "@/lib/molecule";

type Atom2D = [el: string, x: number, y: number];
type BondSpec = [number, number, BondOrderT];

/** A drawing and a structure as flat as it: both show the same isomers. */
function drawn(atoms: Atom2D[], bonds: BondSpec[]): Doc {
  const molecule: Molecule = {
    id: "user-test",
    name: "",
    formula: "",
    atoms: atoms.map(([el, x, y], i) => ({ i, el, x, y: -y, z: 0, charge: 0, isotope: null, hCount: null })),
    bonds: bonds.map(([a, b, order]) => ({ a, b, order, stereo: "none" as const })),
    props: {},
    meta: { smiles: "", inchi: "", inchikey: "", category: "", source: "user", created: "2026-12-30T00:00:00Z", stereo: "" },
  };
  return { molecule, layout: atoms.map(([, x, y]) => [x, y] as Vec2) };
}

const [W, H] = [1.3, 0.75];
/** X–Y=Z–W, trans. */
const chain = (els = ["C", "C", "C", "C"], order: BondOrderT = "double"): Doc =>
  drawn(els.map((el, k) => [el, k * W, k % 2 ? -H : 0]), [[0, 1, "single"], [1, 2, order], [2, 3, "single"]]);
const moved = (doc: Doc, places: Record<number, Vec2>): Doc => ({ ...doc, layout: doc.layout.map((p, i) => places[i] ?? p) });
/** The chain with its first atom on the other side of the double bond in the sketch: drawn cis. */
const CIS: Record<number, Vec2> = { 0: [W, -3 * H] };
const turn = (doc: Doc, [a, b, c, d]: [number, number, number, number] = [0, 1, 2, 3]) => Math.abs(dihedral(doc.molecule, a, b, c, d));
const turned = (doc: Doc, degrees: number) => setDihedral(doc, 0, 1, 2, 3, degrees);

describe("double bonds that the sketch shows as another isomer than the structure is", () => {
  it("are found: C=C, C=N, N=N, P=P, and with a hydrogen on nitrogen", () => {
    for (const els of ["C C C C", "C C N O", "C N N C", "F P P F", "C C N H", "Cl C C Br", "C B N C"]) {
      const doc = chain(els.split(" "));
      expect(drawnOtherwise(doc), els).toEqual([]);
      expect(drawnOtherwise(moved(doc, CIS)), els).toEqual([1]);
      expect(drawnOtherwise(turned(doc, 0)), els).toEqual([1]);
      expect(drawnOtherwise(turned(moved(doc, CIS), 0)), els).toEqual([]);
    }
  });

  it("are not looked for at bonds that turn, on atoms that make no isomers, or in a drawing without places", () => {
    for (const order of ["single", "aromatic", "triple"] as const) expect(drawnOtherwise(moved(chain(undefined, order), CIS)), order).toEqual([]);
    expect(drawnOtherwise(moved(chain(["C", "C", "C", "H"]), CIS))).toEqual([]); // a carbon has another hydrogen across from it
    expect(drawnOtherwise({ ...moved(chain(), CIS), layout: [[0, 0]] })).toEqual([]);
    // A sulfoxide's sulfur is a pyramid, and an allene's ends are across each other.
    const sulfoxide = drawn([["C", 0, 0], ["C", W, -H], ["S", 2 * W, 0], ["C", 3 * W, -H], ["O", 2 * W, 2 * H]], [[0, 1, "single"], [1, 2, "double"], [2, 3, "single"], [2, 4, "single"]]);
    expect(drawnOtherwise(moved(sulfoxide, CIS))).toEqual([]);
    const allene = drawn([["C", 0, 0], ["C", W, -H], ["C", 2 * W, 0], ["C", 3 * W, H], ["C", 4 * W, H]], [[0, 1, "single"], [1, 2, "double"], [2, 3, "double"], [3, 4, "single"]]);
    expect(drawnOtherwise(moved(allene, CIS))).toEqual([]);
  });

  it("go by both groups of an atom, if they differ", () => {
    // X(0)–C(1)(Y4)=C(2)–W(3): with X and Y changing places in the sketch.
    const tri = (y: string, more: Atom2D[] = [], bonds: BondSpec[] = []) =>
      drawn([["C", 0, 0], ["C", W, -H], ["C", 2 * W, 0], ["C", 3 * W, -H], [y, W, -3 * H], ...more], [[0, 1, "single"], [1, 2, "double"], [2, 3, "single"], [1, 4, "single"], ...bonds]);
    const swapped = (doc: Doc) => moved(doc, { 0: doc.layout[4]!, 4: doc.layout[0]! });
    expect(drawnOtherwise(swapped(tri("Cl")))).toEqual([1]);
    expect(drawnOtherwise(swapped(tri("C")))).toEqual([]); // two methyl groups
    expect(drawnOtherwise(swapped(tri("C", [["C", 0, -4 * H]], [[4, 5, "single"]])))).toEqual([1]); // methyl and ethyl
    // Ethyl and ethyl are alike as far as their ends, and one with chlorine there is another group.
    const ethyls = (end: string) => tri("C", [["C", 0, -4 * H], [end, -W, -H]], [[4, 5, "single"], [0, 6, "single"]]);
    expect(drawnOtherwise(swapped(ethyls("C")))).toEqual([]);
    expect(drawnOtherwise(swapped(ethyls("Cl")))).toEqual([1]);
    // Both drawn on one side, or on the line, it shows no isomer.
    expect(drawnOtherwise(moved(tri("Cl"), { 0: [W + 0.2, -3 * H] }))).toEqual([]);
    expect(drawnOtherwise(moved(chain(), { 0: [0, -2 * H] }))).toEqual([]);
  });

  it("are left out in rings of up to seven atoms, which are cis however they are drawn", () => {
    const ring = (n: number): Doc => {
      const at = (k: number, r = n / 4): Vec2 => [r * Math.cos((2 * Math.PI * k) / n), r * Math.sin((2 * Math.PI * k) / n)];
      return drawn(Array.from({ length: n }, (_, k) => ["C", ...at(k)] as Atom2D), Array.from({ length: n }, (_, k) => [k, (k + 1) % n, k === 1 ? "double" : "single"] as BondSpec));
    };
    /** The ring with atom 0 pushed through the double bond's line. */
    const through = (doc: Doc) => moved(doc, { 0: [doc.layout[1]![0] * 2 - doc.layout[0]![0], doc.layout[1]![1] * 2 - doc.layout[0]![1] + 0.8] });
    for (const n of [5, 6, 7]) expect(drawnOtherwise(through(ring(n))), String(n)).toEqual([]);
    for (const n of [8, 9, 12]) expect(drawnOtherwise(through(ring(n))), String(n)).toEqual([1]);
  });

  it("count as one where the structure is twisted to neither isomer only if asked for", () => {
    for (const degrees of [80, 90, 100]) {
      expect(drawnOtherwise(turned(chain(), degrees)), String(degrees)).toEqual([]);
      expect(drawnOtherwise(turned(chain(), degrees), true), String(degrees)).toEqual([1]);
    }
    expect(drawnOtherwise(turned(chain(), 75))).toEqual([1]);
    expect(drawnOtherwise(turned(chain(), 105), true)).toEqual([]);
    expect(drawnOtherwise(chain(), true)).toEqual([]);
  });
});

describe("after an edit in the sketch", () => {
  it("the structure is turned to the isomer that is drawn", () => {
    for (const degrees of [0, 40, 75]) expect(turn(builtAsDrawn(turned(chain(), degrees)))).toBeCloseTo(180, 6);
    for (const degrees of [180, 130, 105]) expect(turn(builtAsDrawn(turned(moved(chain(), CIS), degrees)))).toBeCloseTo(0, 6);
    const doc = turned(chain(), 0);
    expect(builtAsDrawn(doc).layout).toBe(doc.layout);
  });

  it("nothing is turned that is as drawn, or that a sketch does not decide", () => {
    for (const doc of [chain(), turned(chain(), 150), moved(chain(undefined, "single"), CIS), moved(chain(), { 0: [0, -2 * H] })]) expect(builtAsDrawn(doc, [1, 2])).toBe(doc);
  });

  it("one that is neither isomer is turned only where it was edited", () => {
    const doc = turned(chain(), 90);
    expect(builtAsDrawn(doc)).toBe(doc);
    expect(builtAsDrawn(doc, [0, 3])).toBe(doc);
    for (const atom of [1, 2]) expect(turn(builtAsDrawn(doc, [atom]))).toBeCloseTo(180, 6);
  });

  it("one that was edited can be asked to be flat, and not only on the right side", () => {
    const doc = turned(chain(), 110);
    expect(builtAsDrawn(doc, [1, 2])).toBe(doc);
    expect(turn(builtAsDrawn(doc, [1, 2], 0.95))).toBeCloseTo(180, 6);
    expect(builtAsDrawn(doc, [], 0.95), "it was not edited").toBe(doc);
    expect(builtAsDrawn(turned(chain(), 175), [1, 2], 0.95).molecule, "flat enough").toEqual(turned(chain(), 175).molecule);
  });

  it("every double bond of a chain is turned, each to its own side", () => {
    // C–C=C–C=C–C, all trans, both double bonds the wrong way round in the structure.
    const diene = drawn(Array.from({ length: 6 }, (_, k) => ["C", k * W, k % 2 ? -H : 0] as Atom2D), [[0, 1, "single"], [1, 2, "double"], [2, 3, "single"], [3, 4, "double"], [4, 5, "single"]]);
    const wrong = setDihedral(setDihedral(diene, 0, 1, 2, 3, 0), 2, 3, 4, 5, 30);
    expect(drawnOtherwise(wrong)).toEqual([1, 3]);
    const right = builtAsDrawn(wrong);
    expect([turn(right), turn(right, [2, 3, 4, 5])].map(Math.round)).toEqual([180, 180]);
  });
});

describe("after an edit in 3D", () => {
  it("the sketch is mirrored on the smaller side of the double bond, and the rest of it stays", () => {
    const long = drawn(Array.from({ length: 6 }, (_, k) => ["C", k * W, k % 2 ? -H : 0] as Atom2D), Array.from({ length: 5 }, (_, k) => [k, k + 1, k === 1 ? "double" : "single"] as BondSpec));
    const after = drawnAsBuilt(turned(long, 0))!;
    expect(drawnOtherwise(after)).toEqual([]);
    expect(after.layout[0]![0]).toBeCloseTo(CIS[0]![0], 1);
    expect(after.layout[0]![1]).toBeCloseTo(CIS[0]![1], 1);
    expect(after.layout.slice(1)).toEqual(long.layout.slice(1));
    expect(after.molecule.atoms).toEqual(turned(long, 0).molecule.atoms);
  });

  it("nothing is drawn anew where the sketch is right", () => {
    for (const doc of [chain(), turned(chain(), 90), turned(chain(), 170), turned(chain(undefined, "single"), 0)]) expect(drawnAsBuilt(doc)).toBe(doc);
  });

  it("the sketch is to be laid out afresh where the mirror image would lie on other atoms or bonds", () => {
    // The chain's first atom has a long arm that reaches along the double bond: mirrored, it runs through what hangs on the far end.
    const arm: Atom2D[] = [["C", 0, 0], ["C", W, -H], ["C", 2 * W, 0], ["C", 3 * W, -H], ["C", 3 * W, -3 * H], ["C", 2 * W, -4 * H], ["C", W, -3 * H], ["C", 4 * W, 0]];
    const bonds: BondSpec[] = [[0, 1, "single"], [1, 2, "double"], [2, 3, "single"], [3, 4, "single"], [4, 5, "single"], [5, 6, "single"], [3, 7, "single"]];
    const doc = turned(drawn(arm, bonds), 0);
    expect(drawnOtherwise(doc)).toEqual([1]);
    expect(drawnAsBuilt(doc)).toBeNull();
    // Where there is nothing to lay it out with, the right isomer counts for more.
    expect(drawnOtherwise(drawnAsBuilt(doc, true)!)).toEqual([]);
  });

  it("and where the double bond is in a ring", () => {
    const n = 10;
    const places = Array.from({ length: n }, (_, k) => [2.4 * Math.cos((2 * Math.PI * k) / n), 2.4 * Math.sin((2 * Math.PI * k) / n)] as Vec2);
    const ring = drawn(places.map(([x, y]) => ["C", x, y] as Atom2D), Array.from({ length: n }, (_, k) => [k, (k + 1) % n, k === 1 ? "double" : "single"] as BondSpec));
    const doc = moved(ring, { 0: [places[1]![0] * 2 - places[0]![0], places[1]![1] * 2 - places[0]![1] + 0.8] });
    expect(drawnOtherwise(doc)).toEqual([1]);
    expect(drawnAsBuilt(doc)).toBeNull();
    expect(drawnAsBuilt(doc, true)).toBe(doc);
    expect(builtAsDrawn(doc, [1, 2])).toBe(doc);
  });
});
