/** A molecule as a 3D object for the game's own scenes, in the sizes and colours of the simulator's canvas. */
import * as THREE from "three";
import { elementByZ } from "@shared/chemistryConstants.ts";
import type { Snapshot } from "@shared/graph.ts";
import type { AtomSkin } from "@shared/rewards.ts";
import { skinMaterials } from "../bridge/skins";
import { atomColor } from "../lib/colors";

const UP = new THREE.Vector3(0, 1, 0);

/** Radius (Å) of a sphere around the centre that holds the whole molecule. */
export function reach(snapshot: Snapshot): number {
  const n = snapshot.atoms.length || 1;
  const c = snapshot.atoms.reduce((s, a) => s.map((v, k) => v + a.pos[k]! / n), [0, 0, 0]);
  return Math.max(1.4, ...snapshot.atoms.map((a) => Math.hypot(...a.pos.map((v, k) => v - c[k]!)) + 0.5));
}

/** Radius (Å) of an element's ball in these scenes. */
export const ballRadius = (z: number): number => Math.max(0.2, Math.min(0.48, (elementByZ(z)?.radius ?? 0.8) * 0.5));
/** Where the balls of `moleculeObject` are: the atoms' places around their own middle. */
export function ballCentres(snapshot: Snapshot): THREE.Vector3[] {
  const at = snapshot.atoms.map((a) => new THREE.Vector3(...a.pos));
  const centre = new THREE.Vector3();
  for (const p of at) centre.addScaledVector(p, 1 / at.length);
  return at.map((p) => p.sub(centre));
}

export function moleculeObject(snapshot: Snapshot, options: { skin?: AtomSkin; renderer?: THREE.WebGLRenderer; software?: boolean } = {}): THREE.Group {
  const { atoms, bonds } = snapshot;
  const group = new THREE.Group();
  if (atoms.length === 0) return group;
  const dressed = options.renderer && !options.software ? skinMaterials(options.renderer, options.skin ?? "DEFAULT_CPK") : null;
  const ball = dressed?.atoms ?? new THREE.MeshStandardMaterial({ roughness: 0.36, metalness: 0.05 });
  const stick = dressed?.bonds ?? new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.03 });
  const detail = atoms.length > 80 ? [18, 12] : [30, 20];
  const at = ballCentres(snapshot);

  const color = new THREE.Color();
  const matrix = new THREE.Matrix4();
  const spheres = new THREE.InstancedMesh(new THREE.SphereGeometry(1, detail[0], detail[1]), ball, atoms.length);
  const paint = atoms.map((a) => atomColor(elementByZ(a.z)?.symbol ?? "C"));
  atoms.forEach((a, i) => {
    const r = ballRadius(a.z);
    spheres.setMatrixAt(i, matrix.makeScale(r, r, r).setPosition(at[i]!));
    spheres.setColorAt(i, color.set(paint[i]!));
  });
  group.add(spheres);

  const parts: { from: THREE.Vector3; to: THREE.Vector3; color: string; radius: number }[] = [];
  for (const b of bonds) {
    const [A, B] = [at[b.a]!, at[b.b]!];
    const axis = B.clone().sub(A).normalize();
    const side = new THREE.Vector3().crossVectors(axis, Math.abs(axis.z) > 0.9 ? UP : new THREE.Vector3(0, 0, 1)).normalize();
    const lines = b.order === 3 ? 3 : b.order === 1 ? 1 : 2;
    for (let k = 0; k < lines; k++) {
      const shift = side.clone().multiplyScalar((k - (lines - 1) / 2) * 0.22);
      const [p, q] = [A.clone().add(shift), B.clone().add(shift)];
      const middle = p.clone().add(q).multiplyScalar(0.5);
      const radius = lines === 1 ? 0.12 : 0.08;
      parts.push({ from: p, to: middle, color: paint[b.a]!, radius }, { from: middle, to: q, color: paint[b.b]!, radius });
    }
  }
  if (parts.length > 0) {
    const cylinders = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 14, 1, true), stick, parts.length);
    const turn = new THREE.Quaternion();
    parts.forEach((p, i) => {
      const along = p.to.clone().sub(p.from);
      const length = along.length();
      turn.setFromUnitVectors(UP, along.normalize());
      cylinders.setMatrixAt(i, matrix.compose(p.from.clone().add(p.to).multiplyScalar(0.5), turn, new THREE.Vector3(p.radius, length, p.radius)));
      cylinders.setColorAt(i, color.set(p.color));
    });
    group.add(cylinders);
  } else stick.dispose();
  return group;
}

/** Soft daylight from above with a cool rim, for objects on a transparent stage. */
export function studioLights(scene: THREE.Object3D, strength = 1): void {
  scene.add(new THREE.HemisphereLight(0xffffff, 0x7c8aa5, 1.5 * strength));
  const key = new THREE.DirectionalLight(0xffffff, 2.1 * strength);
  key.position.set(3, 5, 6);
  const rim = new THREE.DirectionalLight(0x9fd8ff, 0.9 * strength);
  rim.position.set(-5, 1, -4);
  scene.add(key, rim);
}
