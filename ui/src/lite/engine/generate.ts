/**
 * 3D coordinates for a structure drawn flat: OpenChemLib's conformer generator with an MMFF94s polish for what MMFF94
 * covers, the distance geometry of embed.ts for the rest. Separate molecules are generated one by one and set beside each
 * other.
 */
import * as OCL from "openchemlib";
import { embed, shapesOf, type Drawn } from "./embed";
import { breakSymmetry, build, closeValences, ForceField, mmffCovers, minimiseFully, positions } from "./ocl";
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

/** A conformer by OpenChemLib, which reads the stereochemistry off the drawing's wedges; null where it finds none. */
function conformer(d: Drawn, seed: number): Vec3[] | null {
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
  try {
    const made = new OCL.ConformerGenerator(seed).getOneConformerAsMolecule(mol);
    if (!made || made.getAllAtoms() !== d.z.length) return null;
    return place.map((k) => [made.getAtomX(k), made.getAtomY(k), made.getAtomZ(k)]);
  } catch {
    return null;
  }
}

const built = (d: Drawn, at: Vec3[]) => build(d.z.map((z, i) => ({ z, charge: d.charge[i]!, isotope: d.isotope[i]!, pos: at[i]! })), d.bonds);

function polished(d: Drawn, at: Vec3[], seed: number): Vec3[] {
  const ff = new ForceField(built(d, breakSymmetry(at, 1e-3, seed)), "MMFF94s");
  minimiseFully(ff, 500); // at most 500 iterations a run; the desktop uses MMFFOptimizeMolecule(maxIters=500)
  return positions(ff.built);
}

function generateOne(d: Drawn, seed: number): Vec3[] | null {
  const n = d.z.length;
  if (n === 1) return [[0, 0, 0]];
  if (n === 2) {
    const metal = d.z.findIndex((z) => METALS.has(z));
    const order = ["", "single", "double", "triple"][d.bonds[0]!.order]!;
    return [[0, 0, 0], [metal >= 0 ? metalBond(d, metal, 1 - metal) : bondReference(SYMBOLS[d.z[0]!]!, SYMBOLS[d.z[1]!]!, order).typical, 0, 0]];
  }
  if (shapesOf(d).length || !mmffCovers(built(d, d.at.map(([x, y]) => [x, y, 0])), "MMFF94s")) return embed(d, seed) ?? conformer(d, seed);
  const at = conformer(d, seed) ?? embed(d, seed);
  return at && polished(d, at, seed);
}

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
