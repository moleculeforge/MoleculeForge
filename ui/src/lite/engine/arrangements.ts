/**
 * One label for each way of arranging four, five or six ligands around an atom (@SP1, @TB5, @OH12 in SMILES): a port of
 * compute/mfcompute/chem/arrangements.py, which gives the reasons. RDKit's web build shows these labels in its text alone, and of
 * two metals that share two ligands not even there: where a structure has coordinates, they say how its ligands lie. A labelled
 * atom with two like arms (the nitrogen atoms of EDTA) is a centre too, its form "", with the numbers 1 for @ and 2 for @@.
 */
import { molfileAtoms } from "./molfile";
import { parseWithLog, readJson, REMOVE_HS_ONLY, withMol, type RDMol } from "./rdkit";
import { FORMS, METALS, NONE, orders, pairs, type Placed } from "./shapes";
import { bracketed, readSmiles, type Smiles } from "./smiles";
import { besideOf, enclose, formOf, idleForms, labelFor, labelledKinds, plainKinds, structureOf, textOrder, withSettledLabels, type Structure } from "./stereocentres";
import { STATED_CORNERS } from "./tables.generated";
import { cross, dot, norm, sub, unit, type Vec3 } from "./vectors";

/** The most ends of a ligand that are tried in each other's place, and the most ways of doing so with all centres. */
const [MOST_ENDS, MOST_ORDERS] = [6, 48];
/** A molecule with this many atoms or more keeps the labels that RDKit writes (large.MANY on the desktop). */
const MANY = 1000;

/** An atom's neighbours as a label for a form with so many places counts them: ligands that are missing come right after the atom
 * before the centre in the text. */
function counted(smiles: Smiles, k: number, neighbours: number[], places: number): number[] {
  const led = Number(smiles.bonds.some((bond) => !bond.digits.length && Math.max(bond.a, bond.b) === k));
  return [...neighbours.slice(0, led), ...new Array<number>(Math.max(0, places - neighbours.length)).fill(NONE), ...neighbours.slice(led)];
}

const volume = (p: Vec3, q: Vec3, r: Vec3) => dot(p, cross(q, r));

/** Where an atom's neighbours are, by their directions from it: at the corners of this form that they come nearest to (nearest in
 * compute/mfcompute/chem/shapes.py), or of any where none is given. Null where more than one ligand is missing from it. Four at
 * corners of an octahedron are a see-saw or a square: RDKit's label goes by the angle at the see-saw's equator (four_of_six). */
function nearest(near: number[], ways: Vec3[], form?: string): Placed | null {
  const two = pairs(ways.length);
  const three = two.flatMap(([a, b]) => ways.flatMap((_, c) => (c > b ? [[a, b, c] as const] : [])));
  const seen = [two.map(([a, b]) => dot(ways[a]!, ways[b]!)), three.map(([a, b, c]) => volume(ways[a]!, ways[b]!, ways[c]!))] as const;
  let best: Placed | null = null;
  let least = Infinity;
  for (const [name, corners] of Object.entries(FORMS)) {
    if (corners.length - ways.length > 1 || (form && form !== name && (form !== "OH" || ways.length !== 4))) continue;
    for (const places of STATED_CORNERS[name]!) {
      const at = places.map((place) => corners[place]!);
      const off = two.reduce((sum, [a, b], k) => sum + (dot(at[a]!, at[b]!) - seen[0][k]!) ** 2, 0)
        + 3 * three.reduce((sum, [a, b, c], k) => sum + (volume(at[a]!, at[b]!, at[c]!) - seen[1][k]!) ** 2, 0);
      if (off < least - 1e-6) [best, least] = [{ form: name, corner: new Map(places.map((place, j) => [near[j] ?? NONE, place])) }, off];
    }
  }
  return best;
}

/** Where the label of an atom of a text puts these neighbours, which are in the text's order. */
function placedBy(smiles: Smiles, k: number, neighbours: number[]): Placed | null {
  const form = formOf(smiles.atoms[k]!);
  const corners = form && STATED_CORNERS[form]![Number(smiles.atoms[k]!.label.slice(3)) - 1];
  if (!corners || neighbours.length > corners.length) return null;
  const all = counted(smiles, k, neighbours, corners.length);
  return nearest(neighbours, neighbours.map((n) => FORMS[form]![corners[all.indexOf(n)]!]!), form);
}

/** The centres of a molecule whose ligands could be arranged in another way, by its atoms. */
export function centresOf(mol: RDMol): Map<number, Placed> {
  const out = new Map<number, Placed>();
  const s = mol.get_num_atoms() < MANY ? structureOf(mol) : null;
  if (!s?.atoms.some(({ z }, i) => (z > 10 || METALS.has(z)) && s.near[i]!.length > 2)) return out;
  const smiles = readSmiles(mol.get_smiles());
  const order = smiles ? textOrder(mol) : [];
  const inSpace = smiles?.atoms.some(({ label }) => label) && mol.has_coords() === 3; // else RDKit's file has a drawing, of its own making
  const at = inSpace ? molfileAtoms(mol.get_molblock()).atoms.map((a): Vec3 => [a.x, a.y, a.z]) : [];
  smiles?.atoms.forEach((atom, k) => {
    const [i, form] = [order[k]!, formOf(atom)];
    // Where two centres share two ligands RDKit writes a tetrahedron's label, which its JSON does not have.
    if ((!form && (!atom.label || s.atoms[i]!.chirality)) || atom.neighbours.includes(-1)) return;
    const near = atom.neighbours.map((n) => order[n]!);
    const arms = at.length ? near.map((n) => sub(at[n]!, at[i]!)) : [];
    const found = arms.length && arms.every((arm) => norm(arm) > 0.1) ? nearest(near, arms.map(unit), form) : placedBy(smiles, k, near);
    if (found) out.set(i, found);
  });
  for (const i of idleForms(s, new Map([...out].map(([i, { form }]) => [i, form])))) out.delete(i);
  return out;
}

/** The corners of a tetrahedron in the order of an atom's bonds: seen from the first, the others go counterclockwise, or not. */
const HANDS = [[0, 1, 2, 3], [0, 1, 3, 2]];

/** The labelled atoms of which only labels could tell two neighbours from each other: RDKit turns them over together, whichever
 * of the two is where at the metal. */
function withLikeArms(s: Structure): Map<number, Placed> {
  const kinds = plainKinds(s);
  return new Map(s.atoms.flatMap(({ chirality }, i): [number, Placed][] => {
    const near = s.near[i]!;
    if (!chirality || new Set(near.map((n) => kinds[n])).size === near.length) return [];
    return [[i, { form: "", corner: new Map([...near, NONE].slice(0, 4).map((n, j) => [n, HANDS[chirality === "ccw" ? 0 : 1]![j]!])) }]];
  }));
}

const known = new Map<string, Map<string, number>>();
/** The number of a form's label for each way of placing the neighbours that it counts, by the corner of each. */
function numbersOf(form: string): Map<string, number> {
  const before = known.get(form);
  if (before) return before;
  if (!form) {
    const odd = (to: number[]) => pairs(4).filter(([a, b]) => to[a]! > to[b]!).length % 2;
    return known.set("", new Map(Array.from(orders(4), (to) => [to.join(), 1 + odd(to)]))).get("")!;
  }
  const at = FORMS[form]!;
  const two = pairs(at.length);
  const same = (p: number, q: number) => Math.abs(p - q) < 1e-6;
  const turns = Array.from(orders(at.length), (to) => [...to]).filter((to) => two.every(([a, b]) => same(dot(at[a]!, at[b]!), dot(at[to[a]!]!, at[to[b]!]!))
    && at.every((_, c) => c <= b || same(volume(at[a]!, at[b]!, at[c]!), volume(at[to[a]!]!, at[to[b]!]!, at[to[c]!]!)))));
  const found = new Map(STATED_CORNERS[form]!.flatMap((corners, k) => turns.map((to) => [corners.map((corner) => to[corner]!).join(), k + 1] as const)));
  known.set(form, found);
  return found;
}

/** The number that says how a centre's ligands are arranged, where its label counts them in this order. */
const numberFor = ({ form, corner }: Placed, near: number[]): number => numbersOf(form).get(near.map((n) => corner.get(n)).join())!;

/** A centre and a neighbour of it. */
type End = [centre: number, start: number];
/** Ligands, and their ends, in each other's place: for each end, as text, the one that it goes to. */
type Move = Map<string, End>;

/** Ways of putting ligands in each other's place that leave the molecule as it is without the labels, from which all others follow
 * (_moves in compute/mfcompute/chem/arrangements.py). `near`: the neighbours of each centre. `kinds`: a number for each atom, the
 * same for those that nothing tells apart. */
function* movesOf(s: Structure, near: Map<number, number[]>, forms: Map<number, string>, kinds: number[]): Generator<Move> {
  const far = new Map<number, Map<number, number>>(); // from an end, the bonds to each atom of its ligand
  const ligands = new Map<string, End[]>();
  for (const [centre, others] of near) for (const start of others) {
    const steps = new Map([[start, 0]]);
    if (start !== NONE && !near.has(start)) {
      for (const [here, many] of steps) for (const n of s.near[here]!) if (!near.has(n) && !steps.has(n)) steps.set(n, many + 1); // it grows while it is read
    }
    far.set(start, steps);
    const ligand = start === NONE ? `none of ${centre}` : near.has(start) ? `between ${Math.min(centre, start)} ${Math.max(centre, start)}` : `${Math.min(...steps.keys())}`;
    ligands.set(ligand, [...(ligands.get(ligand) ?? []), [centre, start]]);
  }
  const kind = (i: number) => (i === NONE ? NONE : kinds[i]!);
  const seen = (ends: End[]) => {
    const steps = ends.map(([, start]) => far.get(start)!);
    return [...steps[0]!.keys()].map((i) => [kind(i), ...steps.map((from) => from.get(i) ?? NONE)].join()).sort().join(";");
  };
  /** One ligand laid on another, where each centre goes to one of its kind. */
  function* laid(one: End[], other: End[], sent: Map<number, number>): Generator<[End, End][]> {
    const view = seen(one);
    for (const order of one.length === other.length ? orders(one.length) : []) {
      const turned = order.map((k) => other[k]!);
      if (one.every(([a, p], k) => sent.get(a) === turned[k]![0] && kind(p) === kind(turned[k]![1])) && seen(turned) === view) yield one.map((end, k) => [end, turned[k]!]);
    }
  }
  const all = [...ligands.values()];
  const few = all.filter((ends) => ends.length <= MOST_ENDS);
  const centres = [...near.keys()];
  const move = (ends: [End, End][]): Move => new Map(ends.map(([from, to]) => [String(from), to]));
  const same = new Map(centres.map((i) => [i, i]));
  for (const [k, one] of few.entries()) { // one ligand turned, or two of them exchanged
    for (const turned of laid(one, one, same)) yield move(turned);
    for (const other of few.slice(k + 1)) {
      const [found] = laid(one, other, same);
      if (found) yield move([...found, ...found.map(([from, to]): [End, End] => [to, from])]);
    }
  }
  const between = new Map<string, string[]>(); // of what kinds the ligands are that join two centres
  for (const ends of all) {
    const of = [...far.get(ends[0]![1])!.keys()].map(kind).sort((a, b) => a - b).join();
    const at = new Set(ends.map(([centre]) => centre));
    for (const a of at) for (const b of at) between.set(`${a} ${b}`, [...(between.get(`${a} ${b}`) ?? []), of].sort());
  }
  const joined = (a: number, b: number) => between.get(`${a} ${b}`)?.join(";");
  let ways: Map<number, number>[] = [new Map()];
  for (const i of centres) {
    ways = ways.flatMap((sent) => centres.flatMap((k) => {
      if ([...sent.values()].includes(k) || kinds[i] !== kinds[k] || forms.get(i) !== forms.get(k)) return [];
      const next = new Map([...sent, [i, k]]);
      return [...next].every(([a, b]) => joined(i, a) === joined(k, b)) ? [next] : [];
    }));
    if (ways.length > MOST_ORDERS) return;
  }
  for (const sent of ways) {
    if ([...sent].every(([a, b]) => a === b)) continue;
    const left = new Set(few);
    const whole = all.map((one) => {
      for (const other of left) {
        const [found] = laid(one, other, sent);
        if (found) return left.delete(other) && found;
      }
      return null;
    });
    if (whole.every((found) => found)) yield move(whole.flatMap((found) => found || []));
  }
}

/** The first of these lists of numbers. */
const first = (states: number[][]): number[] =>
  states.reduce((best, state) => ((state.find((number, k) => number !== best[k]) ?? 0) < (best.find((number, k) => number !== state[k]) ?? 0) ? state : best));

function reached(start: number[], moves: Move[], moved: (state: number[], move: Move) => number[]): number[][] {
  const found = new Map([[start.join(), start]]);
  for (const state of found.values()) for (const move of moves) { // it grows while it is read
    const other = moved(state, move);
    found.set(other.join(), found.get(other.join()) ?? other);
  }
  return [...found.values()];
}

/** Where the atoms of a molecule are once RDKit has left out hydrogens: the others keep their order, as do an atom's hydrogens. */
function followed(before: Structure, after: Structure): Map<number, number> {
  const heavy = (s: Structure) => s.atoms.flatMap(({ z }, i) => (z > 1 ? [i] : []));
  const light = (s: Structure, i: number) => s.near[i]!.filter((n) => s.atoms[n]!.z === 1);
  const now = heavy(after);
  return new Map(heavy(before).flatMap((i, k) => {
    const [had, has] = [light(before, i), light(after, now[k]!)];
    return [[i, now[k]!] as const, ...(had.length === has.length ? had.map((h, j) => [h, has[j]!] as const) : [])];
  }));
}

/** These centres where their atoms have other numbers; those without that lose a ligand, but for a tetrahedron's hydrogen. */
const renumbered = (centres: Map<number, Placed>, to: Map<number, number>): Map<number, Placed> =>
  new Map([...centres].flatMap(([i, { form, corner }]) => {
    const all = [...corner].map(([n, place]) => [n === NONE ? NONE : (to.get(n) ?? (form ? undefined : NONE)), place] as const);
    return to.has(i) && all.every((pair): pair is [number, number] => pair[0] !== undefined) ? [[to.get(i)!, { form, corner: new Map(all) }]] : [];
  }));

/** An atom's neighbours in the order in which its label counts them, where the text is RDKit's for this structure. */
function inOrder(smiles: Smiles, place: number, order: number[], s: Structure, form: string): number[] {
  const atom = smiles.atoms[place]!;
  const i = order[place]!;
  if (form) return counted(smiles, place, atom.neighbours, FORMS[form]!.length).map((n) => (n === NONE ? NONE : order[n]!));
  enclose(atom, place, s.atoms[i]!.hs);
  const [a, b, ...others] = [...s.near[i]!, NONE].slice(0, 4);
  const bonds = besideOf(s.atoms.length, s.bonds)[i]!.map((bond) => ({ ...bond, atom: order.indexOf(bond.atom) }));
  return [a!, b!, ...(labelFor(smiles, place, "ccw", bonds) === "@" ? others : others.reverse())];
}

const labelOf = (form: string, number: number) => (form ? `@${form}${number}` : "@".repeat(number));

/** A text with these labels on its centres, by their places in it, and none on others of the kind. */
function spelt(smiles: Smiles, labels: Map<number, string>): string {
  smiles.atoms.forEach((atom, k) => {
    if (labels.has(k) || formOf(atom)) smiles.tokens[atom.token] = bracketed({ ...atom, label: labels.get(k) ?? "" });
  });
  return smiles.tokens.join("");
}

/** The canonical SMILES of a molecule with the smallest numbers that say how the ligands of these centres of it are arranged; null
 * where RDKit reads the text without them no more. */
export function arranged(mol: RDMol, centres: Map<number, Placed>): string | null {
  const text = readSmiles(mol.get_smiles());
  if (!text) return null;
  const places = (order: number[]) => new Map(order.map((i, k) => [i, k]));
  const [s, order] = [structureOf(mol), textOrder(mol)];
  const found = new Map([...withLikeArms(s), ...centres]);
  const stated = renumbered(found, places(order));
  const labels = order.flatMap((i, k) => {
    const centre = found.get(i);
    return centre ? [[k, labelOf(centre.form, numberFor(centre, inOrder(text, k, order, s, centre.form)))] as const] : [];
  });
  const whole = parseWithLog(spelt(text, new Map(labels)));
  if (!whole.ok) return null;
  const { bare, left } = withMol(whole.mol, (m) => {
    const all = structureOf(m);
    m.remove_hs_in_place(REMOVE_HS_ONLY); // the hydrogens of PtHCl(PR₃)₂ stay, as its label counts them
    const settled = readSmiles(withSettledLabels(m, m.get_smiles()))!;
    const kept = renumbered(stated, followed(all, structureOf(m)));
    const left = new Map([...renumbered(kept, places(textOrder(m)))].filter(([k, { form }]) => form || settled.atoms[k]!.label));
    return { bare: spelt(settled, new Map([...left.keys()].map((k) => [k, ""]))), left };
  });
  const parsed = parseWithLog(bare);
  return parsed.ok ? withMol(parsed.mol, (m) => numbered(m, left)) : null;
}

/** RDKit's text for a molecule without labels on these centres, with the smallest that say it. */
function numbered(mol: RDMol, centres: Map<number, Placed>): string {
  const smiles = readSmiles(mol.get_smiles())!;
  const [s, order] = [structureOf(mol), textOrder(mol)];
  const found = order.flatMap((atom, place) => {
    const centre = centres.get(atom);
    return centre ? [{ ...centre, place, atom, near: inOrder(smiles, place, order, s, centre.form) }] : [];
  });
  const index = new Map(found.map(({ atom }, k) => [atom, k]));
  const moved = (state: number[], move: Move): number[] => {
    const there = found.map(() => new Map<number, number>());
    found.forEach(({ form, atom, near }, k) => near.forEach((n, j) => {
      const [centre, other] = move.get(String([atom, n])) ?? [atom, n];
      there[index.get(centre)!]!.set(other, (STATED_CORNERS[form] ?? HANDS)[state[k]! - 1]![j]!);
    }));
    return found.map(({ form, near }, k) => numberFor({ form, corner: there[k]! }, near));
  };
  const moves = [...movesOf(s, new Map(found.map(({ atom, near }) => [atom, near])), new Map(found.map(({ atom, form }) => [atom, form])), labelledKinds(s))];
  const touched = moves.map((move) => new Set([...move].flatMap(([from, to]) => (from === String(to) ? [] : [Number(from.split(",")[0]), to[0]]))));
  const alone = found.map(({ atom }) => moves.filter((_, k) => touched[k]!.size === 1 && touched[k]!.has(atom)));
  const joint = moves.filter((_, k) => touched[k]!.size > 1);
  const least = new Map<string, number>();
  /** What is left to say of one centre when its own ligands may change places. */
  const lowest = (k: number, number: number): number => {
    const key = `${k} ${number}`;
    if (!least.has(key)) least.set(key, Math.min(...reached(found.map((_, other) => (other === k ? number : 1)), alone[k]!, moved).map((state) => state[k]!)));
    return least.get(key)!;
  };
  const settled = (state: number[]) => state.map((number, k) => lowest(k, number));
  const best = first(reached(settled(found.map((centre) => numberFor(centre, centre.near))), joint, (state, move) => settled(moved(state, move))));
  return spelt(smiles, new Map(found.map(({ form, place }, k) => [place, labelOf(form, best[k]!)])));
}

/** The arrangements that a text states, by the atom, with its neighbours as they are numbered once every hydrogen is an atom: RDKit
 * adds those after all others, atom by atom. */
export function statedArrangements(text: string, mol: RDMol): Map<number, Placed> {
  const smiles = readSmiles(text);
  if (!smiles?.atoms.some(formOf)) return new Map();
  const { atoms: read } = readJson(mol);
  return new Map(smiles.atoms.flatMap(({ neighbours }, i): [number, Placed][] => {
    let next = smiles.atoms.length + read.slice(0, i).reduce((sum, a) => sum + a.hs, 0);
    const placed = placedBy(smiles, i, neighbours.map((n) => (n < 0 ? next++ : n)));
    return placed ? [[i, placed]] : [];
  }));
}
