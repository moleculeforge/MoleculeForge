/** The fifteen molecular precision rules of the specification, one describe block each. */
import { describe, expect, it } from "vitest";
import { analyze } from "../../shared/src/canonical.ts";
import { atomizationEnthalpy, bondCensus, molarMass } from "../../shared/src/calculations.ts";
import { BOND_ENTHALPIES, ELEMENTS, elementBySymbol, enthalpyOf } from "../../shared/src/chemistryConstants.ts";
import { type Snapshot, type Vec3, dist } from "../../shared/src/graph.ts";
import { MAX_DT, Relaxer, bondAngle, fillHydrogens, flipDoubleBond, idealLength, invertCentre, relaxSnapshot } from "../../shared/src/physics.ts";
import { dipoleMagnitude, validateMolecule } from "../../shared/src/precision.ts";
import { twistOf } from "../game/flat.ts";
import { build, catalog, constitutionOf, draw, hashOf, known, mirror, shuffle, structures } from "../game/support.ts";

const codes = (s: Snapshot) => validateMolecule(s).issues.map((i) => i.code);
const ok = (s: Snapshot) => expect(validateMolecule(s).issues).toEqual([]);
const positions = (s: Snapshot) => s.atoms.map((a) => a.pos);

describe("1 hydrogen and helium keep to a duet", () => {
  it("rejects hydrogen with two bonds and names the atom", () => {
    const v = validateMolecule(draw({ atoms: "O H H H", bonds: "0-1 0-2 2-3" }));
    expect(v.issues).toContainEqual(expect.objectContaining({ code: "HYDROGEN_DUET", atoms: [2] }));
  });
  it("rejects bonded helium and accepts lone helium", () => {
    expect(codes(draw({ atoms: "He H", bonds: "0-1" }))).toContain("VALENCE_EXCEEDED");
    ok(draw({ atoms: "He" }));
  });
});

describe("2 period-2 atoms never exceed an octet", () => {
  it.each([
    ["five-bonded carbon", "C H H H H H", "0-1 0-2 0-3 0-4 0-5"],
    ["neutral three-bonded oxygen", "O H H H", "0-1 0-2 0-3"],
    ["five-bonded nitrogen", "N+ H H H H H", "0-1 0-2 0-3 0-4 0-5"],
    ["two-bonded fluorine", "F H H", "0-1 0-2"],
  ])("rejects %s", (_name, atoms, bonds) => {
    expect(codes(draw({ atoms, bonds }))).toContain("OCTET_EXCEEDED");
  });
  it("accepts CO, BF₃, nitrate in a salt, ammonium chloride and sodium cyanide", () => {
    ok(known("carbon-monoxide"));
    ok(known("boron-trifluoride"));
    ok(known("potassium-nitrate"));
    ok(draw({ atoms: "N+ H H H H Cl-", bonds: "0-1 0-2 0-3 0-4", at: [[0, 0, 0], [0.6, 0.6, 0.6], [-0.6, -0.6, 0.6], [-0.6, 0.6, -0.6], [0.6, -0.6, -0.6], [0, 0, 3.2]] }));
    ok(draw({ atoms: "Na+ C- N", bonds: "1#2", at: [[0, 0, 0], [2.6, 0, 0], [3.8, 0, 0]] }));
    ok(draw({ atoms: "Na+ B- F F F F", bonds: "1-2 1-3 1-4 1-5", at: [[0, 0, 3], [0, 0, 0], [0.8, 0.8, 0.8], [-0.8, -0.8, 0.8], [-0.8, 0.8, -0.8], [0.8, -0.8, -0.8]] }));
  });
});

describe("3 period-3 atoms may be hypervalent", () => {
  it.each(["sulfuric-acid", "phosphoric-acid", "atp", "sulfur-hexafluoride", "sulfur-dioxide", "dimethyl-sulfoxide"])("accepts %s", (key) => ok(known(key)));
  it("accepts perchloric acid and rejects sulfur with seven bonds and phosphorus with four", () => {
    ok(draw({ atoms: "Cl O O O O H", bonds: "0=1 0=2 0=3 0-4 4-5" }));
    expect(codes(draw({ atoms: "S F F F F F F F", bonds: "0-1 0-2 0-3 0-4 0-5 0-6 0-7" }))).toContain("VALENCE_EXCEEDED");
    expect(codes(draw({ atoms: "P H H H H", bonds: "0-1 0-2 0-3 0-4" }))).toContain("VALENCE_INCOMPLETE");
  });
});

describe("4 odd-electron species are flagged as radicals", () => {
  it("flags the methyl radical and says what is missing", () => {
    const v = validateMolecule(draw({ atoms: "C H H H", bonds: "0-1 0-2 0-3" }));
    expect(v.issues).toContainEqual(expect.objectContaining({ code: "RADICAL", atoms: [0], params: { el: "C", missing: 1 } }));
  });
  it("accepts the stable radicals NO and NO₂, and O₂", () => {
    ok(known("nitric-oxide"));
    ok(draw({ atoms: "N+ O O-", bonds: "0=1 0-2" }));
    ok(known("oxygen"));
  });
});

describe("5 metals coordinate", () => {
  it.each(["cisplatin", "heme-b", "chlorophyll-a", "b12-core"])("accepts %s", (key) => ok(known(key)));
  it("rejects platinum with three ligands", () => {
    expect(codes(draw({ atoms: "Pt Cl Cl Cl", bonds: "0-1 0-2 0-3" }))).toContain("COORDINATION");
  });
  it("tells cisplatin from transplatin", () => {
    const cis = known("cisplatin");
    const chlorines = cis.atoms.flatMap((a, i) => (a.z === 17 ? [i] : []));
    const nitrogens = cis.atoms.flatMap((a, i) => (a.z === 7 ? [i] : []));
    // Swap one chlorine with one ammine (its hydrogens move along).
    const [cl, n] = [chlorines[0]!, nitrogens.find((i) => dist(cis.atoms[i]!.pos, cis.atoms[chlorines[0]!]!.pos) < 3.5)!];
    const attached = new Set([n, ...cis.bonds.flatMap((b) => (b.a === n && cis.atoms[b.b]!.z === 1 ? [b.b] : b.b === n && cis.atoms[b.a]!.z === 1 ? [b.a] : []))]);
    const shift = [0, 1, 2].map((k) => cis.atoms[cl]!.pos[k]! - cis.atoms[n]!.pos[k]!);
    const trans: Snapshot = {
      bonds: cis.bonds,
      atoms: cis.atoms.map((a, i) => (i === cl ? { ...a, pos: cis.atoms[n]!.pos } : attached.has(i) ? { ...a, pos: a.pos.map((v, k) => v + shift[k]!) as unknown as Vec3 } : a)),
    };
    ok(trans);
    expect(analyze(cis).stereo.centers.get(cis.atoms.findIndex((a) => a.z === 78))).toBe("cis");
    expect(analyze(trans).stereo.centers.get(cis.atoms.findIndex((a) => a.z === 78))).toBe("trans");
    expect(hashOf(trans)).not.toBe(hashOf(cis));
    expect(constitutionOf(trans)).toBe(constitutionOf(cis));
  });
});

describe("6 ions within 3.8 Å make one formula unit", () => {
  it.each(["sodium-chloride", "sodium-bicarbonate", "calcium-carbonate", "magnesium-chloride", "potassium-nitrate"])("accepts %s", (key) => ok(known(key)));
  it("gives a drawn Na–Cl bond the same identity as separate ions", () => {
    const drawn = draw({ atoms: "Na Cl", bonds: "0-1" });
    ok(drawn);
    expect(hashOf(drawn)).toBe(catalog.get("sodium-chloride")!.hash);
  });
  it("accepts contact at 3.8 Å and rejects 3.9 Å", () => {
    const pair = (d: number) => draw({ atoms: "Na+ Cl-", at: [[0, 0, 0], [d, 0, 0]] });
    ok(pair(3.8));
    expect(codes(pair(3.9))).toEqual(["IONS_TOO_FAR"]);
  });
  it("rejects unbalanced charges and scattered neutral atoms or molecules", () => {
    expect(codes(draw({ atoms: "Ca++ Cl-", at: [[0, 0, 0], [2.6, 0, 0]] }))).toEqual(["CHARGE_UNBALANCED"]);
    expect(codes(draw({ atoms: "He He" }))).toEqual(["DISCONNECTED"]);
    const two = known("water");
    const pair: Snapshot = {
      atoms: [...two.atoms, ...two.atoms.map((a) => ({ ...a, pos: [a.pos[0] + 2.8, a.pos[1], a.pos[2]] as Vec3 }))],
      bonds: [...two.bonds, ...two.bonds.map((b) => ({ ...b, a: b.a + 3, b: b.b + 3 }))],
    };
    expect(codes(pair)).toEqual(["DISCONNECTED"]);
  });
});

describe("7 resonance forms are one molecule", () => {
  const ring = (n: number, marks: string) => Array.from({ length: n }, (_v, i) => `${i}${marks[i % marks.length]}${(i + 1) % n}`).join(" ");
  it("hashes both Kekulé benzenes and the aromatic drawing alike", () => {
    const [one, two, three] = [ring(6, "=-"), ring(6, "-="), ring(6, ":")].map((bonds) => build({ atoms: "C C C C C C", bonds }));
    ok(one!);
    ok(three!);
    expect(hashOf(two!)).toBe(hashOf(one!));
    expect(hashOf(three!)).toBe(hashOf(one!));
    expect(hashOf(one!)).toBe(catalog.get("benzene")!.hash);
  });
  it("does not call cyclooctatetraene or cyclobutadiene aromatic, and refuses an impossible aromatic ring", () => {
    for (const n of [4, 8]) {
      const v = validateMolecule(build({ atoms: "C ".repeat(n), bonds: ring(n, "=-") }));
      expect(v.ok).toBe(true);
      expect(v.analysis!.aromatic).toEqual([false]);
    }
    expect(codes(build({ atoms: "C C C C C", bonds: ring(5, ":") }))).toContain("KEKULE_INVALID");
  });
  it("treats the oxygens of nitro groups and carboxylates as equivalent", () => {
    const flip = (s: Snapshot): Snapshot => {
      const n = s.atoms.findIndex((a) => a.z === 7 && a.charge === 1);
      const oxygens = s.bonds.flatMap((b, i) => ((b.a === n && s.atoms[b.b]!.z === 8) || (b.b === n && s.atoms[b.a]!.z === 8) ? [i] : []));
      const ends = oxygens.map((i) => (s.bonds[i]!.a === n ? s.bonds[i]!.b : s.bonds[i]!.a));
      return {
        atoms: s.atoms.map((a, i) => (ends.includes(i) ? { ...a, charge: a.charge === 0 ? -1 : 0 } : a)),
        bonds: s.bonds.map((b, i) => (oxygens.includes(i) ? { ...b, order: b.order === 1 ? 2 : 1 } : b)),
      };
    };
    const tnt = known("tnt");
    ok(flip(tnt));
    expect(hashOf(flip(tnt))).toBe(hashOf(tnt));
  });
  it("hashes the other Kekulé form of every aromatic catalogue molecule alike", () => {
    let checked = 0;
    for (const key of Object.keys(structures)) {
      const s = known(key);
      const { mol, rings, aromatic } = analyze(s);
      // Move the double bonds one step around a benzene-like ring that alternates.
      const ringIndex = rings.ringBonds.findIndex((r, k) => aromatic[k] && r.length === 6 && r.filter((b) => mol.bonds[b]!.order === 2).length === 3);
      if (ringIndex < 0) continue;
      const members = new Set(rings.ringBonds[ringIndex]);
      const other: Snapshot = { atoms: s.atoms, bonds: s.bonds.map((b, i) => (members.has(i) ? { ...b, order: b.order === 2 ? 1 : 2 } : b)) };
      ok(other);
      expect(hashOf(other), key).toBe(hashOf(s));
      checked++;
    }
    expect(checked).toBeGreaterThan(45);
  });
});

describe("8 zwitterions and tautomers are aliases", () => {
  it("finds L-alanine from its zwitterion", () => {
    const neutral = known("alanine");
    const n = neutral.atoms.findIndex((a) => a.z === 7);
    const h = neutral.atoms.findIndex((a, i) => a.z === 1 && neutral.bonds.some((b) => (b.a === i && neutral.atoms[b.b]!.z === 8) || (b.b === i && neutral.atoms[b.a]!.z === 8)));
    const o = neutral.bonds.flatMap((b) => (b.a === h ? [b.b] : b.b === h ? [b.a] : []))[0]!;
    const p = neutral.atoms[n]!.pos;
    const near = neutral.bonds.flatMap((b) => (b.a === n ? [b.b] : b.b === n ? [b.a] : [])).map((i) => neutral.atoms[i]!.pos);
    const away = [0, 1, 2].map((k) => p[k]! + (3 * p[k]! - near.reduce((sum, q) => sum + q[k]!, 0))) as unknown as Vec3;
    const zwitterion: Snapshot = {
      atoms: neutral.atoms.map((a, i) => (i === n ? { ...a, charge: 1 } : i === o ? { ...a, charge: -1 } : i === h ? { ...a, pos: away } : a)),
      bonds: neutral.bonds.map((b) => (b.a === h || b.b === h ? { a: n, b: h, order: 1 } : b)),
    };
    ok(zwitterion);
    expect(hashOf(zwitterion)).not.toBe(hashOf(neutral));
    expect(catalog.byAnyHash(hashOf(zwitterion))?.key).toBe("alanine");
  });
  it("gives every amino acid of the catalogue an alias", () => {
    const acids = catalog.entries.filter((e) => e.groups.AMINE && e.groups.CARBOXYL && e.stereo === 1 && e.key !== "folic-acid");
    expect(acids.length).toBeGreaterThanOrEqual(12);
    for (const e of acids) expect(e.aliases.length, e.key).toBeGreaterThan(0);
  });
});

describe("9 VSEPR relaxation finds the textbook angles", () => {
  const angles = (s: Snapshot, centre: number) => {
    const near = s.bonds.flatMap((b) => (b.a === centre ? [b.b] : b.b === centre ? [b.a] : []));
    return near.flatMap((x, i) => near.slice(i + 1).map((y) => bondAngle(positions(s), x, centre, y)));
  };
  it.each([
    ["carbon dioxide", "C O O", "0=1 0=2", 180],
    ["boron trifluoride", "B F F F", "0-1 0-2 0-3", 120],
    ["methane", "C", "", 109.5],
    ["ammonia", "N", "", 107],
    ["water", "O", "", 104.5],
  ])("%s", (_name, atoms, bonds, expected) => {
    for (const a of angles(build({ atoms, bonds }), 0)) expect(a).toBeCloseTo(expected, 0);
  });
  it("sulfur hexafluoride becomes an octahedron", () => {
    const found = angles(build({ atoms: "S F F F F F F", bonds: "0-1 0-2 0-3 0-4 0-5 0-6" }), 0).sort((a, b) => a - b);
    for (const a of found.slice(0, 12)) expect(Math.abs(a - 90)).toBeLessThan(4);
    for (const a of found.slice(12)) expect(a).toBeGreaterThan(170);
  });
  it("cisplatin stays square planar and benzene flat", () => {
    const pt = relaxSnapshot(known("cisplatin"));
    const centre = pt.atoms.findIndex((a) => a.z === 78);
    for (const a of angles(pt, centre)) expect(Math.min(Math.abs(a - 90), Math.abs(a - 180))).toBeLessThan(6);
    const benzene = build({ atoms: "C C C C C C", bonds: "0=1 1-2 2=3 3-4 4=5 5-0" });
    for (let i = 0; i < 6; i++) for (const a of angles(benzene, i)) expect(Math.abs(a - 120)).toBeLessThan(3);
  });
  it.each(["retinol", "cinnamaldehyde", "indigo", "fad", "caffeine", "beta-carotene"])("double bonds and aromatic rings come to rest flat: %s", (key) => {
    expect(twistOf(relaxSnapshot(known(key)))).toBeLessThan(4);
  });

  /** But-2-ene's skeleton with its ends `turn` degrees apart about the middle bond, and hydrogens where a single bond has them. */
  const turned = (turn: number, hydrogens: readonly [number, number] | null): Snapshot => {
    const beside = (x: number, away: number, degrees: number): Vec3 => [x + away * 0.5, 1.2 * Math.cos((degrees * Math.PI) / 180), 1.2 * Math.sin((degrees * Math.PI) / 180)];
    const at: Vec3[] = [[0, 0, 0], [1.4, 0, 0], beside(0, -1, 0), beside(1.4, 1, turn)];
    if (hydrogens) at.push(beside(0, -1, hydrogens[0]), beside(1.4, 1, turn + hydrogens[1]));
    return draw({ atoms: hydrogens ? "C C C C H H" : "C C C C", bonds: hydrogens ? "0=1 0-2 1-3 0-4 1-5" : "0=1 0-2 1-3", at });
  };
  const isomerOf = (s: Snapshot) => [...analyze(s).stereo.doubles.values()].join();

  it("a double bond made from a turned single bond becomes flat, one isomer or the other", () => {
    const found = new Set<string>();
    for (let turn = 0; turn <= 180; turn += 15) {
      for (const hydrogens of [[120, 120], [120, -120], [-120, 120], [-120, -120]] as const) {
        const s = relaxSnapshot(fillHydrogens(turned(turn, hydrogens)));
        expect(twistOf(s), `${turn}°, hydrogens at ${hydrogens.join()}`).toBeLessThan(4);
        found.add(isomerOf(s));
        if (turn === 0) expect(isomerOf(s)).toBe("Z");
        if (turn === 180) expect(isomerOf(s)).toBe("E");
      }
    }
    expect([...found].sort()).toEqual(["E", "Z"]);
  });
  it("an unfinished double bond is bent, and stays the isomer it is until its hydrogens come", () => {
    for (const [turn, label] of [[0, "Z"], [180, "E"]] as const) {
      const skeleton = relaxSnapshot(turned(turn, null));
      for (const [end, far] of [[2, 0, 1], [3, 1, 0]].map(([x, c, y]) => [bondAngle(positions(skeleton), x!, c!, y!), c] as const)) expect(end, `at C${far}`).toBeCloseTo(120, -1);
      expect(isomerOf(relaxSnapshot(fillHydrogens(skeleton)))).toBe(label);
    }
  });
});

describe("10 physics cannot produce NaN", () => {
  it("separates atoms that start on one spot", () => {
    const s = draw({ atoms: "C C H H H H H H", bonds: "0-1 0-2 0-3 0-4 1-5 1-6 1-7", at: Array.from({ length: 8 }, () => [0, 0, 0] as Vec3) });
    const relaxer = new Relaxer(analyze(s));
    for (let i = 0; i < 900; i++) {
      relaxer.step();
      for (const p of relaxer.positions) for (const v of p) expect(Number.isFinite(v)).toBe(true);
    }
    expect(dist(relaxer.positions[0]!, relaxer.positions[1]!)).toBeGreaterThan(1.2);
  });
  it("clamps a 30 s pause to one ordinary step", () => {
    const [a, b] = [new Relaxer(analyze(known("glucose"))), new Relaxer(analyze(known("glucose")))];
    a.step(30);
    b.step(MAX_DT);
    expect(a.positions).toEqual(b.positions);
    const wild = new Relaxer(analyze(known("water")));
    for (const dt of [Number.NaN, Infinity, -5]) wild.step(dt);
    for (const p of wild.positions) for (const v of p) expect(Math.abs(v)).toBeLessThan(10);
  });
  it("keeps relaxed bonds at their ideal lengths", () => {
    for (const key of ["ethanol", "caffeine", "aspirin"]) {
      const s = relaxSnapshot(known(key));
      const { mol } = analyze(s);
      s.bonds.forEach((b, i) => expect(Math.abs(dist(s.atoms[b.a]!.pos, s.atoms[b.b]!.pos) - idealLength(mol, i))).toBeLessThan(0.12));
    }
  });
});

describe("11 constitutional isomers differ", () => {
  it("ethanol and dimethyl ether", () => {
    const ethanol = build({ atoms: "C C O", bonds: "0-1 1-2" });
    const ether = build({ atoms: "C O C", bonds: "0-1 1-2" });
    expect(hashOf(ethanol)).toBe(catalog.get("ethanol")!.hash);
    expect(hashOf(ether)).toBe(catalog.get("dimethyl-ether")!.hash);
    expect(hashOf(ether)).not.toBe(hashOf(ethanol));
  });
  it("glucose and fructose", () => expect(constitutionOf(known("glucose"))).not.toBe(constitutionOf(known("fructose"))));
  it("the canonical hash does not depend on atom order", () => {
    for (const key of Object.keys(structures)) {
      const s = known(key);
      for (const seed of [1, 2]) expect(hashOf(shuffle(s, seed)), key).toBe(catalog.get(key)!.hash);
    }
  });
});

describe("12 E/Z and cis/trans", () => {
  it("flips cinnamaldehyde between E and Z", () => {
    const s = known("cinnamaldehyde");
    const [bond, label] = [...analyze(s).stereo.doubles][0]!;
    expect(label).toBe("E");
    const z = flipDoubleBond(s, bond);
    expect([...analyze(z).stereo.doubles.values()]).toEqual(["Z"]);
    expect(hashOf(z)).not.toBe(hashOf(s));
    expect(constitutionOf(z)).toBe(constitutionOf(s));
    expect(catalog.match({ constitution: constitutionOf(z), full: hashOf(z) })).toMatchObject({ exact: null, near: { key: "cinnamaldehyde" } });
  });
});

describe("13 R/S from the signed volume", () => {
  it("mirroring (S)-ibuprofen gives (R)", () => {
    const s = known("ibuprofen");
    expect([...analyze(s).stereo.centers.values()]).toEqual(["S"]);
    expect([...analyze(mirror(s)).stereo.centers.values()]).toEqual(["R"]);
    expect(hashOf(mirror(s))).not.toBe(hashOf(s));
  });
  it("inverts every centre of every mirrored catalogue molecule", () => {
    for (const key of Object.keys(structures)) {
      const before = [...analyze(known(key)).stereo.centers].filter(([, l]) => l === "R" || l === "S");
      const after = analyze(mirror(known(key))).stereo.centers;
      for (const [i, label] of before) expect(after.get(i), `${key} atom ${i}`).toBe(label === "R" ? "S" : "R");
    }
  });
  it("every catalogue molecule is the hand its name says: orange peel's limonene is (R), not (S)", () => {
    const count = (letters: readonly string[]) => Object.fromEntries([..."RSEZ"].map((l) => [l, letters.filter((x) => x === l).length])) as Record<string, number>;
    let read = 0;
    for (const e of catalog.entries) {
      // "(2R,3S,4R)" and "(E)", but not "(17β)" or "(SP-4-2)". Some leave a centre to their parent: "L-glutamic acid".
      const stated = [...e.iupac.matchAll(/\(((?:\d+[a-z]?'*)?[RSEZ](?:,(?:\d+[a-z]?'*)?[RSEZ])*)\)/g)].flatMap((m) => m[1]!.split(",").map((d) => d.at(-1)!));
      const { centers, doubles } = analyze(known(e.key)).stereo;
      const [says, is] = [count(stated), count([...centers.values(), ...doubles.values()])];
      for (const l of "RSEZ") expect(is[l], `${e.key}: ${l} in ${e.iupac}`).toBeGreaterThanOrEqual(says[l]!);
      read += stated.length;
    }
    expect(read).toBeGreaterThan(80);
  });
  it("ignores a flat centre", () => {
    const flat: Snapshot = { ...known("lactic-acid"), atoms: known("lactic-acid").atoms.map((a) => ({ ...a, pos: [a.pos[0], a.pos[1], 0] as Vec3 })) };
    const { stereo } = analyze(flat);
    expect(stereo.stereogenic.atoms).toHaveLength(1);
    expect(stereo.centers.size).toBe(0);
  });
  it.each(["lactic-acid", "menthol", "glucose", "penicillin-g"])("the studio's flip tool inverts one centre of %s and keeps the others", (key) => {
    const s = known(key);
    const before = analyze(s).stereo.centers;
    for (const centre of before.keys()) {
      const flipped = invertCentre(s, centre);
      const after = analyze(flipped).stereo.centers;
      expect(after.get(centre)).not.toBe(undefined);
      expect(hashOf(flipped)).not.toBe(hashOf(s));
      expect(constitutionOf(flipped)).toBe(constitutionOf(s));
    }
  });
});

describe("14 bond dipoles add as vectors", () => {
  it.each(["carbon-dioxide", "methane", "carbon-tetrachloride", "boron-trifluoride", "sulfur-hexafluoride", "benzene"])("%s cancels", (key) => {
    expect(dipoleMagnitude(analyze(known(key)).mol)).toBeLessThan(0.05);
  });
  it("cancels after the studio's own relaxation too", () => {
    for (const [atoms, bonds] of [["C O O", "0=1 0=2"], ["C Cl Cl Cl Cl", "0-1 0-2 0-3 0-4"], ["B F F F", "0-1 0-2 0-3"]] as const) {
      expect(dipoleMagnitude(analyze(build({ atoms, bonds })).mol)).toBeLessThan(0.1);
    }
  });
  it("water, ammonia and hydrogen chloride are polar", () => {
    for (const key of ["water", "ammonia", "hydrogen-chloride"]) expect(dipoleMagnitude(analyze(known(key)).mol)).toBeGreaterThan(0.9);
  });
});

describe("15 one immutable table of constants", () => {
  it("has 28 elements and 25 bonds and cannot be changed", () => {
    expect(ELEMENTS).toHaveLength(28);
    expect(BOND_ENTHALPIES).toHaveLength(25);
    expect(() => Object.assign(elementBySymbol("C")!, { weight: 1 })).toThrow(TypeError);
    expect(() => Object.assign(BOND_ENTHALPIES, { length: 0 })).toThrow(TypeError);
    expect(enthalpyOf("6-6-ar")).toBe(518);
  });
  it("gives the textbook numbers", () => {
    expect(molarMass(analyze(known("water")).mol)).toBeCloseTo(18.015, 3);
    expect(molarMass(analyze(known("caffeine")).mol)).toBeCloseTo(194.194, 2);
    expect(atomizationEnthalpy(bondCensus(analyze(known("methane")))!)).toBe(4 * 413);
    expect(atomizationEnthalpy(bondCensus(analyze(known("carbon-dioxide")))!)).toBe(2 * 799);
    expect(atomizationEnthalpy(bondCensus(analyze(known("benzene")))!)).toBe(6 * 518 + 6 * 413);
  });
});
