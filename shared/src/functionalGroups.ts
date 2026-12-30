/** Detector for the sixteen functional groups of the scoring formula. */
import { isMetal } from "./chemistryConstants.ts";
import { type Mol, neighbors, other } from "./graph.ts";
import type { Analysis } from "./canonical.ts";

export const FUNCTIONAL_GROUPS = [
  "HYDROXYL", "ETHER", "ALDEHYDE", "KETONE", "CARBOXYL", "ESTER", "AMINE", "AMIDE",
  "NITRILE", "NITRO", "THIOL", "SULFONYL", "PHOSPHATE", "ORGANOHALIDE", "ALKENE", "METAL_CHELATE",
] as const;
export type FunctionalGroup = (typeof FUNCTIONAL_GROUPS)[number];

export interface GroupReport {
  /** How often each group occurs; groups that do not occur are absent. */
  readonly counts: Partial<Record<FunctionalGroup, number>>;
  /** Sum of the complexity bonuses. Each group earns its bonus once, so repeating a group cannot farm it. */
  readonly bonus: number;
}

const HALOGENS = new Set([9, 17, 35, 53]);

export function detectGroups(analysis: Analysis): GroupReport {
  const { mol, rings, aromatic } = analysis;
  const counts: Partial<Record<FunctionalGroup, number>> = {};
  const hit = (group: FunctionalGroup, times = 1) => {
    if (times > 0) counts[group] = (counts[group] ?? 0) + times;
  };
  const z = (i: number) => mol.atoms[i]!.z;
  const aromaticAtoms = new Set(rings.rings.flatMap((r, k) => (aromatic[k] ? r : [])));
  const orderTo = (a: number, b: number) => mol.bonds[mol.atoms[a]!.covalent.find((i) => other(mol.bonds[i]!, a) === b)!]!.order;
  const carbonylOxygen = (c: number) => neighbors(mol, c).find((n) => z(n) === 8 && orderTo(c, n) === 2 && neighbors(mol, n).length === 1);
  const isCarbonyl = (i: number) => z(i) === 6 && carbonylOxygen(i) !== undefined;
  /** Of a carboxylic acid or its ion. With a third oxygen it is carbonic acid's, and chalk is no carboxylic acid. */
  const isCarboxyl = (i: number) => isCarbonyl(i) && neighbors(mol, i).filter((n) => z(n) === 8).length === 2;
  const doubleOxygens = (i: number) => neighbors(mol, i).filter((n) => z(n) === 8 && orderTo(i, n) === 2).length;

  let strainedLactam = false;
  let anhydride = false;
  mol.atoms.forEach((atom, i) => {
    const near = neighbors(mol, i);
    const count = (n: number) => near.filter((x) => z(x) === n).length;
    if (atom.z === 8 && near.length === 2 && near.every((n) => orderTo(i, n) === 1)) {
      const carbons = near.filter((n) => z(n) === 6);
      const acyl = carbons.filter(isCarbonyl).length;
      if (count(1) === 1 && carbons.length === 1 && acyl === 0) hit("HYDROXYL");
      if (count(1) === 1 && carbons.some(isCarboxyl)) hit("CARBOXYL");
      if (carbons.length === 2 && acyl > 0) hit("ESTER");
      if (carbons.length === 2 && acyl === 0 && !aromaticAtoms.has(i)) hit("ETHER");
      if (count(15) === 2) anhydride = true;
    }
    if (atom.z === 8 && atom.charge === -1 && near.length === 1 && isCarboxyl(near[0]!)) hit("CARBOXYL");
    if (isCarbonyl(i)) {
      const rest = near.filter((n) => n !== carbonylOxygen(i));
      if (rest.some((n) => z(n) === 1) && rest.every((n) => z(n) === 1 || z(n) === 6)) hit("ALDEHYDE");
      if (rest.length === 2 && rest.every((n) => z(n) === 6)) hit("KETONE");
      const nitrogens = rest.filter((n) => z(n) === 7);
      if (nitrogens.length > 0) {
        hit("AMIDE");
        if (rings.rings.some((r) => r.length === 4 && r.includes(i) && nitrogens.some((n) => r.includes(n)))) strainedLactam = true;
      }
    }
    if (atom.z === 7) {
      const single = near.every((n) => orderTo(i, n) === 1);
      const deactivated = near.some((n) => isCarbonyl(n) || (z(n) === 16 && doubleOxygens(n) === 2));
      if (single && count(6) > 0 && !deactivated && !aromaticAtoms.has(i) && atom.coordinate.length === 0) hit("AMINE");
      if (near.length === 1 && z(near[0]!) === 6 && orderTo(i, near[0]!) === 3) hit("NITRILE");
      if (atom.charge === 1 && doubleOxygens(i) === 1 && near.some((n) => z(n) === 8 && mol.atoms[n]!.charge === -1)) hit("NITRO");
    }
    if (atom.z === 16) {
      if (count(6) === 1 && count(1) === 1 && near.length === 2) hit("THIOL");
      if (doubleOxygens(i) === 2 && near.some((n) => (z(n) === 8 && orderTo(i, n) === 1) || z(n) === 7)) hit("SULFONYL");
    }
    if (atom.z === 15 && doubleOxygens(i) === 1 && count(8) === 4) hit("PHOSPHATE");
    if (HALOGENS.has(atom.z) && near.length === 1 && z(near[0]!) === 6) hit("ORGANOHALIDE");
    if (isMetal(atom.z) && atom.coordinate.length >= 2) hit("METAL_CHELATE");
  });
  mol.bonds.forEach((b) => {
    if (b.kind !== "covalent") return;
    if (z(b.a) === 16 && z(b.b) === 16) hit("THIOL");
    if (z(b.a) === 6 && z(b.b) === 6 && b.order > 1 && !(aromaticAtoms.has(b.a) && aromaticAtoms.has(b.b))) hit("ALKENE");
  });

  const bonus =
    (counts.ESTER ? 6 : 0) + (counts.AMIDE ? (strainedLactam ? 25 : 10) : 0) + (counts.NITRO ? 8 : 0) + (counts.THIOL ? 6 : 0) +
    (counts.SULFONYL ? 12 : 0) + (counts.PHOSPHATE ? (anhydride ? 24 : 15) : 0) + (counts.METAL_CHELATE ? 35 : 0);
  return { counts, bonus };
}

/** Multiple bonds outside aromatic systems, for the scoring formula. */
export function isolatedMultipleBonds(analysis: Analysis): number {
  const { mol, rings, aromatic } = analysis;
  const aromaticBonds = new Set<number>(rings.ringBonds.flatMap((r, k) => (aromatic[k] ? r : [])));
  return mol.bonds.filter((b, i) => b.kind === "covalent" && b.order > 1 && !aromaticBonds.has(i)).length;
}

/** Bonds from donors to metal centres. */
export const coordinateBonds = (mol: Mol): number => mol.bonds.filter((b) => b.kind === "coordinate").length;
