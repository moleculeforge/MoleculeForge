// @vitest-environment node
/** Coordinates that are no structure, with atoms in one place or in one line, as in a file that has lost a column (the desktop's
 * test is tests/unit/compute/test_jumbled.py). In the web edition they ended in a bare "[object WebAssembly.Exception]", or a
 * sulfoxide with an atom in the place of its sulfur was called chemically invalid. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Molecule } from "@/ipc/schema";
import { annotate, parse, write } from "@/lite/engine/convert";
import { layout2d, wedges } from "@/lite/engine/depict";
import { quickRelax, repair } from "@/lite/engine/geometry";
import { properties } from "@/lite/engine/properties";
import { geometryIssues, validate } from "@/lite/engine/validate";
import { add, dot, folded, jumbled, scale, sub, unit, type Vec3 } from "@/lite/engine/vectors";
import { angle, atomsOf, job, loadEngine, minimised, near, open, places, readJson, sketch } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
beforeAll(loadEngine);

const MOLECULES: [string, string][] = [["isobutane", "CC(C)C"], ["acetic acid", "CC(=O)O"], ["cyclopropane", "C1CC1"], ["L-alanine", "C[C@H](N)C(=O)O"], ["trimethylphosphine", "CP(C)C"], ["ethyl methyl sulfoxide", "CCS(C)=O"]];
const WAYS = ["three atoms in one place", "every atom in one place", "one line"] as const;

const put = (m: Molecule, at: Vec3[]): Molecule => ({ ...m, atoms: m.atoms.map((a, i) => ({ ...a, x: at[i]![0], y: at[i]![1], z: at[i]![2] })) });
function jumble(m: Molecule, way: (typeof WAYS)[number]): Molecule {
  const at = places(m).map(([x, y, z]): Vec3 => [x + 1, y + 1, z + 1]);
  if (way === "three atoms in one place") return put(m, at.map((p, i) => (i === 1 || i === at.length - 1 ? at[0]! : p)));
  return put(m, at.map((_, i): Vec3 => (way === "one line" ? [1.2 * i, 0, 0.7] : [0.5, 0.5, 0.5])));
}

describe("which coordinates are no structure", () => {
  const ether = [{ a: 0, b: 1 }, { a: 1, b: 2 }];
  const bent = (degrees: number, far = 1.6): Vec3[] => [[1.4, 0, 0], [0, 0, 0], [far * Math.cos((degrees * Math.PI) / 180), far * Math.sin((degrees * Math.PI) / 180), 0]];

  it("two neighbours of an atom in the same direction from it, or one in its place", () => {
    expect(jumbled(ether, bent(11))).toBe(false);
    expect(jumbled(ether, bent(9))).toBe(true);
    expect(jumbled(ether, bent(180))).toBe(false);
    expect(jumbled(ether, [[0.1, 0, 0], [0, 0, 0], [-1.4, 0, 0]])).toBe(true);
  });
  it("two molecules in one place; RDKit has nothing against those", () => {
    const at: Vec3[] = [...bent(110), ...bent(110)];
    const two = [...ether, { a: 3, b: 4 }, { a: 4, b: 5 }];
    expect([jumbled(two, at), folded(two, at)]).toEqual([true, false]);
  });
  it("no complex, cage or small ring", () => {
    const shapes = readJson<Record<"chelates" | "sideOn", { rows: [string, string][] }>>("tests/fixtures/shapes.json");
    const real = ["C1CC1", "P12P3P1P23", "C1=CC1", "[Ni]1C=C1", "O=C=O", "[Na+].[Cl-]", "[He]", ...[...shapes.chelates.rows, ...shapes.sideOn.rows].map((row) => row[1])];
    expect(real.filter((smiles) => ((m) => jumbled(m.bonds, places(m)))(open(smiles)))).toEqual([]);
  });
});

describe.each(MOLECULES)("%s", (_, smiles) => {
  it.each(WAYS)("is built anew for a calculation: %s", async (way) => {
    const whole = open(smiles);
    const proper = await minimised(whole);
    for (const m of [jumble(whole, way), jumble(sketch(smiles), way)]) {
      const result = await minimised(m);
      expect(result.converged).toBe(true);
      expect(Math.abs(result.properties["potentialEnergy"]!.value - proper.properties["potentialEnergy"]!.value)).toBeLessThan(1.5); // another rotamer may be found
      expect(geometryIssues(result.geometry)).toEqual([]);
      const found = (await properties({ molecule: m, level: "fast", include: ["nocache"] } as never, job())) as { properties: Record<string, { value: unknown }> };
      expect(Object.values(found.properties).every(({ value }) => typeof value !== "number" || Number.isFinite(value))).toBe(true);
    }
  });

  it.each(WAYS)("can be checked, relaxed, repaired, drawn and saved: %s", async (way) => {
    for (const m of [jumble(open(smiles), way), jumble(sketch(smiles), way)]) {
      // A file with every atom in one place has no coordinates, which is no fault.
      const apart = new Set(places(m).map(String)).size > 1;
      expect(validate(m, [], [], true).issues.some((i) => i.code === "ATOMS_OVERLAP")).toBe(apart && way !== "one line");
      expect(geometryIssues(await quickRelax(m, job(), 300, true))).toEqual([]);
      const repaired = await repair(m, "none", "auto", job());
      expect(repaired["status"]).toBe("repaired");
      expect(geometryIssues(repaired["molecule"] as Molecule)).toEqual([]);
      const layout = layout2d(m);
      expect(layout).toHaveLength(m.atoms.length);
      expect(() => wedges(m, layout)).not.toThrow();
      for (const format of ["smiles", "inchi", "mol", "sdf", "xyz", "pdb"]) expect(write(format, [m]).length).toBeGreaterThan(0);
    }
  });
});

it("a hydrogen folded onto the bond beside it is put right where MMFF94 does not know the molecule either", async () => {
  const m = open("C[Hg]C");
  const [carbon, metal] = [0, atomsOf(m, "Hg")[0]!];
  const hydrogen = near(m, carbon).find((i) => i !== metal)!;
  const at = places(m);
  const along = unit(sub(at[metal]!, at[carbon]!));
  const aside = unit(sub(sub(at[hydrogen]!, at[carbon]!), scale(along, dot(sub(at[hydrogen]!, at[carbon]!), along))));
  const eight = (8 * Math.PI) / 180;
  at[hydrogen] = add(at[carbon]!, scale(add(scale(along, Math.cos(eight)), scale(aside, Math.sin(eight))), 1.09));
  const wrong = put(m, at);
  expect(geometryIssues(wrong)).toEqual([]); // no two atoms are too near each other
  const now = places(await quickRelax(wrong, job(), 300, true));
  expect(angle(now[hydrogen]!, now[carbon]!, now[metal]!)).toBeGreaterThan(100);
});

it("a sulfoxide with an atom in the place of its sulfur is one all the same, and is saved where it is", () => {
  const m = open("CC[S@](C)=O");
  const s = m.atoms.findIndex((a) => a.el === "S");
  const at = places(m);
  at[near(m, s)[0]!] = at[s]!;
  const wrong = put(m, at);
  expect(["CCS(C)=O", "CC[S@](C)=O", "CC[S@@](C)=O"]).toContain(annotate(wrong).meta.smiles);
  const saved = parse("mol", write("mol", [wrong]))[0]!;
  const away = saved.atoms.map((a, i) => Math.hypot(a.x - at[i]![0], a.y - at[i]![1], a.z - at[i]![2]));
  expect(Math.max(...away)).toBeLessThan(0.08);
});
