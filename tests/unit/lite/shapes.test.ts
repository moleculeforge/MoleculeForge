// @vitest-environment node
/**
 * Audit loop 57, the web edition: the shape around atoms that OpenChemLib's generator and MMFF94 do not know
 * (ui/src/lite/engine/shapes.ts, embed.ts). The molecules and their shapes are those of the desktop's test_shapes.py.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Molecule } from "@/ipc/schema";
import { annotate, drawingOf, parse, toRDKitStrict, withHydrogens } from "@/lite/engine/convert";
import { geometryTables, quickRelax, repair } from "@/lite/engine/geometry";
import { perceive, withMol } from "@/lite/engine/rdkit";
import { crowded, isDrawing, misshapen, openCarbon, pyramid, trigonal } from "@/lite/engine/shapes";
import { geometryIssues } from "@/lite/engine/validate";
import { centroid, cross, dihedral, distance, dot, eigen, norm, sub, unit, type Vec3 } from "@/lite/engine/vectors";
import { angle, anglesAt, atomsOf, centreOf, job, lengths, loadEngine, mean, near, open, places, readJson, relaxed, sketch } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
beforeAll(loadEngine);

type Rows<T> = { rows: T[] };
const SHAPES = readJson<{
  angles: Rows<[smiles: string, el: string, expected: number[], tolerance: number]>;
  middles: Rows<[smiles: string, el: string, low: number, high: number]>;
  chelates: Rows<[name: string, smiles: string, el: string, lengths: [number, number]]>;
  bites: Rows<[name: string, smiles: string, el: string, measured: number]>;
  fours: Rows<[name: string, smiles: string, el: string, measured: number, off: number, form: string]>;
  sideOn: Rows<[name: string, smiles: string, el: string, sizes: number[], expected: number[]]>;
  metalBonds: Rows<[smiles: string, metal: string, ligand: string, length: number]>;
  actinides: Rows<[smiles: string, metal: string, ligand: string, length: number]>;
  besideOxo: Rows<[smiles: string, metal: string, ligand: string, length: number]>;
  oxo: Rows<[smiles: string, metal: string, ligand: string, length: number]>;
  opposite: Rows<[smiles: string, atom: string, ligand: string, length: number]>;
  rules: Rows<[rule: string, smiles: string, atom: string, ligand: string, length: number]>;
  oxides: Rows<[smiles: string, atom: string, lengths: number[]]>;
  calculated: Rows<[smiles: string, atom: string, ligand: string, length: number]>;
  twoAtoms: Rows<[smiles: string, length: number]>;
  silyl: Rows<[smiles: string, carbons: number, length: number]>;
  unmarked: Rows<[name: string, smiles: string]>;
  sharing: Rows<[smiles: string, atom: string, end: string, length: number]>;
  wheels: Rows<[name: string, smiles: string, metal: string, length: number, apart: [number, number]]>;
  dithiolates: Rows<[smiles: string]>;
  carbenes: Rows<[smiles: string, end: string, length: number]>;
  arrangements: Rows<[smiles: string, chlorides: number]>;
  drawings: Rows<[name: string, text: string, opposite: [number, number][]]>;
}>("tests/fixtures/shapes.json");
const COMPLEXES = Object.fromEntries([...SHAPES.chelates.rows, ...SHAPES.sideOn.rows].map(([name, smiles]) => [name, smiles]));
const OCTAHEDRON = [...Array<number>(12).fill(90), 180, 180, 180];
const TETRAHEDRON = Array<number>(6).fill(109.5);
const BIPYRAMID = [...Array<number>(6).fill(90), 120, 120, 120, 180];

const furthest = (found: number[], expected: number[]) => (found.length === expected.length ? Math.max(...found.map((a, k) => Math.abs(a - expected[k]!))) : Infinity);
const faults = (m: Molecule) => geometryIssues(m).map((i) => i.code);
const pairsOf = (list: number[]) => list.flatMap((a, k) => list.slice(k + 1).map((b) => [a, b] as [number, number]));

describe("around one atom", () => {
  it.each(SHAPES.angles.rows)("%s: the angles at %s", (smiles, el, expected, tolerance) => {
    const m = open(smiles);
    const found = anglesAt(m, el);
    expect(furthest(found, expected), found.map(Math.round).join()).toBeLessThanOrEqual(tolerance);
    expect(faults(m)).toEqual([]);
  });
  it.each(SHAPES.middles.rows)("%s: %s between two neighbours", (smiles, el, low, high) => {
    const m = open(smiles);
    const at = places(m);
    const middles = atomsOf(m, el).filter((i) => near(m, i).length === (smiles === "C[CH2]" ? 3 : 2));
    expect(middles.length).toBeGreaterThan(0);
    for (const i of middles) {
      const found = angle(at[near(m, i)[0]!]!, at[i]!, at[near(m, i)[1]!]!);
      expect(found).toBeGreaterThanOrEqual(low - 0.01);
      expect(found).toBeLessThanOrEqual(high + 0.01);
    }
  });
  it("the most electronegative neighbours take the poles", () => {
    for (const [smiles, el] of [["CP(F)(F)(F)F", "P"], ["O=S(F)(F)(F)F", "S"]] as const) {
      const m = open(smiles);
      const at = places(m);
      const i = centreOf(m, el);
      const poles = pairsOf(near(m, i)).filter(([a, b]) => angle(at[a]!, at[i]!, at[b]!) > 170);
      expect(poles.map((pair) => pair.map((k) => m.atoms[k]!.el)), smiles).toEqual([["F", "F"]]);
    }
  });
});

/** The neighbours of an atom, those bonded to each other together. */
function groupsAt(m: Molecule, i: number): number[][] {
  const left = new Set(near(m, i));
  const out: number[][] = [];
  for (const first of near(m, i)) {
    if (!left.delete(first)) continue;
    const group = [first];
    for (const a of group) for (const b of near(m, a)) if (left.delete(b)) group.push(b);
    out.push(group);
  }
  return out;
}

describe("complexes", () => {
  it.each(SHAPES.chelates.rows)("%s", (_, smiles, el, [low, high]) => {
    const m = open(smiles);
    const at = places(m);
    const i = centreOf(m, el);
    for (const a of near(m, i)) {
      expect(distance(at[a]!, at[i]!)).toBeGreaterThanOrEqual(low);
      expect(distance(at[a]!, at[i]!)).toBeLessThanOrEqual(high);
    }
    expect(anglesAt(m, el)[0]).toBeGreaterThan(55);
    expect(faults(m)).toEqual([]);
  });
  it.each(SHAPES.bites.rows)("%s: a chelate ring sets its own angle", (_, smiles, el, measured) => {
    const m = open(smiles);
    const at = places(m);
    const i = centreOf(m, el);
    const rings = withMol(toRDKitStrict(m), (mol) => perceive(mol).rings).filter((ring) => ring.includes(i));
    expect(rings.length).toBeGreaterThan(0);
    for (const ring of rings) {
      const k = ring.indexOf(i);
      const found = angle(at[ring.at(k - 1)!]!, at[i]!, at[ring[(k + 1) % ring.length]!]!);
      expect(Math.abs(found - measured), `${found}`).toBeLessThan({ Ca: 9, Ni: 2.5 }[el] ?? 5);
    }
    const carbon = m.bonds.filter((b) => m.atoms[b.a]!.el === "C" && m.atoms[b.b]!.el === "C").map((b) => distance(at[b.a]!, at[b.b]!));
    if (carbon.length) expect([Math.min(...carbon) > 1.36, Math.max(...carbon) < 1.57]).toEqual([true, true]);
    expect(faults(m)).toEqual([]);
  });
  it.each(SHAPES.fours.rows)("%s: a ring of four leaves the other ligands in place", (_, smiles, el, measured, off, form) => {
    const m = open(smiles);
    const at = places(m);
    const rings = withMol(toRDKitStrict(m), (mol) => perceive(mol).rings).filter((ring) => ring.length === 4);
    for (const i of atomsOf(m, el)) {
      const arms = near(m, i).map((a) => unit(sub(at[a]!, at[i]!)));
      const own: number[] = [];
      const others: number[] = [];
      for (const [a, b] of pairsOf(near(m, i))) (rings.some((ring) => [i, a, b].every((k) => ring.includes(k))) ? own : others).push(angle(at[a]!, at[i]!, at[b]!));
      expect(own.length).toBeGreaterThan(0);
      for (const found of own) expect(Math.abs(found - measured), `${found}`).toBeLessThanOrEqual(off);
      if (form === "tetrahedron") {
        for (const found of others) expect(Math.abs(found - 112.5), `${found}`).toBeLessThan(7.5);
        continue;
      }
      const flat = Math.sqrt(Math.max(0, Math.min(...eigen([0, 1, 2].map((x) => [0, 1, 2].map((y) => arms.reduce((s, w) => s + w[x]! * w[y]!, 0)))).map((e) => e.value)))) < 0.12;
      expect(flat).toBe(form === "square");
      expect(others.filter((found) => found > 164)).toHaveLength(Math.floor(arms.length / 2));
      for (const found of others) expect(found > 164 || (found > 84 && found < 108), others.map(Math.round).join()).toBe(true);
    }
    expect(faults(m)).toEqual([]);
  });
  it("two ligands opposite each other in a ring of four come together", () => {
    expect(Math.abs(anglesAt(open("O=C1O[Zn]O1"), "Zn")[0]! - 76)).toBeLessThanOrEqual(5); // 74 by B3LYP/def2-TZVP
  });
  it.each(["CN(C)C1=[S+][Ni-2]2(S1)SC(N(C)C)=[S+]2", "CN(C)C=[S+][Pt-](Cl)(Cl)Cl", "CN(C)C=[Se+][Pt-](Cl)(Cl)Cl"])("%s: nitrogen beside the carbon of a sulfur donor lies flat", (smiles) => {
    const m = open(smiles);
    const at = places(m);
    for (const n of atomsOf(m, "N")) {
      const carbon = near(m, n).find((k) => near(m, k).length === 3)!;
      const methyl = near(m, n).find((k) => k !== carbon)!;
      const beyond = near(m, carbon).find((k) => k !== n)!;
      const turned = Math.abs(dihedral(at[methyl]!, at[n]!, at[carbon]!, at[beyond]!));
      expect(Math.min(turned, 180 - turned)).toBeLessThan(25);
    }
  });
  it("macrocycles and pincers hold their metal in a plane, a crown its potassium in the middle", () => {
    for (const [name, el] of [["zinc porphine", "Zn"], ["magnesium porphine", "Mg"], ["nickel salen", "Ni"], ["chloro(terpyridine)palladium", "Pd"]] as const) {
      const found = anglesAt(open(COMPLEXES[name]!), el);
      expect(found.at(-2), name).toBeGreaterThan(155);
      expect(Math.abs(found.slice(0, 4).reduce((s, x) => s + x, 0) - 360), name).toBeLessThan(3);
    }
    const crown = anglesAt(open(COMPLEXES["potassium in 18-crown-6"]!), "K");
    expect([crown.filter((a) => a < 75).length, crown.filter((a) => a > 150).length]).toEqual([6, 3]);
  });
  it.each(SHAPES.sideOn.rows)("%s", (_, smiles, el, sizes, expected) => {
    const m = open(smiles);
    const at = places(m);
    const i = centreOf(m, el);
    const groups = groupsAt(m, i);
    expect(groups.map((g) => g.length).sort((a, b) => a - b)).toEqual(sizes);
    for (const group of groups.filter((g) => g.length > 1)) {
      const away = group.map((a) => distance(at[a]!, at[i]!));
      expect(Math.max(...away) - Math.min(...away)).toBeLessThan(0.06);
      expect(Math.min(...away)).toBeGreaterThan(1.95);
      expect(Math.min(...away)).toBeLessThan(2.55);
      if (group.length < 4) continue;
      const middle = centroid(group.map((a) => at[a]!));
      const spread = [0, 1, 2].map((x) => [0, 1, 2].map((y) => group.reduce((s, a) => s + (at[a]![x]! - middle[x]!) * (at[a]![y]! - middle[y]!), 0)));
      expect(Math.sqrt(Math.max(0, Math.min(...eigen(spread).map((e) => e.value))))).toBeLessThan(0.1); // a flat ring
    }
    const middles = groups.map((g) => centroid(g.map((a) => at[a]!)));
    const between = pairsOf(groups.map((_g, k) => k)).map(([a, b]) => angle(middles[a]!, at[i]!, middles[b]!)).sort((x, y) => x - y);
    expect(furthest(between, expected), between.map(Math.round).join()).toBeLessThan(12);
    expect(faults(m)).toEqual([]);
  });
  it("the ethene of Zeise's salt lies across the plane of the square", () => {
    const m = open(COMPLEXES["Zeise's salt"]!);
    const at = places(m);
    const i = centreOf(m, "Pt");
    const [a, b, c] = near(m, i).filter((k) => m.atoms[k]!.el === "Cl").map((k) => sub(at[k]!, at[i]!)) as [Vec3, Vec3, Vec3];
    const normal = unit(norm(cross(a, b)) > 1 ? cross(a, b) : cross(a, c));
    const [p, q] = near(m, i).filter((k) => m.atoms[k]!.el === "C").map((k) => at[k]!) as [Vec3, Vec3];
    expect(Math.abs(dot(unit(sub(p, q)), normal))).toBeGreaterThan(Math.cos((15 * Math.PI) / 180));
  });
  it("metals have their bonds near the measured lengths", () => {
    const off = SHAPES.metalBonds.rows.map(([smiles, metal, ligand, measured]) => {
      const m = open(smiles);
      const i = centreOf(m, metal);
      const found = near(m, i).filter((a) => m.atoms[a]!.el === ligand).map((a) => distance(places(m)[a]!, places(m)[i]!));
      expect(Math.max(...found) - Math.min(...found), smiles).toBeLessThan(0.05);
      expect(Math.abs(mean(found) - measured), smiles).toBeLessThan(0.17);
      return Math.abs(mean(found) - measured);
    });
    expect(mean(off)).toBeLessThan(0.035);
  });
  it("iron(II) holds unsaturated nitrogens closely", () => {
    const m = open("[Fe-4]123([n+]4ccccc4-c4cccc[n+]14)([n+]1ccccc1-c1cccc[n+]12)[n+]1ccccc1-c1cccc[n+]13");
    for (const found of lengths(m, "Fe", "N")) expect(Math.abs(found - 1.97)).toBeLessThan(0.06);
  });
  it.each(SHAPES.calculated.rows)("%s: %s–%s of a small molecule outside MMFF94", (smiles, el, ligand, expected) => {
    expect(Math.abs(mean(lengths(open(smiles), el, ligand)) - expected)).toBeLessThan(0.045);
  });
  it.each(SHAPES.twoAtoms.rows)("%s: two atoms and their measured distance", (smiles, measured) => {
    const at = places(open(smiles));
    expect(at).toHaveLength(2);
    expect(Math.abs(distance(at[0]!, at[1]!) - measured)).toBeLessThan(0.006);
  });
  it.each(SHAPES.silyl.rows)("%s: silicon and a carbon with %i others", (smiles, carbons, expected) => {
    const m = open(smiles);
    const i = centreOf(m, "Si");
    const beside = near(m, i).filter((a) => m.atoms[a]!.el === "C" && near(m, a).filter((k) => m.atoms[k]!.el === "C").length === carbons);
    expect(beside.length).toBeGreaterThan(0);
    for (const a of beside) expect(Math.abs(distance(places(m)[a]!, places(m)[i]!) - expected)).toBeLessThan(0.015);
  });
  it.each(SHAPES.unmarked.rows)("%s is not marked in the geometry report", (_, smiles) => {
    const m = open(smiles);
    const found = geometryTables(m, withMol(toRDKitStrict(m), (mol) => perceive(mol)));
    expect([...found.bondTable, ...found.angleTable].filter((row) => !row.withinRange)).toEqual([]);
  });
  it.each(SHAPES.actinides.rows)("%s: %s–%s is %d Å long", (smiles, metal, ligand, measured) => {
    expect(Math.abs(mean(lengths(open(smiles), metal, ligand)) - measured)).toBeLessThan(0.055);
  });
  it("those to a lone oxo, sulfido or imido ligand are triple ones, those to several less than that", () => {
    const off = SHAPES.oxo.rows.map(([smiles, metal, ligand, measured]) => mean(lengths(open(smiles), metal, ligand).filter((d) => d < (ligand === "S" ? 2.4 : 1.85))) - measured);
    expect(Math.max(...off.map(Math.abs))).toBeLessThan(0.075);
    expect(mean(off.map(Math.abs))).toBeLessThan(0.035);
  });
  it("those beside an oxo or a nitrido ligand are longer", () => {
    const off = SHAPES.besideOxo.rows.map(([smiles, metal, ligand, measured]) => {
      const m = open(smiles);
      const at = places(m);
      const i = centreOf(m, metal);
      const single = m.bonds.filter((b) => b.order === "single" && (b.a === i || b.b === i)).map((b) => b.a + b.b - i);
      return mean(single.filter((x) => m.atoms[x]!.el === ligand && m.atoms[x]!.charge >= 0).map((x) => distance(at[x]!, at[i]!))) - measured; // permanganate's kind of O⁻ left out
    });
    expect(Math.max(...off.map(Math.abs))).toBeLessThan(0.13);
    expect(mean(off.map(Math.abs))).toBeLessThan(0.06);
  });
});

/** Six ligands as chemists draw them: one up, one down, two in front and two behind; elements and formal charges. */
function octahedron(ends: [el: string, charge: number][], centre: [string, number], mirror: boolean, v3000: boolean): string {
  const where = [[90, 0], [-90, 0], [210, 1], [330, 1], [150, 6], [30, 6]].map(([a, w]) => [(a! * Math.PI) / 180, mirror && w ? 7 - w : w!] as const);
  const atoms: [string, number, number, number][] = [[centre[0], 0, 0, centre[1]], ...ends.map(([el, q], k): [string, number, number, number] => [el, 1.5 * Math.cos(where[k]![0]), 1.5 * Math.sin(where[k]![0]), q])];
  if (v3000) {
    return ["x", "     TEST            2D", "", "  0  0  0     0  0            999 V3000", "M  V30 BEGIN CTAB", "M  V30 COUNTS 7 6 0 0 0", "M  V30 BEGIN ATOM",
      ...atoms.map(([el, x, y, q], k) => `M  V30 ${k + 1} ${el} ${x.toFixed(4)} ${y.toFixed(4)} 0 0${q ? ` CHG=${q}` : ""}`), "M  V30 END ATOM", "M  V30 BEGIN BOND",
      ...where.map(([, w], k) => `M  V30 ${k + 1} 1 1 ${k + 2}${w ? ` CFG=${w === 1 ? 1 : 3}` : ""}`), "M  V30 END BOND", "M  V30 END CTAB", "M  END", ""].join("\n");
  }
  const pad = (x: number) => x.toFixed(4).padStart(10);
  return ["x", "     TEST            2D", "", "  7  6  0  0  0  0  0  0  0  0999 V2000", ...atoms.map(([el, x, y]) => `${pad(x)}${pad(y)}${pad(0)} ${el.padEnd(3)} 0  0  0  0  0  0  0  0  0  0  0  0`),
    ...where.map(([, w], k) => `  1${String(k + 2).padStart(3)}  1${String(w).padStart(3)}`), ...atoms.flatMap(([, , , q], k) => (q ? [`M  CHG  1${String(k + 1).padStart(4)}${String(q).padStart(4)}`] : [])), "M  END", ""].join("\n");
}

describe("a carbon with electrons left over", () => {
  it.each(SHAPES.carbenes.rows)("%s: a carbene's bond to %s is partly double", async (smiles, end, expected) => {
    const opened = open(smiles);
    const carbene = opened.atoms.findIndex((a, i) => a.el === "C" && near(opened, i).length === 2 && opened.bonds.every((b) => (b.a !== i && b.b !== i) || b.order === "single"));
    for (const m of [opened, await relaxed(opened)]) {
      const at = places(m);
      const found = near(m, carbene).filter((i) => m.atoms[i]!.el === end).map((i) => distance(at[carbene]!, at[i]!));
      expect(found.length).toBeGreaterThan(0);
      for (const length of found) expect(Math.abs(length - expected)).toBeLessThan(0.035);
      expect(geometryTables(m, withMol(toRDKitStrict(m), perceive)).bondTable.every((row) => row.withinRange)).toBe(true);
    }
  });
  it("what lends a carbene its lone pair lies flat", () => {
    expect(anglesAt(open("CN(C)[C]N(C)C"), "N").reduce((sum, a) => sum + a, 0)).toBeGreaterThan(355);
  });
  it.each(["[C]=C", "[C]=CC", "[C]=C(C)C", "[C]=C1CCCC1"])("%s: the end of a double bond is no isocyanide's", (smiles) => {
    const m = open(smiles);
    const at = places(m);
    const { a, b } = m.bonds.find((bond) => bond.order === "double")!;
    expect(Math.abs(distance(at[a]!, at[b]!) - 1.31)).toBeLessThan(0.035);
  });
});

describe("ligands that lie opposite each other on a main-group atom", () => {
  const bondsTo = (m: Molecule, el: string, ligand: string) => {
    const i = centreOf(m, el);
    return m.bonds.filter((b) => [b.a, b.b].includes(i) && b.order === "single" && m.atoms[b.a + b.b - i]!.el === ligand).map((b) => [i, b.a + b.b - i] as const);
  };
  it("share a pair of electrons, and are farther off", () => {
    const off = SHAPES.opposite.rows.map(([smiles, el, ligand, measured]) => {
      const m = open(smiles);
      const at = places(m);
      return Math.abs(mean(bondsTo(m, el, ligand).map(([i, j]) => distance(at[i]!, at[j]!))) - measured);
    });
    expect(Math.max(...off)).toBeLessThan(0.11);
    expect(mean(off)).toBeLessThan(0.045);
  });
  it.each(SHAPES.rules.rows)("%s: %s", (_, smiles, el, ligand, measured) => {
    expect(Math.abs(mean(lengths(open(smiles), el, ligand)) - measured)).toBeLessThan(0.05);
  });
  it.each(SHAPES.oxides.rows)("%s: oxygen on %s", (smiles, el, measured) => {
    const m = open(smiles);
    const found = lengths(m, el, "O").sort();
    expect(found).toHaveLength(measured.length);
    measured.forEach((length, k) => expect(Math.abs(found[k]! - length)).toBeLessThan(0.045));
    expect(geometryTables(m, withMol(toRDKitStrict(m), perceive)).bondTable.every((row) => row.withinRange)).toBe(true);
  });
  it.each(SHAPES.sharing.rows)("%s: the atoms that share the charge of %s are equally far", (smiles, el, end, measured) => {
    const m = open(smiles);
    const found = lengths(m, el, end);
    expect(found.length).toBeGreaterThan(1);
    expect(Math.max(...found) - Math.min(...found)).toBeLessThan(0.02);
    for (const length of found) expect(Math.abs(length - measured)).toBeLessThan(0.03);
    expect(geometryTables(m, withMol(toRDKitStrict(m), perceive)).bondTable.every((row) => row.withinRange)).toBe(true);
  });
  it.each(SHAPES.wheels.rows)("%s is a paddle wheel", (_, smiles, metal, measured, [least, most]) => {
    const m = open(smiles);
    const at = places(m);
    const metals = atomsOf(m, metal);
    expect(metals).toHaveLength(2);
    expect(distance(at[metals[0]!]!, at[metals[1]!]!)).toBeGreaterThan(least);
    expect(distance(at[metals[0]!]!, at[metals[1]!]!)).toBeLessThan(most);
    for (const i of metals) {
      const around = near(m, i).filter((x) => m.atoms[x]!.charge === 0 || near(m, x).some((k) => m.atoms[k]!.el === "C"));
      expect(around).toHaveLength(4);
      for (const x of around) expect(Math.abs(distance(at[x]!, at[i]!) - measured)).toBeLessThan(0.06);
      const found = pairsOf(around).map(([a, b]) => angle(at[a]!, at[i]!, at[b]!)).sort((x, y) => x - y);
      expect(furthest(found, [90, 90, 90, 90, 180, 180]), found.map(Math.round).join()).toBeLessThan(12);
    }
    for (const d of lengths(m, "C", "O")) expect(Math.abs(d - 1.27)).toBeLessThan(0.04); // 1.08 to 1.37 Å before
    for (const d of lengths(m, "C", "H")) expect(Math.abs(d - 1.1)).toBeLessThan(0.04); // 0.85 to 1.14
  });
  it("a structure that cannot be built is refused, and not handed out torn apart", () => {
    // Three zinc atoms round one oxygen (basic zinc acetate has four). It came with C–H bonds of 0.95 Å and Zn–O of 1.63.
    expect(() => open("CC1=[O+][Zn-2]23OC(C)=[O+][Zn-2]4(O1)OC(C)=[O+][Zn-2](OC(C)=[O+]2)(OC(C)=[O+]4)[O+2]3")).toThrow("Could not generate 3D coordinates");
  });
  it.each(SHAPES.dithiolates.rows)("%s: the rings through sulfur lie flat", (smiles) => {
    const m = open(smiles);
    const at = places(m);
    const bent = atomsOf(m, "S").flatMap((s) => near(m, s).filter((c) => m.atoms[c]!.el === "C" && near(m, c).length === 3).map((c) => {
      const [one, other] = [near(m, c).find((x) => x !== s)!, near(m, s).find((x) => x !== c)!];
      const turn = Math.abs(dihedral(at[one]!, at[c]!, at[s]!, at[other]!));
      return Math.min(turn, 180 - turn);
    }));
    expect(bent.length).toBeGreaterThan(3);
    expect(Math.max(...bent)).toBeLessThan(16);
  });
  it("perchloric acid's long bond is right without its hydrogen, too", () => {
    const m = open("O[Cl+3]([O-])([O-])[O-]");
    const hydrogen = centreOf(m, "H");
    expect(hydrogen).toBe(m.atoms.length - 1);
    m.atoms[near(m, hydrogen)[0]!]!.hCount = 1;
    m.atoms.pop();
    m.bonds = m.bonds.filter((b) => b.a !== hydrogen && b.b !== hydrogen);
    expect(geometryTables(m, withMol(toRDKitStrict(m), perceive)).bondTable.every((row) => row.withinRange)).toBe(true);
  });
  it("perchlorate opens where MMFF94 has it", () => {
    for (const length of lengths(open("[O-][Cl+3]([O-])([O-])[O-]"), "Cl", "O")) expect(length).toBeCloseTo(1.45, 2);
  });
  it.each(SHAPES.opposite.rows)("%s: the measured length of %s–%s, %d Å, is in the range for its kind", (smiles, el, ligand, measured) => {
    const m = open(smiles);
    const at = places(m);
    for (const [i, j] of bondsTo(m, el, ligand)) {
      const [x, y, z] = at[i]!.map((v, k) => v + ((at[j]![k]! - v) * measured) / distance(at[i]!, at[j]!));
      Object.assign(m.atoms[j]!, { x, y, z });
    }
    const row = geometryTables(m, withMol(toRDKitStrict(m), perceive)).bondTable.find((r) => r.type === [el, ligand].sort().join("–"))!;
    expect(row).toMatchObject({ withinRange: true });
    expect(row.reference.low).toBeLessThanOrEqual(measured);
    expect(row.reference.high).toBeGreaterThanOrEqual(measured);
  });
});

describe("which ligand is where", () => {
  it.each(SHAPES.arrangements.rows)("%s is built as stated", (smiles, chlorides) => {
    const m = open(smiles);
    const at = places(m);
    const [a, b] = atomsOf(m, "Cl") as [number, number];
    const i = m.atoms.findIndex((x) => ["Pt", "Co"].includes(x.el));
    expect(Math.abs(angle(at[a]!, at[i]!, at[b]!) - chlorides)).toBeLessThan(6);
    expect(open(m.meta.smiles).meta.smiles).toBe(m.meta.smiles);
    expect(annotate(m).meta.smiles).toBe(m.meta.smiles);
  });
  it.each(SHAPES.drawings.rows)("the drawing of %s says which are opposite", (_, text, opposite) => {
    const m = parse("mol", text)[0]!;
    const at = places(m);
    expect(pairsOf(near(m, 0).sort((a, b) => a - b)).filter(([a, b]) => angle(at[a]!, at[0]!, at[b]!) > 150)).toEqual(opposite);
  });
  it.each([false, true])("wedges give the handedness (V3000: %s)", (v3000) => {
    const [one, other] = [false, true].map((mirror) => parse("mol", octahedron([["F", 0], ["Cl", 0], ["Br", 0], ["I", 0], ["N", 1], ["P", 1]], ["Co", -2], mirror, v3000))[0]!) as [Molecule, Molecule];
    const [first, second] = [one, other].map((m) => {
      const at = places(m);
      return dot(cross(sub(at[1]!, at[0]!), sub(at[3]!, at[0]!)), sub(at[4]!, at[0]!));
    }) as [number, number];
    expect(first).toBeGreaterThan(1);
    expect(second).toBeLessThan(-1);
    expect(annotate(one).meta.smiles).not.toBe(annotate(other).meta.smiles);
  });
  it("a tetrahedron drawn with right angles is one all the same, and carries no label of a square", () => {
    const cross4 = (centre: string, charge: number, ends: [string, number][]) =>
      ["x", "     TEST            2D", "", "  5  4  0  0  0  0  0  0  0  0999 V2000", ...[[centre, 0, 0] as const, ...ends.map(([el], k) => [el, 1.5 * Math.cos((k * Math.PI) / 2), 1.5 * Math.sin((k * Math.PI) / 2)] as const)]
        .map(([el, x, y]) => `${x.toFixed(4).padStart(10)}${y.toFixed(4).padStart(10)}    0.0000 ${el.padEnd(3)} 0  0  0  0  0  0  0  0  0  0  0  0`), ...ends.map((_e, k) => `  1  ${k + 2}  1  0`),
        `M  CHG  1   1${String(charge).padStart(4)}`, ...ends.flatMap(([, q], k) => (q ? [`M  CHG  1   ${k + 2}${String(q).padStart(4)}`] : [])), "M  END", ""].join("\n");
    const sulfone = parse("mol", cross4("S", 2, [["O", -1], ["O", -1], ["C", 0], ["C", 0]]))[0]!;
    expect(sulfone.meta.smiles).not.toContain("@");
    expect(Math.max(...anglesAt(sulfone, "S"))).toBeLessThan(130);
    expect(Math.max(...anglesAt(parse("mol", cross4("Zn", -2, [["Cl", 0], ["Cl", 0], ["Cl", 0], ["Cl", 0]]))[0]!, "Zn"))).toBeLessThan(113);
  });
});

/** What the 2D canvas holds after drawing: a centre with its ligands around it, every atom at z = 0. */
function flat(centre: string, ligand: string, n: number, charge = 0, length = 1.5): Molecule {
  const atom = (i: number, el: string, x: number, y: number, q = 0) => ({ i, el, x, y, z: 0, charge: q, isotope: null, hCount: null });
  return annotate({
    id: "sketch", name: "", formula: "", props: {}, meta: { smiles: "", inchi: "", inchikey: "", category: "", source: "user", created: "2026-01-01T00:00:00+00:00", stereo: "" },
    atoms: [atom(0, centre, 0, 0, charge), ...Array.from({ length: n }, (_, k) => atom(k + 1, ligand, length * Math.cos((2 * Math.PI * k) / n + 0.2), length * Math.sin((2 * Math.PI * k) / n + 0.2)))],
    bonds: Array.from({ length: n }, (_, k) => ({ a: 0, b: k + 1, order: "single" as const, stereo: "none" as const })),
  });
}

const verdict = (m: Molecule) => {
  const { drawing: d } = drawingOf(m);
  return { drawing: isDrawing(d, places(m), d.hybrid, d.bonds.slice(0, m.bonds.length)), misshapen: misshapen(d, places(m)) }; // hydrogens that are no atoms yet have no place
};

describe("flat sketches of molecules that are not flat", () => {
  it.each([
    ["C", "F", 4, 0, TETRAHEDRON, 1.36], ["P", "Cl", 4, 1, TETRAHEDRON, 1.95], ["Ti", "Cl", 4, 0, TETRAHEDRON, 2.17], ["S", "F", 6, 0, OCTAHEDRON, 1.56], ["P", "F", 5, 0, BIPYRAMID, 1.55],
  ] as const)("%s%s%i gets its shape in live physics and before a calculation", async (centre, ligand, n, charge, expected, length) => {
    const drawn = flat(centre, ligand, n, charge);
    expect(verdict(drawn).drawing).toBe(true);
    for (const m of [await quickRelax(drawn, job()), withHydrogens(drawn)]) {
      expect(furthest(anglesAt(m, centre), [...expected])).toBeLessThan(6);
      expect(Math.abs(mean(lengths(m, centre, ligand)) - length)).toBeLessThan(0.1);
    }
  });
  it("Repair makes it too, where MMFF94 knows the elements", async () => {
    const report = await repair(flat("C", "F", 4), "auto", "auto", job());
    expect(report["status"]).toBe("repaired");
    expect(furthest(anglesAt(report["molecule"] as Molecule, "C"), TETRAHEDRON)).toBeLessThan(1);
  });
  it("a relaxed sketch stays where it was drawn", async () => {
    const drawn = flat("S", "F", 6);
    const middle = centroid(places(await quickRelax({ ...drawn, atoms: drawn.atoms.map((a) => ({ ...a, x: a.x + 20, y: a.y - 7 })) }, job())));
    expect(distance(middle, [20, -7, 0])).toBeLessThan(0.5);
  });
  it("squares, triangles and flat molecules are no sketches", () => {
    for (const m of [flat("Pt", "Cl", 4, -2, 2.3), flat("Xe", "F", 4, 0, 1.95), flat("B", "F", 3, 0, 1.3), flat("Fe", "Cl", 3, 0, 2.1)]) expect(verdict(m), m.formula).toEqual({ drawing: false, misshapen: false });
    for (const smiles of ["c1ccccc1", "NC(N)=O", "C=C", "O=C=O", "O"]) expect(verdict(open(smiles)).drawing, smiles).toBe(false);
    expect(verdict(sketch("C1CCCCC1")).drawing).toBe(true);
  });
  it("hydrogens are added where no force field can place them", async () => {
    const done = await quickRelax(sketch("[NH3+][Pt-2]([NH3+])(Cl)Cl"), job(), 300, true);
    expect(atomsOf(done, "H")).toHaveLength(6);
    expect(faults(done)).toEqual([]);
  });
  it("no library molecule passes for one", () => {
    const library = readJson<{ molecules: { molecule: Molecule }[] }>("data/molecules/library.json").molecules.map((x) => x.molecule);
    expect(library.filter((m) => Object.values(verdict(m)).some(Boolean)).map((m) => m.name)).toEqual([]);
  });
  it("ligands lying on each other are put apart", async () => {
    // The uranium hexafluoride of earlier releases' library: two fluorines 30° apart, called "already optimal".
    const old: Vec3[] = [[0.079796, -0.000262, 0.276681], [0.959697, -0.866726, -1.430573], [1.807187, -1.389841, 0.200778], [-1.239232, 1.508646, -0.320765], [-1.642762, 1.032738, 0.545644], [-1.45974, -1.64302, 0.696294], [1.495056, 1.358464, 0.031942]];
    const drawn = flat("U", "F", 6);
    const heap = { ...drawn, atoms: drawn.atoms.map((a, i) => ({ ...a, x: old[i]![0], y: old[i]![1], z: old[i]![2] })) };
    expect(faults(heap)).toContain("CLASH");
    expect(furthest(anglesAt(await quickRelax(heap, job()), "U"), OCTAHEDRON)).toBeLessThan(3);
  });
});

describe("what kind of centre an atom is", () => {
  it.each([
    ["O=S(=O)=O", "S", true, false, false], ["O=P(=O)[O-]", "P", true, false, false], ["C[Si+](C)C", "Si", true, false, false], ["CS(C)=O", "S", false, true, false], ["CP(C)C", "P", false, true, false],
    ["N", "N", false, true, false], ["NC=O", "N", false, false, false], ["NB", "N", false, false, false], ["[CH3-]", "C", false, true, true], ["[CH3+]", "C", false, false, false], ["[CH3]", "C", false, false, false],
  ] as const)("%s: %s", (smiles, el, planar, underPair, open_) => {
    const m = open(smiles);
    const { drawing: d } = drawingOf(m);
    const i = centreOf(m, el);
    expect([trigonal(d, i), pyramid(d, i), openCarbon(d, i)]).toEqual([planar, underPair, open_]);
  });
  it("more than four neighbours are a crowd, more than one for hydrogen", () => {
    const { drawing: d } = drawingOf(open("FP(F)(F)(F)F"));
    expect(d.z.map((_, i) => crowded(d, i))).toEqual(d.z.map((z) => z === 15));
  });
});
