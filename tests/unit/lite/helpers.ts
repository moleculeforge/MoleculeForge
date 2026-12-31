/** What the web engine's tests share: loading it, opening molecules, and measuring them. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Molecule } from "@/ipc/schema";
import { annotate, canonicalSmiles, drawingOf, parse } from "@/lite/engine/convert";
import { setElements, type ElementsPayload } from "@/lite/engine/elements";
import { quickRelax } from "@/lite/engine/geometry";
import { JobContext } from "@/lite/engine/jobs";
import { build, ForceField, loadOCL, minimiseFully, positions } from "@/lite/engine/ocl";
import { molfileAtoms, molfileBonds } from "@/lite/engine/molfile";
import { minimizeJob } from "@/lite/engine/properties";
import { loadRDKit, rdkit, setRDKitWasm, withMol } from "@/lite/engine/rdkit";
import { cross, distance, dot, norm, scale, sub, unit, type Vec3 } from "@/lite/engine/vectors";

export const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const readJson = <T>(path: string): T => JSON.parse(readFileSync(`${ROOT}${path}`, "utf8")) as T;

/** RDKit's web build, which the worker is given the address of. */
export async function startRDKit(): Promise<void> {
  setRDKitWasm(readFileSync(`${ROOT}ui/node_modules/@rdkit/rdkit/dist/RDKit_minimal.wasm`));
  await loadRDKit();
}

export async function loadEngine(): Promise<void> {
  await startRDKit();
  await loadOCL();
  setElements(readJson<ElementsPayload>("data/elements.json"));
}

/** The molecule a SMILES opens as, and the same as the 2D canvas holds it: every atom at z = 0. */
export const open = (smiles: string): Molecule => parse("smiles", smiles)[0]!;
export const sketch = (smiles: string): Molecule => parse("smiles", smiles, { embed3d: false })[0]!;
/** The same with its wedges. */
export function wedged(smiles: string): Molecule {
  const block = withMol(rdkit().get_mol(smiles)!, (mol) => (mol.set_new_coords(), mol.get_molblock()));
  const orders = ["single", "single", "double", "triple"] as const;
  return {
    ...sketch("C"), id: "drawn",
    atoms: molfileAtoms(block).atoms.map((a, i) => ({ i, el: a.el, x: a.x, y: a.y, z: 0, charge: 0, isotope: null, hCount: null })),
    bonds: molfileBonds(block).map((b) => ({ a: b.a, b: b.b, order: orders[b.type]!, stereo: b.stereo === 1 ? "wedge" as const : b.stereo === 6 ? "hash" as const : "none" as const })),
  };
}

export const job = () => new JobContext("test", () => {});

export const places = (m: Molecule): Vec3[] => m.atoms.map((a) => [a.x, a.y, a.z]);
export const near = (m: Molecule, i: number): number[] => m.bonds.flatMap((b) => (b.a === i ? [b.b] : b.b === i ? [b.a] : []));
export const atomsOf = (m: Molecule, el: string): number[] => m.atoms.flatMap((a) => (a.el === el ? [a.i] : []));

export function angle(p: Vec3, q: Vec3, r: Vec3): number {
  const [u, v] = [sub(p, q), sub(r, q)];
  return (Math.acos(Math.max(-1, Math.min(1, dot(u, v) / (norm(u) * norm(v))))) * 180) / Math.PI;
}

/** The torsion angle about the bond from the second point to the third, in degrees. */
export function turn(p: Vec3, q: Vec3, r: Vec3, s: Vec3): number {
  const axis = sub(r, q);
  const [u, v] = [cross(sub(q, p), axis), cross(axis, sub(s, r))];
  return (Math.atan2(dot(cross(u, v), axis) / norm(axis), dot(u, v)) * 180) / Math.PI;
}

/** The lengths of a molecule's bonds between two elements. */
export const lengths = (m: Molecule, a: string, b: string, order?: string): number[] =>
  m.bonds.filter((x) => [m.atoms[x.a]!.el, m.atoms[x.b]!.el].sort().join() === [a, b].sort().join() && (!order || x.order === order)).map((x) => distance(places(m)[x.a]!, places(m)[x.b]!));

export const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;

/** The atom of an element with the most neighbours. */
export const centreOf = (m: Molecule, el: string): number => atomsOf(m, el).reduce((best, i) => (near(m, i).length > near(m, best).length ? i : best));

/** The angles at that atom, smallest first. */
export function anglesAt(m: Molecule, el: string): number[] {
  const at = places(m);
  const middle = centreOf(m, el);
  const ends = near(m, middle);
  return ends.flatMap((a, k) => ends.slice(k + 1).map((b) => angle(at[a]!, at[middle]!, at[b]!))).sort((x, y) => x - y);
}

/** Its energy by MMFF94s (kcal/mol) at the bottom of the well it is in, with other elements for some of its own. */
export function energy(m: Molecule, instead: Record<string, number> = {}): number {
  const { drawing: d } = drawingOf(m);
  const at = places(m);
  const ff = new ForceField(build(d.z.map((z, i) => ({ z: instead[m.atoms[i]!.el] ?? z, charge: d.charge[i]!, isotope: 0, pos: at[i]! })), d.bonds), "MMFF94s");
  minimiseFully(ff, 2000);
  if (positions(ff.built).some((p) => p.some(Number.isNaN))) throw new Error("no energy");
  return ff.energy();
}

/** The direction of the lone pair of a nitrogen with three neighbours, across the bond to another atom. */
export function lonePair(m: Molecule, nitrogen: number, axis: Vec3): Vec3 {
  const at = places(m);
  const [p, q, r] = near(m, nitrogen).map((i) => unit(sub(at[i]!, at[nitrogen]!))) as [Vec3, Vec3, Vec3];
  const up = cross(sub(q, p), sub(r, p));
  return unit(sub(up, scale(axis, dot(up, axis))));
}

type Rows<T> = { rows: T[] };
/** Molecules and the form they must open in or relax to, read by the desktop's tests too. */
export const FORMS = readJson<{
  chairs: Rows<[name: string, smiles: string]>;
  sites: Rows<[name: string, smiles: string, expected: Record<string, "equatorial" | "axial">]>;
  turns: Rows<[smiles: string, four: [number, number, number, number], expected: number]>;
  lowest: Rows<[name: string, smiles: string, energy: number]>;
  fused: Rows<[name: string, smiles: string]>;
  strained: Rows<[name: string, smiles: string]>;
  cis: Rows<[name: string, smiles: string]>;
  sides: Rows<[name: string, smiles: string]>;
  isomers: Rows<[name: string, smiles: string]>;
  impossible: Rows<[name: string, smiles: string]>;
  unheld: Rows<[name: string, smiles: string, molfile: string]>;
  separate: Rows<[smiles: string, closest: number, furthest: number]>;
  old: Rows<[name: string, atoms: [el: string, x: number, y: number, z: number][], el: string, expected: number[]]>;
}>("tests/fixtures/forms.json");
export const GLUCOSE = FORMS.chairs.rows.find(([name]) => name === "beta-D-glucose")![1];

export const nameOf = (m: Molecule) => annotate(m).meta.smiles;
/** The SMILES of a text's molecule. As the engine does, with its hydrogens: where RDKit takes them away as it reads, an
 * aziridine's nitrogen loses its label. */
export const canonical = (smiles: string) => withMol(rdkit().get_mol(smiles, JSON.stringify({ removeHs: false }))!, canonicalSmiles);
/** What live physics and Minimise make of a molecule. */
export const relaxed = (m: Molecule) => quickRelax(m, job(), 300, true);
export const minimised = async (m: Molecule, method = "auto") =>
  (await minimizeJob({ molecule: m, method, maxSteps: 5000, streamFrames: false }, job())) as { geometry: Molecule; converged: boolean; properties: Record<string, { value: number }>; warningCodes: { code: string }[]; warnings: string[] };
