// @vitest-environment node
/**
 * Audit loop 57, the web edition: which 3D form a molecule opens in, and the lengths of its bonds (ui/src/lite/engine/
 * conformers.ts, generate.ts, embed.ts). The desktop's counterparts are test_conformers.py and test_uff.py.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Molecule } from "@/ipc/schema";
import { flatLonePairs, formsOf, lonePairs, rotors, turnBonds, turnsOf, type Form, type Rotor } from "@/lite/engine/conformers";
import { drawingOf } from "@/lite/engine/convert";
import { formsCompared } from "@/lite/engine/generate";
import { bondReference } from "@/lite/engine/reference";
import { typicalLengths } from "@/lite/engine/shapes";
import { distance, dot, sub, unit, type Vec3 } from "@/lite/engine/vectors";
import { anglesAt, atomsOf, energy, lengths, loadEngine, lonePair, mean, near, open, places, readJson, turn } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
beforeAll(loadEngine);

type Measured = [smiles: string, a: string, b: string, order: string, length: number];
const MEASURED = readJson<{ bonds: Measured[] }>("tests/fixtures/measured-bonds.json").bonds;

describe("bond lengths", () => {
  it.each(MEASURED)("%s has its %s–%s bonds as measured", (smiles, a, b, order, length) => {
    expect(Math.abs(mean(lengths(open(smiles), a, b, order)) - length)).toBeLessThan(0.045);
  });
  it("the table is near them on average", () => {
    const off = MEASURED.map(([smiles, a, b, order, length]) => {
      const m = open(smiles);
      const { drawing: d } = drawingOf(m);
      const kind = [a, b].sort().join();
      const k = d.bonds.findIndex((x) => [m.atoms[x.a]!.el, m.atoms[x.b]!.el].sort().join() === kind && (x.order === 2) === (order === "double"));
      return Math.abs(typicalLengths(d, d.bonds)[k]! - length);
    });
    expect(mean(off)).toBeLessThan(0.012);
  });
  it("a boron with four neighbours has longer ones", () => {
    for (const [smiles, a, b, length] of [["F[B-](F)(F)F", "B", "F", 1.39], ["O[B-](O)(O)O", "B", "O", 1.47], ["[BH3-][NH3+]", "B", "N", 1.6], ["C[B-](C)(C)C", "B", "C", 1.62]] as const) {
      for (const found of lengths(open(smiles), a, b)) expect(Math.abs(found - length), smiles).toBeLessThan(0.03);
    }
    expect(bondReference("F", "B", "single").typical).toBe(1.32);
    expect(bondReference("F", "B", "single", { onBoron: 4 }).typical).toBe(1.39);
  });
});

/** The largest turn, from flat, of what sits on an oxygen, nitrogen or sulfur beside a boron. */
function outOfPlane(m: Molecule): number {
  const at = places(m);
  let worst = 0;
  for (const boron of atomsOf(m, "B")) for (const x of near(m, boron)) {
    if (near(m, boron).length !== 3 || !["O", "N", "S"].includes(m.atoms[x]!.el)) continue;
    for (const end of near(m, x)) for (const other of near(m, boron)) {
      if (end === boron || other === x) continue;
      const t = Math.abs(turn(at[end]!, at[x]!, at[boron]!, at[other]!));
      worst = Math.max(worst, Math.min(t, 180 - t));
    }
  }
  return worst;
}

describe("boron", () => {
  it.each([
    ["boric acid", "OB(O)O"], ["trimethyl borate", "COB(OC)OC"], ["phenylboronic acid", "OB(O)c1ccccc1"], ["vinylboronic acid", "C=CB(O)O"], ["aminoborane", "NB"], ["triaminoborane", "NB(N)N"],
    ["borazine", "B1NBNBN1"], ["boroxine", "CB1OB(C)OB(C)O1"], ["methylthioborane", "CSB(C)C"], ["dimethylaminodichloroborane", "CN(C)B(Cl)Cl"],
  ])("the lone pairs beside that of %s lie flat with it", (_, smiles) => {
    expect(outOfPlane(open(smiles))).toBeLessThan(12);
  });
  it.each(["OB(O)c1ccccc1", "CB(O)O", "C=CB(O)O"])("%s has one O–H turned in and one out", (smiles) => {
    const m = open(smiles);
    const at = places(m);
    const boron = atomsOf(m, "B")[0]!;
    const oxygens = near(m, boron).filter((i) => m.atoms[i]!.el === "O");
    const turns = oxygens.map((o) => Math.abs(turn(at[near(m, o).find((h) => h !== boron)!]!, at[o]!, at[boron]!, at[oxygens.find((x) => x !== o)!]!)));
    expect(Math.min(...turns)).toBeLessThan(12);
    expect(Math.max(...turns)).toBeGreaterThan(168);
  });
  it("no two O–H groups of boric acid point at each other", () => {
    const m = open("OB(O)O");
    expect(lonePairs(drawingOf(m).drawing, places(m))).toBeLessThan(0.1);
  });
  it("2-methoxyphenylboronic acid holds a hydrogen to its methoxy oxygen", () => {
    const m = open("COc1ccccc1B(O)O");
    const at = places(m);
    const acid = atomsOf(m, "H").filter((h) => m.atoms[near(m, h)[0]!]!.el === "O");
    expect(Math.min(...acid.map((h) => distance(at[h]!, at[1]!)))).toBeLessThan(2.6);
  });
  it("only lone pairs beside three neighbours count", () => {
    const flat = (smiles: string) => {
      const { drawing: d } = drawingOf(open(smiles));
      return [...flatLonePairs(d, d.hybrid)].map((i) => d.z[i]);
    };
    expect(flat("COB(OC)N(C)C").sort()).toEqual([7, 8, 8]);
    expect(flat("O[B-](O)(O)O")).toEqual([]);
    expect(flat("CCO")).toEqual([]);
  });
});

describe("two nitrogen atoms in a row", () => {
  it.each(["NN", "CNN", "CN(C)N", "CNNC", "CN(C)N(C)C", "NNc1ccccc1", "C1CCNNC1", "C1CCN(N)CC1"])("%s has their lone pairs at right angles", (smiles) => {
    const m = open(smiles);
    const at = places(m);
    const [a, b] = m.bonds.filter((x) => m.atoms[x.a]!.el === "N" && m.atoms[x.b]!.el === "N").map((x) => [x.a, x.b])[0]! as [number, number];
    const axis = unit(sub(at[b]!, at[a]!));
    expect(Math.abs(dot(lonePair(m, a, axis), lonePair(m, b, axis)))).toBeLessThan(0.55); // 57° to 123°
  });
});

describe("elements MMFF94 does not know", () => {
  const LIGHTER = { Se: 16, Te: 16, Ge: 14, Sn: 14, As: 15 };
  it.each([
    ["C[Se][Se]C", "CSSC"], ["C[Se]CCO", "CSCCO"], ["N[C@@H](C[SeH])C(=O)O", "N[C@@H](CS)C(=O)O"], ["OCC[Sn](C)(C)C", "OCC[Si](C)(C)C"], ["NCC[Se]CCN", "NCCSCCN"], ["OCC[Ge](C)(C)C", "OCC[Si](C)(C)C"],
    ["C[As](C)CC(=O)O", "CP(C)CC(=O)O"], ["OC(=O)C[Se]CC(=O)O", "OC(=O)CSCC(=O)O"],
  ])("%s opens in a form as low as that of %s", (heavy, light) => {
    expect(Math.abs(energy(open(heavy), LIGHTER) - energy(open(light)))).toBeLessThan(0.6);
  });
  it.each(["OB(O)c1ccc(cc1)C(=O)O", "C[Se]CC(=O)O", "C[Ge](C)(C)CCC(=O)O", "C[As](C)CCC(=O)O", "C[Sn](C)(C)CCC(=O)O"])("the acid of %s has its hydrogen beside the C=O", (smiles) => {
    const m = open(smiles);
    const at = places(m);
    const carbon = atomsOf(m, "C").find((c) => near(m, c).filter((i) => m.atoms[i]!.el === "O").length === 2)!;
    const [to, on] = near(m, carbon).filter((i) => m.atoms[i]!.el === "O").sort((p, q) => near(m, p).length - near(m, q).length) as [number, number];
    expect(Math.abs(turn(at[to]!, at[carbon]!, at[on]!, at[near(m, on).find((i) => i !== carbon)!]!))).toBeLessThan(20);
  });
  it("angles are their own: 96° at selenium, 94° at tellurium", () => {
    expect(Math.abs(anglesAt(open("C[Se]C"), "Se")[0]! - 96)).toBeLessThan(4);
    expect(Math.abs(anglesAt(open("C[Te]C"), "Te")[0]! - 94)).toBeLessThan(4);
  });
  it("a hand stays what it is", () => {
    for (const smiles of ["C[As@](CC)c1ccccc1", "C[As@@](CC)c1ccccc1", "C[Ge@](F)(Cl)Br", "C[Se@](=O)CC", "C[Sn@@](F)(Cl)CC"]) {
      const m = open(smiles);
      expect(open(m.meta.smiles).meta.smiles, smiles).toBe(m.meta.smiles);
      expect(m.meta.smiles, smiles).toMatch(/@/);
    }
  });
});

describe("bonds that turn", () => {
  const list = (smiles: string) => {
    const m = open(smiles);
    const { drawing: d } = drawingOf(m);
    return rotors(d, d.hybrid).map((r) => ({ bond: r.ends.map((i) => m.atoms[i]!.el).join(""), degrees: r.degrees }));
  };
  it("are the single ones outside rings whose ends are not all alike", () => {
    expect(list("CCO")).toEqual([{ bond: "CO", degrees: [120, 240] }]);
    expect(list("CC(C)(C)C(F)(F)F")).toEqual([]);
    expect(list("CCCC")).toHaveLength(1);
    expect(list("C1CCCCC1")).toEqual([]);
    expect(list("CC#CC")).toEqual([]);
    expect(list("c1ccccc1-c1ccccc1")).toEqual([{ bond: "CC", degrees: [180] }]);
    expect(list("OB(O)O")).toEqual([1, 2, 3].map(() => ({ bond: "OB", degrees: [180] })).map((x, k) => (k ? { ...x, bond: "BO" } : x)));
  });
  it("are also double ones to sulfur and phosphorus that no text has a label for", () => {
    const turned = (smiles: string) => list(smiles).map(({ bond, degrees }) => `${[...bond].sort().join("")} ${degrees}`).sort();
    expect(turned("CN=S=NC")).toEqual(["NS 180", "NS 180"]);
    expect(turned("CC=S=O")).toEqual(["CS 180"]);
    expect(turned("CN=S(C)(C)=O")).toEqual(["NS 120,240"]);
    expect(turned("CC=P(C)(C)CC")).toEqual(["CP 120,240", "CP 120,240"]);
    // Two isomers each, or nothing to turn.
    for (const smiles of ["C/C=C/C", "C/C=N/C", "C/N=N/C", "C/P=N/C", "C/P=P/C", "CC(C)=S", "CS(C)(=O)=O", "O=S=O"]) expect(turned(smiles), smiles).toEqual([]);
  });
  it("are turned until no turn leads lower, and no more often than allowed", () => {
    const [a, b]: [Rotor, Rotor] = [{ ends: [0, 1], beyond: [2, 3, 4], degrees: [120, 240] }, { ends: [2, 3], beyond: [4], degrees: [120, 240] }];
    const start: Vec3[] = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [2, 1, 0], [2, 1, 1]];
    let asked = 0;
    const wanted = (at: Vec3[]): Form => {
      asked += 1;
      const twist = turn(at[1]!, at[2]!, at[3]!, at[4]!);
      return { at, energy: 3 + Math.cos((twist * Math.PI) / 180) };
    };
    const first = { ...wanted(start) };
    asked = 0;
    const best = turnBonds([a, b], first, wanted, 20);
    expect(best.energy).toBeLessThan(first.energy + 1e-9);
    expect(asked).toBeLessThanOrEqual(20);
    asked = 0;
    turnBonds([a, b], first, (at) => (asked += 1, { at, energy: 9 }), 3);
    expect(asked).toBe(3);
    expect(turnBonds([a, b], first, wanted, 0)).toBe(first);
  });
  it("as many forms are made by turning as by chance, and the report says of how many the lowest is", () => {
    expect([formsOf(20), turnsOf(20), formsOf(60), turnsOf(60), formsOf(200), turnsOf(200)]).toEqual([20, 20, 3, 3, 1, 0]);
    expect(formsCompared(drawingOf(open("CCCCCC")).drawing)).toBe(40);
    expect(formsCompared(drawingOf(open("[Na+].[Cl-]")).drawing)).toBe(1);
  });
});
