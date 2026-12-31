/**
 * 3D coordinates for a structure drawn flat: the lowest of several forms by OpenChemLib's conformer generator, polished with
 * MMFF94s, for what MMFF94 covers, by itself or with a lighter element of the same group (sulfur for selenium); the distance
 * geometry of embed.ts for the rest. Separate molecules are generated one by one and set beside each other.
 */
import * as OCL from "openchemlib";
import { formsOf, lonePairs, placeHydrogens, rotors, saturatedRings, toChairs, turnBonds, turnsOf, type Form, type Settle, type Turn } from "./conformers";
import { asDrawn, asItself, downhill, embed, rules, shapesOf, sound, withTurns, type Drawn } from "./embed";
import { build, closeValences, enough, ForceField, LARGE, mmffCovers, minimiseFully, positions, ROUGHLY, type Variant } from "./ocl";
import { setApart } from "./packing";
import { METALS, NONE, typicalLengths } from "./shapes";
import { breakSymmetry, DEGREE, dihedral, type Vec3 } from "./vectors";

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
    bonds: d.bonds.filter((b) => place.has(b.a)).map((b) => ({
      ...b, a: place.get(b.a)!, b: place.get(b.b)!, cis: b.cis && [place.get(b.cis[0])!, place.get(b.cis[1])!, b.cis[2]],
    })),
    stated: new Map([...d.stated].filter(([i]) => place.has(i)).map(([i, s]) => [place.get(i)!, { ...s, corner: new Map([...s.corner].map(([a, at]) => [place.get(a) ?? NONE, at])) }])),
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

/** A minimisation as far as it takes to tell forms apart, in less time than a full one. The tolerance is relative to the
 * energy, so a molecule with a large one needs it tight: at 0.1 sucrose's forms were left up to 14 kcal/mol too high. A form
 * that MMFF94 makes another isomer of (the N=N of crowded cis azo compounds turns over) stays as it was. Two large groups on
 * one side of a double bond push it open where they meet halfway round (cis-di-tert-butyldiphosphene: 80°, 13 kcal/mol too
 * high). From a flat start they bend aside instead: a double bond left twisted or turned over is tried from there. */
export function settleBy(d: Drawn, variant: Variant, roughly = false): Settle {
  const r = rules(d, []);
  const flat = r.torsions.flatMap(([a, b, c, e, fold, phase]): Turn[] => (fold === 1 ? [[a, b, c, e, phase]] : []));
  const twisted = (at: Vec3[]) => flat.some(([a, b, c, e, phase]) => Math.cos((dihedral(at[a]!, at[b]!, at[c]!, at[e]!) - phase) * DEGREE) < Math.SQRT1_2);
  const down = (from: Vec3[]): Form & { twisted: boolean } => {
    const start = breakSymmetry(from, 1e-3);
    const ff = field(d, start, variant);
    const before = ff.energy();
    const steps = enough(d.z.length);
    const code = roughly ? ff.settle(steps, ROUGHLY[1]) : ff.minimise(steps, 0.01);
    const [at, energy] = code === 0 ? [positions(ff.built), ff.energy()] : [start, before];
    return { ...(asDrawn(d, r, at) ? { at, energy } : { at: start, energy: Infinity }), twisted: twisted(at) };
  };
  return (from, turns = []) => {
    const form = down(withTurns(r, from, turns));
    if (!form.twisted) return form;
    const opened = down(withTurns(r, from, [...turns, ...flat]));
    return form.energy < opened.energy ? form : opened;
  };
}

const FINALISTS = 3;
/** Atoms of a ring; OpenChemLib takes over a minute for a large molecule with a larger one (cyclosporin), embed.ts some seconds. */
const WIDE = 24;

/** The lowest form of a molecule that MMFF94 covers, or null where nothing gives the isomer that is stated: a cage's bridge
 * across its outside, a five-membered ring fused trans to a cyclopropane. A large molecule gets one form. */
function lowest(d: Drawn, seed: number): Vec3[] | null {
  const large = d.z.length > LARGE;
  const downTo = settleBy(d, "MMFF94s", large);
  const settle: Settle = (from, turns) => {
    const { at, energy } = downTo(from, turns);
    return { at, energy: energy + lonePairs(d, at) };
  };
  const byEnergy = (p: Form, q: Form) => p.energy - q.energy;
  const ways = [() => [...conformers(d, seed, formsOf(d.z.length))], () => [embed(d, seed)].flatMap((at) => (at ? [at] : []))];
  if (large && d.rings.some((ring) => ring.length > WIDE)) ways.reverse();
  let forms: Form[] = [];
  for (const way of ways) {
    if (forms.some((form) => form.energy < Infinity)) break;
    const made = way().map((at) => settle(at));
    forms = made.length ? made : forms.slice(0, 1);
  }
  const r = rules(d, []);
  if (large) return forms.map((form) => form.at).find((at) => asDrawn(d, r, at)) ?? null;
  const finalists = forms.sort(byEnergy).slice(0, FINALISTS).map((form) => {
    const at = placeHydrogens(d, form.at, (p) => field(d, p).energy() + lonePairs(d, p));
    return [form, ...(at === form.at ? [] : [settle(at)])].sort(byEnergy)[0]!;
  });
  if (!finalists.length) return null;
  const chairs = toChairs(saturatedRings(d), finalists.sort(byEnergy)[0]!, settle);
  const best = turnBonds(rotors(d, d.hybrid), chairs, settle, turnsOf(d.z.length));
  const ff = field(d, breakSymmetry(best.at, 1e-3, seed));
  minimiseFully(ff, enough(d.z.length));
  const at = positions(ff.built);
  return [at, best.at].find((form) => asDrawn(d, r, form)) ?? null;
}

/** The element above in the periodic table, or the one above that. */
const LIGHTER = new Map([[34, 16], [52, 16], [33, 15], [51, 15], [83, 15], [32, 14], [50, 14], [82, 14], [31, 13], [49, 13]]);

/** Whether MMFF94 covers a molecule. The one halogen it knows with more than one neighbour is that of perchlorates. */
const covered = (d: Drawn) =>
  shapesOf(d).every((s) => d.z[s.atom] === 17 && d.near[s.atom]!.length === 4) && mmffCovers(build(d.z.map((z, i) => ({ z, charge: d.charge[i]!, isotope: 0, pos: [...d.at[i]!, 0] })), d.bonds), "MMFF94s");

function generateOne(d: Drawn, partial: number[], seed: number): Vec3[] | null {
  const n = d.z.length;
  if (n === 1) return [[0, 0, 0]];
  if (n === 2) {
    return [[0, 0, 0], [typicalLengths(d, d.bonds)[0]!, 0, 0]];
  }
  if (covered(d)) return lowest(d, seed);
  const standIns = new Set(d.z.flatMap((z, i) => (LIGHTER.has(z) ? [i] : [])));
  const relative = { ...d, z: d.z.map((z) => LIGHTER.get(z) ?? z) };
  const like = standIns.size && covered(relative) ? lowest(relative, seed) : null;
  const at = like && asItself(d, like, standIns);
  if (at && asDrawn(d, rules(d, []), at)) return at;
  const own = embed(d, seed, d.z.some((z) => METALS.has(z)) ? undefined : partial);
  const r = own ? null : rules(d, shapesOf(d));
  return own ?? [...conformers(d, seed, 1)].map((from) => downhill(r!, from).at).find((form) => sound(r!, n, form) && asDrawn(d, r!, form)) ?? null;
}

/** Of how many forms, at most, the lowest is taken. */
export const formsCompared = (d: Drawn): number => Math.max(...moleculesOf(d.near).map(({ length }) => (length > 2 ? formsOf(length) + turnsOf(length) : 1)));

/** Coordinates for every atom of a drawing, or null if a molecule of it has none. `partial`: the atoms' partial charges,
 * by which separate molecules find their places. */
export function generate(d: Drawn, partial: number[], seed: number): Vec3[] | null {
  const parts = moleculesOf(d.near);
  const out = new Array<Vec3>(d.z.length);
  for (const part of parts) {
    const at = generateOne(parts.length > 1 ? only(d, part) : d, part.map((i) => partial[i]!), seed);
    if (!at) return null;
    part.forEach((i, k) => (out[i] = at[k]!));
  }
  return setApart(out, parts, d.z.map((z, i) => ({ z, charge: d.charge[i]!, partial: partial[i]!, neighbours: d.near[i]!.map((b) => b.atom) })));
}
