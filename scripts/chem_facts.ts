/** Print what the shared chemistry core computes for every catalogue structure, as JSON for the verifier. */
import { readFileSync } from "node:fs";
import { BOND_ENTHALPIES, ELEMENTS } from "../shared/src/chemistryConstants.ts";
import { canonicalHash, hillFormula } from "../shared/src/canonical.ts";
import { dipoleMagnitude, validateMolecule } from "../shared/src/precision.ts";
import { type CompactStructure, decodeStructure } from "../shared/src/structure.ts";

const structures = JSON.parse(readFileSync(new URL("../shared/data/structures.json", import.meta.url), "utf8")) as Record<string, CompactStructure>;
const weight = new Map(ELEMENTS.map((e) => [e.z, e.weight]));

const molecules = Object.entries(structures).map(([key, compact]) => {
  const snapshot = decodeStructure(compact);
  const { ok, issues, analysis } = validateMolecule(snapshot);
  if (!analysis) return { key, ok, issues };
  const { mol, rings, aromatic, stereo } = analysis;
  return {
    key, ok, issues,
    formula: hillFormula(mol.atoms),
    mw: mol.atoms.reduce((sum, a) => sum + weight.get(a.z)!, 0),
    hash: canonicalHash(analysis),
    rings: rings.rings.map((r) => r.length).sort((a, b) => a - b),
    aromaticRings: aromatic.filter(Boolean).length,
    centers: [...stereo.centers].map(([i, label]) => `${i}${label}`),
    doubles: [...stereo.doubles.values()].sort(),
    stereogenicAtoms: stereo.stereogenic.atoms.length,
    stereogenicBonds: stereo.stereogenic.bonds.length,
    dipole: dipoleMagnitude(mol),
  };
});
process.stdout.write(JSON.stringify({ elements: ELEMENTS, enthalpies: BOND_ENTHALPIES, molecules }));
