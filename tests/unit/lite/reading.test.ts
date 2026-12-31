// @vitest-environment node
/** MOL files with coordinates of their own: when they are taken for a structure in space, and very large cages. SMILES as they are typed. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { parse, write } from "@/lite/engine/convert";
import { rdkit, withMol } from "@/lite/engine/rdkit";
import { count } from "@/lite/engine/stereocentres";
import { distance, type Vec3 } from "@/lite/engine/vectors";
import { loadEngine, places, readJson } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
beforeAll(loadEngine);

type Bonds = [number, number][];
const SAYS = { "3D": "  program 01012601013D", "2D": "  program 01012601012D", nothing: "" };

function molfile(elements: string[], at: Vec3[], bonds: Bonds, says: string, v3000 = false): string {
  if (v3000) {
    return ["name", says, "", "  0  0  0     0  0            999 V3000", "M  V30 BEGIN CTAB", `M  V30 COUNTS ${at.length} ${bonds.length} 0 0 0`, "M  V30 BEGIN ATOM",
      ...at.map((p, i) => `M  V30 ${i + 1} ${elements[i]} ${p.map((x) => x.toFixed(4)).join(" ")} 0`), "M  V30 END ATOM", "M  V30 BEGIN BOND",
      ...bonds.map(([a, b], i) => `M  V30 ${i + 1} 1 ${a + 1} ${b + 1}`), "M  V30 END BOND", "M  V30 END CTAB", "M  END", ""].join("\n");
  }
  const column = (n: number) => String(n).padStart(3);
  return ["name", says, "", `${column(at.length)}${column(bonds.length)}  0  0  0  0  0  0  0  0999 V2000`,
    ...at.map((p, i) => `${p.map((x) => x.toFixed(4).padStart(10)).join("")} ${elements[i]!.padEnd(3)} 0  0  0  0  0  0  0  0  0  0  0  0`),
    ...bonds.map(([a, b]) => `${column(a + 1)}${column(b + 1)}  1  0`), "M  END", ""].join("\n");
}

describe("the coordinates of a MOL file", () => {
  // water, its second hydrogen in the plane of the page, out of it, and out of it by less than any program means
  const WATER = (z: number): Vec3[] => [[0, 0, 0], [0.98, 0, 0], [-0.27, z > 0.5 ? 0 : 0.94, z]];
  it.each(Object.keys(SAYS).flatMap((says) => [0, 0.94, 0.0008].flatMap((z) => [false, true].map((v3000) => ({ says: says as keyof typeof SAYS, z, v3000 })))))(
    "are kept where they are those of a structure: the file says $says, z = $z (V3000: $v3000)",
    ({ says, z, v3000 }) => {
      const kept = says === "3D" || z > 0.5;
      const [water] = parse("mol", molfile(["O", "H", "H"], WATER(z), [[0, 1], [0, 2]], SAYS[says], v3000));
      expect(water!.meta.stereo).toBe(kept ? "coordinates" : "none");
      expect(places(water!).every((p, i) => distance(p, WATER(z)[i]!) < 0.001)).toBe(kept);
      expect(water!.atoms).toHaveLength(3);
    },
  );
});

/** The carbon atoms of a diamond that are no farther from one of them than this (Å), and their bonds. */
function diamond(radius: number): { at: Vec3[]; bonds: Bonds } {
  const [A, cells] = [3.567, [-2, -1, 0, 1, 2]];
  const base = [[0, 0, 0], [0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]].flatMap(([x, y, z]) => [[x!, y!, z!], [x! + 0.25, y! + 0.25, z! + 0.25]]);
  const at = cells.flatMap((i) => cells.flatMap((j) => cells.flatMap((k) => base.map(([x, y, z]): Vec3 => [(x! + i) * A, (y! + j) * A, (z! + k) * A]))))
    .filter((p) => distance(p, [0, 0, 0]) <= radius);
  return { at, bonds: at.flatMap((p, i) => at.flatMap((q, k): Bonds => (k > i && distance(p, q) < 1.6 ? [[i, k]] : []))) };
}

describe("a nanodiamond without its hydrogens", () => {
  it.each([[3.6, 35], [5.1, 99], [6.2, 167]])("is opened as it is, and at once: %s Å", (radius, atoms) => {
    const { at, bonds } = diamond(radius);
    const text = molfile(at.map(() => "C"), at, bonds, SAYS.nothing);
    const start = performance.now();
    const [m] = parse("mol", text);
    expect(places(m!).every((p, i) => distance(p, at[i]!) < 0.001)).toBe(true);
    expect(m!.atoms).toHaveLength(atoms);
    withMol(rdkit().get_mol(text, JSON.stringify({ removeHs: false }))!, (mol) => expect(count(mol)).toBeGreaterThanOrEqual(0));
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});

describe("networks of rings", () => {
  // atoms of iron, each bonded to all others
  const crowd = (atoms: number) => {
    const at = Array.from({ length: atoms }, (_, i): Vec3 => [5 * Math.cos(i), 5 * Math.sin(i), i / 7]);
    const bonds = at.flatMap((_, i) => at.slice(i + 1).map((_, k): [number, number] => [i, i + 1 + k]));
    return { at, bonds, elements: at.map(() => "Fe") };
  };
  // a parallelogram of hexagons, as many across as deep
  const sheet = (cells: number) => {
    const index = (i: number, j: number, second: number) => 2 * (i * (cells + 1) + j) + second;
    const sites = Array.from({ length: (cells + 1) ** 2 }, (_, k) => [Math.floor(k / (cells + 1)), k % (cells + 1)] as const);
    const at = sites.flatMap(([i, j]): Vec3[] => [0, 1].map((second): Vec3 => [1.42 * (1.5 * i + second), 1.42 * Math.sqrt(3) * (j + i / 2), 0.01 * i]));
    const bonds = sites.flatMap(([i, j]): Bonds => [[index(i, j, 0), index(i, j, 1)], ...(i < cells ? [[index(i, j, 1), index(i + 1, j, 0)] as [number, number]] : []),
      ...(i < cells && j ? [[index(i, j, 1), index(i + 1, j - 1, 0)] as [number, number]] : [])]);
    return { at, bonds, elements: at.map(() => "C") };
  };
  const refused = (work: () => unknown) => {
    const start = performance.now();
    try {
      work();
    } catch (error) {
      expect(performance.now() - start).toBeLessThan(2_000);
      return (error as { data?: unknown }).data;
    }
    throw new Error("not refused");
  };

  it("too large for RDKit are refused before it looks for the rings: graphene, and atoms bonded to dozens of others", () => {
    const { at, bonds, elements } = sheet(40);
    // all 3,362 atoms but those at two of its edges and in two of its corners are in rings
    expect(refused(() => parse("mol", molfile(elements, at, bonds, SAYS["3D"], true)))).toEqual({ code: "TOO_MANY_RINGS", atomCount: 3278, rings: 1560, atomLimit: 10_000, limit: 1000 });
    const iron = crowd(40);
    const all = { code: "TOO_MANY_RINGS", atomCount: 40, rings: 741, atomLimit: 10_000, limit: 300 };
    expect(refused(() => parse("sdf", molfile(iron.elements, iron.at, iron.bonds, SAYS["3D"], false)))).toEqual(all);
    const smiles = iron.at.map((_, i) => `[Fe]${iron.bonds.map(([a, b], k) => (a === i || b === i ? `%(${k + 1})` : "")).join("")}`).join(".");
    expect(refused(() => parse("smiles", smiles, { embed3d: false }))).toEqual(all);
    const round = `C1${"C".repeat(9_999)}C1`;
    expect(refused(() => parse("smiles", round, { embed3d: false }))).toEqual({ code: "TOO_MANY_RINGS", atomCount: 10_001, rings: 1, atomLimit: 10_000, limit: 1000 });
  });

  it("of common sizes are opened, and many small ones are no large one", () => {
    const { at, bonds, elements } = sheet(15);
    expect(parse("mol", molfile(elements, at, bonds, SAYS["3D"], true))[0]!.atoms).toHaveLength(512);
    expect(parse("smiles", Array.from({ length: 400 }, () => "C1CC1").join("."), { embed3d: false })[0]!.atoms).toHaveLength(1200);
  });
});

describe("a SMILES typed on another keyboard or pasted from a page", () => {
  const { rows } = readJson<{ rows: [what: string, text: string, smiles: string | null, name: string][] }>("tests/fixtures/typed.json");
  it.each(rows)("%s", (_, text, smiles, name) => {
    const read = () => parse("smiles", text, { embed3d: false }).map((m) => [m.meta.smiles, m.name]);
    if (smiles === null) expect(read).toThrow("Could not parse SMILES");
    else expect(read()).toEqual([[smiles, name]]);
  });
});

describe("the title of an exported XYZ file", () => {
  // test_exports_round_trip.py has the same table for the desktop, which reads such files
  const { rows } = readJson<{ rows: [smiles: string, name: string, title: string][] }>("tests/fixtures/xyz-titles.json");
  it.each(rows)("of %s called %s is: %s", (smiles, name, title) => {
    const [m] = parse("smiles", smiles, { name });
    expect(write("xyz", [m!]).split("\n")[1]).toBe(title);
  });
});

describe("electrons left over at a bond", () => {
  // test_valences.py has the same for the desktop
  it.each([["[O][O]", 0, 1, 1.208], ["[S][S]", 0, 1, 1.889], ["[N]=[N]", 0, 1, 1.098], ["[C]=O", 0, 1, 1.128], ["CN=[C]", 1, 2, 1.166], ["[C]=NC1CCCCC1", 0, 1, 1.166]] as const)(
    "are part of it: %s", (smiles, a, b, known) => {
      const at = places(parse("smiles", smiles)[0]!);
      expect(Math.abs(distance(at[a]!, at[b]!) - known)).toBeLessThan(0.02);
    });
});
