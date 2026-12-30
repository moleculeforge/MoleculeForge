// @vitest-environment node
/** The web edition's 2D sketch shows the molecule it was made from (the same table as tests/unit/compute/test_drawings.py). */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Bond, Molecule } from "@/ipc/schema";
import { annotate, draw, fromRDKit, parse, write } from "@/lite/engine/convert";
import { layout2d, wedges } from "@/lite/engine/depict";
import { moleculesOf } from "@/lite/engine/generate";
import { rdkit, withMol } from "@/lite/engine/rdkit";
import { atomsOf, canonical, loadEngine, mean, near, open, readJson, sketch } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
beforeAll(loadEngine);

type Point = [number, number];
const DRAWINGS = readJson<{
  "read back": [name: string, smiles: string][];
  crowded: [name: string, atoms: [el: string, x: number, y: number, charge?: number, isotope?: number][], bonds: [a: number, b: number, order: Bond["order"], stereo?: Bond["stereo"]][], smiles: string][];
  "no wedges": [name: string, smiles: string][];
  apart: [name: string, smiles: string][];
  around: [name: string, smiles: string, angles: number[]][];
}>("tests/fixtures/drawings.json");

/** A molecule with all its hydrogens, and where the sketch has its atoms. */
function laidOut(smiles: string): { m: Molecule; at: Point[] } {
  const m = withMol(rdkit().get_mol(smiles, JSON.stringify({ removeHs: false }))!, (mol) => (mol.add_hs_in_place(), draw(mol), fromRDKit(mol)));
  return { m, at: layout2d(m) };
}
const between = (p: Point, q: Point) => Math.hypot(p[0] - q[0], p[1] - q[1]);

/** The sketch, as a molecule of its own: without the hydrogens that it does not show, and with nothing said about them. */
function drawn(m: Molecule, explicitH: boolean, layout: Point[] = layout2d(m)): Molecule {
  const marks = new Map(wedges(m, layout, explicitH).map((w) => [w.bond, w]));
  const shown = m.atoms.flatMap((a) => (explicitH || a.el !== "H" || a.isotope ? [a.i] : []));
  const number = new Map(shown.map((i, k) => [i, k]));
  return {
    ...m,
    atoms: shown.map((i, k) => ({ ...m.atoms[i]!, i: k, x: layout[i]![0], y: layout[i]![1], z: 0, hCount: null })),
    bonds: m.bonds.flatMap((bond, k): Bond[] => {
      const mark = marks.get(k);
      const [a, b] = (mark?.from === bond.b ? [bond.b, bond.a] : [bond.a, bond.b]).map((i) => number.get(i));
      return a === undefined || b === undefined ? [] : [{ a, b, order: bond.order, stereo: mark?.kind ?? "none" }];
    }),
  };
}
/** The double bonds that both groups of one of their atoms lie on the same side of. */
const oneSided = (m: Molecule) => {
  const left = (a: number, b: number, i: number) => {
    const [p, q, r] = [m.atoms[a]!, m.atoms[b]!, m.atoms[i]!];
    return (q.x - p.x) * (r.y - p.y) > (q.y - p.y) * (r.x - p.x);
  };
  return m.bonds.filter(({ order }) => order === "double").flatMap(({ a, b }) => [[a, b], [b, a]] as const)
    .filter(([a, b]) => near(m, a).length === 3 && new Set(near(m, a).flatMap((i) => (i === b ? [] : [left(a, b, i)]))).size === 1);
};
const asRead = (m: Molecule) => parse("mol", write("mol", [m]), { embed3d: false })[0]!.meta.smiles;

describe("a sketch", () => {
  it.each(DRAWINGS["read back"])("shows %s", (_, smiles) => {
    const m = open(smiles);
    expect(m.meta.smiles).toBe(canonical(smiles));
    expect(asRead(drawn(m, true))).toBe(m.meta.smiles);
    expect(oneSided(drawn(m, true))).toEqual([]);
    if (!smiles.startsWith("[H]")) expect(asRead(drawn(m, false))).toBe(m.meta.smiles);
  });

  it("shows the double bond of a cage, sarpagine, plainly", () => {
    const m = open("C/C=C\\1/CN2[C@H]3C[C@@H]1[C@H]([C@@H]2CC4=C3NC5=C4C=C(C=C5)O)CO");
    expect(oneSided(drawn(m, true))).toEqual([]);
    expect(asRead(drawn(m, true))).toBe(m.meta.smiles);
    expect(m.meta.inchikey).toBe("VTVQHYQGTTVKDE-CCUKBNNFSA-N"); // as PubChem has it
  });

  it.each(DRAWINGS.crowded)("with a crowded double bond is read as drawn: %s", (_, atoms, bonds, smiles) => {
    const held: Molecule = {
      ...open("C"),
      atoms: atoms.map(([el, x, y, charge = 0, isotope = 0], i) => ({ i, el, x, y, z: 0, charge, isotope: isotope || null, hCount: null })),
      bonds: bonds.map(([a, b, order, stereo = "none"]) => ({ a, b, order, stereo })),
    };
    expect(oneSided(held)).not.toEqual([]);
    for (const m of [annotate(held), parse("mol", write("mol", [held]), { embed3d: false })[0]!]) {
      expect(m.meta.smiles).toBe(smiles);
      expect(m.meta.inchi).toBe(withMol(rdkit().get_mol(smiles)!, (mol) => mol.get_inchi()));
    }
  });

  it.each(DRAWINGS["no wedges"])("has no wedges for %s", (_, smiles) => {
    const m = open(smiles);
    const layout = layout2d(m);
    expect([...wedges(m, layout, true), ...wedges(m, layout, false)]).toEqual([]);
  });

  // The coordinates give the bridgeheads of adamantane and the phosphorus of a phosphate a label each, which is no isomer's.
  it.each([["an adamantane", "C[C@H](O)CC12CC3CC(CC(C3)C1)C2"], ["a phosphate", "C[C@H](N)C(=O)OP(=O)(O)O"]])("has wedges at the stereocentre alone, with %s beside it", (_, smiles) => {
    const m = open(smiles);
    for (const explicitH of [true, false]) expect(new Set(wedges(m, layout2d(m), explicitH).map((w) => w.from))).toEqual(new Set([1]));
  });

  it.each(DRAWINGS.apart)("of %s has its atoms apart", (_, smiles) => {
    const { m, at } = laidOut(smiles);
    const piece = new Map(moleculesOf(m.atoms.map((a) => near(m, a.i).map((atom) => ({ atom })))).flatMap((atoms, k) => atoms.map((i) => [i, k] as const)));
    const nearest = (apart: boolean) => at.reduce((least, p, i) => at.reduce((far, q, k) => (k > i && (piece.get(i) !== piece.get(k)) === apart ? Math.min(far, between(p, q)) : far), least), 9);
    expect(nearest(false)).toBeGreaterThan(0.6);
    expect(nearest(true)).toBeGreaterThan(0.98);
    for (const { a, b } of m.bonds) if (m.atoms[a]!.el === "H" || m.atoms[b]!.el === "H") expect(between(at[a]!, at[b]!)).toBeCloseTo(1, 2);
  });

  it.each(DRAWINGS.around)("of %s has the hydrogens of its first atom around it", (_, smiles, angles) => {
    const { m, at } = laidOut(smiles);
    const ways = near(m, 0).map((i) => ((Math.atan2(at[i]![1] - at[0]![1], at[i]![0] - at[0]![0]) * 180) / Math.PI + 360) % 360).sort((p, q) => p - q);
    const gaps = ways.map((way, k) => (ways[(k + 1) % ways.length]! - way + 360) % 360).sort((p, q) => p - q);
    expect(gaps).toHaveLength(angles.length);
    gaps.forEach((gap, k) => expect(Math.abs(gap - angles[k]!)).toBeLessThan(0.5));
  });

  it("has its hydrogens outside a ring and along a chain, whatever the order of the atoms", () => {
    const { m, at } = laidOut("C1CCCCC1");
    const centre = [0, 1].map((k) => mean(at.slice(0, 6).map((p) => p[k]!))) as Point;
    for (const h of atomsOf(m, "H")) expect(between(at[h]!, centre)).toBeGreaterThan(1.3);
    for (const [smiles, oxygen, methyl] of [["OCC", 0, 2], ["CCO", 2, 0]] as const) {
      const ethanol = laidOut(smiles);
      const hydrogen = near(ethanol.m, oxygen).find((i) => ethanol.m.atoms[i]!.el === "H")!;
      expect(between(ethanol.at[hydrogen]!, ethanol.at[methyl]!)).toBeCloseTo(Math.sqrt(7), 2);
    }
  });

  it("has a pyrrole's double bonds as they are: RDKit has to know of the hydrogen that is left out", () => {
    const m = open("C/C=C\\c1ccc[nH]1");
    expect(asRead(drawn(m, true))).toBe(m.meta.smiles);
  });

  it("has its wedges wherever its atoms are: RDKit cannot read a whole number written without a decimal point", () => {
    const alanine = open("C[C@H](N)C(=O)O");
    const [x, y, z] = [alanine.atoms[1]!.x, alanine.atoms[1]!.y, alanine.atoms[1]!.z];
    const moved: Molecule = { ...alanine, atoms: alanine.atoms.map((a) => ({ ...a, x: a.x - x, y: a.y - y, z: a.z - z })) };
    const cross: Point[] = [[-1, 0], [0, 0], [0, 1], [1, 0], [2, 1], [1, -1], [-2, 0], [-1, 1], [-1, -1], [0, -1], [1, 2], [-1, 2], [2, -1]];
    expect(moved.atoms).toHaveLength(cross.length);
    expect(asRead(drawn(moved, true, cross))).toBe(alanine.meta.smiles);
    expect(asRead(drawn(moved, false, cross))).toBe(alanine.meta.smiles);
  });

  it.each(["drawing", '"conformers":"drawing"'])("has its wedges whatever the molecule is called: %s", (name) => {
    const alanine = open("C[C@H](N)C(=O)O");
    expect(wedges({ ...alanine, name }, layout2d(alanine))).toEqual(wedges(alanine, layout2d(alanine)));
  });

  it("of what cannot be, a carbon with five bonds, has its atoms neither in one place nor in one line", () => {
    const atoms = Array.from({ length: 6 }, (_, i) => ({ i, el: "C", x: Math.cos(i), y: Math.sin(i), z: 0.3 * i, charge: 0, isotope: null, hCount: null }));
    const m: Molecule = { ...sketch("C"), atoms, bonds: [1, 2, 3, 4, 5].map((b) => ({ a: 0, b, order: "single", stereo: "none" })) };
    const at = layout2d(m);
    const spread = (values: number[]) => Math.max(...values) - Math.min(...values);
    expect(Math.min(...at.flatMap((p, i) => at.slice(i + 1).map((q) => Math.hypot(p[0] - q[0], p[1] - q[1]))))).toBeGreaterThan(0.5);
    expect(Math.min(spread(at.map((p) => p[0])), spread(at.map((p) => p[1])))).toBeGreaterThan(0.5);
  });

  it("keeps the double bonds of what cannot be as they were", () => {
    const wrong = (smiles: string): Molecule => {
      const m = open(smiles);
      const n = m.atoms.length;
      return { ...m, atoms: [...m.atoms, { ...m.atoms[0]!, i: n, el: "H", x: m.atoms[0]!.x + 1, hCount: null }], bonds: [...m.bonds, { a: 0, b: n, order: "single", stereo: "none" }] };
    };
    const side = (at: Point[]) => {
      const [p, q, r, s] = at as [Point, Point, Point, Point];
      const over = (o: Point) => Math.sign((r[0] - q[0]) * (o[1] - q[1]) - (r[1] - q[1]) * (o[0] - q[0]));
      return over(p) * over(s);
    };
    expect(side(layout2d(wrong("C/C=C\\C")))).toBe(1);
    expect(side(layout2d(wrong("C/C=C/C")))).toBe(-1);
  });

  it("is named like the structure it was made from", () => {
    const m = open("O=C(O)/C=C\\C(=O)O");
    expect(annotate(drawn(m, false)).meta.inchikey).toBe("VZCYOOQTPOCHFL-UPHRSURJSA-N"); // maleic acid; fumaric acid's ends in -OWOJBTEDSA-N
  });
});
