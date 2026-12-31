// @vitest-environment node
/**
 * Audit round 60, the web edition: labels of how four, five or six ligands are arranged (ui/src/lite/engine/arrangements.ts).
 * The molecules are those of the desktop's test_arrangements.py, which gives the reasons.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Molecule } from "@/ipc/schema";
import { arranged, centresOf } from "@/lite/engine/arrangements";
import { annotate, parse, toRDKitStrict, write } from "@/lite/engine/convert";
import { parseWithLog, perceive, withMol } from "@/lite/engine/rdkit";
import { add, cross, distance, dot, scale, sub, unit, type Vec3 } from "@/lite/engine/vectors";
import { atomsOf, loadEngine, near, open, places, readJson } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
beforeAll(loadEngine);

const FIXTURE = readJson<{
  isomers: { rows: [name: string, text: string, form: string, isomers: number][] };
  built: { rows: [name: string, text: string, form: string, possible: number][] };
  one: { rows: [name: string, smiles: string, others: string[]][] };
  open: { rows: [smiles: string][] };
  likeArms: { rows: [name: string, smiles: string, mirrored: string][] };
}>("tests/fixtures/arrangements.json");
/** The OpenSMILES specification's table for a bipyramid: the two ligands on its axis, by their places in the text, and which way
 * round the others follow each other, seen from the first of the two. */
const AXES = ["AE@", "AE@@", "AD@", "AD@@", "AC@", "AC@@", "AB@", "AB@@", "BE@", "BD@", "BE@@", "BD@@", "BC@", "BC@@", "CE@", "CD@", "DE@", "DE@@", "CD@@", "CE@@"];

const numbers = (form: string) => Array.from({ length: { SP: 3, TB: 20, OH: 30 }[form]! }, (_, k) => k + 1);
const labelled = (text: string, form: string, number: number) => text.replace("{}", `${form}${number}`);
/** The name of a text's own molecule, before anything is built from it. */
function nameOf(smiles: string): string {
  const read = parseWithLog(smiles);
  if (!read.ok) throw new Error(smiles);
  return withMol(read.mol, (mol) => arranged(mol, centresOf(mol)) ?? mol.get_smiles());
}
const plain = (name: string) => name.replace(/\[(Cl|Br|I|C)(?:H3)?\]/g, "$1");
const reread = (m: Molecule) => parse("sdf", write("sdf", [m]))[0]!.meta.smiles;
/** The same molecule with its atoms in another order. */
function reordered(m: Molecule, step: number): Molecule {
  const order = m.atoms.map((_, i) => i).sort((a, b) => ((a * step) % 23) - ((b * step) % 23) || a - b);
  const at = new Map(order.map((i, k) => [i, k]));
  return { ...m, atoms: order.map((i, k) => ({ ...m.atoms[i]!, i: k })), bonds: m.bonds.map((b) => ({ ...b, a: at.get(b.a)!, b: at.get(b.b)! })) };
}
const arms = (m: Molecule, i: number, ends = near(m, i)): Vec3[] => ((at) => ends.map((n) => unit(sub(at[n]!, at[i]!))))(places(m));

describe("labels of the ligands around an atom", () => {
  it.each(FIXTURE.isomers.rows)("%s: as many names as isomers", (_, text, form, isomers) => {
    const names = numbers(form).map((number) => nameOf(labelled(text, form, number)));
    expect(new Set(names).size).toBe(isomers);
    expect(names.map(nameOf)).toEqual(names);
  });
  it.each(FIXTURE.one.rows)("%s: one name for one isomer", (_, name, others) => {
    for (const text of [name, ...others]) {
      const m = open(text);
      expect(plain(m.meta.smiles), text).toBe(plain(name));
      for (const step of [5, 7, 11, 13, 17, 19]) expect(annotate(reordered(m, step)).meta.smiles, text).toBe(m.meta.smiles);
    }
  });
  it.each(FIXTURE.built.rows)("%s: a label is built as it says", (_, text, form, possible) => {
    let right = 0;
    for (const number of numbers(form)) {
      const built = open(labelled(text, form, number));
      right += Number(plain(built.meta.smiles) === plain(nameOf(labelled(text, form, number))));
      expect(reread(built)).toBe(built.meta.smiles);
    }
    expect(right).toBe(possible);
  });
  it.each(AXES.map((sense, k) => [k + 1, sense] as const))("a see-saw is the one that @TB%i names (%s)", (number, sense) => {
    const text = `C[Se@TB${number}](F)(Cl)Br`;
    const built = open(text);
    const seen = arms(built, 1, [0, 2, 3, 4]);
    const ligands = new Map<string, Vec3>([..."ACDE"].map((name, k) => [name, seen[k]!])); // B is the lone pair
    const axis = sense.slice(0, 2);
    if (axis.includes("B")) { // never on the axis
      expect(plain(built.meta.smiles)).not.toBe(plain(nameOf(text)));
      return;
    }
    expect(dot(ligands.get(axis[0]!)!, ligands.get(axis[1]!)!)).toBeLessThan(-0.95);
    const across = [...ligands].filter(([name]) => !axis.includes(name)).map(([, arm]) => arm);
    ligands.set("B", scale(add(across[0]!, across[1]!), -1));
    const [one, two, three] = [..."ABCDE"].filter((name) => !axis.includes(name)).map((name) => ligands.get(name)!) as [Vec3, Vec3, Vec3];
    const from = ligands.get(axis[0]!)!;
    expect(dot(cross(one, two), from) < 0 && dot(cross(two, three), from) < 0).toBe(sense.endsWith("@@"));
  });
  it.each(FIXTURE.open.rows)("%s: what is built without a label has one", (text) => {
    const built = open(text);
    expect(open(built.meta.smiles).meta.smiles).toBe(built.meta.smiles);
    expect(reread(built)).toBe(built.meta.smiles);
    expect(open(write("smiles", [built]).split(/\s/)[0]!).meta.smiles).toBe(built.meta.smiles);
  });
  it.each(["C[Se](C)(Br)Br", "C[Se@TB3](F)(Cl)Br", "CC[Te](C)(Cl)Cl"])("%s: a see-saw has one name, whatever the angle at its equator", (text) => {
    const m = open(text); // RDKit takes one with less than 100 degrees there, as (CH3)2SeBr2 has, for an octahedron
    const at = places(m);
    const centre = m.atoms.find(({ el }) => el === "Se" || el === "Te")!.i;
    const ends = near(m, centre);
    const way = arms(m, centre);
    const [one, other] = ends.flatMap((_, k) => (way.every((arm) => dot(arm, way[k]!) > -0.8) ? [k] : [])) as [number, number];
    const axis = unit(cross(way[one]!, way[other]!));
    const now = Math.acos(dot(way[one]!, way[other]!));
    for (const degrees of [115, 97, 88]) {
      const turned = [...at];
      for (const [k, sign] of [[one, 0.5], [other, -0.5]] as const) {
        const group = new Set([ends[k]!]);
        for (const i of group) for (const n of near(m, i)) if (n !== centre) group.add(n); // it grows while it is read
        const angle = sign * (now - (degrees * Math.PI) / 180);
        for (const i of group) {
          const v = sub(at[i]!, at[centre]!);
          turned[i] = [scale(v, Math.cos(angle)), scale(cross(axis, v), Math.sin(angle)), scale(axis, dot(axis, v) * (1 - Math.cos(angle)))].reduce(add, at[centre]!);
        }
      }
      const moved = { ...m, atoms: m.atoms.map((atom, i) => ({ ...atom, x: turned[i]![0], y: turned[i]![1], z: turned[i]![2] })) };
      expect(annotate(moved).meta.smiles, `${degrees}`).toBe(m.meta.smiles);
    }
  });
  it("four ligands labelled as on an octahedron are the see-saw or the square that they are", () => {
    const names = Array.from({ length: 30 }, (_, k) => open(`C[Se@OH${k + 1}](F)(Cl)Br`).meta.smiles);
    const see = names.filter((name) => name.includes("@TB"));
    expect([see.length, new Set(see).size]).toEqual([24, 12]); // the others are squares, whose label selenium does not keep
    expect(names.filter((name) => name.includes("@OH"))).toEqual([]);
    // By the specification, @OH1 has the first two ligands and the last opposite each other; two that are missing count second and third.
    const [c, f, cl, br] = arms(open("C[Se@OH1](F)(Cl)Br"), 1, [0, 2, 3, 4]) as [Vec3, Vec3, Vec3, Vec3];
    expect([dot(c, br) < -0.9, Math.abs(dot(f, cl)) < 0.6]).toEqual([true, true]);
  });
  it.each(FIXTURE.likeArms.rows)("%s: of two like arms the name says which is where", (_, name, mirrored) => {
    const built = open(name);
    expect(built.meta.smiles).toBe(name);
    for (const step of [5, 7, 11, 13]) expect(annotate(reordered(built, step)).meta.smiles).toBe(name);
    expect(annotate({ ...built, atoms: built.atoms.map((a) => ({ ...a, x: -a.x })) }).meta.smiles).toBe(mirrored);
    expect(open(mirrored).meta.smiles).toBe(mirrored);
  });
  it.each(["CC(=O)OI(OC(C)=O)c1ccccc1", "ClI(Cl)c1ccccc1", "FC(F)(F)I(Cl)Cl", "[CH2]1[CH2][Ni]123([CH2][CH2]2)[CH2][CH2]3"])("%s: no label where there is nothing to choose", (text) => {
    expect(open(text).meta.smiles).toBe(text);
  });
  it("left- and right-handed rings around cobalt turn the way their label says", () => {
    const hands = new Map<string, Set<boolean>>();
    for (let number = 1; number <= 8; number++) {
      const built = open(`[NH2+]1CC[NH2+][Co@OH${number}-3]123([NH2+]CC[NH2+]2)[NH2+]CC[NH2+]3`);
      const cobalt = atomsOf(built, "Co")[0]!;
      const ends = near(built, cobalt);
      const way = new Map(arms(built, cobalt).map((arm, k) => [ends[k]!, arm]));
      const edges = withMol(toRDKitStrict(built), (mol) => perceive(mol).rings).map((ring) => ends.filter((i) => ring.includes(i)).map((i) => way.get(i)!) as [Vec3, Vec3]);
      expect(edges.map((edge) => edge.length)).toEqual([2, 2, 2]);
      const screw = ([a, b]: [Vec3, Vec3], [c, d]: [Vec3, Vec3]) => dot(cross(sub(b, a), sub(d, c)), sub(add(c, d), add(a, b))) * dot(sub(b, a), sub(d, c)) > 0;
      const turns = new Set([[0, 1], [0, 2], [1, 2]].map(([a, b]) => screw(edges[a!]!, edges[b!]!)));
      expect(turns.size).toBe(1);
      hands.set(built.meta.smiles, new Set([...(hands.get(built.meta.smiles) ?? []), ...turns]));
    }
    expect([...hands.values()].map((turns) => [...turns]).sort()).toEqual([[false], [true]]);
  });
  it.each(["[NH2+]1CC[NH2+][Pt@SP3-2]1(Cl)Cl", "[NH2+]1CC[NH2+][Pt@SP2-2]1(Cl)Cl", "[NH3+][Pt@SP3-2]1(Cl)[Cl+][Pt@SP1-2]([NH3+])(Cl)[Cl+]1"])("%s: a label that cannot be is left aside", (text) => {
    const built = open(text);
    const rings = withMol(toRDKitStrict(built), (mol) => perceive(mol).rings);
    for (const i of atomsOf(built, "Pt")) {
      const ends = near(built, i);
      const seen = arms(built, i);
      const flat = unit(cross(seen[0]!, seen.find((arm) => Math.abs(dot(arm, seen[0]!)) < 0.9)!));
      for (const arm of seen) expect(Math.abs(dot(arm, flat))).toBeLessThan(0.15);
      ends.forEach((a, k) => ends.slice(k + 1).forEach((b, l) => {
        if (rings.some((ring) => ring.includes(a) && ring.includes(b))) expect(dot(seen[k]!, seen[k + 1 + l]!)).toBeGreaterThan(-0.3);
      }));
    }
    expect(open(built.meta.smiles).meta.smiles).toBe(built.meta.smiles);
  });
  it("unlike pieces have each their own shape", () => {
    const [trans, cis] = ["[NH3+][Pt@SP2-2]1([Cl])[Cl+][Pt@SP2-2]([NH3+])([Cl])[Cl+]1", "[NH3+][Pt@SP2-2]1([Cl])[Cl+][Pt@SP1-2]([NH3+])([Cl])[Cl+]1"];
    const both = open(`${trans}.${cis}.${trans}`);
    expect(both.meta.smiles.split(".").sort()).toEqual([trans, cis, trans].sort());
    const at = places(both);
    const nitrogens = atomsOf(both, "N");
    const apart = [0, 2, 4].map((k) => distance(at[nitrogens[k]!]!, at[nitrogens[k + 1]!]!));
    expect(Math.abs(apart[0]! - apart[2]!)).toBeLessThan(0.05);
    expect(apart[0]!).toBeGreaterThan(apart[1]! + 0.4);
  });
  it("many like ligands are named at once", () => {
    const name = open("[NH3+][Co-3]([NH3+])([NH3+])([NH3+])(Cl)CCCC[Co-3]([NH3+])([NH3+])([NH3+])([NH3+])Cl").meta.smiles;
    expect(open(name).meta.smiles).toBe(name);
    expect(name.match(/@OH/g)).toHaveLength(2);
  });
});
