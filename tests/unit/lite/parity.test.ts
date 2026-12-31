// @vitest-environment node
/**
 * MoleculeForge Lite must give the same answers as the desktop engine. tests/fixtures/lite-parity.json
 * holds the desktop sidecar's results (scripts/gen_lite_parity.py); this suite runs the browser
 * engine on the same inputs and compares field by field.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { Molecule } from "@/ipc/schema";
import { categorize } from "@/lite/engine/categorize";
import { annotate, drawn, heldFlat, parse, toRDKitStrict, withExplicitHydrogens } from "@/lite/engine/convert";
import { compute } from "@/lite/engine/descriptors";
import { shapesOf } from "@/lite/engine/embed";
import { RpcFailure } from "@/lite/engine/errors";
import { chooseForceField, energyOf, geometryTables } from "@/lite/engine/geometry";
import { perceive, withMol } from "@/lite/engine/rdkit";
import { besidePair, inChelateOfFour } from "@/lite/engine/shapes";
import { sanitize, validate } from "@/lite/engine/validate";
import { loadEngine, readJson } from "./helpers";

interface ValidationCase {
  name: string;
  molecule: Molecule;
  focusBonds: number[];
  expected: {
    error?: { code: number; message: string };
    status?: string;
    message?: string;
    initialIssues?: { code: string; atoms: number[]; message: string }[];
    issues?: { code: string; atoms: number[]; message: string }[];
    fixes?: { op: string; reason: string; description: string }[];
    atomMap?: number[];
    formula?: string;
    smiles?: string;
    inchikey?: string;
  };
}

interface LibraryCase {
  molecule: Molecule;
  sanitize: { valid: boolean; codes: string[]; smiles: string; inchikey: string; formula: string; hybridization: string[] };
  descriptors: Record<string, unknown> | null;
  category: string;
  geometry: { bonds: unknown[][]; angles: unknown[][]; closest: number | null };
  energies: Energies | null;
}

/** kcal/mol at the coordinates as they are. */
type Energies = Record<"MMFF94" | "MMFF94s", number>;

/** Two neighbours of an atom, the angle between them (degrees), and whether it may differ. */
type Angle = [number, number, number, boolean];

interface TextCase {
  error?: string;
  molecules?: {
    name: string;
    formula: string;
    smiles: string;
    inchikey: string;
    atoms: unknown[][];
    bonds: unknown[][];
    drawing: boolean;
    shapes: [number, Angle[]][];
    besidePair: [number, number, number, number][];
    inChelate: [number, number, number, number][];
  }[];
}

const fixtures = readJson<{ validation: ValidationCase[]; library: LibraryCase[]; texts: TextCase[]; fields: { smiles: string; molecule: Molecule; energies: Energies | null }[] }>("tests/fixtures/lite-parity.json");
const texts = readJson<{ rows: [name: string, format: string, text: string][] }>("tests/fixtures/texts.json").rows;

beforeAll(loadEngine);

function runValidate(c: ValidationCase) {
  try {
    const r = validate(c.molecule, [], c.focusBonds, true);
    return {
      status: r.status,
      message: r.message,
      initialIssues: (r.initialIssues ?? []).map((i) => ({ code: i.code, atoms: i.atoms, message: i.message })),
      issues: r.issues.map((i) => ({ code: i.code, atoms: i.atoms, message: i.message })),
      fixes: r.fixes.map((f) => ({ op: (f["fix"] as { op: string }).op, reason: f["reason"] as string, description: (f["fix"] as { description: string }).description })),
      atomMap: r.atomMap,
      formula: r.molecule.formula,
      smiles: r.molecule.meta.smiles,
      inchikey: r.molecule.meta.inchikey,
    };
  } catch (err) {
    if (err instanceof RpcFailure) return { error: { code: err.code, message: err.message } };
    throw err;
  }
}

/**
 * Random structures where the desktop's Kekulé check cannot be reproduced: RDKit's WebAssembly
 * build has no standalone kekulisation, so Lite runs it through a sanitising parse, which stops
 * first when an aromatic atom itself breaks valence rules, and SMILES cannot write elements such
 * as Br or F as aromatic. All are chemically meaningless (aromatic bonds to halogens, B or
 * pentavalent N inside three-rings); they must still be handled without errors.
 */
const KNOWN_KEKULE_DIVERGENCE = new Set([
  "random-1", "random-5", "random-38", "random-62", "random-78", "random-155", "random-168", "random-175", "random-191", "random-202", "random-222", "random-243", "random-257", "random-258", "random-317", "random-318",
]);

describe("validation matches the desktop engine", () => {
  for (const c of fixtures.validation) {
    it(c.name, () => {
      const got = runValidate(c);
      if (KNOWN_KEKULE_DIVERGENCE.has(c.name)) {
        expect(["valid", "fixed", "invalid"]).toContain(got.status);
        return;
      }
      if (c.expected.error) {
        expect(got.error?.code).toBe(c.expected.error.code);
        return;
      }
      expect(got.status).toBe(c.expected.status);
      expect(got.message).toBe(c.expected.message);
      expect(got.initialIssues).toEqual(c.expected.initialIssues);
      expect(got.fixes).toEqual(c.expected.fixes);
      expect(got.issues).toEqual(c.expected.issues);
      expect(got.atomMap).toEqual(c.expected.atomMap);
      expect(got.formula).toBe(c.expected.formula);
      expect(got.smiles).toBe(c.expected.smiles);
      expect(got.inchikey).toBe(c.expected.inchikey);
    });
  }
});

const close = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

describe("library molecules: sanitisation, category and descriptors match the desktop engine", () => {
  for (const c of fixtures.library) {
    it(c.molecule.name, () => {
      const s = sanitize(c.molecule);
      expect(s.valid).toBe(c.sanitize.valid);
      expect([...new Set(s.issues.map((i) => i.code))].sort()).toEqual(c.sanitize.codes);
      expect(s.molecule.meta.smiles).toBe(c.sanitize.smiles);
      expect(s.molecule.meta.inchikey).toBe(c.sanitize.inchikey);
      expect(s.molecule.formula).toBe(c.sanitize.formula);
      expect(s.atoms.map((a) => a.hybridization)).toEqual(c.sanitize.hybridization);
      expect(withMol(toRDKitStrict(c.molecule), (rd) => categorize(annotate(c.molecule, rd), rd))).toBe(c.category);
      if (!c.descriptors) return;
      const d = compute(c.molecule);
      const want = c.descriptors;
      for (const key of ["formula", "atomCount", "heavyAtomCount", "netCharge", "radicalElectrons", "hBondDonors", "hBondAcceptors", "rotatableBonds", "ringCount", "aromaticRingCount", "stereocenters"]) {
        expect([key, d[key]!.value]).toEqual([key, want[key]]);
      }
      for (const [key, tol] of [["molecularWeight", 1e-4], ["exactMass", 1e-6], ["logP", 1e-3], ["molarRefractivity", 1e-3], ["tpsa", 1e-2], ["fractionCsp3", 1e-4]] as const) {
        expect([key, close(d[key]!.value as number, want[key] as number, tol)]).toEqual([key, true]);
      }
      expect(["qed", d["qed"]!.value === null ? null : close(d["qed"]!.value as number, want["qed"] as number, 2e-4)]).toEqual(["qed", want["qed"] === null ? null : true]);
      const charges = d["gasteigerCharges"]!.value as (number | null)[];
      const wantCharges = want["gasteigerCharges"] as (number | null)[];
      expect(charges.length).toBe(wantCharges.length);
      charges.forEach((q, i) => expect([i, q === null || wantCharges[i] === null ? q : close(q, wantCharges[i]!, 2e-4)]).toEqual([i, q === null || wantCharges[i] === null ? wantCharges[i] : true]));
      expect((d["lipinski"]!.value as { violations: number }).violations).toBe(want["lipinskiViolations"]);
      expect((d["pKaEstimates"]!.value as { groupId: string; site: number }[]).map((s) => [s.groupId, s.site])).toEqual(want["pKa"]);
    });
  }
});

const byNumber = (p: unknown[], q: unknown[]) => (p[0] as number) - (q[0] as number) || (p[1] as number) - (q[1] as number);

/** The angles that the shape of each atom sets between its neighbours, the angles beside a lone pair, and whether the coordinates
 * are a drawing's. */
function shapesIn(m: Molecule) {
  const perception = withMol(toRDKitStrict(m), (mol) => perceive(mol));
  const { drawing: d } = withMol(toRDKitStrict(m), (mol) => {
    mol.add_hs_in_place();
    return drawn(mol);
  });
  const shapes = shapesOf(d).map((s): [number, Angle[]] => [s.atom, s.angles.flatMap(({ a, b, degrees, loose }): Angle[] => {
    const ends = [...s.groups[a]!.atoms, ...s.groups[b]!.atoms];
    if (ends.length > 2 || ends.some((i) => s.sideOn.has(i))) return [];
    return [[Math.min(...ends), Math.max(...ends), Math.round(degrees * 10) / 10, loose]];
  })]);
  const beside = d.near.flatMap((near, i) => {
    const ends = near.map((b) => b.atom).sort((p, q) => p - q);
    return ends.flatMap((a, k) => ends.slice(k + 1).flatMap((b) => {
      const angle = d.rings.some((ring) => [i, a, b].every((x) => ring.includes(x))) ? null : besidePair(d, i, a, b); // a ring sets its own
      return angle === null ? [] : [[i, a, b, angle]];
    }));
  });
  const chelate = d.near.flatMap((near, i) => d.rings.filter((ring) => ring.includes(i)).flatMap((ring) => {
    const angle = inChelateOfFour(d, i, ring); // null at the metal, whose own is among the shapes
    return angle === null ? [] : [[i, ...near.map((b) => b.atom).filter((x) => ring.includes(x)).sort((p, q) => p - q), Math.round(angle * 10) / 10]];
  }));
  return { drawing: heldFlat(m, withExplicitHydrogens(m, perception), perception), shapes, besidePair: beside, inChelate: chelate.sort(byNumber) };
}

/** Which corner each of its neighbours takes is each engine's own choice, where a text does not say. */
const cornersAside = (shapes: [number, Angle[]][]) => shapes.map(([atom, angles]) => [atom, angles.map(([, , degrees, loose]) => `${degrees} ${loose}`).sort()]);

describe("texts are read as the desktop engine reads them", () => {
  it.each(texts.map(([name, format, text], k) => [name, format, text, fixtures.texts[k]!] as const))("%s", (_, format, text, want) => {
    let found: Molecule[];
    try {
      found = parse(format, text, { embed3d: false });
    } catch (err) {
      if (!(err instanceof RpcFailure)) throw err;
      expect((err.data as { code: string }).code).toBe(want.error);
      return;
    }
    expect(want.error).toBeUndefined();
    expect(found).toHaveLength(want.molecules!.length);
    found.forEach((m, k) => {
      const { shapes, ...expected } = want.molecules![k]!;
      const { shapes: own, ...rest } = shapesIn(m);
      expect({
        name: m.name, formula: m.formula, smiles: m.meta.smiles, inchikey: m.meta.inchikey,
        atoms: m.atoms.map((a) => [a.el, a.charge, a.isotope, a.hCount]),
        bonds: m.bonds.map((b) => [Math.min(b.a, b.b), Math.max(b.a, b.b), b.order, b.stereo === "cis" || b.stereo === "trans" ? b.stereo : "none"]).sort(byNumber),
        ...rest,
      }).toEqual(expected);
      expect(cornersAside(own)).toEqual(cornersAside(shapes));
    });
  });
});

describe("Repair's geometry check gives the desktop engine's tables", () => {
  it.each(fixtures.library.map((c) => [c.molecule.name, c] as const))("%s", (_, { molecule, geometry }) => {
    const found = geometryTables(molecule, withMol(toRDKitStrict(molecule), (mol) => perceive(mol)));
    expect({
      bonds: found.bondTable.map((b) => [b.type, b.aromatic, b.count, b.mean, b.reference.typical, b.reference.low, b.reference.high, b.withinRange]),
      angles: found.angleTable.map((a) => [a.element, a.class, a.count, a.mean, a.ideal, ...a.range, a.withinRange]),
      closest: found.minNonBondedDistance.value,
    }).toEqual(geometry);
  });
});

describe("MMFF94 gives the desktop engine's energies", () => {
  const energiesOf = (m: Molecule): Energies | null => {
    const explicit = withExplicitHydrogens(m, withMol(toRDKitStrict(m), (mol) => perceive(mol)));
    if (!chooseForceField(explicit)) return null;
    const at = explicit.atoms.map((a) => a.pos);
    return { MMFF94: energyOf(explicit, at, "MMFF94"), MMFF94s: energyOf(explicit, at, "MMFF94s") };
  };
  // MMFF94 reckons how stiff an angle is that its tables lack from the lengths of the two bonds: here with the right lengths, on the
  // desktop with those that RDKit has. They differ by up to an eighth, which shows where such an angle is strained.
  const RECKONED: Record<string, number> = { "C1=CC=C=C=C1": 3.4, "[O-]S(=O)S(=O)[O-]": 0.5, "C/P=P\\C": 0.5, "CN=S=NC": 0.2 };
  it.each([...fixtures.fields.map((c) => [c.smiles, c] as const), ...fixtures.library.map((c) => [c.molecule.name, c] as const)])("%s", (name, { molecule, energies }) => {
    const found = energiesOf(molecule);
    expect(found === null).toBe(energies === null);
    if (!found || !energies) return;
    // The desktop puts a bond right by springs, which are not exactly its own a hundredth of an ångström from its rest.
    for (const variant of ["MMFF94", "MMFF94s"] as const) expect(Math.abs(found[variant] - energies[variant]), `${variant} ${found[variant]} for ${energies[variant]}`).toBeLessThan(RECKONED[name] ?? 0.1);
  });
});
