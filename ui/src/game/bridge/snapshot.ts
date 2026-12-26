/** Read-only mapping between the simulator's documents and the game core's snapshots (introspection layer 2). */
import type { Atom, Bond, BondOrderT, Molecule, Wedge } from "@/ipc/schema";
import { addAtom, addBond, type Doc, emptyDoc, freeDirection2D, BOND_2D, normalizeLayout, type Vec2 } from "@/lib/molecule";
import type { Analysis } from "@shared/canonical.ts";
import { elementBySymbol, elementByZ } from "@shared/chemistryConstants.ts";
import { type BondOrder, type Snapshot, type Vec3, neighbors } from "@shared/graph.ts";
import { chiralVolume } from "@shared/physics.ts";
import type { CompactStructure } from "@shared/structure.ts";
import { decodeStructure, structureLayout } from "@shared/structure.ts";

const TO_ORDER: Record<BondOrderT, BondOrder> = { single: 1, double: 2, triple: 3, aromatic: 1.5 };
const FROM_ORDER = new Map<BondOrder, BondOrderT>([[1, "single"], [2, "double"], [3, "triple"], [1.5, "aromatic"]]);

/** The simulator's atoms and bonds as the game core sees them. Nothing native is renamed or changed; an element outside the game's 28 becomes 0. */
export function mapNativeStateToCanonicalSnapshot(m: Pick<Molecule, "atoms" | "bonds">): Snapshot {
  return {
    atoms: m.atoms.map((a) => ({ z: elementBySymbol(a.el)?.z ?? 0, charge: a.charge, pos: [a.x, a.y, a.z] as Vec3 })),
    bonds: m.bonds.map((b) => ({ a: b.a, b: b.b, order: TO_ORDER[b.order] })),
  };
}

const nativeAtoms = (s: Snapshot): Atom[] =>
  s.atoms.map((a, i) => ({ i, el: elementByZ(a.z)?.symbol ?? "C", x: a.pos[0], y: a.pos[1], z: a.pos[2], charge: a.charge, isotope: null, hCount: null }));
const nativeBonds = (s: Snapshot): Bond[] => s.bonds.map((b) => ({ a: b.a, b: b.b, order: FROM_ORDER.get(b.order)!, stereo: "none" }));

/** A simulator document for a snapshot. `layout` is a 2D drawing with y upwards; without one the 3D shape is seen from the front. */
export function docFromSnapshot(s: Snapshot, layout?: readonly (readonly [number, number])[], name = ""): Doc {
  const doc = emptyDoc();
  const molecule: Molecule = { ...doc.molecule, name, atoms: nativeAtoms(s), bonds: nativeBonds(s) };
  const flat = layout ?? s.atoms.map((a) => [a.pos[0], a.pos[1]] as const);
  return { molecule, layout: normalizeLayout(molecule, flat.map(([x, y]) => [x, -y] as Vec2)) };
}
export const docFromStructure = (s: CompactStructure, name = ""): Doc => docFromSnapshot(decodeStructure(s), structureLayout(s), name);

/** Append the atoms and bonds a snapshot has beyond the document's (new hydrogens) and take over its coordinates. */
export function withSnapshot(doc: Doc, s: Snapshot): Doc {
  let next = doc;
  for (let i = doc.molecule.atoms.length; i < s.atoms.length; i++) {
    const bond = s.bonds.find((b) => b.b === i || b.a === i)!;
    const anchor = bond.a === i ? bond.b : bond.a;
    const [dx, dy] = freeDirection2D(next, anchor);
    const [x, y] = next.layout[anchor]!;
    next = addAtom(next, elementByZ(s.atoms[i]!.z)!.symbol, [x + dx * BOND_2D, y + dy * BOND_2D], [...s.atoms[i]!.pos]).doc;
    next = addBond(next, anchor, i, FROM_ORDER.get(bond.order)!).doc;
  }
  return { ...next, molecule: { ...next.molecule, atoms: next.molecule.atoms.map((a, i) => ({ ...a, x: s.atoms[i]!.pos[0], y: s.atoms[i]!.pos[1], z: s.atoms[i]!.pos[2] })) } };
}

/** True when two documents have the same elements, charges and bonds, whatever their coordinates. */
export const sameGraph = (a: Molecule, b: Molecule): boolean =>
  a === b ||
  ((a.bonds === b.bonds || (a.bonds.length === b.bonds.length && a.bonds.every((x, i) => x.a === b.bonds[i]!.a && x.b === b.bonds[i]!.b && x.order === b.bonds[i]!.order))) &&
    (a.atoms === b.atoms || (a.atoms.length === b.atoms.length && a.atoms.every((x, i) => x.el === b.atoms[i]!.el && x.charge === b.atoms[i]!.charge))));

/**
 * Wedges that make the flat drawing say what the 3D model shows: for every readable stereocentre one
 * bond (to a hydrogen or a chain end when there is one) is drawn towards or away from the viewer.
 */
export function wedgesFor(doc: Doc, analysis: Analysis): Wedge[] {
  const { mol, stereo } = analysis;
  const used = new Set<number>();
  const out: Wedge[] = [];
  for (const [centre, label] of stereo.centers) {
    if (label !== "R" && label !== "S") continue;
    const around = neighbors(mol, centre).sort((x, y) => x - y);
    if (around.length !== 4) continue;
    const real = chiralVolume(mol.atoms.map((a) => a.pos), around);
    const bondTo = (n: number) => mol.bonds.findIndex((b) => (b.a === centre && b.b === n) || (b.b === centre && b.a === n));
    const choice = [...around].sort((x, y) => rank(x) - rank(y)).find((n) => !used.has(bondTo(n)));
    if (choice === undefined) continue;
    const raised = around.map((n): Vec3 => {
      const [x, y] = doc.layout[n]!;
      return [x, -y, n === choice ? 1.5 : 0];
    });
    const drawn = chiralVolume(raised, [0, 1, 2, 3]);
    if (Math.abs(drawn) < 1e-3) continue; // two neighbours lie on one line in the drawing: a wedge would say nothing
    used.add(bondTo(choice));
    out.push({ bond: bondTo(choice), kind: drawn * real > 0 ? "wedge" : "hash", from: centre });
  }
  return out;

  /** Hydrogens first, then chain ends, then non-stereo neighbours: the usual drawing order. */
  function rank(n: number): number {
    const degree = mol.atoms[n]!.covalent.length;
    return (mol.atoms[n]!.z === 1 ? 0 : degree === 1 ? 1 : stereo.centers.has(n) ? 3 : 2) + degree / 10;
  }
}
