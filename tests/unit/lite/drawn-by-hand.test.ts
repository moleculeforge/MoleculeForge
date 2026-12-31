// @vitest-environment node
/**
 * Molecules drawn and edited by hand, one step after the other, on the canvas with the engine of the web edition behind it. The
 * structure is the isomer that is drawn, in whichever order the atoms and bonds come, and the sketch shows the isomer that was
 * built or turned in 3D. Up to 1.0.1 a trans double bond drawn at a human pace, live physics relaxing the structure between the
 * steps, became cis in the structure and stayed trans in the sketch.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadEngine } from "./helpers";

vi.hoisted(() => {
  const kept = new Map<string, string>();
  const localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
  Object.assign(globalThis, { window: globalThis, localStorage, dispatchEvent: () => true });
});
/** The engine answers in this process: a line goes to its server, and the server's lines come back. */
const link = vi.hoisted(() => ({ engine: (_line: string): void => {}, app: (_line: string): void => {} }));
vi.mock("@/ipc/transport", () => ({
  createTransport: () => ({ kind: "test", send: async (line: string) => link.engine(line), onMessage: (listener: (line: string) => void) => void (link.app = listener) }),
}));

import { api } from "@/ipc/api";
import type { Molecule } from "@/ipc/schema";
import { commit, commitSketchEdit, commitSketchMove, relaxNow, undoEdit } from "@/features/canvas/actions";
import { clickAtom, clickSpace, setGeometry } from "@/features/canvas/build";
import { smilesOf } from "@/features/canvas/io";
import { followStructure, setSketchShown, withCurrentSketch } from "@/features/canvas/sketch";
import { saturateAll, setDihedral } from "@/lib/build3d";
import { drawnOtherwise } from "@/lib/isomer";
import { addAtom, addBond, addBondedAtom, bondIndex, type Doc, emptyDoc, setBondOrder, type Vec2, withCoordinates } from "@/lib/molecule";
import { Library } from "@/lite/engine/library";
import { LiteServer } from "@/lite/engine/server";
import { useEditor } from "@/state/editor";
import { useValidation } from "@/state/validation";

beforeAll(async () => {
  await loadEngine();
  const server = new LiteServer((line) => link.app(line), null as unknown as Library);
  link.engine = (line) => server.handleLine(line);
  server.ready();
}, 60_000);

const open = () => useEditor.getState().doc;
const checked = async () => {
  while (useValidation.getState().status === "checking") await new Promise((done) => setTimeout(done, 2));
};
beforeEach(() => {
  useValidation.getState().set({ livePhysics: false, status: "idle" }); // the relaxation is started here, so that its end is known
  useEditor.getState().load(emptyDoc());
  useEditor.getState().setAutoH(true);
});
afterEach(() => setSketchShown(true));

type Order = "single" | "double" | "triple";
interface Drawing {
  els: string[];
  at: Vec2[];
  /** In the order in which they are drawn. A bond that is there already is clicked for its new order. */
  bonds: [number, number, Order][];
}

/** Draw a molecule in the sketch bond by bond; with `relax`, live physics relaxes the structure after each. */
async function draw({ els, at, bonds }: Drawing, relax = true): Promise<Doc> {
  const index = new Map<number, number>();
  const rest = async () => {
    await checked();
    if (relax) await relaxNow();
  };
  const first = bonds[0]![0];
  commit("add", addAtom(open(), els[first]!, at[first]!).doc, { atoms: [0], bonds: [] });
  index.set(first, 0);
  await rest();
  for (const [a, b, order] of bonds) {
    const doc = open();
    const [from, to] = index.has(a) ? [a, b] : [b, a];
    const [i, j] = [index.get(from)!, index.get(to)];
    if (j === undefined) {
      const next = addBondedAtom(doc, i, els[to]!, order, at[to]);
      index.set(to, next.index);
      commitSketchEdit("bond", next.doc, [i, next.index], [next.index, i]);
    } else {
      const there = bondIndex(doc.molecule, i, j);
      commitSketchEdit("bond", (there < 0 ? addBond(doc, i, j, order) : setBondOrder(doc, there, order)).doc, [i, j], [j, i]);
    }
    await rest();
  }
  return open();
}

/** What the engine takes the sketch by itself for. */
const sketched = ({ molecule, layout }: Doc): Promise<string> =>
  smilesOf({ ...molecule, atoms: molecule.atoms.map((atom, i) => ({ ...atom, x: layout[i]![0], y: -layout[i]![1], z: 0 })) });

/** The double bonds' layer of an InChI: which isomer of them a structure is, whatever its other stereocentres. */
const doubleBonds = async (molecule: Molecule): Promise<string> =>
  /\/b[^/]*/.exec((await api.convert({ source: "molecule", target: "inchi", molecule })).data ?? "")?.[0].trim() ?? "";

const [W, H] = [1.3, 0.75];
const CIS: Vec2 = [W, -3 * H];
/** A zigzag chain, every double bond in it trans. */
const zigzag = (els: string, orders: Order[]): Drawing => {
  const atoms = els.split(" ");
  return { els: atoms, at: atoms.map((_el, k) => [k * W, k % 2 ? -H : 0]), bonds: orders.map((order, k) => [k, k + 1, order]) };
};
const withFirst = (drawing: Drawing, place: Vec2): Drawing => ({ ...drawing, at: [place, ...drawing.at.slice(1)] });
const inOrder = (drawing: Drawing, bonds: Drawing["bonds"]): Drawing => ({ ...drawing, bonds });
const butene = zigzag("C C C C", ["single", "double", "single"]);

describe("a double bond drawn by hand", () => {
  const cases: [string, Drawing, string][] = [
    ["trans-but-2-ene", butene, "C/C=C/C"],
    ["cis-but-2-ene", withFirst(butene, CIS), "C/C=C\\C"],
    ["trans-but-2-ene from the double bond outwards", inOrder(butene, [[1, 2, "double"], [2, 3, "single"], [1, 0, "single"]]), "C/C=C/C"],
    ["trans-but-2-ene, made double last", inOrder(butene, [[0, 1, "single"], [1, 2, "single"], [2, 3, "single"], [1, 2, "double"]]), "C/C=C/C"],
    ["cis-but-2-ene, made double last", inOrder(withFirst(butene, CIS), [[0, 1, "single"], [1, 2, "single"], [2, 3, "single"], [1, 2, "double"]]), "C/C=C\\C"],
    ["trans-azomethane", zigzag("C N N C", ["single", "double", "single"]), "C/N=N/C"],
    ["crotonaldehyde", zigzag("C C C C O", ["single", "double", "single", "double"]), "C/C=C/C=O"],
    ["octa-2,4,6-triene", zigzag("C C C C C C C C", ["single", "double", "single", "double", "single", "double", "single"]), "C/C=C/C=C/C=C/C"],
  ];
  it.each(cases)("%s is built as it is drawn, relaxed between the steps or not", async (_name, drawing, smiles) => {
    for (const relax of [true, false]) {
      useEditor.getState().load(emptyDoc());
      const doc = await draw(drawing, relax);
      expect([await smilesOf(doc.molecule), await sketched(doc)]).toEqual([smiles, smiles]);
    }
  });

  it("where a later group makes it an isomer, too: a methyl group beside another, grown to an ethyl group", async () => {
    // 2-Methylbut-2-ene has none. Its two methyl groups may be either way round in the structure.
    const start: Drawing = { els: ["C", "C", "C", "C", "C", "C"], at: [...butene.at, [2 * W, 2 * H], [0, 0]], bonds: [[0, 1, "single"], [1, 2, "double"], [2, 3, "single"], [2, 4, "single"]] };
    const seen = new Set<string>();
    for (const [grown, place] of [[3, [4 * W, 0]], [4, [3 * W, 3 * H]]] as [number, Vec2][]) {
      useEditor.getState().load(emptyDoc());
      const doc = await draw({ ...start, at: [...start.at.slice(0, 5), place], bonds: [...start.bonds, [grown, 5, "single"]] });
      expect(await smilesOf(doc.molecule)).toBe(await sketched(doc));
      seen.add(await smilesOf(doc.molecule));
    }
    expect([...seen].sort()).toEqual(["C/C=C(/C)CC", "C/C=C(\\C)CC"]);
  });

  it("on a structure with its hydrogens, built in 3D: they give way on the side that is drawn", async () => {
    for (const [place, smiles] of [[[0, 0], "C/C=C/C"], [CIS, "C/C=C\\C"]] as [Vec2, string][]) {
      useEditor.getState().load(emptyDoc());
      useEditor.setState({ tool: "atom", element: "C" });
      clickSpace([0, 0, 0], butene.at[1]);
      await checked();
      useEditor.setState({ tool: "bond", bondOrder: "double" });
      clickAtom(0);
      await checked();
      await relaxNow();
      const ethene = open();
      const carbons = ethene.molecule.atoms.flatMap((a) => (a.el === "C" ? [a.i] : []));
      expect(ethene.molecule.atoms).toHaveLength(6);
      // The sketch as in the other cases: the second carbon at the place of but-2-ene's third atom.
      useEditor.getState().amend({ ...ethene, layout: ethene.layout.map((p, i) => (i === carbons[1] ? butene.at[2]! : p)) });
      for (const [k, at] of [[0, place], [1, butene.at[3]!]] as [number, Vec2][]) {
        const from = open().molecule.atoms.filter((a) => a.el === "C")[k]!.i;
        const next = addBondedAtom(open(), from, "C", "single", at);
        commitSketchEdit("bond", next.doc, [from, next.index], [next.index, from]);
        await checked();
        await relaxNow();
      }
      expect(await smilesOf(open().molecule)).toBe(smiles);
      expect(drawnOtherwise(open())).toEqual([]);
    }
  });

  it("on butane with all its hydrogens, however it is turned and whichever of them give way", async () => {
    for (const [drawing, smiles] of [[butene, "C/C=C/C"], [withFirst(butene, CIS), "C/C=C\\C"]] as [Drawing, string][]) {
      useEditor.getState().load(emptyDoc());
      const chain = await draw({ ...drawing, bonds: [[0, 1, "single"], [1, 2, "single"], [2, 3, "single"]] });
      useEditor.getState().load(saturateAll(chain).doc);
      await relaxNow();
      const butane = open();
      const { atoms, bonds } = butane.molecule;
      const hydrogens = (i: number) => atoms.filter((h) => h.el === "H" && bonds.some((b) => (b.a === i && b.b === h.i) || (b.b === i && b.a === h.i)));
      expect(atoms).toHaveLength(14);
      for (const angle of [-140, -75, -40, 40, 75, 140]) for (const [first, second] of [[0, 0], [0, 1], [1, 0], [1, 1]] as const) {
        // The hydrogen nearer to the other end of the bond is the one that leaves.
        const turned = setDihedral(butane, 0, 1, 2, 3, angle);
        const leaving = new Map([[hydrogens(1)[first]!.i, 2], [hydrogens(2)[second]!.i, 1]]);
        const toward = (a: Molecule["atoms"][number]) => {
          const end = turned.molecule.atoms[leaving.get(a.i)!]!;
          return { ...a, x: a.x + 0.05 * (end.x - a.x), y: a.y + 0.05 * (end.y - a.y), z: a.z + 0.05 * (end.z - a.z) };
        };
        useEditor.getState().load({ ...turned, molecule: { ...turned.molecule, atoms: turned.molecule.atoms.map((a) => (leaving.has(a.i) ? toward(a) : a)) } });
        commitSketchEdit("bond", setBondOrder(open(), bondIndex(open().molecule, 1, 2), "double").doc, [1, 2], [2, 1]);
        await checked();
        await relaxNow();
        expect(open().molecule.atoms).toHaveLength(12);
        expect([angle, first, second, await smilesOf(open().molecule)]).toEqual([angle, first, second, smiles]);
      }
    }
  });
});

/** A ring as a regular polygon, its bonds drawn from the first atom around: every double bond in it cis. */
const polygon = (orders: Order[], first = 0): Drawing => {
  const n = orders.length;
  const r = 0.75 / Math.sin(Math.PI / n);
  const bond = (k: number): [number, number, Order] => [k % n, (k + 1) % n, orders[k % n]!];
  return {
    els: orders.map(() => "C"),
    at: orders.map((_order, k) => [r * Math.cos((2 * Math.PI * k) / n), r * Math.sin((2 * Math.PI * k) / n)]),
    bonds: orders.map((_order, k) => bond(first + k)),
  };
};
const ring = (n: number, ...doubles: number[]) => Array.from({ length: n }, (_, k): Order => (doubles.includes(k) ? "double" : "single"));

describe("a double bond in a ring drawn by hand", () => {
  it.each([
    ["cyclooctene, closed by its double bond", polygon(ring(8, 7)), "C1=C\\CCCCCC/1"],
    ["cyclooctene, closed by a single bond", polygon(ring(8, 3)), "C1=C\\CCCCCC/1"],
    ["cycloocta-1,5-diene", polygon(ring(8, 3, 7)), "C1=C\\CC/C=C\\CC/1"],
    ["cyclooctatetraene", polygon(ring(8, 1, 3, 5, 7)), "C1=C\\C=C/C=C\\C=C/1"],
    ["cyclodecene", polygon(ring(10, 9)), "C1=C\\CCCCCCCC/1"],
    ["cyclododecene", polygon(ring(12, 11)), "C1=C\\CCCCCCCCCC/1"],
  ])("%s is cis, as in the polygon", async (_name, drawing, smiles) => {
    const doc = await draw(drawing);
    expect(await smilesOf(doc.molecule)).toBe(smiles);
    expect(await doubleBonds(doc.molecule)).not.toContain("+");
  }, 30_000);

  it("of eight atoms and more is trans where it is drawn so", async () => {
    for (const smiles of ["C1CCC/C=C/CC1", "C1CCCC/C=C/CCC1"]) {
      const { molecules } = await api.convert({ source: "smiles", target: "molecule", data: smiles });
      const n = molecules![0]!.atoms.filter((a) => a.el === "C").length;
      const carbons = { ...molecules![0]!, atoms: molecules![0]!.atoms.slice(0, n), bonds: molecules![0]!.bonds.filter((b) => b.a < n && b.b < n) };
      const at = (await api.layout2d(carbons)).layout2d.map(([x, y]) => [x!, -y!] as Vec2);
      const double = carbons.bonds.findIndex((b) => b.order === "double");
      useEditor.getState().load(emptyDoc());
      // Around the ring from the double bond, which closes it.
      const bonds = [carbons.bonds[double]!];
      while (bonds.length < n) bonds.push(carbons.bonds.find((b) => !bonds.includes(b) && [b.a, b.b].some((i) => i === bonds.at(-1)!.a || i === bonds.at(-1)!.b))!);
      const doc = await draw({ els: carbons.atoms.map(() => "C"), at, bonds: [...bonds.slice(1), bonds[0]!].map((b) => [b.a, b.b, b.order as Order]) });
      expect([await doubleBonds(doc.molecule), drawnOtherwise(doc)], smiles).toEqual(["/b2-1+", []]);
    }
  }, 30_000);

  it("is turned by moving its atoms in the sketch, and the ring's stereocentre keeps its hand", async () => {
    const built = async (data: string) => (await api.convert({ source: "smiles", target: "molecule", data })).molecules![0]!;
    const drawn = async (molecule: Molecule) => (await api.layout2d(molecule)).layout2d.map(([x, y]) => [x!, -y!] as Vec2);
    for (const hand of ["@", "@@"]) {
      const [cis, trans] = [await built(`F[C${hand}H]1CCCC/C=C\\CCC1`), await built(`F[C${hand}H]1CCCC/C=C/CCC1`)];
      const drawnTrans = await drawn(trans);
      useEditor.getState().load({ molecule: cis, layout: await drawn(cis) });
      commitSketchMove({ ...open(), layout: drawnTrans });
      await checked();
      expect(await smilesOf(open().molecule)).toBe(await smilesOf(trans));
      expect(open().layout).toEqual(drawnTrans);
      undoEdit(); // one step
      expect(await smilesOf(open().molecule)).toBe(await smilesOf(cis));
    }
  });

  it("other molecules on the canvas stay where they are", async () => {
    const { molecules } = await api.convert({ source: "smiles", target: "molecule", data: "C1CCC/C=C\\CC1" });
    const whole = molecules![0]!;
    const water = { ...whole.atoms[0]!, i: whole.atoms.length, el: "O", x: 9, y: 9, z: 9 };
    const n = whole.atoms.length;
    const layout = (await api.layout2d(whole)).layout2d.map(([x, y]) => [x!, -y!] as Vec2);
    const trans = (await api.convert({ source: "smiles", target: "molecule", data: "C1CCC/C=C/CC1" })).molecules![0]!;
    const drawnTrans = (await api.layout2d(trans)).layout2d.map(([x, y]) => [x!, -y!] as Vec2);
    useEditor.getState().load({ molecule: { ...whole, atoms: [...whole.atoms, water] }, layout: [...layout, [20, 0]] });
    commitSketchMove({ ...open(), layout: [...drawnTrans, [20, 0]] });
    await checked();
    expect(await smilesOf({ ...open().molecule, atoms: open().molecule.atoms.slice(0, n) })).toBe("C1=C/CCCCCC/1");
    expect(open().molecule.atoms[n]).toEqual(water);
    const centre = (m: Molecule) => m.atoms.slice(0, n).reduce((sum, a) => sum + a.x + a.y + a.z, 0) / n;
    expect(centre(open().molecule)).toBeCloseTo(centre(whole), 4);
  });
});

describe("atoms moved in the sketch", () => {
  it("across a double bond make the structure the other isomer, in one undoable step", async () => {
    const trans = await draw(butene);
    const before = useEditor.getState().past.length;
    commitSketchMove({ ...trans, layout: trans.layout.map((p, i) => (i === 0 ? CIS : p)) });
    await checked();
    expect([await smilesOf(open().molecule), await sketched(open())]).toEqual(["C/C=C\\C", "C/C=C\\C"]);
    expect(useEditor.getState().past).toHaveLength(before + 1);
    undoEdit();
    expect([await smilesOf(open().molecule), await sketched(open())]).toEqual(["C/C=C/C", "C/C=C/C"]);
  });

  it("anywhere else leave it as it is, to the last coordinate", async () => {
    const trans = await draw(butene);
    commitSketchMove({ ...trans, layout: trans.layout.map((p, i) => (i === 0 ? [p[0] - 0.4, p[1] + 0.3] : p)) });
    expect(open().molecule).toBe(trans.molecule);
    expect(open().layout[0]).toEqual([-0.4, 0.3]);
  });
});

describe("a double bond turned in 3D", () => {
  it("by its dihedral angle is turned in the sketch in the same step", async () => {
    const trans = await draw(butene);
    const before = useEditor.getState().past.length;
    setGeometry("dihedral", [0, 1, 2, 3], 0);
    expect(await sketched(open())).toBe("C/C=C\\C");
    await checked();
    expect(await smilesOf(open().molecule)).toBe("C/C=C\\C");
    expect(useEditor.getState().past).toHaveLength(before + 1);
    // Only the atoms beyond the double bond are drawn elsewhere.
    expect(open().layout.filter((p, i) => p !== trans.layout[i])).toHaveLength(1);
  });

  it("by a result's coordinates is turned in the sketch once the canvas is at rest; an angle between the two isomers says nothing", async () => {
    await draw(butene);
    const coordinates = (degrees: number) => {
      const doc = open();
      setGeometry("dihedral", [0, 1, 2, 3], degrees);
      const at = open().molecule.atoms.map((a) => [a.x, a.y, a.z]);
      useEditor.getState().undo();
      expect(open()).toBe(doc);
      return at;
    };
    for (const [degrees, smiles] of [[100, "C/C=C/C"], [10, "C/C=C\\C"]] as const) {
      useEditor.getState().execute("result", withCoordinates(open(), coordinates(degrees)));
      const { layout } = open();
      await followStructure();
      expect(await sketched(open())).toBe(smiles);
      expect(open().layout === layout).toBe(degrees === 100);
    }
  });

  it("in a ring is drawn afresh, once", async () => {
    const [cis, trans] = await Promise.all(["C1CCCC/C=C\\CCC1", "C1CCCC/C=C/CCC1"].map(async (data) => (await api.convert({ source: "smiles", target: "molecule", data })).molecules![0]!));
    const layout = (await api.layout2d(cis!)).layout2d.map(([x, y]) => [x!, -y!] as Vec2);
    useEditor.getState().load({ molecule: trans!, layout });
    const asked = vi.spyOn(api, "layout2d");
    await followStructure();
    expect(drawnOtherwise(open())).toEqual([]);
    expect(await sketched(open())).toBe(await smilesOf(trans!));
    // Where a new drawing shows the wrong isomer again, it is not asked for over and over.
    useEditor.getState().load({ molecule: { ...trans! }, layout });
    asked.mockClear();
    asked.mockResolvedValue({ layout2d: layout.map(([x, y]) => [x, -y]) });
    for (let k = 0; k < 3; k++) await followStructure();
    expect(asked).toHaveBeenCalledTimes(1);
    asked.mockRestore();
  });
});

describe("a molecule built in 3D with the sketch hidden", () => {
  /** Hexane and then its ring, closed: the sketch has the two ends far apart. */
  const build = async () => {
    setSketchShown(false);
    useEditor.setState({ tool: "atom", element: "C" });
    clickSpace([0, 0, 0]);
    for (let k = 0; k < 5; k++) {
      const last = open().molecule.atoms.filter((a) => a.el === "C").at(-1)!.i;
      clickAtom(last);
      await checked();
    }
    return open();
  };
  /** The shortest distance between two carbon atoms in the sketch, and the longest between two that are bonded. */
  const spacing = ({ molecule: m, layout }: Doc): [number, number] => {
    const carbons = m.atoms.filter((a) => a.el === "C").map((a) => a.i);
    const far = (i: number, j: number) => Math.hypot(layout[i]![0] - layout[j]![0], layout[i]![1] - layout[j]![1]);
    return [Math.min(...carbons.flatMap((i) => carbons.filter((j) => j > i).map((j) => far(i, j)))), Math.max(...m.bonds.filter((b) => carbons.includes(b.a) && carbons.includes(b.b)).map((b) => far(b.a, b.b)))];
  };

  it("is drawn afresh when the sketch is shown, also after an undo, and when it is saved", async () => {
    const built = await build();
    expect(built.rough).toBe(true);
    await followStructure();
    expect(open()).toBe(built); // not while the sketch is hidden
    // An edit made while the new drawing is on its way is not saved with it, and keeps its own drawing.
    const saving = withCurrentSketch();
    clickAtom(0);
    const edited = open();
    expect(await saving).toBe(built);
    expect(open()).toBe(edited);
    await checked();
    useEditor.getState().undo();
    const saved = await withCurrentSketch();
    expect(saved.molecule).toBe(built.molecule);
    expect(saved.rough).toBeUndefined();
    useEditor.getState().undo();
    expect(open().rough).toBe(true);
    setSketchShown(true);
    await followStructure();
    expect(open().rough).toBeUndefined();
    const [shortest, longest] = spacing(open());
    expect(shortest).toBeGreaterThan(1.2);
    expect(longest).toBeLessThan(1.8);
    const { layout } = open();
    await followStructure();
    expect(open().layout).toBe(layout);
  });
});
