import { describe, expect, it } from "vitest";
import { attachableAtoms, FRAGMENTS_3D, fragment3D } from "@/features/canvas/fragments3d";
import {
  allowedValences,
  attachFragment,
  type BuildFailure,
  type BuildResult,
  changeBondOrder,
  changeCharge,
  changeElement,
  connect,
  deleteAtoms,
  deleteBonds,
  dot,
  freeDirections,
  growAtom,
  inRing,
  isFailure,
  leavingHydrogenOf,
  missingHydrogens,
  norm,
  placeAtom,
  placeFragment,
  saturateAll,
  setAngle,
  setDihedral,
  setDistance,
  sideOf,
  sitesOf,
  stericNumber,
  sub,
  translateAtoms,
  trimHydrogens,
  rotateAtoms,
} from "@/lib/build3d";
import { angle, BOND_2D, dihedral, distance, type Doc, emptyDoc, formulaOf, idealBondLength, type Vec3 } from "@/lib/molecule";

const TETRAHEDRAL = (Math.acos(-1 / 3) * 180) / Math.PI;

function ok(r: BuildResult | BuildFailure): BuildResult {
  if (isFailure(r)) throw new Error(`build failed: ${r.failed} at atom ${r.atom}`);
  return r;
}

const formula = (doc: Doc) => formulaOf(doc.molecule);
const neighbours = (doc: Doc, i: number) =>
  doc.molecule.bonds.flatMap((b) => (b.a === i ? [b.b] : b.b === i ? [b.a] : []));
const hydrogensOf = (doc: Doc, i: number) => neighbours(doc, i).filter((n) => doc.molecule.atoms[n]!.el === "H");
const heavyOf = (doc: Doc, i: number) => neighbours(doc, i).filter((n) => doc.molecule.atoms[n]!.el !== "H");
const posOf = (doc: Doc, i: number): Vec3 => {
  const a = doc.molecule.atoms[i]!;
  return [a.x, a.y, a.z];
};
const carbons = (doc: Doc) => doc.molecule.atoms.flatMap((a, i) => (a.el === "C" ? [i] : []));

/** Every angle between pairs of an atom's neighbours. */
function anglesAt(doc: Doc, centre: number): number[] {
  const n = neighbours(doc, centre);
  const out: number[] = [];
  for (let i = 0; i < n.length; i++) for (let j = i + 1; j < n.length; j++) out.push(angle(doc.molecule, n[i]!, centre, n[j]!));
  return out;
}

/** Largest distance of the listed atoms from the plane through the first three. */
function offPlane(doc: Doc, atoms: number[]): number {
  const [p, q, r] = atoms.slice(0, 3).map((i) => posOf(doc, i));
  const u: Vec3 = [q![0] - p![0], q![1] - p![1], q![2] - p![2]];
  const v: Vec3 = [r![0] - p![0], r![1] - p![1], r![2] - p![2]];
  const n: Vec3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const len = Math.hypot(...n);
  return Math.max(...atoms.map((i) => {
    const x = posOf(doc, i);
    return Math.abs(((x[0] - p![0]) * n[0] + (x[1] - p![1]) * n[1] + (x[2] - p![2]) * n[2]) / len);
  }));
}

/** Shortest distance between two atoms that are neither bonded nor share a neighbour. */
function closestNonBonded(doc: Doc): number {
  const m = doc.molecule;
  const near = m.atoms.map((_a, i) => new Set([i, ...neighbours(doc, i), ...neighbours(doc, i).flatMap((n) => neighbours(doc, n))]));
  let best = Infinity;
  for (let i = 0; i < m.atoms.length; i++)
    for (let j = i + 1; j < m.atoms.length; j++) if (!near[i]!.has(j)) best = Math.min(best, distance(m, i, j));
  return best;
}

/** Heavy atoms short of hydrogens, described (empty when every valence is filled). */
function unsaturated(doc: Doc): string[] {
  const m = doc.molecule;
  return m.atoms.flatMap((a, i) => {
    if (a.el === "H" || missingHydrogens(m, i) === 0) return [];
    const bonds = m.bonds.filter((b) => b.a === i || b.b === i).map((b) => `${m.atoms[b.a === i ? b.b : b.a]!.el}:${b.order}`);
    return [`${a.el}${i} charge ${a.charge} [${bonds.join(" ")}] missing ${missingHydrogens(m, i)}`];
  });
}

/** Every heavy atom has exactly the hydrogens its valence calls for. */
function saturated(doc: Doc): boolean {
  return doc.molecule.atoms.every((a, i) => a.el === "H" || missingHydrogens(doc.molecule, i) === 0);
}

const methane = () => ok(placeAtom(emptyDoc(), "C", [0, 0, 0], true)).doc;

/** Grow a carbon chain of `n` atoms, each new carbon on a hydrogen of the last one. */
function alkane(n: number): Doc {
  let doc = methane();
  let last = 0;
  for (let k = 1; k < n; k++) {
    const r = ok(growAtom(doc, hydrogensOf(doc, last)[0]!, "C", "single", true));
    doc = r.doc;
    last = r.atoms[1]!;
  }
  return doc;
}

describe("valence model", () => {
  it("follows RDKit's valence lists, with a charge acting like its isoelectronic neighbour", () => {
    expect(allowedValences("C", 0)).toEqual([4]);
    expect(allowedValences("N", 1)).toEqual([4]); // like C
    expect(allowedValences("O", -1)).toEqual([1]); // like F
    expect(allowedValences("B", -1)).toEqual([4]); // BH4-
    expect(allowedValences("C", 1)).toEqual([3]); // like B
    expect(allowedValences("S", 0)).toEqual([2, 4, 6]);
    expect(allowedValences("I", 0)).toEqual([1, 3, 5]);
    expect(allowedValences("H", 0)).toEqual([1]);
    expect(allowedValences("H", 1)).toEqual([]);
    expect(allowedValences("Fe", 0)).toEqual([]);
  });

  it("counts lone pairs into the steric number (VSEPR)", () => {
    expect(stericNumber("C", 0, 4, 4)).toBe(4); // methane
    expect(stericNumber("N", 0, 3, 3)).toBe(4); // ammonia
    expect(stericNumber("O", 0, 2, 2)).toBe(4); // water
    expect(stericNumber("B", 0, 3, 3)).toBe(3); // borane
    expect(stericNumber("C", 0, 3, 4)).toBe(3); // a carbonyl carbon
    expect(stericNumber("C", 0, 2, 4)).toBe(2); // CO2, a nitrile carbon
    expect(stericNumber("C", 0, 3, 3)).toBe(3); // the methyl radical is planar
    expect(stericNumber("C", -1, 3, 3)).toBe(4); // the methyl anion is pyramidal
    expect(stericNumber("S", 0, 4, 4)).toBe(5); // SF4, a see-saw
    expect(stericNumber("Cl", 0, 3, 3)).toBe(5); // ClF3, T-shaped
    expect(stericNumber("Xe", 0, 4, 4)).toBe(6); // XeF4, square planar
    expect(stericNumber("Fe", 0, 6, 6)).toBe(6); // no VSEPR for metals: neighbours only
  });

  it("fits the ideal arrangement to the bonds an atom already has", () => {
    const deg = (a: Vec3, b: Vec3) => (Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180) / Math.PI;
    const one = freeDirections([[0, 0, 1]], 4);
    expect(one).toHaveLength(3);
    for (const v of one) expect(deg(v, [0, 0, 1])).toBeCloseTo(TETRAHEDRAL, 6);
    const two = freeDirections([[1, 0, 0], [-0.5, Math.sqrt(3) / 2, 0]], 3);
    expect(two).toHaveLength(1);
    expect(deg(two[0]!, [1, 0, 0])).toBeCloseTo(120, 6);
    const octahedral = freeDirections([[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1]], 6);
    expect(octahedral).toHaveLength(1);
    expect(octahedral[0]![2]).toBeCloseTo(-1, 6);
    expect(freeDirections([[1, 0, 0], [-1, 0, 0]], 2)).toEqual([]);
  });
});

describe("placing atoms", () => {
  it("gives a carbon four hydrogens in a perfect tetrahedron at the C–H length", () => {
    const doc = methane();
    expect(formula(doc)).toBe("CH4");
    for (const a of anglesAt(doc, 0)) expect(a).toBeCloseTo(TETRAHEDRAL, 6);
    for (const h of hydrogensOf(doc, 0)) expect(distance(doc.molecule, 0, h)).toBeCloseTo(idealBondLength("C", "H", "single"), 9);
  });

  it.each([
    ["N", 0, "H3N", TETRAHEDRAL],
    ["O", 0, "H2O", TETRAHEDRAL],
    ["B", 0, "BH3", 120],
    ["S", 0, "H2S", TETRAHEDRAL],
    ["P", 0, "H3P", TETRAHEDRAL],
    ["N", 1, "H4N", TETRAHEDRAL],
    ["C", 1, "CH3", 120],
    ["C", -1, "CH3", TETRAHEDRAL],
  ] as const)("fills %s (charge %d) to %s with VSEPR angles", (el, charge, expected, ideal) => {
    let doc = ok(placeAtom(emptyDoc(), el, [1, 2, 3], false)).doc;
    doc = ok(changeCharge(doc, 0, charge, true)).doc;
    expect(formula(doc)).toBe(expected);
    for (const a of anglesAt(doc, 0)) expect(a).toBeCloseTo(ideal, 6);
    if (ideal === 120) expect(offPlane(doc, [0, ...hydrogensOf(doc, 0)])).toBeLessThan(1e-9);
  });

  it("adds no hydrogens to a metal, and none without automatic hydrogens", () => {
    expect(formula(ok(placeAtom(emptyDoc(), "Fe", [0, 0, 0], true)).doc)).toBe("Fe");
    expect(formula(ok(placeAtom(emptyDoc(), "C", [0, 0, 0], false)).doc)).toBe("C");
  });

  it("lets a bare skeleton be saturated afterwards", () => {
    let doc = ok(placeAtom(emptyDoc(), "C", [0, 0, 0], false)).doc;
    doc = ok(growAtom(doc, 0, "O", "single", false)).doc;
    expect(formula(doc)).toBe("CO");
    // A bare carbon grows tetrahedrally (its hydrogens are still to come), not linearly.
    doc = ok(growAtom(doc, 0, "C", "single", false)).doc;
    expect(angle(doc.molecule, 1, 0, 2)).toBeCloseTo(TETRAHEDRAL, 6);
    doc = saturateAll(doc).doc;
    expect(formula(doc)).toBe("C2H6O");
    expect(saturated(doc)).toBe(true);
  });
});

describe("growing atoms", () => {
  it("turns a hydrogen of methane into a methyl group: staggered ethane", () => {
    const before = methane();
    const kept = hydrogensOf(before, 0).slice(1).map((h) => posOf(before, h));
    const doc = alkane(2);
    expect(formula(doc)).toBe("C2H6");
    expect(saturated(doc)).toBe(true);
    const [c1, c2] = carbons(doc);
    expect(distance(doc.molecule, c1!, c2!)).toBeCloseTo(idealBondLength("C", "C", "single"), 9);
    for (const c of [c1!, c2!]) for (const a of anglesAt(doc, c)) expect(a).toBeCloseTo(TETRAHEDRAL, 6);
    // The hydrogens methane kept did not move.
    const now = hydrogensOf(doc, c1!).map((h) => posOf(doc, h));
    for (const p of kept) expect(now.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-9)).toBe(true);
    // Exactly staggered: every H–C–C–H dihedral is ±60° or 180°.
    for (const h1 of hydrogensOf(doc, c1!))
      for (const h2 of hydrogensOf(doc, c2!)) {
        const d = Math.abs(dihedral(doc.molecule, h1, c1!, c2!, h2));
        expect(Math.min(Math.abs(d - 60), Math.abs(d - 180))).toBeLessThan(1e-6);
      }
  });

  it("builds planar ethylene and linear acetylene", () => {
    const ethylene = ok(growAtom(methane(), 1, "C", "double", true)).doc;
    expect(formula(ethylene)).toBe("C2H4");
    const [a, b] = carbons(ethylene);
    expect(distance(ethylene.molecule, a!, b!)).toBeCloseTo(idealBondLength("C", "C", "double"), 9);
    expect(offPlane(ethylene, [a!, b!, ...hydrogensOf(ethylene, a!), ...hydrogensOf(ethylene, b!)])).toBeLessThan(1e-6);
    for (const c of [a!, b!]) for (const x of anglesAt(ethylene, c)) expect(x).toBeCloseTo(120, 5);

    const acetylene = ok(growAtom(methane(), 1, "C", "triple", true)).doc;
    expect(formula(acetylene)).toBe("C2H2");
    const [p, q] = carbons(acetylene);
    expect(angle(acetylene.molecule, hydrogensOf(acetylene, p!)[0]!, p!, q!)).toBeCloseTo(180, 6);
    expect(angle(acetylene.molecule, p!, q!, hydrogensOf(acetylene, q!)[0]!)).toBeCloseTo(180, 6);
  });

  it("holds the ends of an allene across each other and those of a butatriene in one plane", () => {
    /** The chain of double bonds from a CH₂ grown on again and again, its atoms in their order. */
    const chain = (doubles: number) => {
      let doc = methane();
      const atoms = [0];
      for (let k = 0; k < doubles; k++) {
        const r = ok(growAtom(doc, atoms.at(-1)!, "C", "double", true));
        // Growing on takes hydrogens away: the chain's carbon atoms keep their order.
        doc = r.doc;
        const all = carbons(doc);
        const ends = all.filter((i) => hydrogensOf(doc, i).length);
        const order = [ends.includes(all[0]!) ? all[0]! : ends[0]!];
        while (order.length < all.length) order.push(heavyOf(doc, order.at(-1)!).find((n) => !order.includes(n))!);
        atoms.splice(0, atoms.length, ...order);
      }
      return { doc, atoms };
    };
    for (const [doubles, turn] of [[1, 0], [2, 90], [3, 0], [4, 90]] as const) {
      const { doc, atoms } = chain(doubles);
      expect(formula(doc)).toBe(`C${doubles + 1}H4`);
      const [first, last] = [atoms[0]!, atoms.at(-1)!];
      for (const middle of atoms.slice(1, -1)) expect(anglesAt(doc, middle)[0]).toBeCloseTo(180, 6);
      for (const p of hydrogensOf(doc, first)) for (const q of hydrogensOf(doc, last)) {
        const found = Math.abs(dihedral(doc.molecule, p, first, last, q));
        expect(Math.min(found, 180 - found), `${doubles} double bonds`).toBeCloseTo(turn, 5);
      }
    }
    // A chain that a relaxation has left half a degree out of line is still straight.
    const { doc, atoms } = chain(3);
    const [first, second] = atoms as [number, number];
    const bentBy = (degrees: number): Doc => ({ ...doc, molecule: { ...doc.molecule, atoms: doc.molecule.atoms.map((a, i) => (i === second ? { ...a, z: a.z + 1.3 * Math.sin((degrees * Math.PI) / 180) } : a)) } });
    const again = saturateAll(deleteAtoms(bentBy(0.5), hydrogensOf(doc, first), false).doc).doc;
    const all = carbons(again);
    const ends = all.filter((i) => hydrogensOf(again, i).length);
    expect(ends).toHaveLength(2);
    const found = Math.abs(dihedral(again.molecule, hydrogensOf(again, ends[0]!)[0]!, ends[0]!, ends[1]!, hydrogensOf(again, ends[1]!)[0]!));
    expect(Math.min(found, 180 - found)).toBeLessThan(2);
  });

  it("grows a double bond where the atom's new shape has a place for it, on the side pointed at", () => {
    const ethane = alkane(2);
    const [stay, anchor] = carbons(ethane) as [number, number];
    for (const h of hydrogensOf(ethane, anchor)) {
      const towards = sub(posOf(ethane, h), posOf(ethane, anchor));
      const propene = ok(growAtom(ethane, h, "C", "double", true)).doc;
      expect(formula(propene)).toBe("C3H6");
      const middle = carbons(propene).find((i) => heavyOf(propene, i).length === 2)!;
      const [first, last] = [heavyOf(propene, middle).find((i) => hydrogensOf(propene, i).length === 3)!, heavyOf(propene, middle).find((i) => hydrogensOf(propene, i).length === 2)!];
      expect(posOf(propene, first)).toEqual(posOf(ethane, stay));
      for (const found of anglesAt(propene, middle)) expect(found).toBeCloseTo(120, 5);
      // In the plane of the C–C bond and the hydrogen it took the place of, 10.5° further out.
      const grown = sub(posOf(propene, last), posOf(propene, middle));
      expect(dot(grown, towards) / (norm(grown) * norm(towards))).toBeCloseTo(Math.cos(((120 - TETRAHEDRAL) * Math.PI) / 180), 6);
    }
    // A carbon with two carbon neighbours: isobutene, flat.
    const propane = alkane(3);
    const isobutene = ok(growAtom(propane, carbons(propane).find((i) => heavyOf(propane, i).length === 2)!, "C", "double", true)).doc;
    const centre = carbons(isobutene).find((i) => heavyOf(isobutene, i).length === 3)!;
    expect(offPlane(isobutene, [centre, ...heavyOf(isobutene, centre)])).toBeLessThan(1e-6);
  });

  it("grows a hydroxyl and a carbonyl with the right hydrogens", () => {
    const ethanol = ok(growAtom(alkane(2), 2, "O", "single", true)).doc;
    expect(formula(ethanol)).toBe("C2H6O");
    expect(saturated(ethanol)).toBe(true);
    const o = ethanol.molecule.atoms.findIndex((a) => a.el === "O");
    expect(hydrogensOf(ethanol, o)).toHaveLength(1);
    expect(anglesAt(ethanol, o)[0]).toBeCloseTo(TETRAHEDRAL, 6);

    const formaldehyde = ok(growAtom(methane(), 1, "O", "double", true)).doc;
    expect(formula(formaldehyde)).toBe("CH2O");
    expect(offPlane(formaldehyde, [0, 1, 2, 3])).toBeLessThan(1e-6);
  });

  it("grows on the site nearest the pointer", () => {
    const doc = methane();
    const target = hydrogensOf(doc, 0)[2]!;
    const towards = posOf(doc, target);
    const sites = sitesOf(doc, 0, towards);
    expect(sites[0]!.hydrogen).toBe(target);
    const r = ok(growAtom(doc, 0, "Cl", "single", true, towards));
    const cl = r.doc.molecule.atoms.findIndex((a) => a.el === "Cl");
    const p = posOf(r.doc, cl);
    const len = Math.hypot(...towards);
    const dir = towards.map((x) => x / len);
    expect(p[0] / idealBondLength("C", "Cl", "single")).toBeCloseTo(dir[0]!, 9);
    expect(formula(r.doc)).toBe("CH3Cl");
  });

  it("refuses to exceed a valence", () => {
    // Neopentane's central carbon has four carbons and no room for a fifth.
    let doc = alkane(2);
    for (let k = 0; k < 3; k++) doc = ok(growAtom(doc, hydrogensOf(doc, 0)[0]!, "C", "single", true)).doc;
    expect(formula(doc)).toBe("C5H12");
    const centre = carbons(doc).find((c) => heavyOf(doc, c).length === 4)!;
    const grown = growAtom(doc, centre, "C", "single", true);
    expect(isFailure(grown) && grown.failed).toBe("no-site");
    const bond = doc.molecule.bonds.findIndex((b) => b.a === centre || b.b === centre);
    const doubled = changeBondOrder(doc, bond, "double", true);
    expect(isFailure(doubled) && doubled.failed).toBe("valence");
    const oxygen = changeElement(doc, centre, "O", true);
    expect(isFailure(oxygen) && oxygen.failed).toBe("valence");
  });

  it("uses an expanded valence only on an atom that has one (sulfur, phosphorus)", () => {
    // Dimethyl sulfide + =O on sulfur's lone pair = DMSO; on oxygen the same is refused.
    let dms = ok(placeAtom(emptyDoc(), "S", [0, 0, 0], true)).doc;
    for (let k = 0; k < 2; k++) dms = ok(growAtom(dms, hydrogensOf(dms, 0)[0]!, "C", "single", true)).doc;
    expect(formula(dms)).toBe("C2H6S");
    const s = dms.molecule.atoms.findIndex((a) => a.el === "S");
    const dmso = ok(growAtom(dms, s, "O", "double", true)).doc;
    expect(formula(dmso)).toBe("C2H6OS");
    expect(saturated(dmso)).toBe(true);

    let ether = ok(placeAtom(emptyDoc(), "O", [0, 0, 0], true)).doc;
    for (let k = 0; k < 2; k++) ether = ok(growAtom(ether, hydrogensOf(ether, 0)[0]!, "C", "single", true)).doc;
    const o = ether.molecule.atoms.findIndex((a) => a.el === "O");
    expect(isFailure(growAtom(ether, o, "O", "double", true))).toBe(true);
  });

  it("grows a molecule from a lone hydrogen atom", () => {
    const h = ok(placeAtom(emptyDoc(), "H", [0, 0, 0], true)).doc;
    expect(formula(h)).toBe("H");
    expect(formula(ok(growAtom(h, 0, "C", "single", true)).doc)).toBe("CH4");
    expect(formula(ok(changeElement(h, 0, "N", true)).doc)).toBe("H3N");
  });
});

describe("editing atoms and bonds", () => {
  it("changes an element and redoes its hydrogens, keeping the ones it keeps in place", () => {
    const doc = alkane(2);
    const [c1, c2] = carbons(doc);
    const unitTo = (d: Doc, from: number, to: number): Vec3 => {
      const [p, q] = [posOf(d, from), posOf(d, to)];
      const len = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
      return [(q[0] - p[0]) / len, (q[1] - p[1]) / len, (q[2] - p[2]) / len];
    };
    const before = hydrogensOf(doc, c2!).map((h) => unitTo(doc, c2!, h));
    const methylamine = ok(changeElement(doc, c2!, "N", true)).doc;
    expect(formula(methylamine)).toBe("CH5N");
    const n = methylamine.molecule.atoms.findIndex((a) => a.el === "N");
    expect(distance(methylamine.molecule, c1!, n)).toBeCloseTo(idealBondLength("C", "N", "single"), 9);
    // The two hydrogens nitrogen keeps point where two of carbon's did (the third makes way for the lone pair).
    for (const h of hydrogensOf(methylamine, n)) {
      const u = unitTo(methylamine, n, h);
      expect(before.some((v) => Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]) < 1e-9)).toBe(true);
    }
    expect(formula(ok(changeElement(doc, c2!, "Cl", true)).doc)).toBe("CH3Cl");
  });

  it("turns a hydrogen into a new group when its element changes", () => {
    const doc = methane();
    const r = ok(changeElement(doc, 1, "F", true));
    expect(formula(r.doc)).toBe("CH3F");
  });

  it("follows a formal charge with the hydrogen count", () => {
    let ammonia = ok(placeAtom(emptyDoc(), "N", [0, 0, 0], true)).doc;
    ammonia = ok(changeCharge(ammonia, 0, 1, true)).doc;
    expect(formula(ammonia)).toBe("H4N");
    for (const a of anglesAt(ammonia, 0)) expect(a).toBeCloseTo(TETRAHEDRAL, 6);
    let water = ok(placeAtom(emptyDoc(), "O", [0, 0, 0], true)).doc;
    water = ok(changeCharge(water, 0, -1, true)).doc;
    expect(formula(water)).toBe("HO");
  });

  it("changes a bond's order with the hydrogens, shapes and length following", () => {
    const ethane = alkane(2);
    const bond = ethane.molecule.bonds.findIndex((b) => ethane.molecule.atoms[b.a]!.el === "C" && ethane.molecule.atoms[b.b]!.el === "C");
    const ethylene = ok(changeBondOrder(ethane, bond, "double", true)).doc;
    expect(formula(ethylene)).toBe("C2H4");
    const [a, b] = carbons(ethylene);
    expect(distance(ethylene.molecule, a!, b!)).toBeCloseTo(idealBondLength("C", "C", "double"), 9);
    expect(offPlane(ethylene, [a!, b!, ...hydrogensOf(ethylene, a!), ...hydrogensOf(ethylene, b!)])).toBeLessThan(1e-6);
    const k = ethylene.molecule.bonds.findIndex((x) => x.order === "double");
    const acetylene = ok(changeBondOrder(ethylene, k, "triple", true)).doc;
    expect(formula(acetylene)).toBe("C2H2");
    const t = acetylene.molecule.bonds.findIndex((x) => x.order === "triple");
    const back = ok(changeBondOrder(acetylene, t, "single", true)).doc;
    expect(formula(back)).toBe("C2H6");
    expect(saturated(back)).toBe(true);
  });

  it("connects two molecules, and closes a ring", () => {
    let doc = methane();
    doc = ok(placeAtom(doc, "C", [3, 0, 0], true)).doc;
    expect(formula(doc)).toBe("C2H8");
    const [a, b] = carbons(doc);
    const joined = ok(connect(doc, a!, b!, "single", true)).doc;
    expect(formula(joined)).toBe("C2H6");
    expect(saturated(joined)).toBe(true);

    const hexane = alkane(6);
    const ends = carbons(hexane).filter((c) => heavyOf(hexane, c).length === 1);
    expect(ends).toHaveLength(2);
    const ring = ok(connect(hexane, ends[0]!, ends[1]!, "single", true)).doc;
    expect(formula(ring)).toBe("C6H12");
    expect(saturated(ring)).toBe(true);
  });

  it("deletes atoms: a heavy atom takes its hydrogens and its neighbours are refilled", () => {
    const ethane = alkane(2);
    const [, c2] = carbons(ethane);
    const back = deleteAtoms(ethane, [c2!], true).doc;
    expect(formula(back)).toBe("CH4");
    for (const a of anglesAt(back, 0)) expect(a).toBeCloseTo(TETRAHEDRAL, 6);
    // Deleting a hydrogen leaves the gap.
    expect(formula(deleteAtoms(methane(), [1], true).doc)).toBe("CH3");
    expect(deleteAtoms(methane(), [0], true).doc.molecule.atoms).toHaveLength(0);
  });

  it("deletes bonds: both halves are refilled; a bond to a hydrogen goes with it", () => {
    const ethane = alkane(2);
    const cc = ethane.molecule.bonds.findIndex((b) => ethane.molecule.atoms[b.a]!.el === "C" && ethane.molecule.atoms[b.b]!.el === "C");
    expect(formula(deleteBonds(ethane, [cc], true).doc)).toBe("C2H8");
    const r = deleteBonds(methane(), [0], true).doc;
    expect(formula(r)).toBe("CH3");
    expect(r.molecule.atoms).toHaveLength(4);
  });
});

describe("fragment library", () => {
  it("has 60 well-formed fragments", () => {
    expect(FRAGMENTS_3D).toHaveLength(60);
    const keys = new Set<string>();
    for (const f of FRAGMENTS_3D) {
      expect(keys.has(f.key), f.key).toBe(false);
      keys.add(f.key);
      const n = f.atoms.length;
      expect(f.heavy, f.key).toBe(f.atoms.filter((a) => a.el !== "H").length);
      f.atoms.forEach((a, i) => expect(a.el === "H", `${f.key} atom ${i}`).toBe(i >= f.heavy));
      expect(f.attach, f.key).toBe(f.heavy);
      expect(f.layout, f.key).toHaveLength(f.heavy + 1);
      const seen = new Set<string>();
      for (const b of f.bonds) {
        expect(b.a >= 0 && b.a < n && b.b >= 0 && b.b < n && b.a !== b.b, f.key).toBe(true);
        const id = [Math.min(b.a, b.b), Math.max(b.a, b.b)].join("-");
        expect(seen.has(id), `${f.key} bond ${id}`).toBe(false);
        seen.add(id);
      }
      expect(f.bonds.filter((b) => b.a === f.attach || b.b === f.attach), f.key).toHaveLength(1);
    }
  });

  it("gives every fragment complete valences and force-field bond lengths", () => {
    for (const f of FRAGMENTS_3D) {
      const doc = placeFragment(emptyDoc(), f, [0, 0, 0]).doc;
      expect(saturated(doc), f.key).toBe(true);
      for (const b of doc.molecule.bonds) {
        const [x, y] = [doc.molecule.atoms[b.a]!.el, doc.molecule.atoms[b.b]!.el];
        expect(Math.abs(distance(doc.molecule, b.a, b.b) - idealBondLength(x, y, b.order)), `${f.key} ${x}–${y}`).toBeLessThan(0.2);
      }
      expect(closestNonBonded(doc), f.key).toBeGreaterThan(1.7);
    }
  });

  it("keeps formal charges (nitro: N⁺ and O⁻)", () => {
    const nitro = fragment3D("nitro")!;
    expect(nitro.atoms.map((a) => a.charge).filter((c) => c !== 0).sort()).toEqual([-1, 1]);
  });

  it("attaches a ring by its leaving hydrogen: methane + benzene = toluene", () => {
    const benzene = fragment3D("benzene")!;
    const r = ok(attachFragment(methane(), benzene, 1, true));
    expect(formula(r.doc)).toBe("C7H8");
    expect(saturated(r.doc)).toBe(true);
    const bond = r.doc.molecule.bonds.find((b) => (b.a === 0 || b.b === 0) && r.doc.molecule.atoms[b.a === 0 ? b.b : b.a]!.el === "C")!;
    expect(distance(r.doc.molecule, bond.a, bond.b)).toBeCloseTo(idealBondLength("C", "C", "single"), 9);
    expect(closestNonBonded(r.doc)).toBeGreaterThan(1.9);
  });

  it.each([
    ["hydroxyl", "CH4O"],
    ["nitro", "CH3NO2"],
    ["carboxyl", "C2H4O2"],
    ["tertButyl", "C5H12"],
    ["trifluoromethyl", "C2H3F3"],
    ["glycine", "C3H7NO2"],
    ["adenine", "C6H7N5"],
  ])("attaches %s to methane", (key, expected) => {
    const r = ok(attachFragment(methane(), fragment3D(key)!, 1, true));
    expect(formula(r.doc)).toBe(expected);
    expect(saturated(r.doc)).toBe(true);
    expect(closestNonBonded(r.doc)).toBeGreaterThan(1.6);
  });

  it("attaches through another atom of the fragment when asked (2-, 3- or 4-methylpyridine)", () => {
    const pyridine = fragment3D("pyridine")!;
    const sites = attachableAtoms(pyridine);
    expect(sites.every((i) => pyridine.atoms[i]!.el === "C")).toBe(true);
    expect(sites).toHaveLength(5);
    for (const atom of sites) {
      const leaving = leavingHydrogenOf(pyridine, atom)!;
      const r = ok(attachFragment(methane(), pyridine, 1, true, undefined, leaving));
      expect(formula(r.doc)).toBe("C6H7N");
      expect(closestNonBonded(r.doc)).toBeGreaterThan(1.9);
    }
  });

  it.each([["cyclobutane", 3.46], ["cyclopentane", 3.73], ["cyclohexane", 4.31], ["cycloheptane", 4.66]])("attaches %s by its equatorial position", (key, reach) => {
    // Cyclobutane and cycloheptane used to leave by an axial hydrogen, which puts what they are attached to over the ring.
    const ring = fragment3D(key)!;
    const holder = ring.bonds.find((b) => b.a === ring.attach || b.b === ring.attach)!;
    expect(leavingHydrogenOf(ring, holder.a === ring.attach ? holder.b : holder.a)).toBe(ring.attach);
    const { doc } = ok(attachFragment(methane(), ring, 1, true));
    const carbons = doc.molecule.atoms.filter((a) => a.el === "C").map((a) => a.i);
    expect(Math.max(...carbons.slice(1).map((i) => distance(doc.molecule, carbons[0]!, i)))).toBeCloseTo(reach, 1); // axial: 2.92 and 3.48 Å
  });

  it("joins two fragments on an empty canvas: biphenyl", () => {
    const benzene = fragment3D("benzene")!;
    const first = placeFragment(emptyDoc(), benzene, [0, 0, 0]).doc;
    expect(formula(first)).toBe("C6H6");
    const h = first.molecule.atoms.findIndex((a) => a.el === "H");
    const biphenyl = ok(attachFragment(first, benzene, h, true)).doc;
    expect(formula(biphenyl)).toBe("C12H10");
    expect(closestNonBonded(biphenyl)).toBeGreaterThan(1.9);
  });
});

describe("geometry edits", () => {
  const unchanged = (before: Doc, after: Doc, atoms: number[]) => {
    for (const i of atoms) {
      const [p, q] = [posOf(before, i), posOf(after, i)];
      expect(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])).toBeLessThan(1e-12);
    }
  };

  it("sets a bond length exactly, moving only the far side rigidly", () => {
    const doc = alkane(2);
    const [c1, c2] = carbons(doc);
    const next = setDistance(doc, c1!, c2!, 1.8);
    expect(distance(next.molecule, c1!, c2!)).toBeCloseTo(1.8, 12);
    unchanged(doc, next, [c1!, ...hydrogensOf(doc, c1!)]);
    for (const h of hydrogensOf(doc, c2!)) expect(distance(next.molecule, c2!, h)).toBeCloseTo(distance(doc.molecule, c2!, h), 12);
  });

  it("sets an angle exactly, turning only the far side", () => {
    const doc = alkane(3);
    const [c1, c2, c3] = carbons(doc);
    const next = setAngle(doc, c1!, c2!, c3!, 100);
    expect(angle(next.molecule, c1!, c2!, c3!)).toBeCloseTo(100, 9);
    unchanged(doc, next, [c1!, c2!, ...hydrogensOf(doc, c1!), ...hydrogensOf(doc, c2!)]);
    expect(distance(next.molecule, c2!, c3!)).toBeCloseTo(distance(doc.molecule, c2!, c3!), 12);
  });

  it.each([60, 180, -60, 0, 120.5])("sets butane's dihedral to %d° exactly", (target) => {
    const doc = alkane(4);
    const chain = carbons(doc);
    const [a, b, c, d] = chain;
    const next = setDihedral(doc, a!, b!, c!, d!, target);
    const got = dihedral(next.molecule, a!, b!, c!, d!);
    expect(Math.abs(((got - target + 540) % 360) - 180)).toBeLessThan(1e-7);
    unchanged(doc, next, [a!, b!, c!, ...hydrogensOf(doc, a!), ...hydrogensOf(doc, b!)]);
  });

  it("inside a ring moves only the atom (and its own hydrogens), and can refuse", () => {
    const ring = placeFragment(emptyDoc(), fragment3D("cyclohexane")!, [0, 0, 0]).doc;
    const [c0, c1, c2, c3] = [0, 1, 2, 3];
    expect(heavyOf(ring, c0)).toContain(c1);
    expect(setDistance(ring, c0, c1, 1.7, { onlyIfSeparable: true })).toBe(ring);
    const stretched = setDistance(ring, c0, c1, 1.7);
    expect(distance(stretched.molecule, c0, c1)).toBeCloseTo(1.7, 12);
    const others = [...Array(ring.molecule.atoms.length).keys()].filter((i) => i !== c1 && !hydrogensOf(ring, c1).includes(i));
    unchanged(ring, stretched, others);
    const bent = setAngle(ring, c0, c1, c2, 115);
    expect(angle(bent.molecule, c0, c1, c2)).toBeCloseTo(115, 9);
    const twisted = setDihedral(ring, c0, c1, c2, c3, 40);
    expect(dihedral(twisted.molecule, c0, c1, c2, c3)).toBeCloseTo(40, 7);
  });

  it("inside a ring carries a whole substituent with its atom: methylcyclohexane, ethylbenzene", () => {
    for (const [ringKey, groupKey] of [["cyclohexane", "methyl"], ["benzene", "ethyl"]] as const) {
      const ring = placeFragment(emptyDoc(), fragment3D(ringKey)!, [0, 0, 0]).doc;
      // The group goes on ring atom 1, in place of one of its hydrogens.
      const doc = ok(attachFragment(ring, fragment3D(groupKey)!, 1, true)).doc;
      const [c0, c1, c2, c3] = [0, 1, 2, 3];
      const substituent = heavyOf(doc, c1).find((n) => !inRing(doc.molecule, c1, n))!;
      expect(substituent).toBeDefined();
      // The substituent: what is reachable from its first atom without passing through the ring atom.
      const branch = [...sideOf(doc.molecule, substituent, [c1])];
      expect(branch.length).toBeGreaterThan(3);
      const pairs = branch.flatMap((i) => [c1, ...branch].map((j) => [i, j] as const));
      for (const next of [setDistance(doc, c0, c1, 1.65), setAngle(doc, c0, c1, c2, 118), setDihedral(doc, c3, c2, c0, c1, 25)]) {
        // The ring bond (or angle) changed; every distance within the substituent and to its ring atom did not.
        for (const [i, j] of pairs) expect(distance(next.molecule, i, j)).toBeCloseTo(distance(doc.molecule, i, j), 9);
      }
      expect(distance(setDistance(doc, c0, c1, 1.65).molecule, c0, c1)).toBeCloseTo(1.65, 12);
    }
  });

  it("moves the smaller side, whichever atom is picked first: toluene's methyl, not its ring", () => {
    const methane = placeAtom(emptyDoc(), "C", [0, 0, 0], true) as BuildResult;
    const toluene = ok(attachFragment(methane.doc, fragment3D("benzene")!, 0, true)).doc;
    const methyl = 0;
    const ipso = heavyOf(toluene, methyl)[0]!;
    const ring = [...sideOf(toluene.molecule, ipso, [methyl])];
    expect(ring.length).toBe(11); // C6H5
    for (const [a, b] of [[ipso, methyl], [methyl, ipso]] as const) {
      const next = setDistance(toluene, a, b, 1.62);
      expect(distance(next.molecule, a, b)).toBeCloseTo(1.62, 12);
      unchanged(toluene, next, ring);
    }
    // The angle and the dihedral too: the methyl group turns, the ring stays.
    const ortho = heavyOf(toluene, ipso).find((n) => n !== methyl)!;
    const meta = heavyOf(toluene, ortho).find((n) => n !== ipso)!;
    const h = hydrogensOf(toluene, methyl)[0]!;
    for (const next of [setAngle(toluene, methyl, ipso, ortho, 125), setAngle(toluene, ortho, ipso, methyl, 125)]) {
      expect(angle(next.molecule, methyl, ipso, ortho)).toBeCloseTo(125, 9);
      unchanged(toluene, next, ring);
    }
    for (const next of [setDihedral(toluene, h, methyl, ipso, ortho, 30), setDihedral(toluene, meta, ortho, ipso, methyl, 170)]) {
      unchanged(toluene, next, ring);
    }
    expect(dihedral(setDihedral(toluene, h, methyl, ipso, ortho, 30).molecule, h, methyl, ipso, ortho)).toBeCloseTo(30, 7);
  });

  it("between two molecules moves the second one whole; inside one, only the atom and what it holds", () => {
    const water = placeAtom(emptyDoc(), "O", [0, 0, 0], true) as BuildResult;
    const pair = placeAtom(water.doc, "O", [3, 0, 0], true) as BuildResult;
    const [o1, o2] = [0, pair.atoms[0]!];
    const apart = setDistance(pair.doc, o1, o2, 2.9);
    expect(distance(apart.molecule, o1, o2)).toBeCloseTo(2.9, 12);
    for (const h of hydrogensOf(pair.doc, o2)) expect(distance(apart.molecule, o2, h)).toBeCloseTo(distance(pair.doc.molecule, o2, h), 12);
    unchanged(pair.doc, apart, [o1, ...hydrogensOf(pair.doc, o1)]);
    // Butane's ends (not bonded): the last end picked moves with its hydrogens; nothing else does.
    const butane = alkane(4);
    const chain = carbons(butane);
    const [first, last] = [chain[0]!, chain[3]!];
    const next = setDistance(butane, first, last, 3.5);
    expect(distance(next.molecule, first, last)).toBeCloseTo(3.5, 12);
    unchanged(butane, next, [...Array(butane.molecule.atoms.length).keys()].filter((i) => i !== last && !hydrogensOf(butane, last).includes(i)));
  });

  it("translates and rotates a selection rigidly", () => {
    const doc = methane();
    const moved = translateAtoms(doc, [0, 1, 2, 3, 4], [1, 2, 3]);
    expect(posOf(moved, 0)).toEqual([1, 2, 3]);
    const turned = rotateAtoms(doc, [1, 2, 3, 4], [0, 0, 0], [0, 0, 1], Math.PI / 3);
    for (const a of anglesAt(turned, 0)) expect(a).toBeCloseTo(TETRAHEDRAL, 9);
    for (const h of [1, 2, 3, 4]) expect(distance(turned.molecule, 0, h)).toBeCloseTo(distance(doc.molecule, 0, h), 12);
  });
});

describe("random build sequences", () => {
  /** A small seeded generator (mulberry32), so a failure can be replayed. */
  function rng(seed: number) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function consistent(doc: Doc, label: string) {
    const m = doc.molecule;
    expect(doc.layout, label).toHaveLength(m.atoms.length);
    m.atoms.forEach((a, i) => {
      expect(a.i, label).toBe(i);
      expect([a.x, a.y, a.z].every(Number.isFinite), `${label}: atom ${i} at a finite point`).toBe(true);
      expect(doc.layout[i]!.every(Number.isFinite), `${label}: 2D point ${i}`).toBe(true);
    });
    const pairs = new Set<string>();
    for (const b of m.bonds) {
      expect(b.a !== b.b && b.a >= 0 && b.b >= 0 && b.a < m.atoms.length && b.b < m.atoms.length, label).toBe(true);
      const id = `${Math.min(b.a, b.b)}-${Math.max(b.a, b.b)}`;
      expect(pairs.has(id), `${label}: duplicate bond ${id}`).toBe(false);
      pairs.add(id);
    }
    for (const b of m.bonds) expect(distance(m, b.a, b.b), `${label}: bond ${b.a}-${b.b} length`).toBeGreaterThan(0.5);
  }

  it.each(Array.from({ length: 24 }, (_v, k) => k + 1))("keeps the document whole and every valence filled (seed %d)", (seed) => {
    const random = rng(seed);
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
    const ELEMENTS = ["C", "C", "C", "N", "O", "S", "F", "Cl", "P", "B"] as const;
    const ORDERS = ["single", "single", "single", "double", "triple"] as const;
    const groups = FRAGMENTS_3D.filter((f) => f.category !== "biomolecules" || random() < 0.3);
    let doc = methane();
    for (let step = 0; step < 40; step++) {
      const atoms = doc.molecule.atoms.length;
      const target = Math.floor(random() * atoms);
      const op = random();
      let r: BuildResult | BuildFailure;
      let label: string;
      if (op < 0.45) {
        const el = pick(ELEMENTS);
        const order = pick(ORDERS);
        label = `grow ${el} ${order} on ${target}`;
        r = growAtom(doc, target, el, order, true, [random() - 0.5, random() - 0.5, random() - 0.5]);
      } else if (op < 0.6) {
        const f = pick(groups);
        label = `attach ${f.key} on ${target}`;
        r = attachFragment(doc, f, target, true);
      } else if (op < 0.7) {
        const el = pick(ELEMENTS);
        label = `element ${el} at ${target}`;
        r = changeElement(doc, target, el, true);
      } else if (op < 0.78 && doc.molecule.bonds.length) {
        const k = Math.floor(random() * doc.molecule.bonds.length);
        const order = pick(ORDERS);
        label = `bond ${k} to ${order}`;
        r = changeBondOrder(doc, k, order, true);
      } else if (op < 0.84) {
        const charge = pick([-1, 0, 1]);
        label = `charge ${charge} at ${target}`;
        r = changeCharge(doc, target, charge, true);
      } else if (op < 0.9 && atoms > 6 && doc.molecule.atoms[target]!.el !== "H") {
        // (Deleting a hydrogen leaves its gap on purpose, so only heavy atoms here.)
        label = `delete ${target}`;
        r = deleteAtoms(doc, [target], true);
      } else {
        const other = Math.floor(random() * atoms);
        label = `connect ${target}-${other}`;
        r = other === target ? { failed: "no-site", atom: target } : connect(doc, target, other, "single", true);
      }
      if (isFailure(r)) continue;
      doc = r.doc;
      consistent(doc, `seed ${seed} step ${step}: ${label}`);
      expect(unsaturated(doc), `seed ${seed} step ${step}: ${label}`).toEqual([]);
      if (!doc.molecule.atoms.length) doc = methane();
    }
  });
});

describe("the 2D drawing kept beside the 3D structure", () => {
  const sketchDistance = (doc: Doc, a: number, b: number) =>
    Math.hypot(doc.layout[a]![0] - doc.layout[b]![0], doc.layout[a]![1] - doc.layout[b]![1]);
  const heavyAtoms = (doc: Doc) => doc.molecule.atoms.flatMap((a, i) => (a.el !== "H" ? [i] : []));

  function wellDrawn(doc: Doc) {
    const heavy = heavyAtoms(doc);
    for (const b of doc.molecule.bonds) {
      const [x, y] = [doc.molecule.atoms[b.a]!, doc.molecule.atoms[b.b]!];
      if (x.el !== "H" && y.el !== "H") expect(sketchDistance(doc, b.a, b.b)).toBeCloseTo(BOND_2D, 1);
    }
    for (let i = 0; i < heavy.length; i++)
      for (let j = i + 1; j < heavy.length; j++) expect(sketchDistance(doc, heavy[i]!, heavy[j]!)).toBeGreaterThan(BOND_2D * 0.5);
  }

  it("draws a grown chain with bond-length steps and no overlaps", () => {
    let doc = alkane(5);
    doc = ok(growAtom(doc, hydrogensOf(doc, carbons(doc)[2]!)[0]!, "O", "single", true)).doc;
    wellDrawn(doc);
  });

  it("keeps atoms apart that are grown one by one without automatic hydrogens", () => {
    for (const [centre, grown] of [["O", ["H", "H"]], ["N", ["H", "H", "H"]], ["C", ["H", "H", "H", "H"]], ["C", ["H", "C", "H", "O"]], ["Fe", ["O", "H", "O"]]] as const) {
      let doc = placeAtom(emptyDoc(), centre, [0, 0, 0], false).doc;
      for (const el of grown) doc = ok(growAtom(doc, 0, el, "single", false, undefined, sitesOf(doc, 0).find((x) => x.hydrogen === null))).doc;
      const n = doc.molecule.atoms.length;
      expect(n, centre).toBe(grown.length + 1);
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) expect(sketchDistance(doc, i, j), `${centre} ${grown.join("")}: ${i}–${j}`).toBeGreaterThan(BOND_2D * 0.6);
    }
  });

  it("draws attached fragments from their own 2D depiction", () => {
    const toluene = ok(attachFragment(methane(), fragment3D("benzene")!, 1, true)).doc;
    wellDrawn(toluene);
    const ring = carbons(toluene).filter((c) => heavyOf(toluene, c).length >= 2 || heavyOf(toluene, c).length === 3);
    expect(ring.length).toBeGreaterThanOrEqual(6);
    const naphthyl = ok(attachFragment(toluene, fragment3D("naphthalene")!, hydrogensOf(toluene, 0)[0]!, true)).doc;
    wellDrawn(naphthyl);
    const placed = placeFragment(naphthyl, fragment3D("indole")!, [8, 0, 0]).doc;
    wellDrawn(placed);
  });

  it("trims the explicit hydrogens a 2D edit makes too many", () => {
    // Ethane drawn onto in 2D: a new bond from carbon 1 to a new carbon (as the sketcher does it).
    const ethane = alkane(2);
    const [c1] = carbons(ethane);
    const grown = {
      molecule: {
        ...ethane.molecule,
        atoms: [...ethane.molecule.atoms, { i: 8, el: "C", x: 0, y: 0, z: 2.5, charge: 0, isotope: null, hCount: null }],
        bonds: [...ethane.molecule.bonds, { a: c1!, b: 8, order: "single" as const, stereo: "none" as const }],
      },
      layout: [...ethane.layout, [3, 0] as [number, number]],
    };
    const { doc, map } = trimHydrogens(grown, [c1!, 8], [8, c1!]);
    expect(formula(doc)).toBe("C3H5"); // one of carbon 1's hydrogens made way; the new carbon has none yet
    expect(missingHydrogens(doc.molecule, map[c1!]!)).toBe(0);
    expect(map[8]).toBeGreaterThanOrEqual(0);
    // Nothing to trim: the same document back.
    expect(trimHydrogens(ethane, [c1!]).doc).toBe(ethane);
  });
});
