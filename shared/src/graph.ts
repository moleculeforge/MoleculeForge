/** Molecular graph types and the normalised view every rule, hash and score works on. */
import { isCoordinationMetal, isMetal, isSaltMetal } from "./chemistryConstants.ts";

export type Vec3 = readonly [number, number, number];
export type BondOrder = 1 | 2 | 3 | 1.5;

export interface SnapAtom {
  readonly z: number;
  readonly charge: number;
  readonly pos: Vec3;
}
export interface SnapBond {
  readonly a: number;
  readonly b: number;
  readonly order: BondOrder;
}
/** A molecule as the game sees it: explicit hydrogens, integer formal charges, 3D positions in Å. */
export interface Snapshot {
  readonly atoms: readonly SnapAtom[];
  readonly bonds: readonly SnapBond[];
}

export type BondKind = "covalent" | "coordinate" | "ionic";
export interface MolBond {
  readonly a: number;
  readonly b: number;
  /** Kekulé order (1, 2, 3); 1 for coordinate and ionic links. */
  order: 1 | 2 | 3;
  readonly kind: BondKind;
  /** On an alternating cycle: every Kekulé drawing of the molecule marks the same bonds. */
  delocalized: boolean;
  /** One of several equivalent X–O bonds (carboxylate, nitro, sulfate …). */
  oxo: boolean;
}
export interface MolAtom {
  readonly z: number;
  /** Formal charge after ionic bonds have been turned into ions. */
  charge: number;
  readonly pos: Vec3;
  /** Indices into bonds, by kind. */
  readonly covalent: number[];
  readonly coordinate: number[];
}
export interface Mol {
  readonly atoms: MolAtom[];
  readonly bonds: MolBond[];
  /** False when bonds drawn as aromatic have no valid Kekulé structure. */
  kekulized: boolean;
}

export const other = (bond: { a: number; b: number }, atom: number): number => (bond.a === atom ? bond.b : bond.a);

/** Covalent neighbours of an atom. */
export const neighbors = (mol: Mol, atom: number): number[] => mol.atoms[atom]!.covalent.map((i) => other(mol.bonds[i]!, atom));
/** Covalent and coordinate neighbours: everything that takes up space around the atom. */
export const ligands = (mol: Mol, atom: number): number[] =>
  [...mol.atoms[atom]!.covalent, ...mol.atoms[atom]!.coordinate].map((i) => other(mol.bonds[i]!, atom));
/** Sum of covalent bond orders. */
export const bondOrderSum = (mol: Mol, atom: number): number => mol.atoms[atom]!.covalent.reduce((sum, i) => sum + mol.bonds[i]!.order, 0);

/**
 * Decide what each drawn bond is. A bond from sodium, potassium, lithium, calcium or a
 * salt-forming magnesium to a non-metal is an ionic contact (one electron moves per bond order);
 * a bond to a transition metal, or to a magnesium held by two or more nitrogens, is a
 * coordinate bond and does not count towards the donor's valence.
 */
export function classifyBonds(snapshot: Snapshot): BondKind[] {
  const { atoms, bonds } = snapshot;
  const nitrogenDonors = new Array<number>(atoms.length).fill(0);
  for (const { a, b } of bonds) {
    if (atoms[a]!.z === 7) nitrogenDonors[b]!++;
    if (atoms[b]!.z === 7) nitrogenDonors[a]!++;
  }
  return bonds.map(({ a, b }) => {
    const metal = isMetal(atoms[a]!.z) ? a : isMetal(atoms[b]!.z) ? b : -1;
    if (metal < 0) return "covalent";
    const z = atoms[metal]!.z;
    const chelated = isCoordinationMetal(z) && (!isSaltMetal(z) || nitrogenDonors[metal]! >= 2);
    return chelated ? "coordinate" : "ionic";
  });
}

export const totalCharge = (atoms: readonly { charge: number }[]): number => atoms.reduce((sum, a) => sum + a.charge, 0);

/** Connected components over the given bonds, as sorted atom lists. */
export function components(count: number, links: readonly { a: number; b: number }[]): number[][] {
  const next: number[][] = Array.from({ length: count }, () => []);
  for (const { a, b } of links) {
    next[a]!.push(b);
    next[b]!.push(a);
  }
  const seen = new Uint8Array(count);
  const out: number[][] = [];
  for (let start = 0; start < count; start++) {
    if (seen[start]) continue;
    seen[start] = 1;
    const queue = [start];
    for (let head = 0; head < queue.length; head++) {
      for (const n of next[queue[head]!]!) {
        if (!seen[n]) {
          seen[n] = 1;
          queue.push(n);
        }
      }
    }
    out.push(queue.sort((x, y) => x - y));
  }
  return out;
}

export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const dist = (a: Vec3, b: Vec3): number => norm(sub(a, b));
/** Unit vector; the zero vector stays zero, so coincident atoms never produce NaN. */
export const unit = (a: Vec3): Vec3 => {
  const n = norm(a);
  return n > 1e-9 ? scale(a, 1 / n) : [0, 0, 0];
};
