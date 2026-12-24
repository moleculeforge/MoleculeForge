/** T11/T18: what the studio works out for itself — answers, hints, advice and the guide. */
import { describe, expect, it } from "vitest";
import { catalog, structureOf } from "@/game/lib/chem";
import { adviceFor } from "@/game/mascot/coach";
import { answered, type Draft, EMPTY_DRAFT, proAnswer, puzzleSolved, readNumber, visualAnswer } from "@/game/studio/answers";
import { guideStep } from "@/game/studio/guide";
import { HINT_LEVELS, hintFor, suggestion } from "@/game/studio/hints";
import { askedFor, liveFacts } from "@/game/studio/live";
import { analyze } from "@shared/canonical.ts";
import { calcFacts, proFields, visualPassed } from "@shared/calculations.ts";
import { validateMolecule } from "@shared/precision.ts";

const facts = (key: string) => {
  const entry = catalog.get(key)!;
  return calcFacts(analyze(structureOf(key)!), { dipole: entry.dipole ?? 0, ...(entry.measured === undefined ? {} : { measured: entry.measured }) });
};
const draft = (over: Partial<Draft>): Draft => ({ ...EMPTY_DRAFT, ...over });

describe("reading a number the way people type it", () => {
  it.each([
    ["18.015", "en", 1, 18.015],
    ["18,015", "th", 1, 18.015],
    [" 1 234.5 ", "en", 1000, 1234.5],
    ["1,234.5", "en", 1000, 1234.5],
    ["1.234,5", "de", 1000, 1234.5],
    ["−2", "en", 1, -2],
    ["-2", "en", 1, -2],
    ["18,015", "en", 18, 18.015],
    ["18,015", "en", 18000, 18015],
    ["4", "en", 1, 4],
  ])("reads %s in %s as %d", (text, lng, like, value) => {
    expect(readNumber(text, lng, like)).toBe(value);
  });

  it("gives nothing for what is not a number, or for groups that are not thousands", () => {
    for (const text of ["", " ", "about ten", "1,23,456", "12..5", "--3"]) expect(readNumber(text, "en")).toBeUndefined();
  });

  it("takes the reading nearest the size asked for, so a comma never costs a right answer", () => {
    expect(readNumber("1,500", "en", 1500)).toBe(1500);
    expect(readNumber("1,500", "en", 1.5)).toBe(1.5);
  });
});

describe("the answer a player hands in", () => {
  it("passes the puzzle of each topic when it is right, and fails it when it is not", () => {
    const cases: [string, Partial<Draft>, Partial<Draft>][] = [
      ["water", { pull: "O", polar: true }, { pull: "H", polar: true }],
      ["nitric-acid", { charge: facts("nitric-acid").charge.value }, { charge: facts("nitric-acid").charge.value + 1 }],
      ["benzene", { rings: 1, extra: 3 }, { rings: 1, extra: 2 }],
      ["acetic-acid", { counts: facts("acetic-acid").composition }, { counts: { C: 1, H: 3 } }],
      ["methanol", { counts: Object.fromEntries((facts("methanol").census ?? []).map((b) => [b.key, b.count])) }, { counts: { "C-H": 1 } }],
    ];
    for (const [key, right, wrong] of cases) {
      const f = facts(key);
      expect(puzzleSolved(f, draft(right)), `${key} right`).toBe(true);
      expect(puzzleSolved(f, draft(wrong)), `${key} wrong`).toBe(false);
      expect(visualPassed(f, visualAnswer(f, draft(right))), `${key} referee`).toBe(true);
    }
  });

  it("sends the numbers of the formula mode as numbers, in any language", () => {
    const f = facts("water");
    const answer = proAnswer(f, draft({ fields: { molarMassAnswer: "18,015" }, polar: true }), "th");
    expect(answer).toMatchObject({ mode: "PRO_FORMULA", molarMassAnswer: 18.015, isPolarAnswer: true });
    expect(proFields(f)).toEqual(["molarMassAnswer", "isPolarAnswer"]);
  });

  it("knows an empty form from a wrong answer", () => {
    const f = facts("benzene");
    expect(answered(f, EMPTY_DRAFT, true, "en")).toBe(false);
    expect(answered(f, draft({ fields: { molarMassAnswer: "78.11", unsaturationAnswer: "4" }, polar: false }), true, "en")).toBe(true);
    const polarity = facts("water");
    expect(answered(polarity, EMPTY_DRAFT, false, "en")).toBe(false);
    expect(answered(polarity, draft({ pull: "O", polar: true }), false, "en")).toBe(true);
  });
});

describe("the drawer while a calculation is open", () => {
  it("hides exactly the facts the question asks for, and nothing else", () => {
    const water = facts("water");
    expect([...askedFor(water, false)]).toEqual(["polarity"]);
    expect([...askedFor(water, true)].sort()).toEqual(["mass", "polarity"]);
    const benzene = facts("benzene");
    expect([...askedFor(benzene, false)].sort()).toEqual(["rings", "unsaturation"]);
    expect([...askedFor(benzene, true)].sort()).toEqual(["mass", "polarity", "rings", "unsaturation"]);
    const acid = facts("nitric-acid");
    expect([...askedFor(acid, false)]).toEqual(["charge"]);
    expect(askedFor(acid, false).has("mass")).toBe(false);
    const mass = facts("acetic-acid");
    expect([...askedFor(mass, false)]).toEqual(["mass"]);
  });
});

describe("what the drawing is worth as it grows", () => {
  it("names the molecule's formula, charge, rings and ions", () => {
    const salt = liveFacts(analyze(structureOf("sodium-chloride")!));
    expect(salt.ionic).toBe(true);
    expect(salt.polar).toBe(true);
    expect(salt.charge).toBe(0);
    const benzene = liveFacts(analyze(structureOf("benzene")!));
    expect(benzene.formula).toBe("C6H6");
    expect(benzene.rings).toBe(1);
    expect(benzene.aromatic).toBe(1);
    expect(benzene.unsaturation).toBe(4);
    expect(benzene.polar).toBe(false);
  });

  it("takes the catalogue's measured dipole where bond arrows alone mislead", () => {
    const ammonia = liveFacts(analyze(structureOf("ammonia")!));
    expect(ammonia.measured).toBe(catalog.get("ammonia")!.measured ?? null);
    expect(ammonia.polar).toBe(true);
  });
});

describe("hints", () => {
  it("gives three, each saying more than the last", () => {
    const entry = catalog.get("caffeine")!;
    const kinds = Array.from({ length: HINT_LEVELS }, (_v, i) => hintFor(entry, i + 1).kind);
    expect(kinds).toEqual(["groups", "shape", "blueprint"]);
    const shape = hintFor(entry, 2);
    expect(shape.kind === "shape" && shape.rings).toBe(entry.rings);
  });

  it("suggests a molecule that still fits what is drawn, and prefers a new one", () => {
    const empty = suggestion({ atoms: [], bonds: [] }, new Set());
    expect(empty.band).toBe(1);
    // Two carbons and an oxygen on the bench: whatever is suggested must still have room for them.
    const started = { atoms: [0, 1].map((i) => ({ z: 6, charge: 0, pos: [1.5 * i, 0, 0] as [number, number, number] })).concat([{ z: 8, charge: 0, pos: [3, 0, 0] }]), bonds: [{ a: 0, b: 1, order: 1 }, { a: 1, b: 2, order: 1 }] };
    const next = suggestion(started, new Set());
    const counts = (z: number) => structureOf(next.key)!.atoms.filter((a) => a.z === z).length;
    expect(counts(6)).toBeGreaterThanOrEqual(2);
    expect(counts(8)).toBeGreaterThanOrEqual(1);
    expect(suggestion(started, new Set([next.key])).key).not.toBe(next.key);
  });
});

describe("Orbit's advice", () => {
  const adviceOn = (snapshot: Parameters<typeof validateMolecule>[0], target: string | null) =>
    adviceFor(validateMolecule(snapshot), analyze(snapshot), snapshot, target ? { entry: catalog.get(target)!, structure: structureOf(target)! } : null);

  it("says what is wrong with the drawing before anything else", () => {
    const tooMany = { atoms: [{ z: 6, charge: 0, pos: [0, 0, 0] as const }, ...Array.from({ length: 5 }, (_v, i) => ({ z: 1, charge: 0, pos: [1.1 * Math.cos(i), 1.1 * Math.sin(i), 0] as const }))], bonds: Array.from({ length: 5 }, (_v, i) => ({ a: 0, b: i + 1, order: 1 })) };
    expect(adviceOn(tooMany, null).key).toBe("OCTET_EXCEEDED");
  });

  it("says what is still missing when a target is set, and cheers a finished one", () => {
    const half = { atoms: [{ z: 6, charge: 0, pos: [0, 0, 0] as const }], bonds: [] };
    const missing = adviceOn(half, "ethanol");
    expect(missing.key).toBe("stillToAdd");
    expect(missing.params).toMatchObject({ list: expect.any(String) });
    expect(adviceOn(structureOf("ethanol")!, "ethanol").key).toBe("ready");
  });
});

describe("the first thirty seconds", () => {
  it("leads from an empty bench to water, one step at a time", () => {
    expect(guideStep("draw", [], 0, null)).toBe("place");
    expect(guideStep("draw", [{ el: "O" }], 0, null)).toBe("pickH");
    expect(guideStep("draw", [{ el: "O" }], 0, "H")).toBe("first");
    expect(guideStep("draw", [{ el: "O" }, { el: "H" }], 1, "H")).toBe("second");
    expect(guideStep("draw", [{ el: "O" }, { el: "H" }, { el: "H" }], 2, "H")).toBe("synthesize");
    expect(guideStep("calc", [{ el: "O" }, { el: "H" }, { el: "H" }], 2, null)).toBe("pull");
    expect(guideStep("victory", [], 0, null)).toBeNull();
  });
});
