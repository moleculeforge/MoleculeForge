// @vitest-environment node
/** Structures of a hundred to many thousand atoms in the web edition: refused at once with the reason where there are too many,
 *  else built, relaxed, drawn, named and counted without keeping its only worker busy for minutes. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Molecule } from "@/ipc/schema";
import { annotate, LARGEST_BUILT, MAX_ATOMS, parse, toRDKitStrict, write } from "@/lite/engine/convert";
import { layout2d, wedges } from "@/lite/engine/depict";
import { compute, descriptorsOf } from "@/lite/engine/descriptors";
import type { RpcFailure } from "@/lite/engine/errors";
import { quickRelax } from "@/lite/engine/geometry";
import { loadRDKit, recoverFromTrap, withMol } from "@/lite/engine/rdkit";
import { validate } from "@/lite/engine/validate";
import { job, lengths, loadEngine, mean, nameOf } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
beforeAll(loadEngine);

/** What a text is refused with, and how many seconds that took. */
function refused(text: string): [data: unknown, seconds: number] {
  const started = performance.now();
  try {
    parse("smiles", text);
  } catch (error) {
    return [(error as RpcFailure).data, (performance.now() - started) / 1000];
  }
  throw new Error("it was opened");
}

/** A chain of carbon atoms wound around the y axis, in 3D coordinates. */
const helix = (carbons: number): Molecule => {
  const flat = parse("smiles", "C".repeat(carbons), { embed3d: false })[0]!;
  return { ...flat, atoms: flat.atoms.map((a, i) => ({ ...a, x: 2 * Math.cos(0.8 * i), y: 0.3 * i, z: 1.5 * Math.sin(0.8 * i) })) };
};
const spread = (values: number[]) => Math.max(...values) - Math.min(...values);

const PEPTIDE = `${"N[C@@H](C)C(=O)".repeat(20)}O`;
const CYCLOSPORIN = "CC[C@H]1C(=O)N(CC(=O)N([C@H](C(=O)N[C@H](C(=O)N([C@H](C(=O)N[C@H](C(=O)N[C@@H](C(=O)N([C@H](C(=O)N([C@H](C(=O)N([C@H](C(=O)N([C@H](C(=O)N1)[C@@H]([C@H](C)C/C=C/C)O)C)C(C)C)C)CC(C)C)C)CC(C)C)C)C)C)CC(C)C)C)C(C)C)CC(C)C)C)C";

describe("the size of a structure", () => {
  it("is at most what the app holds", () => {
    const [data, seconds] = refused(Array.from({ length: MAX_ATOMS + 1 }, () => "[Ar]").join("."));
    expect(data).toEqual({ code: "TOO_MANY_ATOMS", limit: MAX_ATOMS, atomCount: MAX_ATOMS + 1 });
    expect(seconds).toBeLessThan(5);
  });

  it("is at most what can be built, where there are no 3D coordinates", () => {
    for (const carbons of [333, 400, 19_000]) { // 1,001 atoms with those of hydrogen, and more than RDKit could follow
      const [data, seconds] = refused("C".repeat(carbons));
      expect(data).toEqual({ code: "TOO_LARGE_TO_BUILD", limit: LARGEST_BUILT });
      expect(seconds).toBeLessThan(2);
    }
    expect(parse("smiles", "C".repeat(400), { embed3d: false })[0]!.atoms).toHaveLength(400);
  });

  it("is at most 1,024 atoms for an InChI, those of hydrogen aside", () => {
    const flat = parse("smiles", "C".repeat(1025), { embed3d: false });
    expect(flat[0]!.meta.inchi || "").toBe("");
    expect(flat[0]!.meta.smiles).toBe("C".repeat(1025));
    let data: unknown;
    try {
      write("inchi", flat);
    } catch (error) {
      data = (error as RpcFailure).data;
    }
    expect(data).toEqual({ code: "INCHI_TOO_LARGE", limit: 1024 });
    // 350 carbon atoms and 702 of hydrogen
    const chain = parse("smiles", "C".repeat(350), { embed3d: false })[0]!;
    const n = chain.atoms.length;
    const caps = chain.atoms.flatMap((_, i) => Array.from({ length: i === 0 || i === n - 1 ? 3 : 2 }, () => i));
    const whole: Molecule = {
      ...chain,
      atoms: [...chain.atoms.map((a, i) => ({ ...a, x: 1.25 * i, y: i % 2, z: 0.1, hCount: 0 })), ...caps.map((c, k) => ({ i: n + k, el: "H", x: 1.25 * c, y: (c % 2) + (k % 2 ? 0.6 : -0.6), z: k % 2 ? 0.9 : -0.9, charge: 0, isotope: null, hCount: null }))],
      bonds: [...chain.bonds, ...caps.map((c, k) => ({ ...chain.bonds[0]!, a: c, b: n + k, order: "single" as const }))],
    };
    expect(whole.atoms).toHaveLength(1052);
    expect(annotate(whole).meta.inchi).toBe(chain.meta.inchi);
    expect(chain.meta.inchi).toMatch(/^InChI=1S\/C350H702\//);
  });
});

describe("a long chain", () => {
  // Following it fills the 64 KB of RDKit's own stack from some 500 atoms on, and what follows was written over its data.
  it.each([600, 1200])("of %i atoms leaves RDKit as it was", (carbons) => {
    const smiles = "C".repeat(carbons);
    const chain = parse("smiles", smiles, { embed3d: false })[0]!;
    expect(chain.atoms).toHaveLength(carbons);
    expect(chain.meta.smiles).toBe(smiles);
    expect(parse("sdf", write("sdf", [chain]), { embed3d: false })[0]!.meta.smiles).toBe(smiles);
    expect(parse("smiles", "C[C@H](N)C(=O)O", { embed3d: false })[0]!.meta).toMatchObject({ smiles: "C[C@H](N)C(=O)O", inchikey: "QNAYBMKLOCPYGJ-REOHCLBHSA-N" });
  });
});

describe("the stack RDKit is given", () => {
  // It has to end at a multiple of 16 bytes, and the memory RDKit hands out starts at one of 8: whether that is one of 16 as well
  // depends on the length of the program's path, in a browser on that of its language's name. Where it was not, RDKit wrote over
  // its own data: molecules came out as others, were refused, or had their atoms in the wrong places. These lengths make both.
  it.each([24, 32, 40, 48])("is where it can use it, started from a path of %i characters", async (length) => {
    const program = process.argv[1]!;
    process.argv[1] = "/".padEnd(length, "p");
    try {
      recoverFromTrap(new WebAssembly.RuntimeError()); // as after a crash: the next loadRDKit() starts a fresh one
      await loadRDKit();
    } finally {
      process.argv[1] = program;
    }
    expect(nameOf(parse("smiles", "C[C@@H](C(=O)O)N")[0]!)).toBe("C[C@H](N)C(=O)O");
    expect(nameOf(parse("smiles", "F[C@](Cl)(Br)I")[0]!)).toBe("F[C@](Cl)(Br)I");
    const sulfur = parse("smiles", "FS(F)(F)(F)(F)F")[0]!;
    expect(spread(lengths(sulfur, "S", "F"))).toBeLessThan(0.01);
    expect(layout2d(parse("smiles", "C".repeat(12), { embed3d: false })[0]!)).toHaveLength(12);
  });
});

describe("a large structure", () => {
  it("is drawn as it looks from its widest side, without wedges", () => {
    const chain = helix(501);
    const layout = layout2d(chain);
    expect(spread(layout.map((p) => p[0]!))).toBeCloseTo(0.3 * 500, 0);
    expect(spread(layout.map((p) => p[1]!))).toBeCloseTo(4, 1);
    expect(Math.abs(mean(layout.map((p) => p[0]!)))).toBeLessThan(1e-3);
    expect(wedges(chain, layout, false)).toEqual([]);
  });

  it.each([["a smaller one", () => helix(500)], ["a flat one", () => parse("smiles", "C".repeat(501), { embed3d: false })[0]!]])("unlike %s", (_, make) => {
    const molecule = make();
    const layout = layout2d(molecule);
    const drawn = molecule.bonds.map((b) => Math.hypot(layout[b.a]![0]! - layout[b.b]![0]!, layout[b.a]![1]! - layout[b.b]![1]!));
    expect(Math.min(...drawn)).toBeCloseTo(1, 1);
    expect(Math.max(...drawn)).toBeCloseTo(1, 1);
  });

  it("counts its stereocentres and rings whether or not its hydrogens are atoms", () => {
    const counts = (m: Molecule) => { const d = compute(m); return [d.stereocenters!.value, d.ringCount!.value, d.hBondDonors!.value]; };
    const sugar = parse("smiles", "OC[C@H]1O[C@@H](O)[C@H](O)[C@@H](O)[C@@H]1O");
    expect(counts(sugar[0]!)).toEqual([5, 1, 5]);
    expect(counts(parse("smiles", "OC[C@H]1O[C@@H](O)[C@H](O)[C@@H](O)[C@@H]1O", { embed3d: false })[0]!)).toEqual([5, 1, 5]);
  });

  it("has the descriptors RDKit gives for all of it at once, though it is asked about parts", () => {
    const mixture = parse("smiles", [PEPTIDE, "CCc1ccccc1", ...Array<string>(480).fill("O")].join("."), { embed3d: false })[0]!;
    withMol(toRDKitStrict(mixture), (mol) => {
      const whole = JSON.parse(mol.get_descriptors()) as Record<string, number>;
      for (const [name, value] of Object.entries(descriptorsOf(mixture, mol))) expect(value, name).toBeCloseTo(whole[name]!, 6);
    });
  });

  it.each([["a peptide of 20 alanines", PEPTIDE, 203], ["cyclosporin, a ring of 33 atoms", CYCLOSPORIN, 196]])("opens as the isomer it is: %s", async (_, smiles, atoms) => {
    const molecule = parse("smiles", smiles)[0]!;
    expect(molecule.atoms).toHaveLength(atoms);
    const name = parse("smiles", smiles, { embed3d: false })[0]!.meta.smiles;
    expect(nameOf(molecule)).toBe(name);
    expect(validate(molecule, [], [], true).issues.filter((i) => (i as { severity: string }).severity !== "info")).toEqual([]);
    // Bonds as the force field has them, though it is not minimised to the end: cyclosporin's longest amide bond is 1.402 Å there too.
    const carbonyls = new Set(molecule.bonds.filter((b) => b.order === "double").flatMap((b) => [b.a, b.b]));
    const [amide, amine] = [true, false].map((beside) => lengths({ ...molecule, bonds: molecule.bonds.filter((b) => (carbonyls.has(b.a) || carbonyls.has(b.b)) === beside) }, "C", "N"));
    for (const [found, from, to] of [[lengths(molecule, "C", "O", "double"), 1.21, 1.25], [amide!, 1.34, 1.41], [amine!, 1.43, 1.51], [lengths(molecule, "C", "C", "single"), 1.49, 1.6]] as const) {
      expect(Math.min(...found)).toBeGreaterThan(from);
      expect(Math.max(...found)).toBeLessThan(to);
    }
    const relaxed = await quickRelax(molecule, job(), 300, false);
    expect(nameOf(relaxed)).toBe(name);
    expect(relaxed.atoms).toHaveLength(atoms);
  });
});
