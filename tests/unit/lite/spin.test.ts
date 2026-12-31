// @vitest-environment node
/**
 * How many electrons are unpaired in a molecule's ground state: the web edition counts them as the desktop does, on the ground
 * states of tests/fixtures/spins.json (see tests/unit/compute/test_spin.py).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { parse, toRDKitStrict, withExplicitHydrogens } from "@/lite/engine/convert";
import { compute } from "@/lite/engine/descriptors";
import { perceive, withMol } from "@/lite/engine/rdkit";
import { unpaired } from "@/lite/engine/spin";
import { SYMBOLS } from "@/lite/engine/tables.generated";
import { sanitize } from "@/lite/engine/validate";
import type { Molecule } from "@/ipc/schema";
import { loadEngine, readJson } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
beforeAll(loadEngine);

const SPINS = readJson("tests/fixtures/spins.json") as Record<string, [string, number][]>;
const IME = "CN1C=CN(C)[C]1";
const read = (smiles: string) => parse("smiles", smiles, { embed3d: false })[0]!;
const count = (m: Molecule) => withMol(toRDKitStrict(m), (mol) => unpaired(perceive(mol)));

/** The same molecule with every hydrogen an atom. */
function whole(m: Molecule): Molecule {
  const { atoms, bonds } = withExplicitHydrogens(m, withMol(toRDKitStrict(m), perceive));
  return {
    ...m,
    atoms: atoms.map((a, i) => ({ i, el: SYMBOLS[a.z]!, x: a.pos[0], y: a.pos[1], z: a.pos[2], charge: a.charge, isotope: a.isotope || null, hCount: 0 })),
    bonds: bonds.map((b, k) => ({ a: b.a, b: b.b, order: m.bonds[k]?.order ?? "single", stereo: "none" as const })),
  };
}

describe("unpaired electrons", () => {
  it.each(Object.keys(SPINS))("of known ground states: %s", (kind) => {
    const counted = SPINS[kind]!.map(([smiles]) => [smiles, count(read(smiles)), count(whole(read(smiles)))]);
    expect(counted).toEqual(SPINS[kind]!.map(([smiles, known]) => [smiles, known, known]));
  });

  it.each([
    ["[CH3]", [["RADICAL", 1]]], ["[CH2]", [["RADICAL", 2]]], ["[CH]", [["RADICAL", 1]]], ["[N]", [["RADICAL", 3]]], ["[C]", [["RADICAL", 2]]],
    [IME, [["LONE_PAIR", undefined]]], ["F[C]F", [["LONE_PAIR", undefined]]], ["Cl[Sn]Cl", [["LONE_PAIR", undefined]]], ["[BH]", [["LONE_PAIR", undefined]]],
    ["[CH2]C[CH2]", [["RADICAL", 1], ["RADICAL", 1]]], ["[O][O]", []], ["O=O", []], ["Cl[Fe](Cl)Cl", []], ["Cl[Cu]Cl", []], ["[C-]#[O+]", []], ["CCO", []],
  ])("are told from a lone pair by the check: %s", (smiles, words) => {
    const issues = sanitize(read(smiles)).issues.filter((i) => ["RADICAL", "LONE_PAIR", "UNDERSATURATED"].includes(i.code));
    expect(issues.map((i) => [i.code, i.params?.radicals])).toEqual(words);
  });

  it.each([["O=O", 2], ["CCO", 0], ["[CH3]", 1], [IME, 0], ["Cl[Fe](Cl)Cl", 5]])("are counted for the whole structure: %s", (smiles, electrons) => {
    expect(sanitize(read(smiles)).unpaired).toBe(electrons);
    expect(compute(read(smiles)).radicalElectrons).toMatchObject({ value: electrons });
  });

  it("are not counted in an invalid structure", () => {
    const pentavalent = read("CC(C)(C)C");
    pentavalent.atoms[1]!.hCount = 1;
    expect(sanitize(pentavalent)).toMatchObject({ valid: false, unpaired: null });
  });
});
