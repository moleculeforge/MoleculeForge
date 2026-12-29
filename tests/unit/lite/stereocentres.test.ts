// @vitest-environment node
/** Which atoms are stereocentres, and whether a molecule says which isomer it is (the same table as
 * tests/unit/compute/test_stereocentres.py). */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Molecule } from "@/ipc/schema";
import { annotate, canonicalSmiles, parse, write } from "@/lite/engine/convert";
import { compute } from "@/lite/engine/descriptors";
import { fromJson, rdkit, withMol, type JsonAtom, type RDMol } from "@/lite/engine/rdkit";
import { count, defining, possible, stated, structureOf, type Structure } from "@/lite/engine/stereocentres";
import { canonical, loadEngine, open, readJson, sketch } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
beforeAll(loadEngine);

const { stated: ROWS, "one name": NAMES, keys: KEYS } = readJson<{
  stated: [name: string, smiles: string, state: string, count: number][];
  "one name": [name: string, first: string, ...others: string[]][];
  keys: [name: string, smiles: string, key: string][];
}>("tests/fixtures/drawings.json");
const read = <T>(smiles: string, look: (mol: RDMol) => T) => withMol(rdkit().get_mol(smiles, JSON.stringify({ removeHs: false }))!, look);

/** The same molecule written from other atoms on. */
const written = (smiles: string): string[] =>
  read(smiles, (mol) => [0, 1, 2].map((k) => mol.get_smiles(JSON.stringify({ canonical: false, rootedAtAtom: (k * 3) % mol.get_num_atoms() }))));

describe("the stereocentres", () => {
  it.each(ROWS)("of %s", (_, smiles, state, number) => {
    for (const text of [smiles, ...written(smiles)]) {
      read(text, (mol) => {
        expect([stated(mol), count(mol)]).toEqual([state, number]);
        mol.add_hs_in_place();
        expect([stated(mol), count(mol)]).toEqual([state, number]);
      });
    }
  });

  const [DECALIN, ADAMANTANE] = ["C1CC[C@H]2CCCC[C@H]2C1", "C1C2CC3CC1CC(C2)C3"];
  const times = (n: number, smiles: string) => new Array<string>(n).fill(smiles);
  it.each([
    ["many molecules", [...times(300, DECALIN), ...times(300, ADAMANTANE), ...times(300, "O")].join("."), "defined", 600, 600],
    ["many molecules, one of them not stated", [...times(300, DECALIN), DECALIN.replaceAll("@", "")].join("."), "partial", 602, 600],
    ["a chain of rings", `C${"C1CCC(CC1)".repeat(60)}C`, "partial", 120, 0],
    ["a chain with cages", `C${"CC(C(=O)OC12CC3CC(C1)CC(C3)C2)".repeat(40)}C`, "partial", 40, 0],
    ["a chain with cages that are left- or right-handed", `C${"CC(C(=O)O[C@H]1C[C@H]2CC[C@]1(C)C2(C)C)".repeat(30)}C`, "partial", 120, 90],
    ["a chain of silicon", `C${"[SiH2]".repeat(80)}C`, "none", 0, 0],
  ])("of %s are found in time", (_, smiles, state, number, wedged) => {
    read(smiles, (mol) => {
      const start = performance.now();
      expect([stated(mol), count(mol), defining(structureOf(mol)).size]).toEqual([state, number, wedged]);
      expect(performance.now() - start).toBeLessThan(10_000); // 0.5 s
    });
  });

  it("of the cages in a long chain, too many to try each, keep what they state: the two isomers of a 5-hydroxy-2-adamantyl ester", () => {
    const names = ["[C@H]1", "[C@@H]1"].map((ester) => read(`C${`CC(C(=O)O${ester}[C@@H]2C[C@@H]3C[C@H]1C[C@@](O)(C3)C2)`.repeat(40)}C`, canonicalSmiles));
    expect(new Set(names).size).toBe(2);
  });

  it("have their numbers in the whole structure", () => {
    read("O.C1C2CC3CC1CC(C2)C3.C[C@H](N)C(=O)O.C[C@@H](O)CC.C[C@H](N)C(=O)O", (mol) => {
      const centres = (JSON.parse(mol.get_stereo_tags()) as { CIP_atoms: [number, string][] }).CIP_atoms.map(([i]) => i);
      expect(centres).toHaveLength(3);
      mol.add_hs_in_place();
      expect([...defining(structureOf(mol))].sort((p, q) => p - q)).toEqual(centres);
    });
  });

  it.each(["saxagliptin", "decalin, not stated", "ATP"])("are counted among the properties of %s", (name) => {
    const [, smiles, , number] = ROWS.find((row) => row[0] === name)!;
    expect((compute(sketch(smiles))["stereocenters"] as { value: number }).value).toBe(number);
  });
});

describe("the atoms that can be stereocentres", () => {
  /** What RDKit finds with the labels a molecule has. It names each centre R or S for that, which can take it 15 s for a cage. */
  function told(s: Structure): number[] {
    const was = rdkit().use_legacy_stereo_perception(false);
    try {
      return withMol(fromJson(s.atoms, s.bonds)!, (mol) => (JSON.parse(mol.get_stereo_tags()) as { CIP_atoms: [number, string][] }).CIP_atoms.map(([i]) => i));
    } finally {
      rdkit().use_legacy_stereo_perception(was);
    }
  }

  it.each([
    "CC(O)C(O)C(C)O", "OCC(O)C(O)C(O)CO", "OCC(O)C(O)C(O)C(O)CO", "CC(F)C(C(C)F)C(C)F", "CC(O)P(=O)(C)C(C)O", "CC(O)S(=O)C(C)O", "CC(O)CC(O)CC(C)O", // between two groups
    "CC(C=CC)C(O)C(C)C=CC", "CC(C=C(C)C)C(O)C(C)C=C(C)C", "CC(C1=CCCC1)C(O)C(C)C1=CCCC1", // that differ, or not, by a double bond too
    "OC1CCCC(O)C1O", "CC1CC(C)CC(C)C1", "CC1CCC(C)CC1", "OC1C(O)C(O)C1O", "CC1CC1C1CC1C", "CC1CC2(C1)CC(C)C2", "C1CCC2CCCCC2C1", "C1CC2CCC1C2", "OC1C2CCC1CC2", // in rings
    "CC1C(O)CC(=CC)CC1O", "CC1CCC(=C(C)C)CC1", "C1CC2CCC1C1CCC2C1",
  ])("are those RDKit finds, whichever labels it has: %s", (smiles) => {
    const bare = read(smiles, (mol) => structureOf(mol));
    const some = possible(bare).slice(0, 5);
    expect(possible(bare)).toEqual(told(bare));
    for (let k = 1; k < 3 ** some.length; k++) {
      const labels = new Map(some.map((i, n) => [i, (["", "cw", "ccw"] as const)[Math.floor(k / 3 ** n) % 3]!]));
      const text = withMol(fromJson(bare.atoms.map((a, i): JsonAtom => ({ ...a, chirality: labels.get(i) ?? "" })), bare.bonds)!, (mol) => mol.get_smiles());
      const labelled = read(text, (mol) => structureOf(mol)); // without those that say nothing
      expect([text, possible(labelled)]).toEqual([text, told(labelled)]);
    }
  });
});

describe("a molecule", () => {
  const again = (m: Molecule) => parse("mol", write("mol", [m]), { embed3d: false })[0]!;
  // A drawing has every double bond cis or trans: it cannot say that it is not stated.
  it.each(ROWS.filter(([name]) => !name.endsWith("one that is not stated")))("opened flat keeps what it states: %s", (_, smiles) => {
    const flat = sketch(smiles);
    expect([flat.meta.smiles, again(flat).meta.smiles]).toEqual([canonical(smiles), canonical(smiles)]);
    if (smiles.includes("@")) {
      expect(flat.meta.stereo).not.toBe("none");
      expect(again(flat).meta.stereo).toBe(flat.meta.stereo);
    }
  });

  it.each(NAMES.map(([name, ...texts]) => ({ name, texts })))("has one SMILES wherever it comes from: $name", ({ texts }) => {
    for (const text of texts) {
      const [built, flat] = [open(text), sketch(text)];
      const reopened = [built, flat].map((m) => parse("mol", write("mol", [m]))[0]!);
      const names = [...[built, flat, ...reopened].map((m) => m.meta.smiles), ...write("smiles", [built, flat]).trim().split(/\s+/)];
      expect(new Set(names)).toEqual(new Set([canonical(texts[0]!)]));
    }
  });

  it.each(KEYS)("has the InChIKey of PubChem: %s", (_, smiles, key) => {
    const [built, flat] = [open(smiles), sketch(smiles)];
    const again = [built, flat].map((m) => parse("mol", write("mol", [m]))[0]!);
    for (const { meta } of [built, flat, ...again, annotate(built)]) expect([meta.inchikey, rdkit().get_inchikey_for_inchi(meta.inchi)]).toEqual([key, key]);
  });

  const OPEN = ["CCC(C)O", "CC=CC", "CC1CN1C", "C1CCC2CCCCC2C1", "C1=CC=CC=CC=C1"];
  // An allene has two hands, for which a SMILES of RDKit has no label.
  it.each([...OPEN, "CC=C=CC", "CC=C=C=CC", "CP(C)(=O)c1ccccc1", "[2H][13CH2]O", "[Na+].[Cl-]", "O=C=O"])("has a SMILES and an InChI that state the same: %s", (smiles) => {
    for (const [m, built] of [[open(smiles), true], [sketch(smiles), false]] as const) {
      const [inchi, key] = read(m.meta.smiles, (mol) => [mol.get_inchi(), rdkit().get_inchikey_for_inchi(mol.get_inchi())]);
      expect([m.meta.inchi, m.meta.inchikey]).toEqual([inchi, key]);
      if (built || !OPEN.includes(smiles) || !smiles.includes("=")) expect(write("inchi", [m])).toBe(`${inchi}\n`); // drawn, a double bond is cis or trans
      expect(m.meta.smiles === canonical(smiles)).toBe(!(built && OPEN.includes(smiles)));
    }
  });

  it.each(OPEN)("is described as it was built where its text leaves that open: %s", (smiles) => {
    const { meta } = open(smiles);
    expect(meta.smiles).not.toBe(canonical(smiles));
    expect({ ...annotate(open(smiles)).meta, created: "" }).toEqual({ ...meta, created: "" });
    expect(meta.stereo).not.toBe("defined");
  });

  it("keeps labels that no cage can have together, and is refused in 3D for them", () => {
    const impossible = "CC1(C)[C@@H]2CC[C@]1(C)C(=O)C2";
    expect(sketch(impossible).meta.smiles).toBe(impossible);
    expect(() => open(impossible)).toThrow(expect.objectContaining({ data: { code: "EMBED_STEREO_FAILED" } }));
  });

  it.each([
    ["CCO[P@](=O)(O)OC", "CCOP(=O)(O)OC"],
    ["CCO[P@@](=O)([O-])OC", "CCOP(=O)([O-])OC"],
    ["C[P@](=O)(O)c1ccccc1", "CP(=O)(O)c1ccccc1"],
    ["O=[S@](O)c1ccccc1", "O=S(O)c1ccccc1"],
  ])("has no label where a proton moves: %s", (labelled, plain) => {
    for (const m of [open(labelled), sketch(labelled)]) expect([m.meta.smiles, m.meta.stereo]).toEqual([canonical(plain), "none"]);
  });

  it.each(["CCO[P@](=S)(O)OC", "CCO[P@](=[18O])(O)OC", "CC[S@](C)=O"])("keeps its label where the two differ, or are different isotopes: %s", (smiles) => {
    const m = open(smiles);
    expect([m.meta.smiles, m.meta.stereo]).toEqual([canonical(smiles), "defined"]);
  });
});
