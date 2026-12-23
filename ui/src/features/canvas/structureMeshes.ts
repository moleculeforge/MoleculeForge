/**
 * How the 3D view draws a structure, as instance matrices: a ball for every atom, two half-sticks for
 * every line of a bond, and a mark round each atom that is selected or has an issue. Everything is
 * placed from one list of positions, so in a vibration the bonds and the marks go with their atoms.
 */
import * as THREE from "three";
import type { Molecule } from "@/ipc/schema";
import { covalentRadius } from "@/lib/molecule";

export type RenderStyle = "ball-and-stick" | "spacefill" | "sticks";

/** Atom positions, xyz after xyz (Å). */
export type Positions = Float64Array;

/** One line of a bond. A double, aromatic or triple bond has two or three, side by side. */
export interface BondLine {
  bond: number;
  a: number;
  b: number;
  radius: number;
  /** Which way and how far (Å) the line runs beside the bond's axis, in the structure at rest. */
  aside: THREE.Vector3;
}

/** A sphere round an atom. */
export interface Mark {
  atom: number;
  radius: number;
}

const STICK = 0.16;
const LINE_SPREAD = 0.17;

/** Facets of a ball (round and from pole to pole) and of a stick, from the finest to the coarsest. */
export const FACETS = [
  { ball: [32, 20], stick: 18 },
  { ball: [16, 12], stick: 10 },
  { ball: [10, 7], stick: 6 },
  { ball: [8, 5], stick: 5 },
] as const;

/**
 * Which of `FACETS` a structure is drawn with. The more atoms, the smaller each is on screen and the less its facets
 * show. A GPU keeps balls smooth up to 300 atoms; a view drawn by the processor, where the number of triangles sets the
 * frame rate, up to 100.
 */
export function detailFor(atoms: number, software: boolean): number {
  const steps = software ? [100, 300, 1500] : [300, 1500];
  return steps.filter((n) => atoms > n).length;
}

export function restPositions(molecule: Molecule): Positions {
  const at = new Float64Array(molecule.atoms.length * 3);
  molecule.atoms.forEach((a, i) => at.set([a.x, a.y, a.z], i * 3));
  return at;
}

/** The structure `phase` of the way along a normal mode's displacements (−1 to 1). */
export function displacedPositions(rest: Positions, mode: readonly (readonly number[])[], phase: number): Positions {
  return rest.map((v, k) => v + (mode[Math.floor(k / 3)]?.[k % 3] ?? 0) * phase);
}

const LARGEST_SWING = 0.6;
const LARGEST_STRETCH = 1 / 3;

/**
 * How far along a normal mode's displacements its animation swings each way. The displacements only give
 * directions and proportions (they are scaled to a total of 1, which is over 0.6 Å for each atom of H₂), so
 * the swing is as large as shows well: no atom moves more than 0.6 Å, and no bond's atoms come closer or
 * further apart by more than a third of its length. Otherwise light atoms would pass through their neighbours.
 */
export function swingOf(molecule: Molecule, mode: readonly (readonly number[])[]): number {
  const moved = (i: number) => new THREE.Vector3(...(mode[i] ?? []));
  const at = (i: number) => new THREE.Vector3(molecule.atoms[i]!.x, molecule.atoms[i]!.y, molecule.atoms[i]!.z);
  let swing = Math.min(...molecule.atoms.map((_, i) => LARGEST_SWING / (moved(i).length() || LARGEST_SWING)), 1);
  for (const { a, b } of molecule.bonds) {
    if (!molecule.atoms[a] || !molecule.atoms[b]) continue;
    const change = moved(b).sub(moved(a)).length();
    if (change > 0) swing = Math.min(swing, (LARGEST_STRETCH * at(b).distanceTo(at(a))) / change);
  }
  return swing;
}

/** The balls' radii (Å). Space-filling balls have the van der Waals radii the Elements screen gives. */
export function atomRadii(molecule: Molecule, style: RenderStyle, vdwRadius: (symbol: string) => number): number[] {
  return molecule.atoms.map((a) =>
    style === "spacefill" ? vdwRadius(a.el) : style === "sticks" ? STICK : Math.max(0.17, Math.min(0.42, covalentRadius(a.el) * 0.42)),
  );
}

/** The lines the bonds are drawn with (none in the space-filling style, whose balls hide them). */
export function bondLines(molecule: Molecule, style: RenderStyle): BondLine[] {
  if (style === "spacefill") return [];
  const lines: BondLine[] = [];
  const axis = new THREE.Vector3();
  const up = new THREE.Vector3();
  molecule.bonds.forEach((bond, index) => {
    const a = molecule.atoms[bond.a];
    const b = molecule.atoms[bond.b];
    if (!a || !b) return;
    axis.set(b.x - a.x, b.y - a.y, b.z - a.z).normalize();
    up.set(0, 0, 1);
    if (Math.abs(axis.dot(up)) > 0.9) up.set(0, 1, 0);
    const side = new THREE.Vector3().crossVectors(axis, up).normalize();
    const count = bond.order === "double" || bond.order === "aromatic" ? 2 : bond.order === "triple" ? 3 : 1;
    const radius = style === "sticks" ? STICK : count === 1 ? 0.11 : 0.075;
    for (let k = 0; k < count; k++) {
      const offset = count === 1 ? 0 : count === 2 ? (k - 0.5) * LINE_SPREAD * 1.4 : (k - 1) * LINE_SPREAD;
      lines.push({
        bond: index,
        a: bond.a,
        b: bond.b,
        radius: bond.order === "aromatic" && k === 1 ? radius * 0.6 : radius,
        aside: side.clone().multiplyScalar(offset),
      });
    }
  });
  return lines;
}

/**
 * After instances have moved. Three.js works out the sphere round all of a mesh's instances once (when it
 * first draws the mesh, so round an empty canvas's nothing) and keeps it, and the pointer finds no atom or
 * bond outside that sphere: it has to be worked out again.
 */
function moved(mesh: THREE.InstancedMesh, count: number): void {
  mesh.count = count;
  mesh.instanceMatrix.needsUpdate = true;
  mesh.boundingSphere = null;
  mesh.boundingBox = null;
}

const matrix = new THREE.Matrix4();

export function placeAtoms(mesh: THREE.InstancedMesh, radii: readonly number[], at: Positions): void {
  radii.forEach((r, i) => mesh.setMatrixAt(i, matrix.makeScale(r, r, r).setPosition(at[i * 3]!, at[i * 3 + 1]!, at[i * 3 + 2]!)));
  moved(mesh, radii.length);
}

export function placeMarks(mesh: THREE.InstancedMesh, marks: readonly Mark[], at: Positions): void {
  marks.forEach(({ atom, radius: r }, k) =>
    mesh.setMatrixAt(k, matrix.makeScale(r, r, r).setPosition(at[atom * 3]!, at[atom * 3 + 1]!, at[atom * 3 + 2]!)),
  );
  moved(mesh, marks.length);
}

const UP = new THREE.Vector3(0, 1, 0);

/** Each line as two half-sticks, the first in the colour of atom `a`, the second in that of `b`. */
export function placeBonds(mesh: THREE.InstancedMesh, lines: readonly BondLine[], at: Positions): void {
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const axis = new THREE.Vector3();
  const aside = new THREE.Vector3();
  const centre = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  lines.forEach((line, i) => {
    a.fromArray(at, line.a * 3);
    b.fromArray(at, line.b * 3);
    axis.subVectors(b, a);
    const length = axis.length();
    axis.normalize();
    // Keep the line square to the bond as it turns, at its distance.
    const distance = line.aside.length();
    aside.copy(line.aside).addScaledVector(axis, -axis.dot(line.aside)).setLength(distance);
    turn.setFromUnitVectors(UP, axis);
    scale.set(line.radius, length / 2, line.radius);
    for (let half = 0; half < 2; half++) {
      centre.copy(a).addScaledVector(axis, length * (half ? 0.75 : 0.25)).add(aside);
      mesh.setMatrixAt(i * 2 + half, matrix.compose(centre, turn, scale));
    }
  });
  moved(mesh, lines.length * 2);
}

/** `mesh` if it has room for `needed` instances, or a larger one in its place in the scene. */
export function withRoom(mesh: THREE.InstancedMesh, needed: number): THREE.InstancedMesh {
  if (needed <= mesh.instanceMatrix.count) return mesh;
  const next = new THREE.InstancedMesh(mesh.geometry, mesh.material, Math.max(needed, mesh.instanceMatrix.count * 2));
  next.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  next.frustumCulled = false;
  next.renderOrder = mesh.renderOrder;
  next.userData = { ...mesh.userData };
  mesh.parent?.add(next);
  mesh.removeFromParent();
  mesh.dispose();
  return next;
}
