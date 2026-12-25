/**
 * Cheminformatics descriptors (chem.descriptors): a port of compute/mfcompute/chem/descriptors.py.
 * logP, TPSA, H-bond counts, ring counts and stereocentres come from RDKit's
 * WebAssembly build itself; QED, Gasteiger–Marsili charges and the pKa lookup are ports of RDKit's
 * implementations (rdkit/Chem/QED.py, GraphMol/PartialCharges, ConjugHybrid.cpp) on top of it.
 */
import type { Molecule } from "@/ipc/schema";
import { gasteigerCharges, graphOf, type Graph } from "./charges";
import { formulaOf, toRDKitStrict } from "./convert";
import { atomicMass } from "./elements";
import { moleculesOf } from "./generate";
import { perceive, pyRound, rdkit, REMOVE_HS, substructMatches, unlessCrashed, withMol, type Perception, type RDMol } from "./rdkit";
import { unpaired } from "./spin";
import { count } from "./stereocentres";
import { ISOTOPE_MASSES, QED_PARAMS, SYMBOLS } from "./tables.generated";

type PV = { value: unknown; unit: string; method: string; uncertainty?: number };

const pv = (value: unknown, unit: string, method: string, uncertainty?: number): PV =>
  uncertainty === undefined ? { value, unit, method } : { value, unit, method, uncertainty };

const round = pyRound;

/** Atoms RDKit is asked about at once. Of the descriptors it works out together, some that the app has no use for take a time
 * that grows with the square of their number. */
const AT_ONCE = 500;
/** The descriptors in use. Those of separate molecules add up, but for the share of sp³ carbon atoms. */
const USED = ["amw", "exactmw", "CrippenClogP", "CrippenMR", "NumHBD", "NumHBA", "lipinskiHBD", "lipinskiHBA", "tpsa", "NumRotatableBonds", "NumRings", "NumAromaticRings", "FractionCSP3"] as const;
type Descriptors = Record<(typeof USED)[number], number>;

/** RDKit's descriptors of a molecule, or of what is left of it without its hydrogen atoms (`bare`). */
export function descriptorsOf(m: Molecule, mol: RDMol, bare = false): Descriptors {
  const all = (one: RDMol) => JSON.parse(one.get_descriptors()) as Descriptors;
  if (m.atoms.length <= AT_ONCE) return all(mol);
  const near: { atom: number }[][] = m.atoms.map(() => []);
  for (const { a, b } of m.bonds) {
    near[a]!.push({ atom: b });
    near[b]!.push({ atom: a });
  }
  const parts: number[][] = [];
  for (const piece of moleculesOf(near)) {
    if (parts.length && parts.at(-1)!.length + piece.length <= AT_ONCE) parts.at(-1)!.push(...piece);
    else parts.push(piece);
  }
  const sums = Object.fromEntries(USED.map((name) => [name, 0])) as Descriptors;
  let carbons = 0;
  for (const part of parts) {
    const place = new Map(part.map((atom, i) => [atom, i]));
    const atoms = part.map((atom, i) => ({ ...m.atoms[atom]!, i }));
    const bonds = m.bonds.flatMap((b) => (place.has(b.a) ? [{ ...b, a: place.get(b.a)!, b: place.get(b.b)! }] : []));
    const found = withMol(toRDKitStrict({ ...m, atoms, bonds }), (one) => (bare ? withMol(withoutHydrogens(one), all) : all(one)));
    const share = atoms.filter((a) => a.el === "C").length;
    for (const name of USED) sums[name] += name === "FractionCSP3" ? share * found[name] : found[name];
    carbons += share;
  }
  sums.FractionCSP3 /= carbons || 1;
  return sums;
}

// ---------------------------------------------------------------------------------------------
// QED (rdkit/Chem/QED.py, weights_mean)
// ---------------------------------------------------------------------------------------------

function ads(x: number, p: readonly number[]): number {
  const [a, b, c, d, e, f, dmax] = p as [number, number, number, number, number, number, number];
  return (a + b / (1 + Math.exp(-1 * (x - c + d / 2) / e)) * (1 - 1 / (1 + Math.exp(-1 * (x - c - d / 2) / f)))) / dmax;
}

/** Number of SSSR rings (cyclomatic number) of the graph after deleting the given atoms. */
function cyclomatic(g: Graph, removed: Set<number>, heavy: boolean[]): number {
  const keep = (i: number) => heavy[i] && !removed.has(i);
  const parent = new Map<number, number>();
  const find = (i: number): number => {
    const pi = parent.get(i)!;
    if (pi === i) return i;
    const r = find(pi);
    parent.set(i, r);
    return r;
  };
  let nodes = 0;
  for (let i = 0; i < g.n; i++) if (keep(i)) {
    parent.set(i, i);
    nodes += 1;
  }
  let edges = 0;
  for (const b of g.bonds) {
    if (!keep(b.a) || !keep(b.b)) continue;
    edges += 1;
    parent.set(find(b.a), find(b.b));
  }
  const components = new Set([...parent.keys()].map(find)).size;
  return edges - nodes + components;
}

export function qed(heavyMol: RDMol, m: Molecule, p: Perception, whole: Descriptors): number | null {
  try {
    const g = graphOf(m, p);
    const heavy = p.atoms.map((a) => a.z !== 1);
    const count = (smarts: string) => substructMatches(heavyMol, smarts).length;
    const hba = QED_PARAMS.acceptors.reduce((s, sm) => s + count(sm), 0);
    const alerts = QED_PARAMS.alerts.reduce((s, sm) => s + (count(sm) > 0 ? 1 : 0), 0);
    const aliphatic = new Set(substructMatches(heavyMol, QED_PARAMS.aliphaticRings).map((mt) => mt[0]!));
    // heavyMol has hydrogens removed; map its atoms back onto heavy atoms of m in order.
    const heavyIndex = p.atoms.map((a, i) => (a.z !== 1 ? i : -1)).filter((i) => i >= 0);
    const removed = new Set([...aliphatic].map((k) => heavyIndex[k]!));
    const arom = cyclomatic(g, removed, heavy);
    // QED reads its properties from the hydrogen-stripped molecule (rotatable bonds differ otherwise).
    const hd = heavy.includes(false) ? descriptorsOf(m, heavyMol, true) : whole;
    const props: Record<string, number> = {
      MW: hd.amw,
      ALOGP: hd.CrippenClogP,
      HBA: hba,
      HBD: hd.NumHBD,
      PSA: hd.tpsa,
      ROTB: hd.NumRotatableBonds,
      AROM: arom,
      ALERTS: alerts,
    };
    const names = QED_PARAMS.names as readonly string[];
    const weights = QED_PARAMS.weightsMean as readonly number[];
    const d = names.map((name) => ads(props[name]!, (QED_PARAMS.ads as Record<string, readonly number[]>)[name]!));
    const t = names.reduce((s, _, i) => s + weights[i]! * Math.log(d[i]!), 0);
    return Math.exp(t / weights.reduce((s, w) => s + w, 0));
  } catch (error) {
    unlessCrashed(error);
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// pKa lookup (compute/mfcompute/chem/pka.py)
// ---------------------------------------------------------------------------------------------

export const PKA_METHOD = "Functional-group lookup of parent-compound aqueous pKa (CRC Handbook); ±1.5 units";

const PKA_RULES: [string, string, string, string, number, string][] = [
  ["sulfonic acid", "sulfonicAcid", "acid", "[SX4](=O)(=O)[OX2H1]", -1.9, "methanesulfonic acid"],
  ["phosphate/phosphonic acid", "phosphateAcid", "acid", "[PX4](=O)[OX2H1]", 2.1, "phosphoric acid (first)"],
  ["aromatic carboxylic acid", "aromaticCarboxylicAcid", "acid", "a[CX3](=O)[OX2H1]", 4.2, "benzoic acid"],
  ["carboxylic acid", "carboxylicAcid", "acid", "[CX3;!$(Ca)](=O)[OX2H1]", 4.76, "acetic acid"],
  ["tetrazole", "tetrazole", "acid", "[nH]1nnnc1", 4.9, "5-methyltetrazole"],
  ["thiophenol", "thiophenol", "acid", "c[SX2H1]", 6.6, "thiophenol"],
  ["1,3-dicarbonyl C–H", "dicarbonylCH", "acid", "[CX3](=O)[CH2][CX3](=O)", 8.9, "acetylacetone"],
  ["imide", "imide", "acid", "[CX3](=O)[NX3H1][CX3](=O)", 9.6, "succinimide"],
  ["phenol", "phenol", "acid", "c[OX2H1]", 9.95, "phenol"],
  ["sulfonamide", "sulfonamide", "acid", "[SX4](=O)(=O)[NX3H2,NX3H1]", 10.1, "benzenesulfonamide"],
  ["aliphatic thiol", "aliphaticThiol", "acid", "[CX4][SX2H1]", 10.5, "ethanethiol"],
  ["aliphatic alcohol", "aliphaticAlcohol", "acid", "[CX4][OX2H1]", 15.9, "ethanol"],
  ["water", "water", "acid", "[OX2H2]", 15.7, "water"],
  ["guanidine", "guanidine", "base", "[NX3][CX3](=[NX2;!$(N-a)])[NX3]", 13.6, "guanidine"],
  ["amidine", "amidine", "base", "[CX3;!$(C(N)(N)=N)](=[NX2;!$(N-a)])[NX3;H1,H2]", 12.4, "acetamidine"],
  ["secondary aliphatic amine", "secondaryAmine", "base", "[NX3;H1;!$(N-[!#6;!#1]);!$(N-C=[O,N,S]);!$(N-a)]([CX4])[CX4]", 11.0, "diethylamine"],
  ["primary aliphatic amine", "primaryAmine", "base", "[NX3;H2;!$(N-[!#6;!#1]);!$(N-C=[O,N,S]);!$(N-a)][CX4]", 10.6, "ethylamine"],
  ["tertiary aliphatic amine", "tertiaryAmine", "base", "[NX3;H0;!$(N-[!#6]);!$(N-C=[O,N,S]);!$(N-a)]([CX4])([CX4])[CX4]", 9.8, "trimethylamine"],
  ["ammonia", "ammonia", "base", "[NX3H3]", 9.25, "ammonia"],
  ["imidazole", "imidazole", "base", "[nX2;r5]:c:[nX3H1;r5]", 6.95, "imidazole"],
  ["pyridine", "pyridine", "base", "[nX2;r6]", 5.23, "pyridine"],
  ["aniline", "aniline", "base", "c[NX3;H2,H1;!$(N-C=[O,N,S])]", 4.6, "aniline"],
];

export function pkaEstimates(mol: RDMol, p: Perception): Record<string, unknown>[] {
  const claimed = new Set<number>();
  const sites: Record<string, unknown>[] = [];
  for (const [name, groupId, kind, smarts, value, parent] of PKA_RULES) {
    for (const match of substructMatches(mol, smarts)) {
      const heavy = match.filter((i) => p.atoms[i]!.z !== 1);
      const anchor = pkaAnchor(p, heavy, kind);
      if (claimed.has(anchor)) continue;
      claimed.add(anchor);
      sites.push({ group: name, groupId, kind, pKa: value, uncertainty: 1.5, atoms: heavy, site: anchor, parentCompound: parent });
    }
  }
  return sites.sort((a, b) => (a["pKa"] as number) - (b["pKa"] as number));
}

function pkaAnchor(p: Perception, atoms: number[], kind: string): number {
  const sym = (i: number) => SYMBOLS[p.atoms[i]!.z];
  const hetero = atoms.filter((i) => ["O", "S", "N"].includes(sym(i)!));
  if (kind === "acid") {
    // GetTotalNumHs() without neighbours, as the desktop engine calls it.
    const withH = hetero.filter((i) => p.atoms[i]!.hs > 0);
    if (withH.length) return withH[withH.length - 1]!;
    const carbons = atoms.filter((i) => sym(i) === "C" && p.atoms[i]!.hs > 0);
    return carbons.length ? carbons[0]! : atoms[0]!;
  }
  const nitrogens = atoms.filter((i) => sym(i) === "N");
  return nitrogens.length ? nitrogens[0]! : atoms[0]!;
}

// ---------------------------------------------------------------------------------------------

/** Heavy-atom copy of an RDKit molecule (RemoveHs), deleted by the caller. */
export function withoutHydrogens(mol: RDMol): RDMol {
  const copy = mol.copy()!;
  copy.remove_hs_in_place(REMOVE_HS);
  return copy;
}

/** In g/mol, from the atomic weights of the app's periodic table, and from its isotope's mass for a labelled atom. RDKit's are older. */
export function molarMass(m: Molecule, p: Perception): number {
  const weight = (el: string, isotope?: number | null) => (isotope ? ISOTOPE_MASSES[`${SYMBOLS.indexOf(el)}-${isotope}`] : undefined) ?? atomicMass(el);
  return m.atoms.reduce((sum, a, i) => sum + weight(a.el, a.isotope) + (p.atoms[i]?.hs ?? 0) * atomicMass("H"), 0);
}

export function computeRDKit(m: Molecule, mol: RDMol): Record<string, PV> {
  const p = perceive(mol);
  const d = descriptorsOf(m, mol);
  const mw = molarMass(m, p);
  const { CrippenClogP: logp, NumHBD: hbd, NumHBA: hba, lipinskiHBD: nhoh, lipinskiHBA: noCount, tpsa, NumRotatableBonds: rot } = d;
  const lipinskiChecks = { "molecularWeight≤500": mw <= 500, "logP≤5": logp <= 5, "hBondDonors(NH+OH)≤5": nhoh <= 5, "hBondAcceptors(N+O)≤10": noCount <= 10 };
  const violations = Object.values(lipinskiChecks).filter((ok) => !ok).length;
  const veberChecks = { "rotatableBonds≤10": rot <= 10, "tpsa≤140": tpsa <= 140 };
  const heavy = withoutHydrogens(mol);
  const heavyCount = heavy.get_num_atoms();
  const qedValue = withMol(heavy, (h) => qed(h, m, p, d));
  return {
    formula: pv(formulaOf(m, p), "", "RDKit CalcMolFormula"),
    molecularWeight: pv(round(mw, 4), "g/mol", "IUPAC standard atomic weights (CIAAW 2024)"),
    exactMass: pv(round(d.exactmw, 6), "Da", "Monoisotopic mass (RDKit ExactMolWt)"),
    atomCount: pv(m.atoms.length, "", "Atoms in the structure, hydrogens included (RDKit)"),
    heavyAtomCount: pv(heavyCount, "", "Non-hydrogen atoms (RDKit)"),
    netCharge: pv(p.atoms.reduce((s, a) => s + a.charge, 0), "e", "sum of formal charges"),
    radicalElectrons: pv(unpaired(p), "", "Unpaired electrons of the ground state, from bonds, charges and ligands"),
    logP: pv(round(logp, 3), "", "Wildman–Crippen atomic contributions (RDKit)", 0.68),
    molarRefractivity: pv(round(d.CrippenMR, 3), "cm³/mol", "Wildman–Crippen (RDKit)"),
    tpsa: pv(round(tpsa, 2), "Å²", "Ertl topological polar surface area (N,O)"),
    hBondDonors: pv(hbd, "", "RDKit Lipinski.NumHDonors"),
    hBondAcceptors: pv(hba, "", "RDKit Lipinski.NumHAcceptors"),
    rotatableBonds: pv(rot, "", "RDKit strict rotatable-bond definition"),
    ringCount: pv(d.NumRings, "", "SSSR ring count"),
    aromaticRingCount: pv(d.NumAromaticRings, "", "RDKit aromaticity model"),
    fractionCsp3: pv(round(d.FractionCSP3, 4), "", "RDKit"),
    stereocenters: pv(count(mol), "", "Atoms with four different neighbours, or that define an isomer (RDKit)"),
    gasteigerCharges: pv(gasteigerCharges(m, p), "e", "Gasteiger–Marsili PEOE"),
    lipinski: pv(
      { checks: lipinskiChecks, violations, passes: violations <= 1, values: { molecularWeight: round(mw, 3), logP: round(logp, 3), nhOhCount: nhoh, noCount } },
      "", "Lipinski rule of five (≤1 violation allowed)",
    ),
    veber: pv({ checks: veberChecks, passes: Object.values(veberChecks).every(Boolean), values: { rotatableBonds: rot, tpsa: round(tpsa, 2) } }, "", "Veber et al. 2002 oral bioavailability rules"),
    qed: pv(qedValue !== null ? round(qedValue, 4) : null, "", "Bickerton et al. 2012 quantitative estimate of drug-likeness"),
    pKaEstimates: pv(pkaEstimates(mol, p), "", PKA_METHOD),
  };
}

export function compute(m: Molecule): Record<string, PV> {
  return withMol(toRDKitStrict(m), (mol) => computeRDKit(m, mol));
}

export { rdkit };
