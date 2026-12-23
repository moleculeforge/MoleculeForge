/**
 * 3D coordinates for a structure drawn flat: the lowest of several forms by OpenChemLib's conformer generator, polished with
 * MMFF94s, for what MMFF94 covers; the distance geometry of embed.ts for the rest. Separate molecules are generated one by
 * one and set beside each other.
 */
import * as OCL from "openchemlib";
import { formsOf, saturatedRings, toChairs, placeHydrogens, type Form, type Settle } from "./conformers";
import { asDrawn, downhill, embed, rules, shapesOf, withTurns, type Drawn } from "./embed";
import { breakSymmetry, build, closeValences, ForceField, mmffCovers, minimiseFully, positions, type Variant } from "./ocl";
import { setApart } from "./packing";
import { bondReference } from "./reference";
import { metalBond, METALS } from "./shapes";
import { SYMBOLS } from "./tables.generated";
import type { Vec3 } from "./vectors";

/** The separate molecules of a structure, each as its atoms in their order. */
export function moleculesOf(near: { atom: number }[][]): number[][] {
  const seen = new Set<number>();
  return near.flatMap((_, first) => {
    if (seen.has(first)) return [];
    const members = [first];
    seen.add(first);
    for (const i of members) for (const b of near[i]!) if (!seen.has(b.atom)) {
      seen.add(b.atom);
      members.push(b.atom);
    }
    return [members.sort((a, b) => a - b)];
  });
}

function only(d: Drawn, atoms: number[]): Drawn {
  const place = new Map(atoms.map((i, k) => [i, k]));
  const pick = <T>(list: T[]) => atoms.map((i) => list[i]!);
  return {
    z: pick(d.z), charge: pick(d.charge), isotope: pick(d.isotope), hybrid: pick(d.hybrid), hand: pick(d.hand), at: pick(d.at),
    near: pick(d.near).map((list) => list.map((b) => ({ ...b, atom: place.get(b.atom)! }))),
    rings: d.rings.filter((r) => place.has(r[0]!)).map((r) => r.map((i) => place.get(i)!)),
    bonds: d.bonds.filter((b) => place.has(b.a)).map((b) => ({ ...b, a: place.get(b.a)!, b: place.get(b.b)! })),
    stated: new Map([...d.stated].filter(([i]) => place.has(i)).map(([i, s]) => [place.get(i)!, { ...s, neighbours: s.neighbours.map((a) => place.get(a)!) }])),
    shown: new Map([...d.shown].filter(([i]) => place.has(i)).map(([i, near]) => [place.get(i)!, new Map([...near].map(([a, way]) => [place.get(a)!, way]))])),
  };
}

/** The drawing as OpenChemLib's generator wants it, and the place of each atom in it. */
function toOcl(d: Drawn): { mol: InstanceType<typeof OCL.Molecule>; place: number[] } {
  const mol = new OCL.Molecule(d.z.length, d.bonds.length);
  const place = new Array<number>(d.z.length);
  for (const i of [...d.z.keys()].sort((i, j) => Number(d.z[i] === 1) - Number(d.z[j] === 1) || i - j)) {
    const k = (place[i] = mol.addAtom(d.z[i]!));
    mol.setAtomX(k, d.at[i]![0]);
    mol.setAtomY(k, -d.at[i]![1]);
    mol.setAtomZ(k, 0);
    if (d.charge[i]) mol.setAtomCharge(k, d.charge[i]!);
    if (d.isotope[i]) mol.setAtomMass(k, d.isotope[i]!);
  }
  const single = [OCL.Molecule.cBondTypeSingle, OCL.Molecule.cBondTypeUp, 0, 0, 0, 0, OCL.Molecule.cBondTypeDown];
  for (const b of d.bonds) {
    // OpenChemLib's y axis points down, so an RDKit wedge (towards the viewer) stays a wedge.
    const type = b.order === 1 ? single[b.wedge]! : b.order === 2 ? OCL.Molecule.cBondTypeDouble : OCL.Molecule.cBondTypeTriple;
    mol.setBondType(mol.addBond(place[b.a]!, place[b.b]!), type);
  }
  closeValences(mol);
  mol.ensureHelperArrays(OCL.Molecule.cHelperParities);
  return { mol, place };
}

const MOST_SEEDS = 8;

/** Forms by OpenChemLib, which reads the stereochemistry off the drawing's wedges: none where it finds none. Those of a
 * molecule with bonds to turn come from one run, which takes long to begin with; those of a rigid one from new seeds. */
function* conformers(d: Drawn, seed: number, most: number): Generator<Vec3[]> {
  const n = d.z.length;
  const inRing = (a: number, b: number) => d.rings.some((ring) => ring.includes(a) && ring.includes(b));
  const inside = (i: number) => d.near[i]!.filter((b) => d.z[b.atom] !== 1).length > 1;
  const flexible = d.bonds.some((b) => b.order === 1 && inside(b.a) && inside(b.b) && !inRing(b.a, b.b));
  try {
    const one = flexible ? toOcl(d) : null;
    const generator = new OCL.ConformerGenerator(seed);
    if (one && !generator.initializeConformers(one.mol)) return;
    for (let k = 0; k < (one ? most : Math.min(most, MOST_SEEDS)); k++) {
      const { mol, place } = one ?? toOcl(d);
      const made = one ? generator.getNextConformerAsMolecule() : new OCL.ConformerGenerator(seed + k).getOneConformerAsMolecule(mol);
      if (!made || made.getAllAtoms() !== n) return;
      yield place.map((i) => [made.getAtomX(i), made.getAtomY(i), made.getAtomZ(i)]);
    }
  } catch {
    return; // it knows no such structure
  }
}

const field = (d: Drawn, at: Vec3[], variant: Variant = "MMFF94s") =>
  new ForceField(build(d.z.map((z, i) => ({ z, charge: d.charge[i]!, isotope: d.isotope[i]!, pos: at[i]! })), d.bonds), variant);

/** A minimisation as far as it takes to tell forms apart, in half the time of a full one. */
export function settleBy(d: Drawn, variant: Variant): Settle {
  const r = rules(d, []);
  return (from, turns = []) => {
    const start = breakSymmetry(withTurns(r, from, turns), 1e-3);
    const ff = field(d, start, variant);
    const before = ff.energy();
    const [at, energy] = ff.minimise(500, 0.1) === 0 ? [positions(ff.built), ff.energy()] : [start, before];
    return { at, energy: asDrawn(d, r, at) ? energy : Infinity };
  };
}

const FINALISTS = 3;

/** The lowest form of a molecule that MMFF94 covers. */
function lowest(d: Drawn, seed: number): Vec3[] | null {
  const settle = settleBy(d, "MMFF94s");
  const byEnergy = (p: Form, q: Form) => p.energy - q.energy;
  let forms = [...conformers(d, seed, formsOf(d.z.length))].map((at) => settle(at));
  if (!forms.some((form) => form.energy < Infinity)) forms = [embed(d, seed)].flatMap((at) => (at ? [settle(at)] : forms.slice(0, 1)));
  const finalists = forms.sort(byEnergy).slice(0, FINALISTS).map((form) => {
    const at = placeHydrogens(d, form.at, (p) => field(d, p).energy());
    return [form, ...(at === form.at ? [] : [settle(at)])].sort(byEnergy)[0]!;
  });
  if (!finalists.length) return null;
  const best = toChairs(saturatedRings(d), finalists.sort(byEnergy)[0]!, settle);
  const ff = field(d, breakSymmetry(best.at, 1e-3, seed));
  minimiseFully(ff, 500); // at most 500 iterations a run; the desktop uses MMFFOptimizeMolecule(maxIters=500)
  const at = positions(ff.built);
  const r = rules(d, []);
  return asDrawn(d, r, at) ? at : downhill(r, best.at).at; // MMFF94 turns the N=N of crowded cis azo compounds over
}

function generateOne(d: Drawn, seed: number): Vec3[] | null {
  const n = d.z.length;
  if (n === 1) return [[0, 0, 0]];
  if (n === 2) {
    const metal = d.z.findIndex((z) => METALS.has(z));
    const order = ["", "single", "double", "triple"][d.bonds[0]!.order]!;
    return [[0, 0, 0], [metal >= 0 ? metalBond(d, metal, 1 - metal) : bondReference(SYMBOLS[d.z[0]!]!, SYMBOLS[d.z[1]!]!, order).typical, 0, 0]];
  }
  const known = !shapesOf(d).length && mmffCovers(build(d.z.map((z, i) => ({ z, charge: d.charge[i]!, isotope: 0, pos: [...d.at[i]!, 0] })), d.bonds), "MMFF94s");
  return known ? lowest(d, seed) : (embed(d, seed) ?? conformers(d, seed, 1).next().value ?? null);
}

/** Of how many forms, at most, the lowest is taken. */
export const formsCompared = (d: Drawn): number => Math.max(...moleculesOf(d.near).map(({ length }) => (length > 2 ? formsOf(length) : 1)));

/** Coordinates for every atom of a drawing, or null if a molecule of it has none. `partial`: the atoms' partial charges,
 * by which separate molecules find their places. */
export function generate(d: Drawn, partial: number[], seed: number): Vec3[] | null {
  const parts = moleculesOf(d.near);
  const out = new Array<Vec3>(d.z.length);
  for (const part of parts) {
    const at = generateOne(parts.length > 1 ? only(d, part) : d, seed);
    if (!at) return null;
    part.forEach((i, k) => (out[i] = at[k]!));
  }
  return setApart(out, parts, d.z.map((z, i) => ({ z, charge: d.charge[i]!, partial: partial[i]!, neighbours: d.near[i]!.map((b) => b.atom) })));
}
