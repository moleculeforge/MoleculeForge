/** Scoring, calculations, submissions, seasons, handles and QR codes. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import jsQR from "jsqr";
import { ALBUMS } from "../../shared/src/albums.ts";
import { analyze } from "../../shared/src/canonical.ts";
import { ELEMENTS, elementByZ } from "../../shared/src/chemistryConstants.ts";
import { TOPICS, type CalcAnswer, calcFacts, proFields, proMistakes, visualPassed, workedSolution } from "../../shared/src/calculations.ts";
import { certificatePayload, parseCertificatePayload } from "../../shared/src/certificate.ts";
import { elementGap, mapAtoms, stereoDifferences } from "../../shared/src/compare.ts";
import { dist, dot, sub, unit, type Vec3 } from "../../shared/src/graph.ts";
import { fillHydrogens, flipDoubleBond, invertCentre, relaxSnapshot, screenAxes } from "../../shared/src/physics.ts";
import { detectGroups } from "../../shared/src/functionalGroups.ts";
import { checkHandle, cleanEmail, cleanText } from "../../shared/src/identity.ts";
import { clueCount, cluesFor, mysteryPool, mysteryTarget } from "../../shared/src/mystery.ts";
import { qrMatrix } from "../../shared/src/qr.ts";
import { QUESTS, questsDone } from "../../shared/src/quests.ts";
import { COSMETICS, divisionFor, frameFor, laureateStars, medalFor, ownedCosmetics, passTier } from "../../shared/src/rewards.ts";
import { bandOf, finalScore, heuristicBase, measure, minimumBuildMs, rankedDelta } from "../../shared/src/scoring.ts";
import { dayCodeAt, nextDayAt, nextSeasonCode, previousSeasonCode, seasonBounds, seasonCodeAt, seasonTheme } from "../../shared/src/seasons.ts";
import { MAX_ATOMS, encodeGraph, evaluateSubmission, identify, parseSubmission } from "../../shared/src/submission.ts";
import { build, catalog, draw, hashOf, known, shuffle, structures } from "./support.ts";

const context = { catalog, invalidRetries: 0, hintsUsed: 0, calcAttempts: 0 };
const request = (key: string, calculationSubmission: object = { mode: "SKIPPED" }, extra: object = {}) => ({
  gameMode: "RANKED_ARENA", challengeNonce: "nce_test_0001", ...encodeGraph(known(key)), calculationSubmission, invalidSubmitRetries: 0, hintsUsed: 0, ...extra,
});
const parsed = (raw: unknown) => {
  const r = parseSubmission(raw);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};
const proAnswer = (key: string): object => {
  const { facts } = identify(known(key), catalog);
  return { mode: "PRO_FORMULA", molarMassAnswer: facts.molarMass, isPolarAnswer: facts.polar, formalChargeAnswer: facts.charge.value, unsaturationAnswer: facts.unsaturation, enthalpyAnswer: facts.enthalpy, firstTryAttempt: true };
};

describe("the game's elements agree with the project's", () => {
  /** data/elements.json states every value with its uncertainty, unit and source; the workbench's masses come from it. */
  type Sourced = { value: number } | null;
  const reference = new Map<string, { atomicMass: Sourced; electronegativityPauling: Sourced }>(
    (JSON.parse(readFileSync(join(import.meta.dirname, "../../data/elements.json"), "utf8")).elements as
      { symbol: string; atomicMass: Sourced; electronegativityPauling: Sourced }[])
      .map((e) => [e.symbol, e]));
  const massOf = (symbol: string) => reference.get(symbol)?.atomicMass?.value ?? Number.NaN;

  it("rounds the same atomic masses for mental arithmetic, and uses the same electronegativities", () => {
    expect(ELEMENTS.length).toBe(28);
    for (const element of ELEMENTS) {
      expect(Math.abs(element.weight - massOf(element.symbol)), element.symbol).toBeLessThan(0.005);
      expect(String(element.weight).length, `${element.symbol} is short enough to write into a sum`).toBeLessThanOrEqual(7);
      const en = reference.get(element.symbol)!.electronegativityPauling;
      if (en) expect(element.en, element.symbol).toBeCloseTo(en.value, 2);
    }
  });

  it("accepts the molar mass that the workbench shows for every catalogue molecule", () => {
    for (const entry of catalog.entries) {
      const atoms = structures[entry.key]!.z.map((z) => elementByZ(z)!);
      const [shownByTheWorkbench, ownSum] = [atoms.reduce((sum, e) => sum + massOf(e.symbol), 0), atoms.reduce((sum, e) => sum + e.weight, 0)];
      expect(entry.mw, entry.key).toBeCloseTo(ownSum, 3);
      const { facts } = identify(known(entry.key), catalog);
      expect(proMistakes(facts, { mode: "PRO_FORMULA", molarMassAnswer: shownByTheWorkbench }), entry.key).not.toContain("molarMassAnswer");
    }
  });
});

describe("catalogue", () => {
  it("has 150–300 molecules in all ten bands, with bilingual names and facts", () => {
    expect(catalog.entries.length).toBeGreaterThanOrEqual(150);
    expect(catalog.entries.length).toBeLessThanOrEqual(300);
    expect(new Set(catalog.entries.map((e) => e.band)).size).toBe(10);
    for (const e of catalog.entries) {
      for (const text of [e.th, e.factTh]) expect(text, e.key).toMatch(/[\u0E00-\u0E7F]/);
      expect(e.band).toBe(bandOf(e.score));
      expect(e.iupac.length, e.key).toBeGreaterThan(0);
    }
  });
  it("facts do not give the name away, because the daily mystery shows them as clues", () => {
    for (const e of catalog.entries) {
      const words = [...e.en.toLowerCase().matchAll(/[a-z]{4,}/g)].map((m) => m[0]).filter((w) => !["acid", "trans", "core", "vitamin", "firefly"].includes(w));
      for (const w of [...words, e.key.replace(/-/g, " ")]) expect(e.factEn.toLowerCase().includes(w), `${e.key}: "${w}" in "${e.factEn}"`).toBe(false);
      const thai = e.th.replace(/\(.*\)/, "").replace(/^\(?[RS−+]\)?-/, "").trim();
      expect(e.factTh.includes(thai), `${e.key}: ${thai}`).toBe(false);
    }
  });
  it("shows molecules in their real shapes, metal rings and gases included", () => {
    const length = (key: string, x: number, y: number) => {
      const { atoms, bonds } = known(key);
      return bonds.filter((b) => [atoms[b.a]!.z, atoms[b.b]!.z].sort((p, q) => p - q).join() === `${x},${y}`).map((b) => dist(atoms[b.a]!.pos, atoms[b.b]!.pos));
    };
    // Measured lengths, Å. Drawn by a force field, nitrogen was 1.46 long and heme's iron stood 2.75 from one of its nitrogens.
    for (const [key, x, y, measured, within] of [
      ["nitrogen", 7, 7, 1.098, 0.02], ["carbon-dioxide", 6, 8, 1.16, 0.02], ["hydrogen-chloride", 1, 17, 1.275, 0.02], ["nitric-oxide", 7, 8, 1.154, 0.03],
      ["sulfur-dioxide", 8, 16, 1.431, 0.03], ["boron-trifluoride", 5, 9, 1.307, 0.03], ["heme-b", 7, 26, 2.0, 0.08], ["heme-c", 7, 26, 2.0, 0.08],
      ["b12-core", 7, 27, 1.89, 0.08], ["chlorophyll-a", 7, 12, 2.07, 0.12], ["cisplatin", 17, 78, 2.33, 0.02],
    ] as const) {
      const found = length(key, x, y);
      expect(found.length, key).toBeGreaterThan(0);
      for (const l of found) expect(Math.abs(l - measured), `${key} ${l.toFixed(2)}`).toBeLessThan(within);
    }
    // Nothing runs through anything else: the vitamin B12 core had a cyanide in a hydrogen.
    for (const e of catalog.entries) {
      const { atoms, bonds } = known(e.key);
      const bound = new Set(bonds.map((b) => `${Math.min(b.a, b.b)}-${Math.max(b.a, b.b)}`));
      for (let i = 0; i < atoms.length; i++) for (let j = i + 1; j < atoms.length; j++) if (!bound.has(`${i}-${j}`)) expect(dist(atoms[i]!.pos, atoms[j]!.pos), `${e.key} ${i} ${j}`).toBeGreaterThan(1.4);
    }
  });
  it("has eight albums of 78 different molecules", () => {
    expect(ALBUMS.map((a) => a.molecules.length)).toEqual([10, 10, 10, 8, 10, 10, 12, 8]);
    const all = ALBUMS.flatMap((a) => a.molecules);
    expect(new Set(all).size).toBe(78);
    for (const key of all) expect(catalog.get(key), key).toBeDefined();
    for (const key of ALBUMS[7]!.molecules) expect(catalog.get(key)!.band, key).toBeGreaterThanOrEqual(9);
    for (const a of ALBUMS) expect(Object.keys(COSMETICS)).toContain(a.reward);
  });
  it("quests name catalogue molecules and finish when they are found", () => {
    expect(QUESTS).toHaveLength(12);
    for (const q of QUESTS) for (const m of q.molecules) expect(catalog.get(m), m).toBeDefined();
    expect(questsDone(new Set(["water", "sodium-bicarbonate"]))).toEqual(["seedling"]);
    expect(questsDone(new Set(["ethyl-acetate"]))).toEqual(["candy"]);
    expect(questsDone(new Set(catalog.entries.map((e) => e.key)))).toHaveLength(12);
  });
});

describe("functional groups", () => {
  it.each([
    ["aspirin", { ESTER: 1, CARBOXYL: 1 }],
    ["formic-acid", { CARBOXYL: 1 }],
    ["carbonic-acid", {}],
    ["sodium-bicarbonate", {}],
    ["calcium-carbonate", {}],
    ["penicillin-g", { AMIDE: 2, CARBOXYL: 1 }],
    ["vanillin", { ALDEHYDE: 1, ETHER: 1, HYDROXYL: 1 }],
    ["tnt", { NITRO: 3 }],
    ["atp", { PHOSPHATE: 3, HYDROXYL: 2, ETHER: 1, AMINE: 1 }],
    ["cisplatin", { METAL_CHELATE: 1 }],
    ["cysteine", { THIOL: 1, AMINE: 1, CARBOXYL: 1 }],
    ["chloroform", { ORGANOHALIDE: 3 }],
    ["acetonitrile", { NITRILE: 1 }],
    ["benzene", {}],
  ])("%s", (key, groups) => expect(detectGroups(analyze(known(key))).counts).toEqual(groups));
  it("adds the special bonuses once", () => {
    const bonus = (key: string) => detectGroups(analyze(known(key))).bonus;
    expect(bonus("penicillin-g")).toBe(25); // strained four-membered lactam
    expect(bonus("paracetamol")).toBe(10);
    expect(bonus("phosphoric-acid")).toBe(15);
    expect(bonus("atp")).toBe(24); // P–O–P
    expect(bonus("tnt")).toBe(8);
    expect(bonus("sulfuric-acid")).toBe(12);
  });
  it("finds a disulfide", () => expect(detectGroups(analyze(build({ atoms: "C S S C", bonds: "0-1 1-2 2-3" }))).counts).toEqual({ THIOL: 1 }));
});

describe("hydrogens filled in", () => {
  /** From the front, from the side, from behind and below, and from nearly straight above. */
  const EYES: readonly Vec3[] = [[0, 0, 1], unit([1, 0.4, 0.8]), unit([-0.3, -0.5, -1]), unit([0.05, 1, 0.1])];
  const degrees = (u: Vec3, v: Vec3) => (Math.acos(dot(unit(u), unit(v))) * 180) / Math.PI;
  const onScreen = (v: Vec3, eye: Vec3): Vec3 => {
    const { right, up } = screenAxes(eye);
    return [dot(v, right), dot(v, up), 0];
  };

  it.each([["O", 2, 104.5], ["S", 2, 104.5], ["N", 3, 107], ["P", 3, 107], ["C", 4, 109.5], ["Si", 4, 109.5], ["F", 1, 0]])("round a lone %s: %d of them, at the right angle from the start, and each can be seen", (symbol, count, ideal) => {
    for (const eye of EYES) {
      const { atoms } = fillHydrogens(draw({ atoms: symbol, at: [[0.3, -0.2, 0.1]] }), eye);
      expect(atoms).toHaveLength(1 + count);
      const out = atoms.slice(1).map((h) => sub(h.pos, atoms[0]!.pos));
      const flat = [[0, 0, 0] as Vec3, ...out.map((v) => onScreen(v, eye))];
      out.forEach((u, i) => out.slice(i + 1).forEach((v) => expect(Math.abs(degrees(u, v) - ideal), `${symbol}: ${degrees(u, v).toFixed(1)}°`).toBeLessThan(6)));
      flat.forEach((p, i) => flat.slice(i + 1).forEach((q) => expect(dist(p, q), `${symbol} from ${eye.map((x) => x.toFixed(1))}`).toBeGreaterThan(0.45)));
    }
  });

  it("make water the way everybody draws it, whether one or both hydrogens were missing", () => {
    for (const eye of EYES) {
      const { right, up } = screenAxes(eye);
      const lowerRight = unit([0, 1, 2].map((k) => 1.3 * right[k]! - up[k]!) as unknown as Vec3);
      for (const start of [draw({ atoms: "O", at: [[0, 0, 0]] }), draw({ atoms: "O H", bonds: "0-1", at: [[0, 0, 0], lowerRight] })]) {
        const seen = fillHydrogens(start, eye).atoms.slice(1).map((h) => onScreen(h.pos, eye)).sort((a, b) => a[0] - b[0]);
        expect(seen[0]![0], "one to the left").toBeLessThan(-0.6);
        expect(seen[1]![0], "one to the right").toBeGreaterThan(0.6);
        for (const h of seen) expect(h[1], "both below the oxygen").toBeLessThan(-0.35);
      }
    }
  });

  it("keep clear of the rest of the molecule", () => {
    // Butane's four carbons in a U, whose ends are 2.7 Å apart: a hydrogen on the inside would run into the other end.
    const { atoms, bonds } = fillHydrogens(draw({ atoms: "C C C C", bonds: "0-1 1-2 2-3", at: [[-1.34, 1.42, 0], [-0.77, 0, 0], [0.77, 0, 0], [1.34, 1.42, 0]] }));
    expect(atoms).toHaveLength(14);
    const partner = (i: number) => bonds.find((b) => b.b === i)!.a;
    for (let i = 4; i < 14; i++) for (let j = 0; j < i; j++) if (partner(i) !== j && (j < 4 || partner(i) !== partner(j))) expect(dist(atoms[i]!.pos, atoms[j]!.pos), `${i} and ${j}`).toBeGreaterThan(1.8);
  });
});

describe("scoring", () => {
  it("keeps long alkane chains below 350 points", () => {
    const chain = build({ atoms: "C ".repeat(50), bonds: Array.from({ length: 49 }, (_v, i) => `${i}-${i + 1}`).join(" ") });
    expect(chain.atoms).toHaveLength(152);
    const base = heuristicBase(measure(analyze(chain)));
    expect(base).toBeLessThan(350);
    expect(base).toBe(64);
  });
  it("rates an unknown molecule between 5 and 920", () => {
    expect(heuristicBase(measure(analyze(build({ atoms: "C C C C F", bonds: "0-1 1-2 2-3 3-4" }))))).toBeGreaterThan(5);
    expect(heuristicBase({ nonMethylene: 390, methylene: 0, elements: 12, distinctGroups: 16, totalGroups: 90, groupBonus: 120, rings: 40, aromaticRings: 30, stereo: 40, unsaturated: 30 })).toBe(920);
    expect(heuristicBase({ nonMethylene: Number.NaN, methylene: 0, elements: 1, distinctGroups: 0, totalGroups: 0, groupBonus: 0, rings: 0, aromaticRings: 0, stereo: 0, unsaturated: 0 })).toBe(5);
  });
  it("multiplies precision, calculation and autonomy", () => {
    const score = (s: object) => finalScore({ base: 500, invalidRetries: 0, hintsUsed: 0, calc: "VISUAL_PASSED", ...s }).final;
    expect(score({})).toBe(500);
    expect(score({ calc: "PRO_FIRST_TRY" })).toBe(540);
    expect(score({ base: 600, calc: "PRO_FIRST_TRY" })).toBe(648); // band 6: ×1.08
    expect(score({ base: 601, calc: "PRO_FIRST_TRY" })).toBe(673); // band 7: ×1.12
    expect(score({ base: 899, calc: "PRO_FIRST_TRY" })).toBe(1000);
    expect(score({ calc: "OTHER" })).toBe(470);
    expect(score({ invalidRetries: 2 })).toBe(470);
    expect(score({ invalidRetries: 99, hintsUsed: 99 })).toBe(Math.round(500 * 0.88 * 0.85));
    expect(score({ base: 1000 })).toBe(1000);
    for (const bad of [Number.NaN, -Infinity, Infinity, -5]) {
      expect(score({ invalidRetries: bad, hintsUsed: bad })).toBe(500);
      expect(score({ base: bad })).toBeGreaterThanOrEqual(1);
    }
  });
  it("ranks only the improvement", () => {
    expect(rankedDelta(30, 0)).toBe(30);
    expect(rankedDelta(30, 30)).toBe(0);
    expect(rankedDelta(28, 30)).toBe(0);
    expect(rankedDelta(33, 30)).toBe(3);
    expect(minimumBuildMs(3)).toBe(1500);
    expect(minimumBuildMs(60)).toBe(19_200);
  });
});

describe("calculations", () => {
  it("covers all five topics", () => {
    expect(new Set(catalog.entries.map((e) => e.topic))).toEqual(new Set(TOPICS));
  });
  it("accepts its own answers, and only those, for every molecule", () => {
    for (const e of catalog.entries) {
      const { facts } = identify(known(e.key), catalog);
      const pro = proAnswer(e.key) as CalcAnswer;
      expect(proMistakes(facts, pro), e.key).toEqual([]);
      expect(proMistakes(facts, { ...pro, molarMassAnswer: facts.molarMass * 1.0049 }), e.key).toEqual([]);
      expect(proMistakes(facts, { ...pro, molarMassAnswer: facts.molarMass * 1.006 }), e.key).toEqual(["molarMassAnswer"]);
      expect(proMistakes(facts, { mode: "PRO_FORMULA" }), e.key).toEqual(proFields(facts));
      const visual: CalcAnswer = {
        mode: "COZY_VISUAL", isPolarAnswer: facts.polar, pullAnswer: facts.pull?.to ?? "=", formalChargeAnswer: facts.charge.value,
        ...(facts.unsaturation === null ? {} : { unsaturationAnswer: facts.unsaturation }),
        counts: facts.topic === "ENTHALPY" ? Object.fromEntries(facts.census!.map((b) => [b.key, b.count])) : facts.composition,
      };
      expect(visualPassed(facts, visual), e.key).toBe(true);
      expect(visualPassed(facts, { mode: "COZY_VISUAL" }), e.key).toBe(false);
      expect(workedSolution(facts).length, e.key).toBeGreaterThanOrEqual(3);
    }
  });
  it("knows which molecules are polar", () => {
    const polar = (key: string) => identify(known(key), catalog).facts.polar;
    for (const key of ["water", "ammonia", "acetic-acid", "ethyl-acetate", "phenol", "pyrrole", "phosphine", "chloroform", "sodium-chloride", "acetone", "niacin", "dimethyl-sulfide"]) expect(polar(key), key).toBe(true);
    for (const key of ["carbon-dioxide", "methane", "carbon-tetrachloride", "benzene", "boron-trifluoride", "sulfur-hexafluoride", "hydrogen", "beta-carotene", "carbon-monoxide", "nitrous-oxide"]) expect(polar(key), key).toBe(false);
  });
  it("counts unsaturation and formal charges", () => {
    const facts = (key: string) => calcFacts(analyze(known(key)), { dipole: 1 });
    expect([facts("caffeine").unsaturation, facts("menthol").unsaturation, facts("benzene").unsaturation]).toEqual([6, 1, 4]);
    expect(facts("nitric-acid").charge).toMatchObject({ element: "N", valence: 5, lonePairs: 0, bonds: 4, value: 1 });
    expect(facts("sodium-chloride").charge).toMatchObject({ element: "Cl", valence: 7, lonePairs: 4, bonds: 0, value: -1 });
    expect(facts("atp").charge).toMatchObject({ element: "P", valence: 5, lonePairs: 0, bonds: 5, value: 0 });
    for (const e of catalog.entries) {
      const { charge } = facts(e.key);
      expect(charge.valence - 2 * charge.lonePairs - charge.bonds, e.key).toBe(e.key === "nitric-oxide" ? 1 : charge.value);
    }
  });
});

describe("submissions", () => {
  it("reads exactly the documented payload and ignores everything else", () => {
    const value = parsed({ ...request("water"), score: 1000, clientElapsedMs: 5 });
    expect(Object.keys(value).sort()).toEqual(["calc", "challengeNonce", "gameMode", "hintsUsed", "invalidRetries", "snapshot"]);
    expect(evaluateSubmission(value, context)).toMatchObject({ status: "SCORED", score: { base: 30, final: 28 } });
  });
  it("round-trips every catalogue molecule through the request format", () => {
    for (const key of Object.keys(structures)) {
      const result = evaluateSubmission(parsed(request(key, proAnswer(key))), context);
      expect(result.status, key).toBe("SCORED");
      if (result.status !== "SCORED") continue;
      expect(result.molecule.entry?.key).toBe(key);
      expect(result.firstTryPro).toBe(true);
      expect(result.score.base).toBe(catalog.get(key)!.score);
    }
  });
  it("lets a wrong answer be tried again, but only the first try earns the bonus", () => {
    const wrong = evaluateSubmission(parsed(request("water", { mode: "PRO_FORMULA", molarMassAnswer: 20, isPolarAnswer: true })), context);
    expect(wrong).toMatchObject({ status: "CALC_RETRY", mistakes: ["molarMassAnswer"] });
    const second = evaluateSubmission(parsed(request("water", proAnswer("water"))), { ...context, calcAttempts: 1 });
    expect(second).toMatchObject({ status: "SCORED", firstTryPro: false, calcPassed: true, score: { calculation: 0.94 } });
  });
  it("uses the server's counters when a client under-reports", () => {
    const honest = evaluateSubmission(parsed(request("benzene", { mode: "SKIPPED" })), { ...context, invalidRetries: 2, hintsUsed: 1 });
    expect(honest).toMatchObject({ score: { precision: 0.94, autonomy: 0.95 } });
  });
  it.each([
    ["a list", []],
    ["no atoms", { ...request("water"), atoms: [] }],
    ["too many atoms", { ...request("water"), atoms: new Array(MAX_ATOMS + 1).fill({}) }],
    ["a dangling bond", { ...request("water"), bonds: [{ sourceAtomId: "a0", targetAtomId: "a99", order: 1 }] }],
    ["a self bond", { ...request("water"), bonds: [{ sourceAtomId: "a0", targetAtomId: "a0", order: 1 }] }],
    ["a double entry", { ...request("water"), bonds: [{ sourceAtomId: "a0", targetAtomId: "a1", order: 1 }, { sourceAtomId: "a1", targetAtomId: "a0", order: 1 }] }],
    ["a fractional bond", { ...request("water"), bonds: [{ sourceAtomId: "a0", targetAtomId: "a1", order: 2.5 }] }],
    ["an unknown element", { ...request("water"), atoms: [{ id: "a", atomicNumber: 92, position3D: { x: 0, y: 0, z: 0 } }], bonds: [] }],
    ["infinite coordinates", { ...request("water"), atoms: [{ id: "a", atomicNumber: 8, position3D: { x: Infinity, y: 0, z: 0 } }], bonds: [] }],
    ["an unknown mode", { ...request("water"), gameMode: "GOD" }],
    ["no nonce", { ...request("water"), challengeNonce: 7 }],
  ])("refuses %s", (_name, raw) => expect(parseSubmission(raw).ok).toBe(false));
  it("treats NaN and infinite answers as no answer", () => {
    for (const bad of [Number.NaN, Infinity, -Infinity, "18", null, {}]) {
      const value = parsed(request("water", { mode: "PRO_FORMULA", molarMassAnswer: bad, isPolarAnswer: true }));
      expect(value.calc.molarMassAnswer).toBeUndefined();
      expect(evaluateSubmission(value, context).status).toBe("CALC_RETRY");
    }
    expect(evaluateSubmission(parsed(request("water", { mode: "PRO_FORMULA", molarMassAnswer: -18.015, isPolarAnswer: true })), context).status).toBe("CALC_RETRY");
  });
  it("reports invalid drawings with atoms to point at", () => {
    const raw = { ...request("water"), ...encodeGraph(draw({ atoms: "C H H H", bonds: "0-1 0-2 0-3" })) };
    expect(evaluateSubmission(parsed(raw), context)).toMatchObject({ status: "INVALID", issues: [{ code: "RADICAL", atoms: [0] }, { code: "VALENCE_INCOMPLETE" }] });
  });
});

describe("seasons follow Bangkok time", () => {
  it("turns over at midnight UTC+7", () => {
    const end = Date.UTC(2026, 11, 31, 17); // 2027-01-01 00:00 in Bangkok
    expect(seasonCodeAt(end - 1)).toBe("2026-12");
    expect(seasonCodeAt(end)).toBe("2027-01");
    expect(seasonBounds("2026-12").endsAt).toBe(end);
    expect(seasonBounds("2027-01").startsAt).toBe(end);
    expect(dayCodeAt(end - 1)).toBe("2026-12-31");
    expect(nextDayAt(end - 1)).toBe(end);
    expect([previousSeasonCode("2027-01"), nextSeasonCode("2026-12")]).toEqual(["2026-12", "2027-01"]);
    for (let m = 1; m <= 12; m++) expect(seasonTheme(`2026-${String(m).padStart(2, "0")}`).th).toMatch(/[\u0E00-\u0E7F]/);
    expect(() => seasonBounds("2026-1")).toThrow(RangeError);
  });
});

describe("mystery", () => {
  it("releases six clues over three minutes and never the answer", () => {
    expect([0, 24_999, 25_000, 60_000, 150_000].map(clueCount)).toEqual([1, 1, 2, 3, 6]);
    const pool = mysteryPool(catalog);
    expect(pool.length).toBeGreaterThan(50);
    for (const e of pool) {
      const text = JSON.stringify(cluesFor(e));
      expect(cluesFor(e)).toHaveLength(6);
      for (const secret of [e.hash, e.key, e.smiles.length > 3 ? e.smiles : "\u0000", e.inchikey, e.en, e.th]) expect(text.includes(`"${secret}"`), e.key).toBe(false);
      expect(text).not.toContain(e.hash);
    }
    expect(mysteryTarget(catalog, 5)).toBe(pool[5]);
    expect(mysteryTarget(catalog, -1e15)).toBeDefined();
  });
});

describe("handles and text", () => {
  it.each(["Marie", "น้องอะตอม", "Curie_1911", "นักเคมี-007", "a.b"])("accepts %s", (h) => expect(checkHandle(h)).toMatchObject({ ok: true, handle: h }));
  it.each([
    ["\u0410dmin", "SCRIPT"], ["Mаrie", "SCRIPT"], ["Αlice", "SCRIPT"], ["Admin", "RESERVED"], ["adm1n", "RESERVED"], ["a_d-m.in", "RESERVED"], ["ADMIN", "RESERVED"],
    ["ab", "LENGTH"], ["x".repeat(25), "LENGTH"], ["a b c", "SCRIPT"], ["_abc", "SCRIPT"], ["abc_", "SCRIPT"], ["ก้้้้า", "SCRIPT"], ["<b>x</b>", "SCRIPT"], ["\u202Eabc", "SCRIPT"], ["abc|def", "SCRIPT"], ["", "LENGTH"],
  ])("refuses %j", (h, problem) => expect(checkHandle(h)).toEqual({ ok: false, problem }));
  it("normalises full-width letters and gives lookalikes one skeleton", () => {
    expect(checkHandle("Ｍａｒｉｅ")).toMatchObject({ ok: true, handle: "Marie" });
    const skeleton = (h: string) => { const r = checkHandle(h); return r.ok ? r.skeleton : null; };
    expect(skeleton("Marle")).toBe(skeleton("Mar1e"));
    expect(skeleton("w0nder")).toBe(skeleton("Wonder"));
    expect(skeleton("rnarie")).toBe(skeleton("marie"));
  });
  it("cleans markup and control characters out of tips", () => {
    expect(cleanText("<img src=x onerror=alert(1)>", 140)).toBeNull();
    expect(cleanText("Draw the ring <b>first</b>!\u202E", 140)).toBe("Draw the ring first !");
    expect(cleanText("x".repeat(141), 140)).toBeNull();
    expect(cleanText("  วาดวงก่อน  ", 140)).toBe("วาดวงก่อน");
  });
  it("keeps the Thai vowel sara am whole, however it was typed", () => {
    for (const typed of ["น้ำฝน", "น้ำฝน".normalize("NFKC")]) {
      expect(checkHandle(typed)).toMatchObject({ ok: true, handle: "น้ำฝน" });
      expect(cleanText(`หยด${typed}`, 140)).toBe("หยดน้ำฝน");
    }
    expect([cleanEmail("A.B@Example.org"), cleanEmail("a@b"), cleanEmail("a b@c.de"), cleanEmail("x@y..zz")]).toEqual(["a.b@example.org", null, null, null]);
  });
});

describe("rewards", () => {
  it("maps ranks to medals, frames and divisions", () => {
    expect([1, 2, 3, 4, 5, 6, 10, 11, 0].map(medalFor).map((m) => m?.slice(-4) ?? null)).toEqual(["LD_1", "TE_2", "TE_3", "_4_5", "_4_5", "6_10", "6_10", null, null]);
    expect([1, 3, 4, 11].map(frameFor)).toEqual(["ORBITAL_GOLD", "ORBITAL_CYAN", "ORBITAL_CRYSTAL", "DEFAULT"]);
    expect([0, 15, 50].map(divisionFor)).toEqual(["APPRENTICE", "RESEARCHER", "MASTER"]);
    expect([999, 1000, 3500, 7500].map(passTier)).toEqual([0, 1, 2, 3]);
    expect([0, 1, 5, 6, 12].map(laureateStars)).toEqual([0, 1, 2, 3, 4]);
  });
  it("owns cosmetics by album, pass and rank", () => {
    const none = ownedCosmetics(new Set(), 0, false);
    expect(none.has("DECOR_OAK_DESK")).toBe(true);
    expect(none.has("SKIN_LIQUID_GLASS")).toBe(false);
    expect(ownedCosmetics(new Set(["IONIC_CRYSTALS"]), 0, false).has("SKIN_LIQUID_GLASS")).toBe(true);
    expect(ownedCosmetics(new Set(), 2, false).has("MUSIC_COSMIC_SYNTHWAVE")).toBe(true);
    expect(ownedCosmetics(new Set(), 0, true).has("SKIN_AURORA_GEM")).toBe(true);
  });
});

describe("certificates", () => {
  it("payloads round-trip", () => {
    const facts = { certId: "0d9f", seasonCode: "2026-12", finalRank: 1, userId: "u-1", chemistHandle: "น้องอะตอม", totalScore: 12345, calcAccuracyPct: 98.5, issuedAtIso: "2027-01-01T00:00:00.000Z" };
    expect(parseCertificatePayload(certificatePayload(facts))).toEqual(facts);
    expect(parseCertificatePayload("v1|x")).toBeNull();
  });
  it.each([1, 20, 90, 180, 330, 700, 1500])("QR codes of %i characters are readable", (length) => {
    const text = "https://example.org/verify/".padEnd(length + 27, "aZ9-_");
    const matrix = qrMatrix(text);
    const [quiet, scale] = [4, 3];
    const size = (matrix.length + quiet * 2) * scale;
    const pixels = new Uint8ClampedArray(size * size * 4).fill(255);
    matrix.forEach((row, y) => row.forEach((on, x) => {
      if (!on) return;
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) pixels.fill(0, (((y + quiet) * scale + dy) * size + (x + quiet) * scale + dx) * 4, (((y + quiet) * scale + dy) * size + (x + quiet) * scale + dx) * 4 + 3);
    }));
    expect(jsQR(pixels, size, size)?.data).toBe(text);
  });
});

describe("comparing a drawing with its target", () => {
  it("pairs the atoms of the same molecule drawn in another order", () => {
    for (const key of ["glucose", "paclitaxel", "cisplatin", "sodium-bicarbonate", "benzene", "chlorophyll-a", "heme-b"]) {
      const target = known(key);
      const drawn = shuffle(target, 11);
      const map = mapAtoms(analyze(drawn), analyze(target))!;
      expect(new Set(map).size, key).toBe(target.atoms.length);
      drawn.atoms.forEach((a, i) => expect(a.z).toBe(target.atoms[map[i]!]!.z));
      expect(stereoDifferences(drawn, target), key).toEqual({ atoms: [], bonds: [] });
    }
    expect(mapAtoms(analyze(known("ethanol")), analyze(known("dimethyl-ether")))).toBeNull();
  });
  it("names the centres and double bonds that are mirrored, and flipping them arrives at the target", () => {
    const target = known("glucose");
    const drawn = shuffle(target, 5);
    const centres = analyze(drawn).stereo.stereogenic.atoms;
    const wrong = [centres[1]!, centres[3]!];
    let turned = drawn;
    for (const c of wrong) turned = invertCentre(turned, c);
    expect(hashOf(turned)).not.toBe(hashOf(target));
    const differences = stereoDifferences(turned, target)!;
    expect([...differences.atoms].sort((a, b) => a - b)).toEqual([...wrong].sort((a, b) => a - b));
    for (const c of differences.atoms) turned = invertCentre(turned, c);
    expect(hashOf(turned)).toBe(hashOf(target));

    const trans = known("cinnamaldehyde");
    const [bond] = analyze(trans).stereo.stereogenic.bonds;
    expect(stereoDifferences(flipDoubleBond(trans, bond!), trans)).toEqual({ atoms: [], bonds: [bond] });
  });
  it("counts the atoms still missing", () => {
    expect(elementGap(draw({ atoms: "C C N" }), draw({ atoms: "C C O H" }))).toEqual({ O: 1, H: 1, N: -1 });
    expect(elementGap(known("water"), known("water"))).toEqual({});
  });
  it("draws hydrogen at its real length", () => {
    const h2 = relaxSnapshot(draw({ atoms: "H H", bonds: "0-1" }));
    expect(dist(h2.atoms[0]!.pos, h2.atoms[1]!.pos)).toBeCloseTo(0.74, 2);
  });
});
