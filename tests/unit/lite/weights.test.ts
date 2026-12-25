// @vitest-environment node
/** Molar masses from the periodic table's atomic weights, as the desktop engine has them (see
 * tests/unit/compute/test_descriptors_and_depiction.py). */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { parse } from "@/lite/engine/convert";
import { compute } from "@/lite/engine/descriptors";
import { loadEngine, readJson } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
beforeAll(loadEngine);

describe("molar mass", () => {
  it.each(readJson<[string, number][]>("tests/fixtures/weights.json"))("of %s", (smiles, mass) => {
    expect(compute(parse("smiles", smiles, { embed3d: false })[0]!)["molecularWeight"]!.value).toBeCloseTo(mass, 3);
  });
});
