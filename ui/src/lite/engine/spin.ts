/**
 * How many electrons of a molecule are unpaired in its ground state: a port of compute/mfcompute/chem/spin.py, which gives the
 * reasons for the rules.
 */
import { get } from "./elements";
import type { Perception } from "./rdkit";
import { circle, dElectrons, electronsUsed, givesAPair, type Graph, HALOGENS, isRing, isSquare, MAIN_GROUP, type Site, sitesOf, toGraph } from "./shapes";

/** A structure as its electrons are counted: with alternating bonds, whose aromatic atoms stay marked, and with the hydrogens
 * that are not atoms of their own. The donor of a coordinate bond gives both its electrons. */
interface Structure extends Graph {
  hs: number[];
  aromatic: boolean[];
}

const LOW = [0, 1, 2, 3, 2, 1, 0, 1, 2, 1, 0];
const HIGH = [0, 1, 2, 3, 4, 5, 4, 3, 2, 1, 0];
const STRONG = new Set([1, 5, 6, 14, 15, 32, 33, 50]);
const LENDERS = new Set([7, 8, 15, 16, 33, 34, ...HALOGENS]);
/** Nitrogen, phosphorus and arsenic, which lend their pair to a neighbour with one bond as well (aminonitrene is a singlet). */
const PNICTOGENS = new Set([7, 15, 33]);

function structureOf(p: Perception): Structure {
  const g = toGraph(p.atoms, [], p.rings);
  p.ends.forEach(([a, b], k) => {
    const given = p.dative.has(k);
    g.near[a]!.push({ atom: b, order: given ? 2 : p.kekule[k]! });
    g.near[b]!.push({ atom: a, order: given ? 0 : p.kekule[k]! });
  });
  return { ...g, hs: p.atoms.map((a) => a.hs), aromatic: p.atoms.map((a) => a.aromatic) };
}

const hund = (electrons: number, orbitals: number) => Math.max(0, Math.min(electrons, 2 * orbitals - electrons));
const single = (g: Graph, i: number): Site[] => g.near[i]!.map((b) => [b.atom]);
const neighbourCount = (g: Structure, i: number) => g.near[i]!.length + g.hs[i]!;
const used = (g: Structure, i: number) => electronsUsed(g, i, single(g, i)) + g.hs[i]!;
/** A main-group atom's valence electrons outside its bonds. */
const left = (g: Structure, i: number) => MAIN_GROUP.get(g.z[i]!)! - g.charge[i]! - used(g, i);

/** An atom or ion without a neighbour. */
function alone(g: Structure, i: number): number {
  const [z, charge] = [g.z[i]!, g.charge[i]!];
  if (MAIN_GROUP.has(z)) {
    const n = left(g, i);
    return n <= 2 ? odd(n) : hund(n - 2, 3);
  }
  if (charge === 0) {
    const shells = [...get(z).electronConfiguration.full.matchAll(/\d([spdf])(\d+)/g)];
    return shells.reduce((sum, [, kind, n]) => sum + hund(Number(n), 2 * "spdf".indexOf(kind!) + 1), 0);
  }
  const d = dElectrons(g, i, []);
  return d !== null ? HIGH[Math.min(10, Math.max(0, d))]! : fShell(g, i, []);
}

/** The remainder by 2 as Python gives it, never negative. */
const odd = (n: number) => ((n % 2) + 2) % 2;

const fShell = (g: Structure, i: number, sites: Site[]) => hund(g.z[i]! - (g.z[i]! < 86 ? 54 : 86) - g.charge[i]! - electronsUsed(g, i, sites), 7);

/** Whether an atom's ring is aromatic with the empty orbital it has there (cyclopropenylidene, cycloheptatrienylidene). */
function aromaticWithout(g: Structure, i: number): boolean {
  return g.rings.some((ring) => ring.includes(i) && (ring.length - 1) % 4 === 2
    && ring.every((a) => a === i || g.near[a]!.some((b) => b.order === 2 && b.atom !== i && ring.includes(b.atom))));
}

const onARing = (g: Structure, i: number) => g.near[i]!.some((b) => g.aromatic[b.atom]);
/** A carbon of an alkyl group, bonded to the atom in question. */
const saturated = (g: Structure, i: number, centre: number) =>
  g.z[i] === 6 && neighbourCount(g, i) === 4 && g.near[i]!.every((b) => g.z[b.atom] === 1 || g.z[b.atom] === 6 || b.atom === centre);
const lends = (g: Structure, i: number) => LENDERS.has(g.z[i]!) && left(g, i) >= 2;

/** The unpaired electrons of a main-group atom, by itself. */
function atAtom(g: Structure, i: number): number {
  const z = g.z[i]!;
  const n = left(g, i);
  const neighbours = neighbourCount(g, i);
  if (!neighbours) return alone(g, i);
  if (n < 0) return odd(n);
  const near = g.near[i]!.map((b) => b.atom);
  const bonded = used(g, i);
  if (n === 2 && z <= 10 && neighbours === 2 && bonded === 2) {
    const paired =
      near.some((a) => lends(g, a)) ||
      aromaticWithout(g, i) ||
      ((z === 5 || z === 6) && near.length === 2 && near.every((a) => saturated(g, a, i))) ||
      (z === 7 && onARing(g, i));
    return paired ? 0 : 2;
  }
  if (n === 4 && neighbours === 1 && bonded === 1) {
    // A pair from the neighbour makes a singlet of an aminonitrene, and sulfur lends to nitrogen but not to the larger phosphorus.
    const paired =
      near.some((a) => (PNICTOGENS.has(g.z[a]!) || (g.z[a] === 16 && (z === 7 || z === 16))) && lends(g, a)) || (g.charge[i]! > 0 && onARing(g, i));
    return paired ? 0 : 2;
  }
  return odd(n);
}

/** The electrons a metal's ligands bring, each with its pairs. */
const donated = (g: Structure, metal: number, sites: Site[]) =>
  sites.reduce((total, site) => {
    const order = site.length > 1 || givesAPair(g, metal, site[0]!) ? 1 : g.near[metal]!.find((b) => b.atom === site[0])!.order;
    return total + 2 * Math.floor((site.length + 1) / 2) * Math.max(1, order);
  }, 0);

/** The nitrogen of a pyridine, imine or azole; not that of an isothiocyanate or azide ligand, which is a weak one. */
const unsaturatedNitrogen = (g: Structure, i: number) =>
  g.z[i] === 7 && g.near[i]!.some((b) => b.order === 2 && [6, 7].includes(g.z[b.atom]!) && g.near[b.atom]!.every((next) => next.order === 1 || next.atom === i));

const isNitro = (g: Structure, i: number) => g.z[i] === 7 && g.near[i]!.filter((b) => g.z[b.atom] === 8).length === 2;
/** The carbon of a carbonyl, cyanide or isocyanide ligand. */
const isAcceptor = (g: Structure, metal: number, i: number) => givesAPair(g, metal, i) || g.near[i]!.some((b) => b.order === 3);
const multiple = (g: Structure, metal: number, i: number) => g.near[metal]!.some((b) => b.atom === i && b.order > 1) && !givesAPair(g, metal, i);
const inCircle = (g: Structure, metal: number, i: number) => g.rings.some((ring) => ring.length <= 8 && ring.includes(metal) && ring.includes(i));

/** The unpaired d electrons of a transition metal with ligands. */
function ofMetal(g: Structure, i: number): number {
  const sites = sitesOf(g, i);
  if (sites === null) return 0;
  const z = g.z[i]!;
  const d = dElectrons(g, i, sites);
  if (d === null) return fShell(g, i, sites);
  if (d <= 0 || d >= 10) return 0;
  const donors = sites.map((site) => site[0]!);
  const rings = sites.filter(isRing);
  if (donors.some((a) => g.z[a] === 7 && g.near[a]!.length === 2 && g.near[a]!.some((b) => g.z[b.atom] === 8 && g.near[b.atom]!.length === 1))) return d % 2;
  const firstRow = z < 30;
  const n = sites.length;
  if (n === 4 && donors.every((a) => g.z[a] === 8 && g.near[a]!.length === 1)) return HIGH[d]!;
  const double = donors.filter((a) => multiple(g, i, a)).map((a) => g.z[a]!);
  if (double.some((x) => [7, 8, 16, 34].includes(x))) return d === 1 ? 1 : d === 2 ? 0 : d === 3 ? (firstRow ? 3 : 1) : LOW[d]!;
  if (double.length) return d % 2;
  const around = circle(g, i, sites);
  if (n === 4 && d === 8 && (!firstRow || isSquare(g, i, sites)) && ([28, 29].includes(z) || !firstRow || around === 4)) return 0;
  const strong = sites.filter((site) => STRONG.has(g.z[site[0]!]!) || site.length > 1 || isNitro(g, site[0]!)).length;
  if (firstRow) {
    const oxidation = g.charge[i]! + electronsUsed(g, i, sites);
    const fluoride = donors.every((a) => g.z[a] === 9);
    let low =
      (rings.length > 0 && !(z === 25 && rings.length === 2 && n === 2))
      || (n > 4 && 2 * strong >= n)
      || (n <= 4 && donors.every((a) => g.z[a] === 6 && isAcceptor(g, i, a)))
      || (z === 27 && oxidation === 3 && !fluoride && n > 4)
      || ([28, 29].includes(z) && oxidation >= 3 && !(z === 29 && fluoride))
      || ([24, 26].includes(z) && n === 6 && donors.every((a) => unsaturatedNitrogen(g, a)));
    if (around === 4 && !low) {
      if (n === 4) return d === 6 ? 2 : d === 7 ? 1 : HIGH[d]!;
      const axial = donors.filter((a) => !g.rings.some((ring) => ring.includes(a)) || !inCircle(g, i, a));
      low = d === 7 || strong > 0 || (n === 6 && (d === 5 || d === 6) && axial.every((a) => g.z[a] !== 8 && !HALOGENS.has(g.z[a]!)));
    }
    if (!low) return HIGH[d]!;
  }
  const total = d + donated(g, i, sites);
  if (total === 17 || total === 18) return total % 2;
  return d === 8 && !firstRow ? 0 : LOW[d]!;
}

function ofEach(g: Structure): number[] {
  return g.z.map((z, i) => (MAIN_GROUP.has(z) ? atAtom(g, i) : g.near[i]!.length ? ofMetal(g, i) : alone(g, i)));
}

/** Pair electrons of two atoms that a shift of double bonds joins: neighbours, and the ends of a chain of alternating bonds. */
function pairUp(g: Structure, given: Set<string>, count: number[]): void {
  const bonds = g.near.map((list, i) => list.filter((b) => !given.has(`${i} ${b.atom}`)));
  for (let start = 0; start < count.length; start++) {
    while (count[start]) {
      const seen = new Set([start]);
      const queue = [start];
      let end: number | null = null;
      for (let at = 0; at < queue.length && end === null; at++) {
        for (const bond of bonds[queue[at]!]!) {
          if (seen.has(bond.atom)) continue;
          if (count[bond.atom] && bond.atom !== start) {
            end = bond.atom;
            break;
          }
          if (bond.order !== 1) continue;
          for (const next of bonds[bond.atom]!) {
            if (next.order !== 2 || seen.has(next.atom)) continue;
            seen.add(bond.atom).add(next.atom);
            queue.push(next.atom);
          }
        }
      }
      if (end === null) break;
      count[start]! -= 1;
      count[end]! -= 1;
    }
  }
}

/** The atoms of the molecules with two or three atoms. */
function smallPieces(g: Structure): number[][] {
  const pieces: number[][] = [];
  g.near.forEach((list, i) => {
    if (list.length < 1 || list.length > 2) return;
    const piece = [i];
    for (const k of piece) {
      for (const b of g.near[k]!) if (!piece.includes(b.atom)) piece.push(b.atom);
      if (piece.length > 3) return;
    }
    if (Math.min(...piece) === i) pieces.push(piece);
  });
  return pieces;
}

/** Whether two electrons are left for two orbitals of the same energy: two atoms with the valence electrons of B₂ or O₂, three
 * with those of CCO. */
function small(g: Structure, piece: number[]): boolean {
  if (piece.some((i) => g.hs[i] || !(MAIN_GROUP.get(g.z[i]!)! >= 3 && MAIN_GROUP.get(g.z[i]!)! <= 7))) return false;
  const electrons = piece.reduce((sum, i) => sum + MAIN_GROUP.get(g.z[i]!)! - g.charge[i]!, 0);
  return piece.length === 2 ? electrons === 6 || electrons === 12 : electrons === 14;
}

/** The unpaired electrons of each atom by itself. */
export const unpairedByAtom = (p: Perception): number[] => ofEach(structureOf(p));

/** The number of unpaired electrons. */
export function unpaired(p: Perception): number {
  const g = structureOf(p);
  const count = ofEach(g);
  let f = 0;
  g.z.forEach((z, i) => {
    if (MAIN_GROUP.has(z) || dElectrons(g, i, []) !== null) return;
    f += count[i]!;
    count[i] = 0;
  });
  pairUp(g, new Set([...p.dative].flatMap((k) => [`${p.ends[k]![0]} ${p.ends[k]![1]}`, `${p.ends[k]![1]} ${p.ends[k]![0]}`])), count);
  for (const piece of smallPieces(g).filter((atoms) => small(g, atoms))) {
    for (const i of piece) count[i] = 0;
    count[piece[0]!] = 2;
  }
  let rest = count.reduce((sum, n) => sum + n, 0);
  const electrons = g.z.reduce((sum, z, i) => sum + z + g.hs[i]! - g.charge[i]!, 0);
  if (odd(rest + f - electrons)) rest += rest ? -1 : 1; // a cluster's, or one with a one-electron bond
  return rest + f;
}
