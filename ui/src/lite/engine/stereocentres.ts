/**
 * Which atoms are stereocentres, and which of them define an isomer: a port of compute/mfcompute/chem/stereocentres.py, and of
 * the rules in shapes.py and convert.py there for labels that say nothing. Those files give the reasons.
 */
import { moleculesOf } from "./generate";
import { fromJson, rdkit, readJson, withMol, type JsonAtom, type RDMol } from "./rdkit";
import { electronPairs, FORMS, MAIN_GROUP, METALS, sitesOf, toGraph } from "./shapes";
import { bracketed, readSmiles, type Smiles, type SmilesAtom } from "./smiles";

/** Which way round the neighbours of an atom go, in the order of its bonds. A hydrogen that is no atom, or a lone pair, is the
 * last of them. */
export type Hand = "cw" | "ccw";
const TURNED = { cw: "ccw", ccw: "cw", "": "" } as const;

/** Centres that can only turn over together. */
type Unit = number[];

/** A structure, or a molecule of it, as the rules need it. */
export interface Structure {
  atoms: JsonAtom[];
  /** Of what kind a bond is: its order, or 1.5 for an aromatic one. */
  bonds: { a: number; b: number; order: number; kind: number }[];
  /** Each atom's neighbours in the order of its bonds. */
  near: number[][];
  rings: number[][];
}

/** Both bridgeheads of a cage with no more atoms than this between them point out of it. */
const SMALL_CAGE = 8;
/** The most work of turning units over where nothing simpler says whether they define an isomer: their number by that of those
 * turned over with them, by that of the atoms (about 1 s). */
const MOST_WORK = 50_000;
/** Atoms of these elements at the end of a bond pass protons and charges to each other: N, O, S, Se, Te. */
const PASSING = new Set([7, 8, 16, 34, 52]);
/** Put on the isotopes of the atoms of a cis and of a trans double bond, as RDKit's JSON is read without their labels. */
const MARKS = { cis: 400, trans: 800, "": 0 };

const upwards = (p: number, q: number) => p - q;

/** Each atom's neighbours in the order of its bonds, and of what kind the bond is. */
export function besideOf(count: number, bonds: { a: number; b: number; kind: number }[]): { atom: number; order: number }[][] {
  const beside = Array.from({ length: count }, (): { atom: number; order: number }[] => []);
  for (const { a, b, kind: order } of bonds) {
    beside[a]!.push({ atom: b, order });
    beside[b]!.push({ atom: a, order });
  }
  return beside;
}

const nearOf = (count: number, bonds: { a: number; b: number; kind: number }[]) => besideOf(count, bonds).map((list) => list.map(({ atom }) => atom));

/** What the rules need of a molecule, with labels that RDKit left out, and the hydrogens that can be left out of a drawing: not
 * an isotope, nor one that says on which side of a double bond a group lies. */
export function structureOf(mol: RDMol, hands = new Map<number, Hand>()): Structure & { spare: Set<number> } {
  const { atoms, ends, orders, cisTrans, labelled, ext } = readJson(mol);
  const aromatic = new Set((ext["aromaticBonds"] as number[] | undefined) ?? []);
  const bonds = ends.map(([a, b], k) => ({ a, b, order: orders[k]!, kind: aromatic.has(k) ? 1.5 : orders[k]! }));
  const near = nearOf(atoms.length, bonds);
  const telling = new Set(labelled.flatMap((pair, k) => (pair && cisTrans[k] ? pair : [])));
  const spare = new Set(atoms.flatMap((a, i) => (a.z === 1 && !a.isotope && near[i]!.length === 1 && atoms[near[i]![0]!]!.z > 1 && !telling.has(i) ? [i] : [])));
  ends.forEach((pair, k) => pair.forEach((i) => (atoms[i]!.isotope += MARKS[cisTrans[k]!])));
  for (const [i, hand] of hands) atoms[i]!.chirality = hand;
  return { atoms, bonds, near, rings: (ext["atomRings"] as number[][] | undefined) ?? [], spare };
}

/** An atom's label where some of its neighbours are left out, which are then the last that the label counts, or put back. */
function without(label: JsonAtom["chirality"], near: number[], left: (atom: number) => boolean): JsonAtom["chirality"] {
  const gone = near.flatMap((n, k) => (left(n) ? [near.length - 1 - k] : []));
  return gone.reduce((sum, after, k) => sum + after - (gone.length - 1 - k), 0) % 2 ? TURNED[label] : label;
}

/** Parts of a structure, each of these atoms, without the hydrogens that are in none. */
export function partsOf(s: Structure, parts: number[][]): Structure[] {
  const home = new Map(parts.flatMap((atoms, part) => atoms.map((i, k) => [i, { part, k }] as const)));
  const gone = (i: number) => !home.has(i);
  const out = parts.map((atoms): Structure => ({
    atoms: atoms.map((i): JsonAtom => {
      const a = s.atoms[i]!;
      return { ...a, hs: a.hs + s.near[i]!.filter(gone).length, chirality: without(a.chirality, s.near[i]!, gone) };
    }),
    bonds: [], near: [], rings: [],
  }));
  for (const bond of s.bonds) {
    const [a, b] = [home.get(bond.a), home.get(bond.b)];
    if (a && b) out[a.part]!.bonds.push({ ...bond, a: a.k, b: b.k });
  }
  for (const ring of s.rings) {
    const at = home.get(ring[0]!);
    if (at) out[at.part]!.rings.push(ring.map((i) => home.get(i)!.k));
  }
  for (const part of out) part.near = nearOf(part.atoms.length, part.bonds);
  return out;
}

/** What `look` finds in each separate molecule that can have a stereocentre, for the hydrogens that can be left out left out,
 * with the numbers its atoms have in the structure. Of those that are alike one is looked at. */
function inEach<T>(s: Structure & { spare: Set<number> }, look: (molecule: Structure) => T): { found: T; place: number[] }[] {
  const near = s.near.map((list, i) => (s.spare.has(i) ? [] : list.filter((n) => !s.spare.has(n)).map((atom) => ({ atom }))));
  const places = moleculesOf(near).filter((atoms) => atoms.length > 3);
  const known = new Map<string, T>();
  return partsOf(s, places).map((molecule, k) => {
    const key = JSON.stringify([molecule.atoms, molecule.bonds]);
    if (!known.has(key)) known.set(key, look(molecule));
    return { found: known.get(key)!, place: places[k]! };
  });
}

/** 1 where it takes an even number of exchanges to sort these numbers, -1 where it takes an odd one. */
function parity(numbers: number[]): number {
  return numbers.reduce((sign, p, k) => (numbers.slice(k + 1).filter((q) => p > q).length % 2 ? -sign : sign), 1);
}

/** Whether two neighbours of an atom are alike but for a proton or a charge that they pass to each other. */
function exchanges({ atoms, near }: Structure, i: number): boolean {
  const ends = near[i]!.filter((k) => PASSING.has(atoms[k]!.z) && near[k]!.filter((n) => atoms[n]!.z > 1).length === 1).map((k) => `${atoms[k]!.z} ${atoms[k]!.isotope}`);
  return new Set(ends).size < ends.length;
}

/** The same key's values together. */
function together<K, V>(pairs: Iterable<[K, V]>): Map<K, V[]> {
  const out = new Map<K, V[]>();
  for (const [key, value] of pairs) {
    const list = out.get(key);
    if (list) list.push(value);
    else out.set(key, [value]);
  }
  return out;
}

/**
 * Of what kind each atom is: two are of one kind while nothing around them tells them apart, starting from what is known of
 * each by itself. Of the parts a kind falls into, all but the largest are looked at again, so that a long chain takes no
 * longer than others.
 */
function kindsOf(own: string[], s: Structure): number[] {
  const members = [...together(own.map((name, i): [string, number] => [name, i])).values()];
  const kind = new Array<number>(own.length);
  members.forEach((atoms, k) => atoms.forEach((i) => (kind[i] = k)));
  const beside = besideOf(own.length, s.bonds);
  const waiting = members.map((_, k) => k);
  for (let k = waiting.pop(); k !== undefined; k = waiting.pop()) {
    const seen = together(members[k]!.flatMap((i) => beside[i]!.map(({ atom, order }): [number, number] => [atom, order])));
    for (const [from, atoms] of together([...seen.keys()].map((i): [number, number] => [kind[i]!, i]))) {
      const ways = together(atoms.map((i): [string, number] => [seen.get(i)!.sort(upwards).join(), i]));
      const rest = members[from]!.length > atoms.length ? [members[from]!.filter((i) => !seen.has(i))] : [];
      const [largest, ...others] = [...rest, ...ways.values()].sort((p, q) => q.length - p.length);
      members[from] = largest!;
      for (const part of others) {
        waiting.push(members.length);
        for (const i of part) kind[i] = members.length;
        members.push(part);
      }
    }
  }
  return kind;
}

/** The kinds of the atoms by the bonds alone. */
export const plainKinds = (s: Structure): number[] => kindsOf(s.atoms.map((a) => [a.z, a.charge, a.isotope, a.hs, a.radicals].join()), s);

/** The same with what the labels say: two groups that are each other's mirror images are of two kinds. */
export function labelledKinds(s: Structure): number[] {
  for (let kinds = plainKinds(s); ; ) {
    const ways = s.atoms.map(({ chirality }, i) => {
      const around = [...s.near[i]!.map((n) => kinds[n]!), -1].slice(0, 4);
      return !chirality || new Set(around).size < around.length ? 0 : parity(around) * (chirality === "cw" ? 1 : -1);
    });
    const next = kindsOf(kinds.map((kind, i) => `${kind} ${ways[i]}`), s);
    if (new Set(next).size === new Set(kinds).size) return kinds;
    kinds = next;
  }
}

/** Whether a substituent with a labelled atom is joined to a ring or chain in two places, as the CH(CH₃)–CH₂–CH(CH₃) of an
 * indane is: its groups then point to the metal or away from it. */
function tiedTwice({ atoms, near }: Structure, metals: Set<number>, site: number[]): boolean {
  const seen = new Set(site);
  for (const start of site.flatMap((a) => near[a]!)) {
    if (seen.has(start) || metals.has(start)) continue;
    const part = [start];
    seen.add(start);
    let joined = 0;
    for (const i of part) for (const atom of near[i]!) {
      if (site.includes(atom)) joined += 1;
      if (seen.has(atom) || metals.has(atom)) continue;
      seen.add(atom);
      part.push(atom);
    }
    if (joined > 1 && part.some((i) => atoms[i]!.chirality)) return true;
  }
  return false;
}

/** The atoms whose tetrahedral label says nothing: those of rings and chains held side on that are alike from both faces, the
 * metals that hold something side on, and those with neighbours that pass protons to each other. */
function idleIn(s: Structure): Set<number> {
  const labelled = s.atoms.flatMap((a, i) => (a.chirality ? [i] : []));
  const idle = new Set(labelled.filter((i) => exchanges(s, i)));
  const metals = new Set(s.atoms.flatMap((a, i) => (METALS.has(a.z) ? [i] : [])));
  const g = toGraph(s.atoms, s.bonds);
  const sites = [...metals].flatMap((metal) => (sitesOf(g, metal) ?? []).filter((site) => site.length > 1).map((site) => ({ metal, site })));
  for (const { metal } of sites) idle.add(metal);
  const chains = sites.map(({ site }) => site).filter((site) => site.length > 2);
  if (!chains.some((site) => site.some((i) => s.atoms[i]!.chirality))) return idle;
  const unsaid = new Set([...metals, ...chains.flat()]);
  const bare = { ...s, atoms: s.atoms.map((a, i) => (unsaid.has(i) ? { ...a, chirality: "" as const } : a)) };
  const kinds = labelledKinds(bare);
  const twoOfAKind = (site: number[], end: number) => {
    const groups = s.near[end]!.filter((n) => !site.includes(n) && !metals.has(n)).map((n) => kinds[n]!);
    return new Set(s.atoms[end]!.hs ? [...groups, -1] : groups).size <= 1;
  };
  for (const site of chains) {
    const way = site.map((i) => kinds[i]!);
    const back = [...way].reverse();
    const closed = s.near[site[0]!]!.includes(site.at(-1)!);
    const alike = closed
      ? way.some((_, turn) => way.every((kind, i) => kind === back[(i + turn) % back.length]))
      : way.every((kind, i) => kind === back[i]) && twoOfAKind(site, site[0]!) && twoOfAKind(site, site.at(-1)!);
    if (alike && !tiedTwice(bare, metals, site)) for (const i of site) idle.add(i);
  }
  return idle;
}

/** 1 where these three neighbours and what is left, seen in this order, go round an atom as those it has do in the order of its
 * bonds, else -1. */
function turn(order: number[], inside: number[]): number {
  const left = order.findIndex((i) => !inside.includes(i));
  return parity([...inside.map((i) => order.indexOf(i)), left < 0 ? 3 : left]);
}

/** The neighbours of two bonded centres, each other first, where three rings of five or six atoms go through their bond, so that
 * the rest of their bonds go round the same way. */
function braced(near: number[][], i: number, k: number): [number[], number[]] | null {
  const apart = (from: number, gone: number) => near[from]!.filter((n) => n !== gone).sort(upwards);
  /** How many atoms the smallest ring with these two and the bond has, up to six. */
  const ring = (p: number, r: number) => {
    if (p === r) return 3;
    if (near[r]!.includes(p)) return 4;
    const [fromP, fromR] = [apart(p, i), apart(r, k)];
    if (fromP.some((a) => fromR.includes(a))) return 5;
    return fromP.some((a) => near[a]!.some((n) => fromR.includes(n))) ? 6 : 0;
  };
  const pairs = apart(i, k).flatMap((p) => apart(k, i).map((r) => [p, r, ring(p, r)] as const));
  const size = (p: number, r: number) => pairs.find((pair) => pair[0] === p && pair[1] === r)![2];
  for (const [p, r, one] of pairs) for (const [q, s, other] of pairs) {
    if (p !== q && r !== s && Math.min(one, size(p, s), other) > 4 && !size(q, r)) return [[k, p, q], [i, r, s]];
  }
  return null;
}

/** For each centre those that turn over with it, and whether their labels are the same (1) or not (-1): the bridgeheads of a
 * small cage, two that rings of three or four atoms share, and two with three rings on their bond. */
function cagesOf({ near, rings: all }: Structure, centres: Set<number>): Map<number, [other: number, same: number][]> {
  const sorted = [...centres].sort(upwards);
  const tied = new Map(sorted.map((i) => [i, [] as [number, number][]]));
  const rings = all.map((ring) => new Set(ring)).filter((ring) => [...ring].filter((i) => centres.has(i)).length > 1);
  if (rings.length < 2) return tied;
  const tie = (i: number, k: number, fromI: number[], fromK: number[]) => {
    const same = -turn(near[i]!, fromI) * turn(near[k]!, fromK);
    tied.get(i)!.push([k, same]);
    tied.get(k)!.push([i, same]);
  };
  const through = new Map(sorted.map((i) => [i, [] as number[]]));
  rings.forEach((ring, k) => ring.forEach((i) => through.get(i)?.push(k)));
  const pairs = new Map([...through.values()].flatMap((some) => some.flatMap((p, k) => some.slice(k + 1).map((q) => [`${p} ${q}`, [p, q] as const] as const))));
  for (const [p, q] of [...pairs.values()].sort((x, y) => x[0] - y[0] || x[1] - y[1])) {
    const [one, other] = [rings[p]!, rings[q]!];
    const shared = [...one].filter((i) => other.has(i)).sort(upwards);
    const [i, k, more] = shared.filter((end) => centres.has(end) && near[end]!.filter((n) => shared.includes(n)).length === 1);
    if (i === undefined || k === undefined || more !== undefined) continue;
    if (shared.length === 2 ? Math.max(one.size, other.size) > 4 : one.size + other.size - shared.length - 2 > SMALL_CAGE) continue;
    const bridges = [shared, [...one].filter((n) => !other.has(n)), [...other].filter((n) => !one.has(n))];
    const from = (end: number) => bridges.map((bridge) => Math.min(...near[end]!.filter((n) => bridge.includes(n))));
    tie(i, k, from(i), from(k));
  }
  for (const i of sorted) for (const k of near[i]!.filter((n) => n > i && centres.has(n)).sort(upwards)) {
    if (through.get(i)!.filter((ring) => rings[ring]!.has(k)).length < 2 || tied.get(i)!.some(([other]) => other === k)) continue;
    const ways = braced(near, i, k);
    if (ways) tie(i, k, ...ways);
  }
  return tied;
}

/** The centres, those together that turn over together, without those that have three neighbours of one kind. */
function unitsOf(tied: Map<number, [number, number][]>, kinds: number[], near: number[][]): Unit[] {
  const seen = new Set<number>();
  return [...tied.keys()].flatMap((start) => {
    if (seen.has(start)) return [];
    const unit = [start];
    seen.add(start);
    for (const i of unit) for (const [k] of tied.get(i)!) if (!seen.has(k)) {
      seen.add(k);
      unit.push(k);
    }
    const alike = (i: number) => Math.max(...near[i]!.map((n) => near[i]!.filter((m) => kinds[m] === kinds[n]).length));
    return unit.some((i) => alike(i) < 3) ? [unit] : [];
  });
}

/** Those of these units whose labels define an isomer: turned over, they make the molecule another compound. A centre with four
 * different neighbours always does, unless one of its kind that goes the other way round turns over with it. For the rest the
 * canonical SMILES says so, of the molecule turned over there alone, or with one of the others. `unsure`: what is said of the
 * cages of a molecule that is too large for this. */
function* telling(s: Structure, units: Unit[], others: Unit[], unsure = false): Generator<Unit> {
  const kinds = plainKinds(s);
  const differs = (unit: Unit) => {
    const ways = new Map<number, number>();
    for (const i of unit) {
      const around = [...s.near[i]!.map((n) => kinds[n]!), -1].slice(0, 4);
      if (new Set(around).size < 4) continue;
      ways.set(kinds[i]!, (ways.get(kinds[i]!) ?? 0) + parity(around) * (s.atoms[i]!.chirality === "cw" ? 1 : -1));
    }
    return [...ways.values()].some(Boolean);
  };
  const left: Unit[] = [];
  for (const unit of units) {
    if (differs(unit)) yield unit;
    else left.push(unit);
  }
  if (left.length * others.length * s.atoms.length > MOST_WORK) return yield* left.filter((unit) => unsure || unit.length === 1);
  const known = new Map<string, string>();
  const smiles = (...turned: Unit[]): string => {
    const key = turned.map(([first]) => first).sort().join();
    if (!known.has(key)) {
      const over = new Set(turned.flat());
      const mol = fromJson(s.atoms.map((a, i) => (over.has(i) ? { ...a, chirality: TURNED[a.chirality] } : a)), s.bonds);
      known.set(key, mol ? withMol(mol, (m) => m.get_smiles()) : "");
    }
    return known.get(key)!;
  };
  for (const unit of left) if (smiles(unit) !== smiles() || others.some((other) => other !== unit && smiles(unit, other) !== smiles(other))) yield unit;
}

/** Whether the groups at this end of a double bond are of two kinds, a hydrogen being one. */
function uneven(s: Structure, end: number, other: number, kinds: number[]): boolean {
  const groups = [...s.near[end]!.filter((n) => n !== other).map((n) => kinds[n]!), ...new Array<number>(s.atoms[end]!.hs).fill(-1)];
  return groups.length > 0 && new Set(groups).size === groups.length;
}

/** These atoms without those that lie between two groups which the labels make alike (the middle carbon of D-arabinitol). Two
 * groups may be alike in a ring where it has another atom between two that are, or that has a double bond out of the ring:
 * then what the ring has on each is on one side of it or on both. */
function leaveOut(s: Structure, found: number[]): number[] {
  const plain = plainKinds(s);
  const rings = s.rings.map((ring) => new Set(ring));
  const twinsOf = (i: number, kinds: number[]) => s.near[i]!.filter((n) => s.near[i]!.some((m) => m !== n && kinds[m] === kinds[n]));
  const twofold = s.bonds.filter(({ kind }) => kind === 2).flatMap(({ a, b }) => [[a, b], [b, a]] as [number, number][]);
  const within = (a: number, b: number, size: number) => rings.some((ring) => ring.size < size && ring.has(a) && ring.has(b));
  const unsaid = twofold.filter(([a, b]) => s.atoms[a]!.isotope < MARKS.cis && uneven(s, a, b, plain) && uneven(s, b, a, plain) && !within(a, b, 8)).map(([a]) => a);
  const outward = twofold.filter(([a, b]) => uneven(s, b, a, plain) && !within(a, b, Infinity)).map(([a]) => a);
  for (let left = found; ; ) {
    const open = new Set([...unsaid, ...left.filter((i) => !s.atoms[i]!.chirality)]); // each may be unlike all the others
    const kinds = labelledKinds({ ...s, atoms: s.atoms.map((a, i) => (open.has(i) ? { ...a, isotope: -1 - i } : a)) });
    const between = new Set([...left, ...outward].filter((i) => twinsOf(i, plain).length));
    const kept = left.filter((i) => {
      const own = rings.filter((ring) => ring.has(i));
      const paired = own.some((ring) => [...ring].some((k) => k !== i && between.has(k)));
      return twinsOf(i, kinds).every((n) => paired && own.some((ring) => ring.has(n)));
    });
    if (kept.length === left.length) return kept;
    left = kept;
  }
}

/** The atoms with up to four neighbours that RDKit's newer perception of stereochemistry finds that could be stereocentres. It
 * has those with five or six too. It is asked without the labels the structure has: with them it would name each centre R or S,
 * which can take it 15 s for the thirty atoms of a cage, and on a nanodiamond it gives up. What the labels say is seen to by
 * leaveOut. */
export function possible(s: Structure): number[] {
  const was = rdkit().use_legacy_stereo_perception(false);
  let found: number[] = [];
  try {
    const mol = fromJson(s.atoms.map((a) => ({ ...a, chirality: "" as const })), s.bonds);
    if (mol) found = withMol(mol, (m) => (JSON.parse(m.get_stereo_tags()) as { CIP_atoms: [number, string][] }).CIP_atoms.map(([i]) => i));
  } finally {
    rdkit().use_legacy_stereo_perception(was);
  }
  return (s.atoms.some((a) => a.chirality) ? leaveOut(s, found) : found).filter((i) => s.near[i]!.length + s.atoms[i]!.hs < 5);
}

/** The labels that these atoms have. */
const ownLabels = (s: Structure, atoms: number[]) => new Map(atoms.flatMap((i) => (s.atoms[i]!.chirality ? [[i, s.atoms[i]!.chirality as Hand] as const] : [])));

/** The centres that turn over with this one, which has a label, given the labels that follow from it where they have none. */
function spread(label: Map<number, Hand>, tied: Map<number, [number, number][]>, start: number): Unit {
  const unit = new Set([start]); // it grows while it is gone through
  for (const i of unit) for (const [k, same] of tied.get(i)!) if (!unit.has(k)) {
    if (!label.has(k)) label.set(k, same > 0 ? label.get(i)! : TURNED[label.get(i)!]);
    unit.add(k);
  }
  return [...unit];
}

/** The atoms of a molecule that can be stereocentres, stated or not: it with a label on each, its own, or what follows from
 * those in a cage, or any; its units of them; those with four different neighbours, a lone pair being one; those of cages. */
function centresOf(s: Structure): { all: Structure; units: Unit[]; differ: Set<number>; caged: Set<number> } {
  const found = possible(s).filter((i) => s.atoms[i]!.hs < 2 && !exchanges(s, i));
  if (!found.length) return { all: s, units: [], differ: new Set(), caged: new Set() };
  const label = ownLabels(s, found);
  const tied = cagesOf(s, new Set(found));
  const done = new Set<number>();
  for (const start of [...label.keys(), ...found]) {
    if (done.has(start)) continue;
    if (!label.has(start)) label.set(start, "cw");
    for (const i of spread(label, tied, start)) done.add(i);
  }
  const full = { ...s, atoms: s.atoms.map((a, i) => ({ ...a, chirality: label.get(i) ?? a.chirality })) };
  const idle = idleIn(full);
  const kinds = plainKinds(s);
  const hydrogens = (i: number) => s.atoms[i]!.hs + s.near[i]!.filter((n) => s.atoms[n]!.z === 1).length;
  return {
    all: { ...full, atoms: full.atoms.map((a, i) => (idle.has(i) ? { ...a, chirality: "" as const } : a)) },
    units: unitsOf(tied, kinds, s.near).filter((unit) => !unit.every((i) => idle.has(i))),
    differ: new Set(found.filter((i) => !idle.has(i) && hydrogens(i) < 2 && new Set(s.near[i]!.map((n) => kinds[n])).size === s.near[i]!.length)),
    caged: new Set(found.filter((i) => tied.get(i)!.length)),
  };
}

/** The atoms of a molecule labelled from its coordinates whose labels define an isomer. */
export function defining(s: Structure & { spare: Set<number> }): Set<number> {
  const each = inEach(s, (molecule) => {
    const idle = idleIn(molecule);
    const centres = new Set(molecule.atoms.flatMap((a, i) => (a.chirality && !idle.has(i) ? [i] : [])));
    if (!centres.size) return [];
    const said = { ...molecule, atoms: molecule.atoms.map((a, i) => (idle.has(i) ? { ...a, chirality: "" as const } : a)) };
    const units = unitsOf(cagesOf(said, centres), plainKinds(said), said.near);
    return [...telling(said, units, units)].flat();
  });
  return new Set(each.flatMap(({ found, place }) => found.map((i) => place[i]!)));
}

/**
 * The labels that the bridgeheads of small cages change to where one has a label: they have theirs together, all of them where
 * one defines an isomer (camphor, quinine), none where there is nothing to choose (norbornane, amantadine). Labels that no cage
 * can have together stay as they are (settle_cages on the desktop).
 */
function settledCages(s: Structure & { spare: Set<number> }): Map<number, JsonAtom["chirality"]> {
  if (!s.atoms.some((a, i) => a.chirality && s.rings.filter((ring) => ring.includes(i)).length > 1)) return new Map();
  const each = inEach(s, (molecule) => {
    const { all, units, caged } = centresOf(molecule);
    const said = new Set([...telling(all, units.filter((unit) => unit.length > 1), units, true)].flat());
    const [tied, own] = [cagesOf(molecule, caged), ownLabels(molecule, [...caged])];
    const done = new Set<number>();
    return [...own.keys()].flatMap((start) => {
      if (done.has(start)) return [];
      const label = new Map([[start, own.get(start)!]]);
      const unit = spread(label, tied, start);
      unit.forEach((i) => done.add(i));
      if (unit.some((i) => own.has(i) && own.get(i) !== label.get(i))) return [];
      return unit.map((i) => [i, said.has(i) && all.atoms[i]!.chirality ? label.get(i)! : ""] as const);
    });
  });
  return new Map(each.flatMap(({ found, place }) => found.map(([k, label]) => [place[k]!, without(label, s.near[place[k]!]!, (n) => s.spare.has(n))] as const)));
}

/** How many stereocentres a structure has, stated or not: the atoms with four different neighbours, and those that define an
 * isomer though two of their neighbours are alike (the decalins, inositol). */
export function count(mol: RDMol): number {
  const each = inEach(structureOf(mol), (molecule) => {
    const { all, units, differ } = centresOf(molecule);
    return new Set([...differ, ...[...telling(all, units.filter((unit) => !unit.every((i) => differ.has(i))), units)].flat()]).size;
  });
  return each.reduce((sum, { found }) => sum + found, 0);
}

/** Whether a structure's own labels, or these where RDKit left them out, say which isomer it is ("defined") or leave a centre
 * open ("partial"); "none" where there is nothing to say. */
export function stated(mol: RDMol, hands?: Map<number, Hand>): "defined" | "partial" | "none" {
  const each = inEach(structureOf(mol, hands), (molecule) => {
    const { all, units, differ } = centresOf(molecule);
    const alone = units.filter((unit) => unit.length === 1 && differ.has(unit[0]!)); // each of these defines an isomer
    const rest = units.filter((unit) => !alone.includes(unit));
    const isOpen = (unit: Unit) => unit.every((i) => !molecule.atoms[i]!.chirality);
    const left = rest.filter(isOpen);
    const any = (some: Unit[], others: Unit[]) => !telling(all, some, others).next().done;
    if (alone.some(isOpen) || any(left, left)) return "partial";
    return alone.length || any(rest.filter((unit) => !isOpen(unit)), units) ? "defined" : "none";
  }).map(({ found }) => found);
  return each.includes("partial") ? "partial" : each.includes("defined") ? "defined" : "none";
}

/** The atoms of a molecule in the order in which its SMILES has them, once it has been written. */
export const textOrder = (mol: RDMol) => JSON.parse(mol.get_prop("_smilesAtomOutputOrder").replace(",]", "]")) as number[];

/** The form of a label for a square, a trigonal bipyramid or an octahedron. */
export const formOf = (atom: SmilesAtom): string | undefined => /^@(SP|TB|OH)/.exec(atom.label)?.[1];

/** Those of these atoms, by their forms, whose labels say nothing: where the ligands can be arranged in one way only, though a
 * chelate's keep an order, where one is held side on, and where the label is a square's and the main-group atom has not the two
 * lone pairs of one, as in a sulfate drawn flat or the T of PhICl₂. */
export function idleForms(s: Structure, forms: Map<number, string>): number[] {
  if (!forms.size) return [];
  const [kinds, idle, inRing, g] = [labelledKinds(s), idleIn(s), new Set(s.rings.flat()), toGraph(s.atoms, s.bonds)];
  return [...forms].flatMap(([i, form]) => {
    const ligands = [...s.near[i]!.map((n) => kinds[n]!), ...new Array<number>(s.atoms[i]!.hs).fill(-1)];
    const most = Math.max(...ligands.map((kind) => ligands.filter((other) => other === kind).length));
    const oneWay = !inRing.has(i) && (most >= ligands.length || (FORMS[form]!.length - most === 1 && form !== "TB"));
    const noSquare = form === "SP" && MAIN_GROUP.has(s.atoms[i]!.z) && !(s.near[i]!.length === 4 && electronPairs(g, i) === 6);
    return idle.has(i) || oneWay || noSquare ? [i] : [];
  });
}

/** An atom of a text in brackets, where its hydrogen stands behind the atom before it. */
export function enclose(atom: SmilesAtom, k: number, hydrogens: number): void {
  if (atom.bracket) return;
  atom.neighbours.splice(atom.neighbours[0]! < k ? 1 : 0, 0, ...new Array<number>(hydrogens).fill(-1));
  Object.assign(atom, { bracket: true, hydrogens });
}

/** The label for this way round the bonds of an atom of a text, whose neighbours, by their places in the text, are in the order
 * of the bonds. The text counts them in the order in which it has them. Not so where RDKit reads or writes it: of an atom with
 * three single bonds and no hydrogen, one of them a ring's to be closed, that bond is the last. */
export function labelFor(smiles: Smiles, k: number, hand: Hand, near: { atom: number; order: number }[]): "@" | "@@" {
  const atom = smiles.atoms[k]!;
  const places = [...near.map((n) => atom.neighbours.indexOf(n.atom)), atom.neighbours.indexOf(-1)].filter((place) => place >= 0);
  const closing = smiles.bonds.filter((bond) => bond.digits.length && (bond.a === k || bond.b === k)).length;
  const odd = places.length === 3 && closing === 1 && !near.some(({ order }) => order > 1 && order <= 3); // more is a dative one's
  return (hand === "ccw") === (odd ? -parity(places) : parity(places)) > 0 ? "@" : "@@";
}

/** The text that RDKit has just written for a molecule, with other labels on these of its atoms. */
export function relabelled(mol: RDMol, smiles: Smiles, { atoms, bonds }: Structure, labels: Map<number, JsonAtom["chirality"]>): string {
  const beside = besideOf(atoms.length, bonds);
  const places = textOrder(mol);
  const inText = new Map(places.map((i, k) => [i, k]));
  places.forEach((i, k) => {
    const [atom, hand] = [smiles.atoms[k]!, labels.get(i)];
    if (hand === undefined || (!hand && !atom.label)) return;
    enclose(atom, k, atoms[i]!.hs);
    atom.label = hand && labelFor(smiles, k, hand, beside[i]!.map((bond) => ({ ...bond, atom: inText.get(bond.atom)! })));
    smiles.tokens[atom.token] = bracketed(atom);
  });
  return smiles.tokens.join("");
}

/**
 * RDKit labels every centre with a square, five or six ligands (@SP, @TB, @OH), the carbons a metal holds side on as if they
 * were tetrahedral, and of a cage the bridgeheads that were typed with a label, or all that it finds in coordinates. In SF₆,
 * IF₅ or PF₅, whose ligands can be arranged in one way only, in ferrocene, in amantadine and at the phosphorus of a phosphate
 * the labels say nothing, and one molecule would have as many SMILES as there are labels: here RDKit's text for a molecule with
 * those that say something (_clear_idle_tags and canonical_smiles of convert.py on the desktop).
 */
export function withSettledLabels(mol: RDMol, text: string): string {
  const smiles = text.includes("@") ? readSmiles(text) : null;
  if (!smiles) return text;
  const s = structureOf(mol);
  const labels = settledCages(s);
  for (const i of idleIn(s)) labels.set(i, "");
  const forms = smiles.atoms.some(formOf) ? textOrder(mol).flatMap((i, k) => [[i, formOf(smiles.atoms[k]!)] as const]) : [];
  for (const i of idleForms(s, new Map(forms.filter((pair): pair is [number, string] => pair[1] !== undefined)))) labels.set(i, "");
  return relabelled(mol, smiles, s, labels);
}
