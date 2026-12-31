/**
 * The shape around an atom, where the 3D generator and the force field do not know it: a port of the rules in
 * compute/mfcompute/chem/shapes.py, which gives the reasons for them.
 */
import { expectedBondLength, get } from "./elements";
import { pyRound } from "./rdkit";
import { bondReference, sortedPair, twoAtoms, typeOfBond, type BondRef } from "./reference";
import { BETWEEN_DONORS, COVALENT_RADII, SYMBOLS } from "./tables.generated";
import { add, centroid, cross, DEGREE, distance, dot, eigen, norm, perpendicular, scale, sub, thirdSide, unit, type Vec3 } from "./vectors";

const r3 = (x: number) => pyRound(x, 3);

/** What the rules need to know of a structure whose hydrogens are all atoms. */
export interface Graph {
  z: number[];
  charge: number[];
  /** Each atom's neighbours with the order (1, 2 or 3) of their bond, in the order of the bonds. */
  near: { atom: number; order: number }[][];
  rings: number[][];
}

export function toGraph(atoms: { z: number; charge: number }[], bonds: { a: number; b: number; order: number }[], rings: number[][] = []): Graph {
  const near: Graph["near"] = atoms.map(() => []);
  for (const { a, b, order } of bonds) {
    near[a]!.push({ atom: b, order });
    near[b]!.push({ atom: a, order });
  }
  return { z: atoms.map((a) => a.z), charge: atoms.map((a) => a.charge), near, rings };
}

const span = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => from + k);

export const HALOGENS = new Set([9, 17, 35, 53, 85]);
export const METALS = new Set([3, 4, ...span(11, 14), ...span(19, 32), ...span(37, 51), ...span(55, 84), ...span(87, 104)]);

/** Electrons a main-group atom brings to its bonds and lone pairs, by group. */
export const MAIN_GROUP = new Map<number, number>(
  ([
    [1, [1, 3, 11, 19, 37, 55, 87]],
    [2, [4, 12, 20, 38, 56, 88, 30, 48, 80]],
    [3, [5, 13, 31, 49, 81]],
    [4, [6, 14, 32, 50, 82]],
    [5, [7, 15, 33, 51, 83]],
    [6, [8, 16, 34, 52, 84]],
    [7, [9, 17, 35, 53, 85]],
    [8, [2, 10, 18, 36, 54, 86]],
  ] as [number, number[]][]).flatMap(([electrons, list]) => list.map((z) => [z, electrons] as [number, number])),
);
/** Ligand atoms whose bonds to a metal are mostly ionic; those of carbon, phosphorus, sulfur and hydrogen are covalent. */
const IONIC = new Set([7, 8, 9, 17, 35, 53]);
const PLATINUM_GROUP = new Set([44, 45, 46, 76, 77, 78, 79]);
/** How strongly (Å) a metal's bonds lengthen as they become more than its electrons for them, and those of the small ions that hold
 * their ligands by charge; and how much shorter than the rule the halides of beryllium and aluminium are (LONGER, LONGER_LIGHT, LIGHT
 * and HALIDES_SHORTER there); how much shorter aluminium's to up to three oxygens; and by how much of the full polar term a double
 * bond to a main-group metal is shorter than its radii (OXYGEN_ON_ALUMINIUM and DOUBLY_BOUND there). */
const [LONGER, LONGER_LIGHT, LIGHT] = [0.37, 0.25, new Set([3, 4, 12, 13, 20])];
const HALIDES_SHORTER = new Map([[4, 0.06], [13, 0.06]]);
const [OXYGEN_ON_ALUMINIUM, DOUBLY_BOUND] = [0.04, 0.5];
/** How much longer (Å) the bonds of these metals are when a lone pair stays on them (UNDER_PAIR_LONGER in
 * compute/mfcompute/chem/shapes.py). */
const UNDER_PAIR_LONGER = new Map([[31, 0.09], [49, 0.1], [81, 0.17], [50, 0.07], [82, 0.13]]);
/** How much shorter (Å) the six bonds of UF₆, NpF₆, PuF₆ and UCl₆ are than the rule for the others says, and how many of a
 * metal's electrons an oxo (V=O) and a nitrido ligand (Os≡N) keep from its other bonds (HEXAVALENT_SHORTER and TAKEN there); one
 * drawn with a charge keeps half of that. */
const HEXAVALENT_SHORTER = 0.12;
const TAKEN = { 2: 1.75, 3: 2.6 };
/** The atoms of oxo, sulfido and imido ligands, which can lend a metal another pair of electrons on top of a double bond. */
const LENDING = new Set([7, 8, 16, 34]);
/** The first element of each transition series and its group. */
const SERIES: [number, number][] = [[21, 3], [39, 3], [72, 4]];

function around(n: number, z = 0, turn = 0): Vec3[] {
  const r = Math.sqrt(1 - z * z);
  return Array.from({ length: n }, (_, k): Vec3 => [r * Math.cos((2 * Math.PI * (k + turn)) / n), r * Math.sin((2 * Math.PI * (k + turn)) / n), z]);
}

const T = 1 / Math.sqrt(3);
const TIP = Math.cos((59.3 * Math.PI) / 180);
const LINE: Vec3[] = [[0, 0, 1], [0, 0, -1]];
const TRIANGLE = around(3);
const TETRAHEDRON: Vec3[] = [[T, T, T], [T, -T, -T], [-T, T, -T], [-T, -T, T]];
/** The poles come first, so that the first four corners are a see-saw, the first three a T and the first two a line. */
const BIPYRAMID: Vec3[] = [[0, 0, 1], [0, 0, -1], ...around(3)];
/** Opposite corners together: the first five are a square pyramid with its tip last. */
const OCTAHEDRON: Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const SQUARE: Vec3[] = [[1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0]];
const PENTAGONAL: Vec3[] = [...around(5), [0, 0, 1], [0, 0, -1]];
const HEXAGONAL: Vec3[] = [...around(6), [0, 0, 1], [0, 0, -1]];
const ANTIPRISM: Vec3[] = [...around(4, TIP), ...around(4, -TIP, 0.5)];
/** Legs under one ring, the ring on top: CpMn(CO)₃ has them at right angles, 125° from the ring. */
const STOOL = [180, 133, 125.3, 117, 112].map((degrees, k): Vec3[] => [[0, 0, 1], ...around(k + 1, Math.cos((degrees * Math.PI) / 180))]);
const inPlane = (degrees: number, x: number, y: number, z: number): Vec3 => [x * Math.sin((degrees * Math.PI) / 180), y * Math.sin((degrees * Math.PI) / 180), z * Math.cos((degrees * Math.PI) / 180)];
/** One to three ligands in the open jaw of two rings (Cp₂TiCl₂). */
const JAW = [[0], [-47, 47], [-65, 0, 65]].map((legs): Vec3[] => [inPlane(65.5, 1, 0, 1), inPlane(-65.5, 1, 0, 1), ...legs.map((degrees) => inPlane(degrees, 0, 1, -1))]);
const BY_COUNT: Record<number, Vec3[]> = { 2: LINE, 3: TRIANGLE, 4: TETRAHEDRON, 5: BIPYRAMID, 6: OCTAHEDRON, 7: PENTAGONAL, 8: ANTIPRISM };
/** The forms whose arrangements of ligands have labels (@SP1, @TB5, @OH12), by their names in them. */
export const FORMS: Record<string, Vec3[]> = { SP: SQUARE, TB: BIPYRAMID, OH: OCTAHEDRON };
/** Stands for the ligand that a square pyramid, a see-saw or a T lacks. */
export const NONE = -1;

/** `n` corners round an axis, each at the same angle from the next. */
function spread(n: number, degrees: number): Vec3[] {
  const out = Math.sqrt((1 - Math.cos((degrees * Math.PI) / 180)) / (1 - Math.cos((2 * Math.PI) / n)));
  return around(n, Math.sqrt(1 - out * out));
}

/** Two or three ligands of a heavy metal under a lone pair, which takes no part in the bonds (SnCl₂ 99°, BiCl₃ 97°). */
const UNDER_PAIR: Record<number, Vec3[]> = { 2: spread(2, 98.5), 3: spread(3, 97) };
/** The angle (degrees) between two oxo or sulfido ligands that are all a metal holds, by the d electrons it keeps (TiO₂ 112, FeO₂ 150),
 * and the same for cerium(IV) and thorium(IV) (DIOXIDES and F_DIOXIDES there). */
const DIOXIDES = [110, 113, 121, 131, 150];
const F_DIOXIDES = new Map([[58, 132], [90, 121]]);

/** Chelate rings up to this size hold their two donors side by side. */
const CHELATE = 8;
/** Those up to this size set the angle themselves (near 65° for an acetate). */
const STRAINED = 4;
/** What a chelate ring of so many atoms looks like: the angle (degrees) at an atom of the ligand's chain that is flat, that at
 * any other, and the turn about a bond between two of the others. */
const IN_RING: Record<number, [atFlat: number, atOther: number, turn: number]> = { 4: [113, 101, 0], 5: [115, 109, 48], 6: [124, 112, 67] };
/** And that at the carbon of a carboxylate between the two oxygens by which it holds a metal. */
const AT_CARBOXYLATE = 118;
/** Between the two sulfurs of a dithiocarbamate or a xanthate: 109.8 in nickel's. */
const AT_DITHIO = 110;
/** The angle (degrees) between two atoms that join a metal to another one, in a square ([PdCl₂]₂), an octahedron (78.7 in NbCl₅)
 * and a tetrahedron (AlCl₃). */
const [IN_SQUARE, IN_OCTAHEDRON, IN_TETRAHEDRON] = [85, 82, 92] as const;
/** How much wider those angles are beside sulfur, selenium or tellurium in a ring of five, whose own angle is narrow. */
const BESIDE_SULFUR = 4;

/** A ligand: an atom, or a double bond, chain or ring held side on, its atoms in their order along it. */
export type Site = number[];
/** How many corners of a shape it takes: one for a double bond, two for an allyl or a diene, one for a ring's own place. */
const feet = (site: Site) => (site.length === 3 || site.length === 4 ? 2 : 1);
export const isRing = (site: Site) => site.length > 4;

/** Neighbours a shape places as one: an atom, or the atoms of a ligand held side on that is tied to the metal elsewhere as
 * well and so turns as its own rings want. */
interface Group {
  atoms: number[];
  /** The direction of their middle, and its distance as a share of the atoms' own. */
  towards: Vec3;
  reach: number;
}

/** The ideal shape around an atom. */
export interface Shape {
  atom: number;
  groups: Group[];
  /** The angles the shape sets, between two groups by their places; those in and beside a ring of four atoms are loose. `most`: the
   * widest that the ligand itself leaves two groups in a chelate ring of four to six atoms, 180 for any others; `give`: how far
   * (degrees) rings of five and six, narrower than the shape, draw two others aside. */
  angles: { a: number; b: number; degrees: number; most: number; loose: boolean; give: number }[];
  /** The source states which neighbour goes where, and which of two mirror images it is. */
  stated: boolean;
  /** The neighbours that belong to a ligand held side on. */
  sideOn: Set<number>;
}

/** How the ligands of an atom are arranged, as a label says it (@SP1, @TB12, @OH3): the form, and the corner of it that each
 * neighbour has, by its number; NONE has the one that a square pyramid, a see-saw or a T leaves empty. */
export interface Placed {
  form: string;
  corner: Map<number, number>;
}

/** The direction in which a flat drawing shows each of a centre's neighbours, wedges towards the reader and hashes away. */
export type Shown = Map<number, Vec3>;

const electronegativity = (z: number) => get(z).electronegativityPauling.value ?? 2;

/** The carbon of M=C=O, M=C=S or M=C=NR, whose pair of electrons is its own however the bonds are drawn. */
export function givesAPair(g: Graph, metal: number, carbon: number): boolean {
  return g.z[carbon] === 6 && g.charge[carbon] === 0 && g.near[carbon]!.length === 2 && g.near[carbon]!.every((b) => b.order === 2) && g.near[carbon]!.some((b) => b.atom !== metal);
}

const single = (g: Graph, i: number): Site[] => g.near[i]!.map((b) => [b.atom]);

/** How many of its own electrons an atom has in its bonds. A ligand held side on brings pairs, and an odd electron if it
 * has an odd number of atoms (one of a cyclopentadienyl's five). */
export function electronsUsed(g: Graph, i: number, sites: Site[]): number {
  return sites.reduce((sum, site) => {
    if (site.length > 1) return sum + (site.length % 2);
    return sum + (METALS.has(g.z[i]!) && givesAPair(g, i, site[0]!) ? 0 : g.near[i]!.find((b) => b.atom === site[0])!.order);
  }, 0);
}

/** Neighbours and lone pairs of a main-group atom. An odd electron counts for nothing beside less than four pairs, and for a
 * pair beside four or more: PF₄ is a see-saw, SF₃ a T and SF₅ a square pyramid (B3LYP). */
export function electronPairs(g: Graph, i: number, sites = single(g, i)): number {
  const left = MAIN_GROUP.get(g.z[i]!)! - g.charge[i]! - electronsUsed(g, i, sites);
  const pairs = sites.length + Math.max(0, Math.floor(left / 2 + 1e-9));
  return pairs + (pairs > 3 && left > 0 && left % 2 === 1 ? 1 : 0);
}

/** The d electrons a transition metal keeps; null for the f elements. */
export function dElectrons(g: Graph, i: number, sites: Site[]): number | null {
  const z = g.z[i]!;
  const series = SERIES.find(([first, group]) => first <= z && z < first + 12 - group);
  return series ? series[1] + z - series[0] - g.charge[i]! - electronsUsed(g, i, sites) : null;
}

/** The angle at a nitrogen or an oxygen between a fluorine and each of these (degrees): HOF 97.2, HNF₂ 99.8; CH₃NF₂ 104.6,
 * CF₃OF 104.8; NF₃ 102.4, OF₂ 103.1. */
const BESIDE_FLUORINE = new Map([[1, 98.5], [6, 104.7], [9, 102.7]]);

/** The angle (degrees) at an oxygen between a metal and another atom, by its element (0: any other): where the metal has empty
 * orbitals for the oxygen's lone pairs, or holds it by charge, and where not; and the same for an acyl group's carbon and for a
 * second metal (BESIDE_METAL and what follows it in compute/mfcompute/chem/shapes.py). */
const BESIDE_METAL = new Map<number, [wide: number, narrow: number]>([[1, [130, 112]], [6, [150, 124]], [7, [125, 115]], [8, [115, 112]], [14, [155, 135]], [0, [140, 128]]]);
const [ACYL_BESIDE_METAL, BETWEEN_METALS, BETWEEN_OXO_METALS] = [[135, 118], [150, 135], 125] as const;
/** And in Cu₂(CH₃CO₂)₄ and its like, whose metals are 2.4 to 2.6 Å apart by it. */
const IN_PADDLE_WHEEL = 123;

/** Whether the oxygen beside a metal spreads its bonds: one of the s-block, aluminium, gallium, an f element, or a transition
 * metal without d electrons (_wide there). */
function wide(g: Graph, metal: number): boolean {
  const z = g.z[metal]!;
  const electrons = MAIN_GROUP.get(z);
  if (electrons) return z === 13 || z === 31 || (electrons <= 2 && ![30, 48, 80].includes(z));
  const d = dElectrons(g, metal, sitesOf(g, metal) ?? single(g, metal));
  return d === null || d <= 0;
}

/** The angle at an oxygen between two atoms, one or both of them metals. */
function besideMetal(g: Graph, a: number, b: number): number {
  const metals = [a, b].filter((i) => METALS.has(g.z[i]!));
  const by = metals.some((i) => wide(g, i)) ? 0 : 1;
  if (metals.length === 2) return !by && metals.every((i) => [23, 24, 25].includes(g.z[i]!)) ? BETWEEN_OXO_METALS : BETWEEN_METALS[by];
  const end = metals[0] === a ? b : a;
  if (g.z[end] === 6 && g.near[end]!.some((x) => x.order === 2 && [7, 8, 16].includes(g.z[x.atom]!))) return ACYL_BESIDE_METAL[by];
  return (BESIDE_METAL.get(g.z[end]!) ?? BESIDE_METAL.get(0)!)[by];
}

/** The angle between two neighbours of an atom, in degrees, where MMFF94 and the usual shapes are 6 to 26° off: NO₂ has 134.1
 * and its anion 115, SO₂ 119.3, ClO₂ 117.4, PO₂ 135.3 and its anion 119 (B3LYP), CH₂ with its two unpaired electrons 133.9, the
 * anion of an alkene or an aldehyde 108 to 112 (B3LYP), ClPO 110 and HPO 104.6, SiF₂ 100.8 and SiH₂ 92.1, the sulfur
 * in B(SCH₃)₃ 105 (B3LYP) and that beside a metal about as much; beside a fluorine on nitrogen or oxygen; and at an oxygen
 * beside a metal. Null at any other atom. */
export function ownAngle(g: Graph, i: number, a: number, b: number): number | null {
  const [z, n, ends] = [g.z[i]!, g.near[i]!.length, [g.z[a]!, g.z[b]!]];
  const only = (z: number) => n === 2 && ends.every((end) => end === z);
  if (only(8) && Math.max(g.near[a]!.length, g.near[b]!.length) === 1) {
    if ([i, a, b].some((k) => (MAIN_GROUP.get(g.z[k]!)! - g.charge[k]! - g.near[k]!.reduce((sum, bond) => sum + bond.order, 0)) % 2)) {
      return { 7: 134.1, 15: 135.3, 17: 117.4 }[z] ?? null;
    }
    return electronPairs(g, i) === 3 ? { 7: 115, 15: 119, 16: 119.3 }[z] ?? null : null; // not the nitronium ion's, which is straight
  }
  const free = n === 2 && !g.rings.some((ring) => ring.includes(i));
  if (z === 6 && only(1) && !g.charge[i]) return 133.9;
  if (z === 6 && free && g.charge[i] === -1 && g.near[i]!.reduce((sum, b) => sum + b.order, 0) === 3) return 110;
  if (z === 16 && n === 2 && (ends.some((end) => METALS.has(end)) ? !g.rings.some((ring) => ring.length < 5 && ring.includes(i)) : free && ends.includes(5))) return 105;
  if (z === 8 && free && ends.some((end) => METALS.has(end))) return besideMetal(g, a, b);
  if (z === 8 && n === 2 && [a, b].some((end) => METALS.has(g.z[end]!) && paddleWheel(g, end))) return IN_PADDLE_WHEEL;
  if ((z === 14 || z === 15) && free && electronPairs(g, i) === 3) {
    if (z === 14) return only(1) ? 92.1 : ends.some((end) => end === 1 || end === 6) ? 97.5 : 101;
    if (g.near[i]!.some((b) => b.order === 2 && ![7, 8, 16].includes(g.z[b.atom]!))) return null;
    return ends.includes(1) ? 104.6 : ends.every((end) => [7, 8, 9, 16, 17, 35, 53].includes(end)) ? 109 : null;
  }
  const saturated = (z === 7 ? 3 : z === 8 ? 2 : 0) === n && electronPairs(g, i) === 4;
  return saturated && ends.includes(9) ? (BESIDE_FLUORINE.get(Math.min(...ends)) ?? null) : null;
}

const HEAVIER = new Set([32, 33, 34, 50, 51, 52, 82, 83]);

/** The usual angle (degrees) between two neighbours of a heavier atom under a lone pair, by what they are (beside_pair in
 * compute/mfcompute/chem/uff.py): (CH₃)₂Se has 96.3, CH₃SeH 95.5, AsCl₃ 98.7, SeO₂ 113.8; or ``ownAngle``. Null at any other atom. */
export function besidePair(g: Graph, i: number, a: number, b: number): number | null {
  const near = g.near[i]!;
  const count = HEAVIER.has(g.z[i]!) && near.length > 1 ? electronPairs(g, i) : 0;
  if (count <= near.length || count > 4) return ownAngle(g, i, a, b);
  const room = (end: number) => (near.find((bond) => bond.atom === end)!.order > 1 ? 112 : g.z[end] === 1 ? 91 : g.z[end] === 6 || g.z[end] === 9 ? 96 : 99);
  return (room(a) + room(b)) / 2;
}

/** A see-saw, a T or a square (SF₄, PhICl₂, SeCl₄²⁻): five or six pairs with some of them lone. MMFF94 knows none of them: it
 * takes the sulfur of SF₄ for a sulfate's. */
export function lonePairShape(g: Graph, i: number): boolean {
  const n = g.near[i]!.length;
  return MAIN_GROUP.has(g.z[i]!) && (n === 3 || n === 4) && electronPairs(g, i) > 4;
}

/** A sulfur, phosphorus or silicon with three neighbours and no electrons left (SO₃, PO₃⁻, a silyl cation), which lies in one
 * plane with them. MMFF94 makes a pyramid of it. */
export function trigonal(g: Graph, i: number): boolean {
  const z = g.z[i]!;
  return z > 10 && MAIN_GROUP.has(z) && !METALS.has(z) && g.near[i]!.length === 3 && spent(g, i);
}

/** Whether a main-group atom has all its electrons in bonds. */
const spent = (g: Graph, i: number) => g.near[i]!.reduce((left, b) => left - b.order, MAIN_GROUP.get(g.z[i]!)! - g.charge[i]!) === 0;

/** A boron, silicon or germanium with two neighbours and no electrons left (HOBO, SiS₂), which lies in line with them unless a ring
 * holds it, and the nitrogen of an iminoborane (RB=NR), whose lone pair goes to such a boron. */
export function inLine(g: Graph, i: number): boolean {
  const near = g.near[i]!;
  if (near.length !== 2 || g.rings.some((ring) => ring.includes(i))) return false;
  if (g.z[i] === 7) return near.some((b) => b.order === 2 && g.z[b.atom] === 5 && inLine(g, b.atom));
  return [5, 14, 32].includes(g.z[i]!) && spent(g, i);
}

/** A silicon with a double or a triple bond (CH₂=Si, CH₂=SiH₂): to MMFF94 every silicon is a silane's, with single bonds. */
export const unsaturatedSilicon = (g: Graph, i: number) => g.z[i] === 14 && g.near[i]!.some((b) => b.order > 1);

/** Whether an atom has three neighbours under a lone pair (NH₃, CH₃⁻), which nothing beside it takes up as boron, silicon or
 * a double bond would. */
export function pyramid(g: Graph, i: number): boolean {
  const [z, near] = [g.z[i]!, g.near[i]!];
  if (near.length !== 3 || !MAIN_GROUP.has(z)) return false;
  const left = MAIN_GROUP.get(z)! - g.charge[i]! - near.reduce((sum, b) => sum + b.order, 0);
  const shared = z <= 10 && near.some((b) => g.near[b.atom]!.length < 4 && g.near[b.atom]!.some((next) => next.order > 1));
  return left === 2 && !shared && near.every((b) => HALOGENS.has(g.z[b.atom]!) || [1, 6, 7, 8].includes(g.z[b.atom]!));
}

/** A carbon with electrons left over that is bent (a carbene, a vinyl or an acyl radical or anion), a pyramid (CH₃⁻) or the end
 * of a double bond (:C=CH₂). MMFF94 takes any carbon with one neighbour for an isocyanide's, any with two for an alkyne's and
 * any with three for an alkene's. */
export function openCarbon(g: Graph, i: number): boolean {
  const near = g.near[i]!;
  if (g.z[i] !== 6 || g.charge[i]! > 0) return false;
  if (near.length === 3) return pyramid(g, i);
  const bonded = near.reduce((sum, b) => sum + b.order, 0);
  return near.length === 1 ? bonded < 3 : near.length === 2 && bonded + g.charge[i]! < 4;
}

/** A silicon, phosphorus or sulfur atom with four neighbours in a ring of three: MMFF94, which has the angles of a chain there and
 * couples them to the bonds, tears the ring (P–C 2.27 and 1.73 Å in a phosphirane oxide, 1.80 by B3LYP). */
export function tears(g: Graph, i: number): boolean {
  const near = g.near[i]!.map((b) => b.atom);
  return [14, 15, 16].includes(g.z[i]!) && near.length === 4 && near.some((a) => g.near[a]!.some((b) => near.includes(b.atom)));
}

/** An atom with more neighbours than any MMFF94 has a type for: OpenChemLib takes silicon with five or six. */
export const crowded = (g: Graph, i: number): boolean => g.near[i]!.length > (g.z[i] === 1 ? 1 : 4);

/** An atom's neighbours, those bonded to each other as one; null for a cluster, and for the small rings of non-metals. */
export function sitesOf(g: Graph, i: number): Site[] | null {
  const left = new Set(g.near[i]!.map((b) => b.atom));
  const beside = new Map([...left].map((a) => [a, g.near[a]!.map((b) => b.atom).filter((b) => left.has(b))]));
  const sites: Site[] = [];
  for (const first of [...left]) {
    if (!left.has(first)) continue;
    const members = [first];
    for (const a of members) for (const b of beside.get(a)!) if (!members.includes(b)) members.push(b);
    if (members.length > 1 && (!METALS.has(g.z[i]!) || members.some((a) => METALS.has(g.z[a]!) || g.z[a] === 1 || beside.get(a)!.length > 2))) return null;
    const site: Site = [];
    let next: number | undefined = members.find((a) => beside.get(a)!.length === 1) ?? first;
    while (next !== undefined) {
      site.push(next);
      left.delete(next);
      next = beside.get(next)!.find((a) => left.has(a));
    }
    sites.push(site);
  }
  return sites;
}

/** How an atom's ligands are joined to each other without it, by their places. */
interface Chelation {
  /** The smallest ring through the atom and both, by "a,b" with a < b, and its atoms from one of them to the other. */
  ring: Map<string, number>;
  chain: Map<string, number[]>;
  sameLigand: Set<string>;
}

export function pairs(n: number): [number, number][] {
  const out: [number, number][] = [];
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) out.push([a, b]);
  return out;
}

function chelationOf(g: Graph, centre: number, sites: Site[]): Chelation {
  const place = new Map(sites.flatMap((site, k) => site.map((a) => [a, k] as [number, number])));
  const chain = new Map<string, number[]>();
  for (const members of g.rings.filter((r) => r.includes(centre)).sort((p, q) => p.length - q.length)) {
    const at = members.indexOf(centre);
    const between = [...members.slice(at + 1), ...members.slice(0, at)];
    const ends = [place.get(between[0]!)!, place.get(between.at(-1)!)!].sort((p, q) => p - q);
    if (ends[0] !== ends[1] && !chain.has(ends.join())) chain.set(ends.join(), between);
  }
  const ligand = new Map<number, number>();
  sites.forEach((site, k) => {
    const stack = [...site];
    while (stack.length) {
      const here = stack.pop()!;
      if (ligand.has(here)) continue;
      ligand.set(here, k);
      for (const b of g.near[here]!) if (b.atom !== centre) stack.push(b.atom);
    }
  });
  const same = pairs(sites.length).filter(([a, b]) => ligand.get(sites[a]![0]!) === ligand.get(sites[b]![0]!));
  return { ring: new Map([...chain].map(([key, between]) => [key, between.length + 1])), chain, sameLigand: new Set(same.map(String)) };
}

/** The angle (degrees) that a ligand has between the two donors of a ring of four, from donor to donor. */
function betweenTwo(g: Graph, [one, middle, other]: number[]): number {
  const near = g.near[middle!]!;
  if (![5, 6, 7].includes(g.z[middle!]!) || near.length > 3) return IN_RING[STRAINED]![1];
  if ([one, other].every((i) => [16, 34].includes(g.z[i!]!))) return AT_DITHIO;
  const oxygens = near.filter((b) => g.z[b.atom] === 8).length;
  return g.z[middle!] === 6 && g.z[one!] === 8 && g.z[other!] === 8 && oxygens === 2 ? AT_CARBOXYLATE : IN_RING[STRAINED]![0];
}

/** How far apart (Å) the two donors of a chelate ring of four to six atoms are where the ligand has the lengths and angles that
 * it has by itself (_donors_apart in compute/mfcompute/chem/shapes.py). `chain`: the ring without its metal, from donor to donor. */
function donorsApart(g: Graph, chain: number[]): number {
  const five = chain.length === 4;
  const inner = chain.slice(1, -1).map((i) => [5, 6, 7].includes(g.z[i]!) && g.near[i]!.length < 4);
  const flat = [true, ...inner, true];
  const [atFlat, atOther, turn] = IN_RING[chain.length + 1]!;
  // Bonds between flat atoms are between single and double, but for the one in the middle of a ring of five (bipyridine, oxalate).
  const length = chain.slice(1).map((b, k) => expectedBondLength(SYMBOLS[g.z[chain[k]!]!]!, SYMBOLS[g.z[b]!]!, flat[k] && flat[k + 1] && !(five && k === 1) ? "aromatic" : "single"));
  if (chain.length === 3) {
    const alike = flat[1] || [15, 16, 33, 34].includes(g.z[chain[1]!]!); // a phosphate's or a sulfate's
    const [one, other] = length.map((usual, k) => (alike && BETWEEN_DONORS[sortedPair(SYMBOLS[g.z[chain[k]!]!]!, SYMBOLS[g.z[chain[k + 1]!]!]!).join("|")]?.[0]) || usual);
    return thirdSide(one!, other!, betweenTwo(g, chain));
  }
  const beside = (k: number) => (five && [16, 34, 52].includes(g.z[chain[k === 1 ? 0 : k + 1]!]!) ? BESIDE_SULFUR : 0);
  const corner = flat.map((f, k) => ((f ? atFlat : atOther) + (k === 1 || k === chain.length - 2 ? beside(k) : 0)) * DEGREE);
  const turned = Math.cos((turn * inner.filter((f) => !f).length * DEGREE) / inner.length);
  if (five) {
    const [up, down] = [length[0]! * Math.sin(corner[1]!), length[2]! * Math.sin(corner[2]!)];
    const along = length[1]! - length[0]! * Math.cos(corner[1]!) - length[2]! * Math.cos(corner[2]!);
    return Math.sqrt(along ** 2 + up ** 2 + down ** 2 - 2 * up * down * turned);
  }
  const tilt = (Math.PI - corner[2]!) / 2; // between either bond to the middle atom and the line past it
  const outwards = (r: number, c: number) => -r * (Math.cos(c) * Math.cos(tilt) + Math.sin(c) * Math.sin(tilt) * turned);
  return thirdSide(length[1]!, length[2]!, corner[2]! / DEGREE) + outwards(length[0]!, corner[1]!) + outwards(length[3]!, corner[3]!);
}

/** The angle (degrees) at a metal between the two donors of a chelate ring, from the ligand's own shape and the lengths of the
 * metal's bonds: the longer these, the narrower. */
function biteOf(g: Graph, i: number, chain: number[]): number {
  const [a, b] = [metalBond(g, i, chain[0]!), metalBond(g, i, chain.at(-1)!)];
  return Math.acos(Math.max(-1, Math.min(1, (a * a + b * b - donorsApart(g, chain) ** 2) / (2 * a * b)))) / DEGREE;
}

/** Whether an atom is a metal, or has more than four pairs of electrons: what is around it has places of its own. */
const hasCorners = (g: Graph, i: number) => METALS.has(g.z[i]!) || (MAIN_GROUP.has(g.z[i]!) && electronPairs(g, i) > 4);

/** The angle (degrees) at a halogen that joins two metals to each other with another one: the ring lies flat, so it is what the
 * angles at the metals leave (95 in Pd₂Cl₆²⁻). Without it the ring folded together. */
function atBridge(g: Graph, metals: number[]): number {
  const between = metals.map((i) => {
    const sites = sitesOf(g, i);
    return sites && sites.length > 4 ? IN_OCTAHEDRON : sites && isSquare(g, i, sites) ? IN_SQUARE : IN_TETRAHEDRON;
  });
  return 180 - Math.max(...between);
}

/** The angle (degrees) at an atom between two neighbours in a ring of four atoms, narrower than that between their corners. */
function heldTogether(g: Graph, i: number, chain: number[], one: Vec3, other: Vec3): number {
  const wide = Math.acos(Math.max(-1, Math.min(1, dot(one, other)))) / DEGREE;
  if (!hasCorners(g, chain[1]!)) return Math.min(wide, biteOf(g, i, chain));
  return Math.min(wide, wide > 100 ? IN_TETRAHEDRON : g.near[i]!.length > 4 ? IN_OCTAHEDRON : IN_SQUARE);
}

/** The angle (degrees) at an atom of a ligand that holds a metal in a ring of four: at the donors what such a ring leaves, and
 * between them the ligand's own. Null in any other ring. */
export function inChelateOfFour(g: Graph, i: number, ring: number[]): number | null {
  const [centre, ...others] = ring.filter((atom) => hasCorners(g, atom));
  if (ring.length !== STRAINED || centre === undefined || centre === i || others.length) return null;
  const at = ring.indexOf(centre);
  const chain = [...ring.slice(at + 1), ...ring.slice(0, at)];
  const wide = betweenTwo(g, chain);
  return i === chain[1] ? wide : (360 - wide - biteOf(g, centre, chain)) / 2;
}

/** The corners of an atom's ligands, two each at these angles (degrees) from each other: both move by as much. */
function drawnTogether(taken: Vec3[][], bites: Map<string, number>): Vec3[][] {
  const out = taken.map((corners) => [...corners]);
  for (const [key, bite] of bites) {
    const [p, q] = key.split(",").map(Number) as [number, number];
    const [one, other] = [taken[p]![0]!, taken[q]![0]!];
    const middle = dot(one, other) > -0.999 ? add(one, other) : perpendicular(one); // opposite each other: any way
    const turn = Math.tan((Math.acos(Math.max(-1, Math.min(1, dot(one, other)))) - bite * DEGREE) / 2);
    for (const [k, own] of [[p, one], [q, other]] as const) out[k]![0] = add(out[k]![0]!, scale(unit(sub(middle, scale(own, dot(own, middle)))), turn));
  }
  return out.map((corners, k) => ([...bites.keys()].some((key) => key.split(",").includes(String(k))) ? corners.map(unit) : corners));
}

/** Of each donor those that a small ring joins it to. */
function besideOf(chelation: Chelation): Map<number, Set<number>> {
  const beside = new Map<number, Set<number>>();
  for (const [key, size] of chelation.ring) if (size > STRAINED && size <= CHELATE && chelation.sameLigand.has(key)) {
    const [a, b] = key.split(",").map(Number) as [number, number];
    beside.set(a, (beside.get(a) ?? new Set()).add(b));
    beside.set(b, (beside.get(b) ?? new Set()).add(a));
  }
  return beside;
}

/** Whether the small rings go all the way round the atom, as a porphyrin's do. Their angles then share out the circle. */
const isClosed = (beside: Map<number, Set<number>>) => beside.size > 3 && [...beside.values()].every((others) => others.size === 2);

/** How many donors one ligand has round the atom, each beside the next in a small ring (a porphyrin, 18-crown-6); else 0. */
function circleOf(chelation: Chelation): number {
  const beside = besideOf(chelation);
  if ([...beside.values()].some((others) => others.size > 2)) return 0;
  const rings = [...beside.values()].reduce((sum, others) => sum + others.size, 0) / 2;
  return (beside.size === 4 && rings >= 3) || (isClosed(beside) && (beside.size === 5 || beside.size === 6)) ? beside.size : 0;
}

export const circle = (g: Graph, i: number, sites: Site[]): number => circleOf(chelationOf(g, i, sites));

/** The corners an atom's ligands take, or null where the generator's own rules do or no rule holds. */
function cornersOf(g: Graph, i: number, sites: Site[], chelation: Chelation): Vec3[] | null {
  const z = g.z[i]!;
  const multiple = sites.filter((site) => multiply(g, i, site)).length;
  const circle = METALS.has(z) ? circleOf(chelation) : 0;
  if (circle === 4) return sites.length === 4 ? SQUARE : sites.length <= 6 ? OCTAHEDRON.slice(0, sites.length) : null;
  if (circle) return (circle === 5 ? PENTAGONAL : HEXAGONAL).slice(0, sites.length);
  if (MAIN_GROUP.has(z)) {
    const n = sites.length;
    const count = electronPairs(g, i, sites);
    const own = n === 2 && HALOGENS.has(z) ? ownAngle(g, i, sites[0]![0]!, sites[1]![0]!) : null;
    if (own !== null) return spread(2, own);
    if ((HALOGENS.has(z) || [36, 54, 86].includes(z)) && count <= 4) return BY_COUNT[count]!.slice(0, n);
    if (count <= 4 && !METALS.has(z)) return trigonal(g, i) ? TRIANGLE : inLine(g, i) ? LINE : null; // any other is an ordinary atom
    if (count <= 4 && count > n && n > 1) return UNDER_PAIR[n]!;
    if (n === 4 && count === 6) return SQUARE;
    return (n > 5 ? BY_COUNT[n] : BY_COUNT[count]?.slice(0, n)) ?? null; // BrF₆⁻ too is an octahedron
  }
  const rings = sites.filter(isRing).length;
  const n = sites.reduce((sum, site) => sum + feet(site), 0);
  if (n > 8) return null;
  if (rings === 1) return n === 1 ? LINE.slice(0, 1) : (STOOL[n - 2] ?? null);
  if (rings) return rings === 2 && n > 2 ? (JAW[n - 3] ?? null) : (BY_COUNT[n] ?? null);
  if (n === sites.length && paddleWheel(g, i)) return n === 4 ? SQUARE : OCTAHEDRON.slice(0, n);
  const d = dElectrons(g, i, sites);
  if (multiple === 2 && n === 2 && F_DIOXIDES.has(z)) return spread(2, F_DIOXIDES.get(z)!);
  if (d !== null) {
    if (multiple && n === 2 && (multiple === 2 || d <= 0)) return d < DIOXIDES.length ? spread(2, DIOXIDES[Math.max(0, Math.trunc(d))]!) : LINE;
    if (multiple && n === 3 && d <= 0) return multiple === 1 ? TRIANGLE : spread(3, z < 39 ? 115 : 109); // TiOCl₂; CrO₃, MoO₃
    if (n === 3 && d === 8) return OCTAHEDRON.slice(0, 3);
    const weak = (z === 28 || z === 29) && g.near[i]!.every((b) => HALOGENS.has(g.z[b.atom]!)); // NiCl₄²⁻ is a tetrahedron
    if (n === 4 && (d === 8 || (z === 29 && d === 9)) && !weak) return SQUARE;
  }
  if (n === 5 && multiple === 1) return OCTAHEDRON.slice(0, 5);
  return n === 1 ? LINE.slice(0, 1) : (BY_COUNT[n] ?? null);
}

/** Of a metal that four ligands hold beside a second one, each by two donors with an atom between them (Rh₂(CH₃CO₂)₄, with or
 * without a water at either end): which corner of an octahedron each neighbour takes, so that the donors of a ligand lie side by
 * side at the two metals. Null for any other metal. */
function paddleWheel(g: Graph, metal: number): Map<number, number> | null {
  const near = (i: number) => g.near[i]!.map((b) => b.atom);
  const neighbours = near(metal);
  if (!METALS.has(g.z[metal]!) || neighbours.length < 4 || neighbours.length > 6) return null;
  const blades = new Map<number, Map<number, number>>(); // by the second metal: the atom beside each donor
  for (const donor of neighbours) for (const between of near(donor)) if (between !== metal) for (const other of near(between)) if (other !== donor) for (const second of near(other)) {
    if (METALS.has(g.z[second]!) && second !== metal) blades.set(second, (blades.get(second) ?? new Map<number, number>()).set(donor, between));
  }
  const held = [...blades.values()].find((of) => of.size === 4 && new Set(of.values()).size === 4);
  if (!held) return null;
  const order = [...held].sort((p, q) => p[1] - q[1]).map(([donor]) => donor);
  const ends = neighbours.filter((i) => !held.has(i));
  return new Map(neighbours.map((i) => [i, held.has(i) ? order.indexOf(i) : 4 + ends.indexOf(i)]));
}

/** Whether a metal's ligands lie in a square about it, as those of platinum(II) do. */
export const isSquare = (g: Graph, i: number, sites: Site[]): boolean => cornersOf(g, i, sites, chelationOf(g, i, sites)) === SQUARE;

/** Whether a ligand is a single atom with a multiple bond of its own electrons. */
function multiply(g: Graph, i: number, site: Site): boolean {
  return site.length === 1 && g.near[i]!.find((b) => b.atom === site[0])!.order > 1 && !givesAPair(g, i, site[0]!);
}

/** Every order of so many things, one after the other in the same list. */
export function* orders(n: number): Generator<number[]> {
  const order = Array.from({ length: n }, (_, k) => k);
  for (;;) {
    yield order;
    let i = n - 2;
    while (i >= 0 && order[i]! > order[i + 1]!) i -= 1;
    if (i < 0) return;
    let j = n - 1;
    while (order[j]! < order[i]!) j -= 1;
    [order[i], order[j]] = [order[j]!, order[i]!];
    for (let a = i + 1, b = n - 1; a < b; a++, b--) [order[a], order[b]] = [order[b]!, order[a]!];
  }
}

/** The direction in which a flat drawing shows each ligand, or null where it does not say how they are arranged, as for PF₅ or
 * IF₅, whose places VSEPR gives. */
function shownFlat(g: Graph, i: number, sites: Site[], corners: Vec3[], shown: Shown | undefined): Vec3[] | null {
  const n = sites.length;
  const open = (n === 5 && !MAIN_GROUP.has(g.z[i]!)) || corners === SQUARE || corners === OCTAHEDRON;
  if (!shown || !open || corners.length !== n || sites.flat().some((a) => !shown.has(a))) return null;
  return sites.map((site) => unit(site.map((a) => shown.get(a)!).reduce(add)));
}

const volumeOf = (p: Vec3, q: Vec3, r: Vec3) => dot(p, cross(q, r));

/** The corners each of the atom's ligands takes: the arrangement that suits its chelate rings, multiple bonds and the
 * neighbours' electronegativities best, then the drawing, and their own order where nothing speaks against it. */
function arranged(g: Graph, i: number, sites: Site[], corners: Vec3[], chelation: Chelation, drawn: Vec3[] | null): Vec3[][] {
  const n = corners.length;
  const wheel = n === sites.length ? paddleWheel(g, i) : null;
  if (wheel) return sites.map((site) => [OCTAHEDRON[wheel.get(site[0]!)!]!]);
  const main = MAIN_GROUP.has(g.z[i]!);
  const foot = sites.flatMap((site, k) => (n === sites.length ? [k] : new Array<number>(feet(site)).fill(k)));
  const multiple = sites.map((site) => multiply(g, i, site));
  const chi = sites.map((site) => electronegativity(g.z[site[0]!]!));
  const want = foot.map((k) => { // the cost of each ligand (row) at each corner (column)
    const row = new Array<number>(n).fill(0);
    if (main && n >= 3 && BIPYRAMID.slice(0, 3).every((corner, c) => corner === corners[c])) row[0] = row[1] = 4 - chi[k]! + (multiple[k] ? 3 : 0);
    else if (n === 5 && corners[0] === OCTAHEDRON[0]) row[4] = (main ? chi[k]! : 0) - (multiple[k] ? 5 : 0);
    else if (n === 7 && corners[0] === PENTAGONAL[0]) row[5] = row[6] = multiple[k] ? -5 : 0;
    else if (isRing(sites[k]!)) return row.map((_, c) => (c < sites.filter(isRing).length ? 0 : 100)); // a stool's top, a jaw's two sides
    return row;
  });
  const d = main ? null : dElectrons(g, i, sites);
  const joined = pairs(n).flatMap(([p, q]): { p: number; q: number; cost: (between: number) => number }[] => {
    const [a, b] = [foot[p]!, foot[q]!];
    const size = a === b ? 0 : (chelation.ring.get(`${a},${b}`) ?? CHELATE + 1);
    if (size <= 6) return [{ p, q, cost: (between) => 10 * (1 - between) }];
    if (size <= CHELATE) return [{ p, q, cost: (between) => (between < -0.6 ? 10 : 0) }];
    if (chelation.sameLigand.has(`${a},${b}`)) return [{ p, q, cost: (between) => 1 + between }];
    // two oxo ligands: side by side in MoO₂²⁺ (d⁰), opposite in UO₂²⁺
    if (n === 6 && multiple[a] && multiple[b]) return [{ p, q, cost: d !== null && d <= 0 ? Math.abs : (between) => 1 + between }];
    return [];
  });
  if (drawn) {
    for (const [p, q] of pairs(n)) {
      const seen = dot(drawn[p]!, drawn[q]!);
      joined.push({ p, q, cost: (between) => 0.5 * (between - seen) ** 2 });
    }
  }
  const handed = drawn?.some((v) => v[2]) ? pairs(n).flatMap(([p, q]) => span(q + 1, n).map((r) => ({ p, q, r, seen: volumeOf(drawn[p]!, drawn[q]!, drawn[r]!) }))) : [];
  const cosine = corners.map((p) => corners.map((q) => dot(p, q)));
  let best = corners;
  let least = Infinity;
  for (const order of joined.length || want.some((row) => row.some(Boolean)) ? orders(n) : []) {
    let sum = 0;
    for (let k = 0; k < n; k++) sum += want[k]![order[k]!]!;
    for (const pair of joined) sum += pair.cost(cosine[order[pair.p]!]![order[pair.q]!]!);
    for (const { p, q, r, seen } of handed) sum -= 0.2 * seen * volumeOf(corners[order[p]!]!, corners[order[q]!]!, corners[order[r]!]!);
    if (sum < least - 1e-6) {
      least = sum;
      best = order.map((corner) => corners[corner]!);
    }
  }
  return sites.map((_, k) => best.filter((__, p) => foot[p] === k));
}

/** The corners a SMILES' label gives the neighbours, or null where it does not name them all, or puts a lone pair on a pole of a
 * bipyramid, or the two ends of a chelate ring opposite each other. */
function statedCorners(stated: Placed | undefined, sites: Site[], chelation: Chelation): Vec3[][] | null {
  if (!stated || (stated.form === "TB" && (stated.corner.get(NONE) ?? 2) < 2)) return null;
  const { form, corner } = stated;
  if (sites.length !== corner.size - Number(corner.has(NONE)) || sites.some((site) => site.length > 1 || !corner.has(site[0]!))) return null;
  const taken = sites.map(([i]) => FORMS[form]![corner.get(i!)!]!);
  const across = [...chelation.ring].some(([key, size]) => {
    const [p, q] = key.split(",").map(Number) as [number, number];
    return size <= CHELATE && dot(taken[p]!, taken[q]!) < -0.9;
  });
  return across ? null : taken.map((own) => [own]);
}

/** The neighbours a metal holds with a double or triple bond, and the electrons each takes. The oxygens of permanganate and
 * the sulfurs of thiomolybdate are all alike, also those drawn with a charge. */
function multipleBonds(g: Graph, metal: number): Map<number, number> {
  const found = new Map(g.near[metal]!.filter((b) => b.order > 1 && !givesAPair(g, metal, b.atom)).map((b) => [b.atom, b.order === 2 ? TAKEN[2] : TAKEN[3]]));
  if (found.size) for (const { atom } of g.near[metal]!) if (LENDING.has(g.z[atom]!) && g.charge[atom] === -1 && g.near[atom]!.length === 1) found.set(atom, TAKEN[2] / 2);
  return found;
}

/** The order, from 2 to 3, of a metal's bonds to oxo, sulfido and imido ligands, which are drawn double (_true_order there): a
 * lone one has a triple bond, permanganate's four have double ones. */
function trueOrder(g: Graph, metal: number, sites: Site[], multiple: Map<number, number>): number {
  if (MAIN_GROUP.has(g.z[metal]!)) return 2;
  const lending = [...multiple.keys()].filter((i) => LENDING.has(g.z[i]!)).length;
  const empty = (g.near[metal]!.length <= 4 ? 4 : 3) - Math.ceil(Math.max(0, dElectrons(g, metal, sites) ?? 0) / 2);
  return 1 + Math.min(2, Math.max(1, empty / lending));
}

const saturated = (g: Graph, i: number) => g.near[i]!.every((b) => b.order === 1);

/** Whether a metal from chromium to nickel keeps its electrons unpaired: beside halides, oxygen and ammonia, but not in a square
 * (nickel's four other ligands) nor as cobalt(III) with more than three, fluoride apart (_unpaired there). */
function unpaired(g: Graph, metal: number, bonds: number, d: number | null): boolean {
  const [z, near] = [g.z[metal]!, g.near[metal]!.map((b) => b.atom)];
  const kinds = new Set(near.map((i) => g.z[i]!));
  if (z < 24 || z > 28 || d === null || d < 4 || d > 8 || ![...kinds].every((x) => x === 16 || (IONIC.has(x)))) return false;
  if (z === 27 && d === 6 && bonds > 3) return kinds.has(9);
  if (z === 28 && bonds === 4) return [...kinds].every((x) => HALOGENS.has(x));
  return z === 25 || kinds.size !== 1 || !kinds.has(7) || (bonds > 4 && near.some((i) => saturated(g, i)));
}

/** How much shorter (Å) a metal's bond is for being polar (_polar there). */
function polar(g: Graph, metal: number, other: number, bonds: number, d: number | null, oxo: number): number {
  const [z, x] = [g.z[metal]!, g.z[other]!];
  const full = 0.09 * Math.abs(electronegativity(z) - electronegativity(x));
  if ([30, 48, 80].includes(z)) return Math.min(full, 0.09);
  const open = unpaired(g, metal, bonds, d);
  const filled = [24, 25, 43, 75].includes(z) && oxo > 1 && d !== null && d <= 0; // Mn₂O₇: the oxo ligands fill the empty orbitals
  if (filled || (z === 29 && d === 9 && x !== 7) || (bonds > 3 && open)) return full / 2;
  if (z === 13 && x === 8 && bonds < 4) return full + OXYGEN_ON_ALUMINIUM;
  return open ? 0 : full + (HALOGENS.has(x) ? (HALIDES_SHORTER.get(z) ?? 0) : 0);
}

/** The expected length of a metal's bond (Å), by the rules of metal_bond in compute/mfcompute/chem/shapes.py. */
export function metalBond(g: Graph, metal: number, other: number): number {
  const [m, x] = [g.z[metal]!, g.z[other]!];
  const alone = g.near[metal]!.length === 1 && g.near[other]!.length === 1 && g.charge[metal]! + g.charge[other]! === 0;
  const measured = alone ? twoAtoms(SYMBOLS[m]!, SYMBOLS[x]!) : undefined;
  if (measured !== undefined) return measured;
  const radii = (order: string) => expectedBondLength(SYMBOLS[m]!, SYMBOLS[x]!, order);
  const crystal = COVALENT_RADII[m]! + COVALENT_RADII[x]!;
  if (METALS.has(x)) return (radii("single") + crystal) / 2;
  const sites = sitesOf(g, metal);
  if (sites?.some((site) => site.length > 1 && site.includes(other))) return crystal;
  const double = radii("double");
  if (givesAPair(g, metal, other)) return (radii("single") + double) / 2;
  const multiple = multipleBonds(g, metal);
  if (multiple.has(other)) {
    const order = multiple.get(other) === TAKEN[3] ? 3 : LENDING.has(x) ? trueOrder(g, metal, sites ?? single(g, metal), multiple) : 2;
    const full = MAIN_GROUP.has(m) ? 0.09 * Math.abs(electronegativity(m) - electronegativity(x)) : 0;
    return double + (order - 2) * (radii("triple") - double) - DOUBLY_BOUND * full;
  }
  const ligands = sites?.length ?? g.near[metal]!.length;
  const count = MAIN_GROUP.has(m) ? electronPairs(g, metal, sites ?? undefined) : 0;
  const usual = radii("single") + (ligands < count && count <= 4 ? (UNDER_PAIR_LONGER.get(m) ?? 0) : 0);
  if (!IONIC.has(x)) return usual;
  const taken = [...multiple.values()].reduce((sum, electrons) => sum + electrons, 0);
  const d = dElectrons(g, metal, sites ?? single(g, metal));
  const paired = m === 26 && d === 6 && ligands === 6 && g.near[metal]!.every((b) => [6, 7].includes(g.z[b.atom]!) && !saturated(g, b.atom)); // Fe(bpy)₃²⁺
  const [bonds, valence] = [ligands - multiple.size, g.charge[metal]! + electronsUsed(g, metal, sites ?? single(g, metal)) - taken + (paired ? 1 : 0)];
  const longer = (LIGHT.has(m) ? LONGER_LIGHT : LONGER) * Math.log(Math.min(3, Math.max(1, valence > 0 ? bonds / valence : 3)));
  if (PLATINUM_GROUP.has(m)) return usual + longer / 2;
  if (m === 80 && x === 8) return usual + longer; // 2.0 to 2.1 Å, in no way shortened
  const hexavalent = m > 88 && bonds === 6 && valence === 6;
  return usual + longer - polar(g, metal, other, ligands, d, multiple.size) - (hexavalent ? HEXAVALENT_SHORTER : 0);
}

/** How much longer (Å) than usual a bond is of a main-group atom with more than four pairs of electrons around it, two of whose
 * ligands share one pair where they lie opposite each other (longer in compute/mfcompute/chem/shapes.py). */
export function longer(g: Graph, atom: number, other: number): number {
  const z = g.z[atom]!;
  const near = g.near[atom]!;
  const [n, pairs] = [near.length, MAIN_GROUP.has(z) && !METALS.has(z) ? electronPairs(g, atom) : 0];
  if (pairs < 5 || near.find((b) => b.atom === other)!.order !== 1) return 0;
  const given = g.charge[atom]! + near.reduce((sum, b) => sum + b.order, 0);
  const shared = (0.37 * Math.log(Math.min(3, Math.max(1, given > 0 ? n / given : 3)))) / (pairs === n ? 2 : 1);
  if (pairs === n && n !== 5) return shared;
  const rivals = near.filter((b) => b.order === 1).map((b) => electronegativity(g.z[b.atom]!));
  const mine = electronegativity(g.z[other]!);
  const places = (pairs === 5 ? 2 : pairs === 6 ? 4 : n) - rivals.filter((chi) => chi > mine).length;
  const lost = given - near.reduce((sum, b) => sum + (g.z[b.atom] === 1 || g.z[b.atom] === 6 ? b.order : 0), 0);
  const covalent = Math.exp(-((mine - electronegativity(z)) ** 2) / 4);
  const share = (x: number) => Math.min(1, Math.max(0, x));
  return Math.max(shared, 0.37 * Math.LN2 * covalent * share((7 - lost) / 5) * share(places / rivals.filter((chi) => chi === mine).length));
}

/** The expected length of a bond with the range usual for it; ``usual`` is what the tables say (expected_bond there). */
export function expectedBond(g: Graph, a: number, b: number, usual: BondRef): BondRef {
  const metal = [a, b].find((i) => METALS.has(g.z[i]!));
  if (metal !== undefined) {
    const length = metalBond(g, metal, metal === a ? b : a);
    return { typical: r3(length), low: r3(length * 0.85), high: r3(length * 1.15), source: usual.source };
  }
  const extra = Math.max(longer(g, a, b), longer(g, b, a));
  return extra > 0 ? { ...usual, typical: r3(usual.typical + extra), high: r3(usual.high + 1.5 * extra) } : usual;
}

type DrawnBond = { a: number; b: number; order: number; aromatic: boolean };

/** The expected length of each bond (Å). */
export const typicalLengths = (g: Graph, bonds: DrawnBond[]): number[] => typicalBonds(g, bonds).map((b) => b.length);

/** The expected length of each bond, and whether it is as long as others of its atom because they share an ion's charge. `bonds` may
 * leave out those to hydrogens. */
export function typicalBonds(g: Graph, bonds: DrawnBond[]): { length: number; alike: boolean }[] {
  const orders = bonds.map((b) => (b.aromatic ? "aromatic" : b.order === 2 ? "double" : b.order === 3 ? "triple" : "single"));
  const around = g.z.map(() => [] as { atom: number; order: string }[]);
  bonds.forEach(({ a, b }, k) => {
    around[a]!.push({ atom: b, order: orders[k]! });
    around[b]!.push({ atom: a, order: orders[k]! });
  });
  const atoms = g.z.map((z, i) => ({ el: SYMBOLS[z]!, charge: g.charge[i]!, hs: g.near[i]!.length - around[i]!.length }));
  return bonds.map(({ a, b }, k) => {
    const metal = [a, b].find((i) => METALS.has(g.z[i]!));
    if (metal !== undefined) return { length: metalBond(g, metal, metal === a ? b : a), alike: false };
    const { reference, alike } = typeOfBond(atoms, around, [a, b], orders[k]!);
    return { length: expectedBond(g, a, b, reference).typical, alike };
  });
}

/** A bond between two atoms of a ligand held side on: single as drawn, and in truth between single and double. */
export const heldBond = (g: Graph, a: number, b: number) => (g.z[a] === 6 && g.z[b] === 6 ? 1.41 : bondReference(SYMBOLS[g.z[a]!]!, SYMBOLS[g.z[b]!]!, "aromatic").typical);

const middle = (corners: Vec3[]) => unit(corners.reduce(add, [0, 0, 0] as Vec3));

/** The way a side-on ligand points, across the direction it lies in. An allyl or a diene reaches from one of its two corners
 * to the other. A double bond lies across the plane of a square, and in the plane of three ligands (Ni(C₂H₄)₃, the equator
 * of Fe(CO)₄(C₂H₄)). */
function wayOf(k: number, taken: Vec3[][], corners: Vec3[]): Vec3 {
  if (taken[k]!.length > 1) return sub(taken[k]![1]!, taken[k]![0]!);
  const axis = middle(taken[k]!);
  const flat = Math.abs(axis[2]) < 0.5 && corners.some((corner) => corner === TRIANGLE[0] || corner === BIPYRAMID[2]);
  return flat ? cross([0, 0, 1], axis) : Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
}

/** The directions of a side-on ligand's atoms, all as far from the metal, with their middle towards `axis`. */
function sideOnDirections(g: Graph, metal: number, site: Site, axis: Vec3, way: Vec3): Vec3[] {
  const k = site.length;
  const closed = k > 2 && g.near[site[0]!]!.some((b) => b.atom === site[k - 1]);
  const round = closed ? k : k === 2 ? 2 : 6; // the polygon whose corners they are
  const radius = heldBond(g, site[0]!, site[1]!) / (2 * Math.sin(Math.PI / round));
  const sine = Math.min(0.95, radius / metalBond(g, metal, site[0]!));
  const cosine = Math.sqrt(1 - sine * sine);
  const angles = site.map((_, j) => ((j - (k - 1) / 2) * 2 * Math.PI) / round);
  const e2 = unit(add(way, scale(axis, -dot(way, axis))));
  const side = cross(e2, axis);
  const off = Math.atan((sine / cosine) * (closed ? 0 : angles.reduce((sum, a) => sum + Math.cos(a), 0) / k));
  const e3 = add(scale(axis, Math.cos(off)), scale(side, -Math.sin(off)));
  const e1 = add(scale(axis, Math.sin(off)), scale(side, Math.cos(off)));
  return angles.map((a) => add(scale(e3, cosine), add(scale(e1, sine * Math.cos(a)), scale(e2, sine * Math.sin(a)))));
}

/** The ideal shape around an atom, or null where the generator's own rules do or no rule holds. A metal with one neighbour
 * has one for its bond's length. */
export function shapeOf(g: Graph, i: number, stated?: Placed, shown?: Shown): Shape | null {
  if (!METALS.has(g.z[i]!) && !MAIN_GROUP.has(g.z[i]!)) return null;
  const sites = sitesOf(g, i);
  if (!sites?.length || sites.length > 8 || (sites.length === 1 && !METALS.has(g.z[i]!))) return null;
  const chelation = chelationOf(g, i, sites);
  const given = statedCorners(stated, sites, chelation);
  const ideal = sites.length > 1 ? cornersOf(g, i, sites, chelation) : LINE.slice(0, 1);
  if (!ideal && !given) return null;
  const drawn = !given && sites.length > 3 ? shownFlat(g, i, sites, ideal!, shown) : null;
  const corners = given ?? (sites.length > 1 ? arranged(g, i, sites, ideal!, chelation, drawn) : [ideal!]);
  const narrow = new Map([...chelation.chain].flatMap(([key, chain]): [string, number][] => {
    const [p, q] = key.split(",").map(Number) as [number, number];
    const inFour = chain.length + 1 === STRAINED && sites[p]!.length === 1 && sites[q]!.length === 1 && hasCorners(g, i);
    return inFour ? [[key, heldTogether(g, i, chain, corners[p]![0]!, corners[q]![0]!)]] : [];
  }));
  const taken = drawnTogether(corners, narrow);
  const tied = new Set([...chelation.sameLigand].flatMap((key) => key.split(",").map(Number)));
  const groups: Group[] = [];
  const places = sites.map((site, k) => {
    const from = groups.length;
    const towards = middle(taken[k]!);
    const directions = site.length > 1 ? sideOnDirections(g, i, site, towards, wayOf(k, taken, ideal!)) : [towards];
    if (tied.has(k)) groups.push({ atoms: site, towards, reach: norm(directions.reduce(add, [0, 0, 0] as Vec3)) / site.length });
    else site.forEach((atom, j) => groups.push({ atoms: [atom], towards: directions[j]!, reach: 1 }));
    return groups.slice(from).map((_, j) => from + j);
  });
  const tight = trigonal(g, i) ? 6 : STRAINED; // the largest ring that sets its own angle
  const strained = new Set([...chelation.ring].filter(([, size]) => size <= tight).flatMap(([key]) => key.split(",").map(Number)));
  const angle = (a: number, b: number) => (Math.acos(Math.max(-1, Math.min(1, dot(groups[a]!.towards, groups[b]!.towards)))) * 180) / Math.PI;
  const round = isClosed(besideOf(chelation));
  const bites = new Map([...chelation.chain].flatMap(([key, chain]): [string, number][] => {
    const [p, q] = key.split(",").map(Number) as [number, number];
    const own = !round && chain.length + 1 > tight && IN_RING[chain.length + 1] && sites[p]!.length === 1 && sites[q]!.length === 1;
    return own ? [[key, biteOf(g, i, chain)]] : [];
  }));
  const aside = sites.map((_, k) => Math.max(0, ...[...bites].map(([key, bite]) => {
    const [p, q] = key.split(",").map(Number) as [number, number];
    return p === k || q === k ? angle(places[p]![0]!, places[q]![0]!) - bite : 0;
  })));
  const angles = pairs(sites.length).flatMap(([p, q]) => {
    const key = `${p},${q}`;
    if (!narrow.has(key) && (chelation.ring.get(key) ?? CHELATE + 1) <= tight) {
      const bridge = HALOGENS.has(g.z[i]!) && chelation.ring.get(key) === STRAINED;
      return bridge ? [{ a: places[p]![0]!, b: places[q]![0]!, degrees: atBridge(g, [sites[p]![0]!, sites[q]![0]!]), most: 180, loose: true, give: 0 }] : [];
    }
    const most = bites.get(key) ?? narrow.get(key) ?? 180;
    const give = bites.has(key) ? 0 : aside[p]! + aside[q]!;
    return places[p]!.flatMap((a) => places[q]!.map((b) => ({ a, b, degrees: Math.min(most, angle(a, b)), most, loose: strained.has(p) || strained.has(q), give })));
  });
  const within = places.flatMap((place) => pairs(place.length).map(([a, b]) => ({ a: place[a]!, b: place[b]!, degrees: angle(place[a]!, place[b]!), most: 180, loose: false, give: 0 })));
  return { atom: i, groups, angles: [...angles, ...within], stated: given !== null || (drawn?.some((v) => v[2]) ?? false), sideOn: new Set(sites.filter((site) => site.length > 1).flat()) };
}

/** How far the points spread along their three main directions (Å², the least first). */
function spreads(points: Vec3[]): number[] {
  const mid = centroid(points);
  const arms = points.map((p) => sub(p, mid));
  const spread = [0, 1, 2].map((r) => [0, 1, 2].map((c) => arms.reduce((sum, v) => sum + v[r]! * v[c]!, 0)));
  return eigen(spread).map((e) => e.value).sort((p, q) => p - q);
}
const coplanar = (points: Vec3[]) => points.length > 3 && spreads(points)[0]! < 1e-4;
const onALine = (points: Vec3[]) => points.length > 2 && spreads(points)[1]! < 1e-4;

/** The neighbours an atom has among the first `n` atoms: those after them are hydrogens the source left out. */
const drawnNear = (g: Graph, i: number, n: number) => g.near[i]!.map((b) => b.atom).filter((a) => a < n);

/** Whether those neighbours cannot all lie in one plane with the atom. */
function hasDepth(g: Graph, i: number, n: number): boolean {
  const z = g.z[i]!;
  if (drawnNear(g, i, n).length < 3) return false;
  const sites = METALS.has(z) || MAIN_GROUP.has(z) ? sitesOf(g, i) : null;
  const corners = sites && cornersOf(g, i, sites, chelationOf(g, i, sites));
  if (corners) return sites.some((site) => site.length > 2) || corners.some((p, a) => corners.some((q, b) => a < b && corners.some((r, c) => b < c && Math.abs(volumeOf(p, q, r)) > 1e-3)));
  return !METALS.has(z) && (g.near[i]!.length > 3 || pyramid(g, i));
}

/** How far off its length some bond of a drawing is, as a share of it: a drawing's bonds are all alike, 1 or 1.5 Å. */
const DRAWN = 0.18;

/**
 * Whether the coordinates are a drawing's: every atom in one plane, with bonds far from their lengths, or though the atoms
 * around some atom (CF₄, SF₆) or in some ring (cyclohexane) cannot be in one. No force leads out of a plane, so a minimiser
 * would leave them in it. `at` holds the atoms the source has, before any hydrogens the graph adds to them, `hybrid` their
 * hybridisation and `bonds` the bonds between them.
 */
export function isDrawing(g: Graph, at: Vec3[], hybrid: string[], bonds: { a: number; b: number; order: number; aromatic: boolean }[]): boolean {
  if (onALine(at)) return at.some((_, i) => drawnNear(g, i, at.length).length === 2 && ["sp2", "sp3"].includes(hybrid[i]!) && !METALS.has(g.z[i]!)); // water drawn straight
  if (!coplanar(at)) return false;
  const lengths = typicalLengths(g, bonds);
  if (bonds.some(({ a, b }, k) => Math.abs(distance(at[a]!, at[b]!) / lengths[k]! - 1) > DRAWN)) return true;
  const sp3 = at.map((_, i) => hybrid[i] === "sp3" && !METALS.has(g.z[i]!));
  return g.rings.some((ring) => ring.length > 3 && ring.some((a, k) => sp3[a] && sp3[ring[(k + 1) % ring.length]!])) || at.some((_, i) => hasDepth(g, i, at.length));
}

/** How far an atom's angles are from its shape's, as their root mean square (degrees), its neighbours at the corners nearest
 * them. `ways` holds the direction of each. */
function off(shape: Shape, ways: Vec3[], apart: Shape["angles"]): number {
  const n = ways.length;
  const between = pairs(n);
  const ideal = shape.groups.map((p) => shape.groups.map((q) => dot(p.towards, q.towards)));
  const real = between.map(([a, b]) => dot(ways[a]!, ways[b]!));
  let best: number[] = [];
  let least = Infinity;
  for (const order of orders(n)) {
    const sum = between.reduce((s, [a, b], k) => s + (ideal[order[a]!]![order[b]!]! - real[k]!) ** 2, 0);
    if (sum < least - 1e-9) [best, least] = [[...order], sum];
  }
  const angle = (cosine: number) => Math.acos(Math.max(-1, Math.min(1, cosine))) / (Math.PI / 180);
  return Math.sqrt(apart.reduce((sum, { a, b, most }) => sum + (angle(dot(ways[a]!, ways[b]!)) - Math.min(most, angle(ideal[best[a]!]![best[b]!]!))) ** 2, 0) / apart.length);
}

/** Whether a ligand can hold a metal by a second atom as well, as a carboxylate does. */
function holdsTwice(g: Graph, donor: number, metal: number): boolean {
  const gives = (a: number) => [7, 8, 16].includes(g.z[a]!);
  return gives(donor) && g.near[donor]!.some((b) => b.atom !== metal && g.near[b.atom]!.some((next) => next.atom !== donor && gives(next.atom)));
}

/** Whether an atom's neighbours are, on average, further from every place its shape has for them than those of any known
 * compound (_out_of_shape in compute/mfcompute/chem/shapes.py): the tetrahedral SF₄ and the prismatic SiF₆²⁻ of older versions. */
function outOfShape(g: Graph, at: Vec3[], shape: Shape, ways: Vec3[], apart: Shape["angles"]): boolean {
  const i = shape.atom;
  const z = g.z[i]!;
  const near = g.near[i]!.map((b) => b.atom);
  if (!METALS.has(z)) {
    if (near.some((a) => METALS.has(g.z[a]!))) return false;
    const hypervalent = electronPairs(g, i) > 4 && !g.rings.some((ring) => ring.includes(i));
    return off(shape, ways, apart) > (hypervalent ? 15 : 20);
  }
  if (z !== 80 && near.some((a) => holdsTwice(g, a, i))) return false; // copper acetate, drawn with two bonds, is held by four oxygens
  if (off(shape, ways, apart) <= 30) return false;
  const square = PLATINUM_GROUP.has(z) && near.length === 4 && coplanar(shape.groups.map((group) => group.towards));
  const lengths = near.map((a) => Math.abs(distance(at[a]!, at[i]!) / metalBond(g, i, a) - 1));
  return square || lengths.reduce((s, x) => s + x, 0) / lengths.length > 0.1;
}

/** Whether the neighbours of some atom are nowhere near its shape: a non-metal's four or more in one plane, two at less than
 * half the angle they should have, or all of them far from every place it has for them. */
export function misshapen(g: Graph, at: Vec3[]): boolean {
  const n = at.length;
  return at.some((here, i) => {
    const near = drawnNear(g, i, n);
    if (near.length > 3 && !METALS.has(g.z[i]!) && hasDepth(g, i, n) && coplanar([here, ...near.map((a) => at[a]!)])) return true;
    const shape = near.length > 1 ? shapeOf(g, i) : null;
    if (!shape) return false;
    const groups = shape.groups.map(({ atoms }) => (atoms.every((a) => a < n) ? { atoms, way: unit(sub(centroid(atoms.map((a) => at[a]!)), here)) } : null));
    const apart = shape.angles.filter(({ a, b, loose }) => {
      const [p, q] = [groups[a], groups[b]];
      return !loose && p && q && !p.atoms.some((k) => g.near[k]!.some((next) => q.atoms.includes(next.atom)));
    });
    if (!apart.length) return false;
    const angles = apart.map(({ a, b }) => (Math.acos(Math.max(-1, Math.min(1, dot(groups[a]!.way, groups[b]!.way)))) * 180) / Math.PI);
    if (Math.min(...angles) < Math.min(...apart.map((x) => x.degrees)) / 2) return true;
    return !shape.sideOn.size && groups.every((group) => group !== null) && outOfShape(g, at, shape, groups.map((group) => group!.way), apart);
  });
}
