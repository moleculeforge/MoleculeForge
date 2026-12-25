/**
 * Audit loop 57: how the 3D view draws a structure (`structureMeshes.ts`). Atoms more than about 1 Å from the centre of the
 * first frame could not be clicked, in a vibration the bonds stood still while the atoms moved, H₂ swung through itself,
 * and the space-filling style had radii of its own for ten elements and one for all others.
 */
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  atomRadii,
  bondLines,
  detailFor,
  displacedPositions,
  FACETS,
  placeAtoms,
  placeBonds,
  placeMarks,
  type Positions,
  restPositions,
  swingOf,
  withRoom,
} from "@/features/canvas/structureMeshes";
import type { Molecule } from "@/ipc/schema";
import { emptyMolecule } from "@/lib/molecule";

type Order = Molecule["bonds"][number]["order"];

function molecule(atoms: [string, number, number, number][], bonds: [number, number, Order?][] = []): Molecule {
  return {
    ...emptyMolecule("m"),
    atoms: atoms.map(([el, x, y, z], i) => ({ i, el, x, y, z, charge: 0, isotope: null, hCount: null })),
    bonds: bonds.map(([a, b, order = "single"]) => ({ a, b, order, stereo: "none" })),
  } as Molecule;
}

const balls = (count = 8) => new THREE.InstancedMesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial(), count);
const sticks = (count = 8) => new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 8), new THREE.MeshBasicMaterial(), count);

/** Where an instance stands, which way its long side points, and how long and thick it is. */
function placed(mesh: THREE.InstancedMesh, i: number) {
  const matrix = new THREE.Matrix4();
  mesh.getMatrixAt(i, matrix);
  const at = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  const size = new THREE.Vector3();
  matrix.decompose(at, turn, size);
  return { at, along: new THREE.Vector3(0, 1, 0).applyQuaternion(turn), size };
}

/** The first instance a ray along −z through (x, y) meets. */
function hit(mesh: THREE.InstancedMesh, x: number, y: number): number | undefined {
  mesh.updateMatrixWorld();
  return new THREE.Raycaster(new THREE.Vector3(x, y, 50), new THREE.Vector3(0, 0, -1)).intersectObject(mesh)[0]?.instanceId;
}

describe("level of detail", () => {
  it("keeps typical molecules smooth and never gets finer with more atoms", () => {
    for (const software of [false, true]) {
      expect([1, 60, 100].map((n) => detailFor(n, software))).toEqual([0, 0, 0]);
      const detail = Array.from({ length: 6000 }, (_, n) => detailFor(n, software));
      expect(detail.every((d, n) => n === 0 || d >= detail[n - 1]!)).toBe(true);
      expect(FACETS[detail.at(-1)!]).toBeDefined();
    }
  });

  it("spares a processor that has to draw the view itself", () => {
    expect([101, 300, 301, 501, 1500, 1501, 5001].map((n) => detailFor(n, false))).toEqual([0, 0, 1, 1, 1, 2, 2]);
    expect([101, 300, 301, 501, 1500, 1501, 5001].map((n) => detailFor(n, true))).toEqual([1, 1, 2, 2, 2, 3, 3]);
    const triangles = FACETS.map(({ ball: [round, down], stick }) => 2 * round * (down - 1) + 4 * stick);
    expect(triangles).toEqual([...triangles].sort((a, b) => b - a));
  });
});

describe("what the pointer finds", () => {
  it("atoms and bonds placed after the first frame, however far out", () => {
    const atoms = balls();
    const bonds = sticks();
    placeAtoms(atoms, [], new Float64Array(0));
    placeBonds(bonds, [], new Float64Array(0));
    expect([hit(atoms, 0, 0), hit(bonds, 0, 0)]).toEqual([undefined, undefined]); // Three.js now keeps the sphere round nothing
    const m = molecule([["C", 0, 0, 0], ["C", 12, 5, 0], ["C", 13.5, 5, 0]], [[1, 2]]);
    placeAtoms(atoms, atomRadii(m, "ball-and-stick", () => 1), restPositions(m));
    placeBonds(bonds, bondLines(m, "ball-and-stick"), restPositions(m));
    expect([hit(atoms, 0, 0), hit(atoms, 12, 5), hit(atoms, 13.5, 5)]).toEqual([0, 1, 2]);
    expect([hit(bonds, 12.4, 5), hit(bonds, 13.1, 5)]).toEqual([0, 1]);
    // ... and where they have moved to, no longer where they were.
    placeAtoms(atoms, [0.3, 0.3, 0.3], Float64Array.from([0, 0, 0, -20, 0, 0, 13.5, 5, 0]));
    expect([hit(atoms, 12, 5), hit(atoms, -20, 0)]).toEqual([undefined, 1]);
  });

  it("marks stand round their own atoms, with their own radii", () => {
    const marks = balls();
    placeMarks(marks, [{ atom: 2, radius: 0.5 }, { atom: 0, radius: 0.7 }], Float64Array.from([0, 0, 0, 1, 1, 1, 4, 5, 6]));
    expect(marks.count).toBe(2);
    expect(placed(marks, 0).at.toArray()).toEqual([4, 5, 6]);
    expect([placed(marks, 0).size.x, placed(marks, 1).size.x].map((r) => Number(r.toFixed(6)))).toEqual([0.5, 0.7]);
    expect(placed(marks, 1).at.toArray()).toEqual([0, 0, 0]);
  });

  it("a mesh grows when a structure does, and keeps its place in the scene", () => {
    const scene = new THREE.Scene();
    const small = balls(4);
    small.renderOrder = 3;
    small.userData.kind = "atoms";
    scene.add(small);
    expect(withRoom(small, 4)).toBe(small);
    const larger = withRoom(small, 5);
    expect(larger.instanceMatrix.count).toBe(8);
    expect(scene.children).toEqual([larger]);
    expect([larger.renderOrder, larger.userData.kind, larger.frustumCulled]).toEqual([3, "atoms", false]);
  });
});

describe("bonds", () => {
  const ends = (mesh: THREE.InstancedMesh, line: number) => {
    const [first, second] = [placed(mesh, line * 2), placed(mesh, line * 2 + 1)];
    const reach = (half: ReturnType<typeof placed>, way: 1 | -1) => half.at.clone().addScaledVector(half.along, (way * half.size.y) / 2);
    return { from: reach(first, -1), middle: [reach(first, 1), reach(second, -1)] as const, to: reach(second, 1), radius: first.size.x };
  };
  const near = (a: THREE.Vector3, b: THREE.Vector3) => expect(a.distanceTo(b)).toBeLessThan(1e-6);

  it("run from atom to atom in two halves, side by side where there is more than one line", () => {
    const at = { a: new THREE.Vector3(1, 2, 3), b: new THREE.Vector3(2, 3, 3.5) };
    for (const [order, count] of [["single", 1], ["double", 2], ["triple", 3], ["aromatic", 2]] as const) {
      const m = molecule([["C", 1, 2, 3], ["N", 2, 3, 3.5]], [[0, 1, order]]);
      const mesh = sticks();
      const lines = bondLines(m, "ball-and-stick");
      placeBonds(mesh, lines, restPositions(m));
      expect([lines.length, mesh.count]).toEqual([count, 2 * count]);
      const middle = new THREE.Vector3();
      for (let k = 0; k < count; k++) {
        const line = ends(mesh, k);
        near(line.middle[0], line.middle[1]);
        const aside = line.from.clone().sub(at.a);
        near(line.to.clone().sub(at.b), aside);
        expect(Math.abs(aside.dot(at.b.clone().sub(at.a)))).toBeLessThan(1e-6);
        middle.add(aside);
        if (k > 0) expect(line.from.distanceTo(ends(mesh, k - 1).from)).toBeGreaterThan(line.radius + ends(mesh, k - 1).radius);
      }
      near(middle, new THREE.Vector3());
    }
    expect(bondLines(molecule([["C", 0, 0, 0], ["C", 1.5, 0, 0]], [[0, 1]]), "spacefill")).toEqual([]);
  });

  it("follow their atoms in a vibration, their lines square to the bond, and come back", () => {
    const m = molecule([["C", 0, 0, 0], ["O", 1.2, 0, 0], ["H", -0.6, 0.9, 0], ["H", -0.6, -0.9, 0]], [[0, 1, "double"], [0, 2], [0, 3]]);
    const lines = bondLines(m, "ball-and-stick");
    const rest = restPositions(m);
    const mode = [[0, 0.1, 0], [0, -0.3, 0.2], [0.5, 0, 0], [-0.5, 0, 0]];
    const mesh = sticks(16);
    const centre = (at: Positions, i: number) => new THREE.Vector3().fromArray(at, i * 3);
    placeBonds(mesh, lines, rest);
    const before = ends(mesh, 0).from;
    for (const phase of [1, -0.6]) {
      const at = displacedPositions(rest, mode, phase);
      expect(at[1]).toBeCloseTo(0.1 * phase, 12);
      placeBonds(mesh, lines, at);
      lines.forEach((line, k) => {
        const { from, to } = ends(mesh, k);
        const [a, b] = [centre(at, line.a), centre(at, line.b)];
        expect(from.distanceTo(a)).toBeCloseTo(line.aside.length(), 6);
        expect(to.distanceTo(b)).toBeCloseTo(line.aside.length(), 6);
        expect(Math.abs(from.clone().sub(a).dot(b.clone().sub(a)))).toBeLessThan(1e-6);
      });
    }
    placeBonds(mesh, lines, displacedPositions(rest, mode, 0));
    near(ends(mesh, 0).from, before);
  });
});

describe("how far a vibration swings", () => {
  const both = (x: number) => [[-x, 0, 0], [x, 0, 0]];

  it("as far as shows well, but no atom comes near its neighbour", () => {
    const h2 = molecule([["H", 0, 0, 0], ["H", 0.74, 0, 0]], [[0, 1]]);
    const mode = both(Math.SQRT1_2);
    const swing = swingOf(h2, mode);
    const at = displacedPositions(restPositions(h2), mode, -swing);
    expect(at[3]! - at[0]!).toBeCloseTo((0.74 * 2) / 3, 9);
    // HF: nearly all of it is the hydrogen's, a third of 0.92 Å.
    const hf = molecule([["F", 0, 0, 0], ["H", 0.92, 0, 0]], [[0, 1]]);
    expect(swingOf(hf, [[-0.053, 0, 0], [0.9986, 0, 0]])).toBeCloseTo(0.92 / 3 / 1.0516, 6);
  });

  it("at most 0.6 Å for the atom that moves most, and never more than the mode itself", () => {
    const water = molecule([["O", 0, 0, 0], ["H", 0.76, 0.59, 0], ["H", -0.76, 0.59, 0]], []);
    expect(swingOf(water, [[0, 0, 0], [0, 0, 0.9], [0, 0, 0.1]])).toBeCloseTo(0.6 / 0.9, 9);
    expect(swingOf(water, [[0, 0, 0], [0, 0, 0.3], [0, 0, 0.1]])).toBe(1);
    expect(swingOf(water, [[0, 0, 0], [0, 0, 0], [0, 0, 0]])).toBe(1);
  });
});

describe("radii", () => {
  it("space-filling balls have the elements' own van der Waals radii, the others stay clear of one another", () => {
    const m = molecule([["C", 0, 0, 0], ["Se", 1.94, 0, 0], ["Cs", 0, 4, 0], ["H", 0, 0, 1.09]]);
    const vdw = { C: 1.7, Se: 1.9, Cs: 3.43, H: 1.1 } as Record<string, number>;
    expect(atomRadii(m, "spacefill", (el) => vdw[el]!)).toEqual([1.7, 1.9, 3.43, 1.1]);
    expect(new Set(atomRadii(m, "sticks", () => 9)).size).toBe(1);
    const usual = atomRadii(m, "ball-and-stick", () => 9);
    expect(usual[1]!).toBeGreaterThan(usual[0]!);
    expect(Math.max(...usual)).toBeLessThanOrEqual(0.42);
    expect(Math.min(...usual)).toBeGreaterThanOrEqual(0.17);
  });
});
