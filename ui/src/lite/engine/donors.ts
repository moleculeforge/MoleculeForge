/**
 * Bonds in which an atom gives a metal both electrons, as ammonia's nitrogen does in cisplatin: a port of
 * compute/mfcompute/chem/donors.py, which gives the reasons for the rules. Molecules here hold such a bond as a single one
 * with + on the donor and - on the metal, a carbonyl as M=C=O (but on a metal of the main groups as M-C≡O) and a double bond
 * held side on as a single one with a bond to the metal from each end. Files and SMILES write all of them as they please. So
 * they do with oxygen on chlorine, bromine, iodine or xenon: where RDKit allows these no more bonds, it has a single one and a
 * charge. And O₂ written [O][O], N₂ written [N]=[N], carbon monoxide and isocyanides written as carbenes, [C]=O and CN=[C], are
 * held as O=O, N≡N, [C-]#[O+] and C[N+]#[C-]. A bond of any kind between atoms that are neither metals nor boron is refused.
 */
import type { Molecule } from "@/ipc/schema";
import { isMetal } from "./elements";
import { CHEMISTRY_ERROR, RpcFailure } from "./errors";
import { atomicNumber, implicitHydrogens } from "./rdkit";
import { bracketed, isAromatic, readSmiles, without } from "./smiles";
import { SYMBOLS, VALENCE_LISTS } from "./tables.generated";

/** "any": a file's or a SMILES' bond of no stated kind. */
export type Order = "single" | "double" | "triple" | "aromatic" | "quadruple" | "dative" | "any" | "hydrogen";

export interface DonorGraph {
  /**
   * `hydrogens`: those the source states, beside the atoms drawn. `settled`: whether it states them. `open`: whether it says that
   * the atom has no others, though it may have room for them. `radical`: whether it was given an unpaired electron here.
   */
  atoms: { z: number; charge: number; hydrogens: number; settled?: boolean; open?: boolean; radical?: boolean }[];
  /** Of a dative bond, `a` is the donor, or `b` where it is `turned`. */
  bonds: { a: number; b: number; order: Order; gone?: boolean; turned?: boolean }[];
}

const WEIGHT: Record<Order, number> = { single: 1, double: 2, triple: 3, aromatic: 1.5, quadruple: 4, dative: 1, any: 0, hydrogen: 0 };
const [HYDROGEN, BORON, CARBON, NITROGEN, OXYGEN, XENON] = [1, 5, 6, 7, 8, 54];
const CROWDED = new Set([17, 35, 53, 54, 85]);
const CHALCOGENS = new Set([8, 16, 34, 52]);
const PHOSPHORUS = 15;
const HALOGENS = new Set([9, 17, 35, 53, 85]);
const FOUR_BONDS = new Set([6, 14, 32]);
const MAIN_GROUP_METALS = new Set([3, 4, 11, 12, 13, 19, 20, 31, 37, 38, 49, 50, 55, 56, 81, 82, 83, 87, 88]);

/** Whether an atom may have a bond that is held here in another way than files and SMILES write it. */
export const concerned = (z: number, neighbours: number): boolean => z === BORON || isMetal(SYMBOLS[z]!) || (CROWDED.has(z) && neighbours > 1);

/** Whether electrons left over at the ends of a bond may be part of it, by the ends' elements and numbers of neighbours. */
export function maybeHalfDrawn(order: Order, [a, b]: [z: number, neighbours: number][]): boolean {
  if (order === "single") return [a!, b!].every(([z, n]) => CHALCOGENS.has(z) && n === 1);
  if (order !== "double") return false;
  if (a![0] === NITROGEN && b![0] === NITROGEN) return a![1] === 1 && b![1] === 1;
  const [carbon, other] = a![0] === CARBON ? [a!, b!] : [b!, a!];
  return carbon[0] === CARBON && carbon[1] === 1 && (CHALCOGENS.has(other[0]) ? other[1] === 1 : other[0] === NITROGEN && other[1] < 3);
}

class Rules {
  /** Each atom's bonds, by their places. */
  private readonly at: number[][];

  constructor(private readonly g: DonorGraph) {
    this.at = g.atoms.map(() => []);
    g.bonds.forEach((b, k) => {
      this.at[b.a]!.push(k);
      this.at[b.b]!.push(k);
    });
  }

  private bonds(i: number): number[] {
    return this.at[i]!.filter((k) => !this.g.bonds[k]!.gone);
  }

  private other(k: number, i: number): number {
    const bond = this.g.bonds[k]!;
    return bond.a === i ? bond.b : bond.a;
  }

  private metal(i: number): boolean {
    return isMetal(SYMBOLS[this.g.atoms[i]!.z]!);
  }

  private toMetals(i: number): number[] {
    return this.bonds(i).filter((k) => this.metal(this.other(k, i)));
  }

  /** Whether a bond is of a kind that molecules here have. In aromatic rings they have no metals. */
  stated(k: number): boolean {
    const { a, b, order } = this.g.bonds[k]!;
    return order === "single" || order === "double" || order === "triple" || (order === "aromatic" && !this.metal(a) && !this.metal(b));
  }

  private weight(list: number[]): number {
    return list.reduce((sum, k) => sum + WEIGHT[this.g.bonds[k]!.order], 0);
  }

  /** Boron with a fourth bond, as in H₃N-BH₃: it takes a lone pair the way a metal does. */
  private fullBoron(i: number): boolean {
    const { z, charge, hydrogens } = this.g.atoms[i]!;
    return z === BORON && charge === 0 && this.weight(this.bonds(i)) + hydrogens > 3;
  }

  /** The five-membered aromatic rings through an atom, as the atoms beside it in them. */
  private fiveRings(i: number): Set<number> {
    const found = new Set<number>();
    const walk = (path: number[]) => {
      for (const k of this.bonds(path.at(-1)!)) {
        if (this.g.bonds[k]!.order !== "aromatic") continue;
        const next = this.other(k, path.at(-1)!);
        if (path.length === 5 && next === i) path.slice(1).forEach((a) => found.add(a));
        else if (path.length < 5 && !path.includes(next)) walk([...path, next]);
      }
    };
    walk([i]);
    return found;
  }

  /** Whether an atom of an aromatic ring gives it a lone pair: O, S, and nitrogen with a hydrogen or a substituent. */
  private givesRingTwo(i: number): boolean {
    const { z, charge, hydrogens } = this.g.atoms[i]!;
    if (z !== NITROGEN) return [8, 16, 34, 52].includes(z);
    return hydrogens > 0 || charge < 0 || this.bonds(i).filter((k) => !this.metal(this.other(k, i))).length > 2;
  }

  /** The valence an atom's hydrogens and bonds take up, those in `beside` not counted; `plain` collects the nitrogens of
   * pyrrole's kind. */
  private used(i: number, beside: number[], plain: Set<number>): number {
    const bonds = this.bonds(i).filter((k) => !beside.includes(k));
    if (this.g.atoms[i]!.z === NITROGEN && bonds.length === 2 && bonds.every((k) => this.g.bonds[k]!.order === "aromatic")) {
      const ring = this.fiveRings(i);
      if (!ring.size || [...ring].some((a) => plain.has(a) || this.givesRingTwo(a))) return 3;
      plain.add(i);
      return 2;
    }
    return this.weight(bonds) + this.g.atoms[i]!.hydrogens;
  }

  beyondValence(i: number, plain = new Set<number>()): { count: number; bonds: number[] } {
    const { z, charge } = this.g.atoms[i]!;
    if (this.metal(i) || charge > 0) return { count: 0, bonds: [] };
    const bonds = this.bonds(i).filter((k) => this.g.bonds[k]!.order === "single" && (this.metal(this.other(k, i)) || this.fullBoron(this.other(k, i))));
    if (!bonds.length) return { count: 0, bonds: [] };
    const used = this.used(i, bonds, plain) - charge;
    const valence = VALENCE_LISTS[z]!.find((v) => v >= used);
    return valence === undefined ? { count: 0, bonds: [] } : { count: Math.max(0, bonds.length - Math.trunc(valence - used)), bonds };
  }

  /** X=O of chlorine, bromine, iodine or xenon with more bonds than RDKit allows it becomes X⁺–O⁻, as in RDKit's own HClO₄:
   * FClO₃, C₆H₅ClO₃, IOF₅, XeO₄. Of chlorine dioxide, which has an electron too many, one becomes X–O•. Whether there was any. */
  oxides(): boolean {
    const { atoms, bonds } = this.g;
    let found = false;
    atoms.forEach((atom, i) => {
      if (!CROWDED.has(atom.z) || atom.charge) return;
      const count = this.weight(this.bonds(i)) + atom.hydrogens;
      if (count <= Math.max(...VALENCE_LISTS[atom.z]!)) return;
      const end = (k: number) => atoms[this.other(k, i)]!;
      const doubled = this.bonds(i).filter((k) => bonds[k]!.order === "double" && end(k).z === OXYGEN && !end(k).charge && this.bonds(this.other(k, i)).length === 1);
      doubled.forEach((k, n) => {
        bonds[k]!.order = "single";
        if (n === 0 && count % 2 === (atom.z === XENON ? 1 : 0)) {
          end(k).radical = true;
          return;
        }
        end(k).charge = -1;
        atom.charge += 1;
      });
      found ||= doubled.length > 0;
    });
    return found;
  }

  /**
   * O₂, N₂, carbon monoxide and isocyanides written with electrons left over, which are part of their bond: O₂ would get the bond of
   * a peroxide, and methyl isocyanide's C≡N that of an amine. Carbon that gives them to a metal has another bond, as in O=[C]->[Fe],
   * and need not say that it has no hydrogens. Whether there were any.
   */
  halfDrawn(): boolean {
    const { atoms, bonds } = this.g;
    const given = (i: number) => (atoms[i]!.z === CARBON ? this.toMetals(i).filter((k) => !this.stated(k)) : []);
    let found = false;
    for (const bond of bonds) {
      const ends = [bond.a, bond.b];
      if (bond.gone || !maybeHalfDrawn(bond.order, ends.map((i) => [atoms[i]!.z, this.at[i]!.length - given(i).length]))) continue;
      const open = (i: number) => (!!atoms[i]!.open || given(i).some((k) => bonds[k]!.order === "dative")) && !atoms[i]!.charge && !atoms[i]!.hydrogens;
      const carbon = bond.order === "double" ? ends.find((i) => atoms[i]!.z === CARBON) : undefined;
      if (carbon === undefined) {
        if (!ends.every(open)) continue;
        bond.order = bond.order === "single" ? "double" : "triple";
      } else {
        const other = ends.find((i) => i !== carbon)!;
        const { z, charge, hydrogens, open: stated } = atoms[other]!;
        const bound = this.at[other]!.length;
        const whole = bound + (stated || hydrogens ? hydrogens : Math.max(0, 2 - bound)); // it takes the hydrogen it has room for
        if (!open(carbon) || charge || (z === NITROGEN && whole !== 2)) continue;
        bond.order = "triple";
        [atoms[carbon]!.charge, atoms[other]!.charge] = [-1, 1];
      }
      found = true;
    }
    return found;
  }

  /** Whether a carbon atom whose hydrogens are not stated stands between two atoms that each have a lone pair for it: a carbene, as
   * N-heterocyclic ones are, and no CH group. */
  private carbene(i: number): boolean {
    const beside = this.bonds(i).map((k) => this.other(k, i)).filter((n) => !this.metal(n));
    const gives = beside.every((n) => {
      const { z, charge } = this.g.atoms[n]!;
      return (z === NITROGEN || z === PHOSPHORUS || CHALCOGENS.has(z)) && charge <= 0;
    });
    const flat = this.bonds(i).some((k) => this.g.bonds[k]!.order === "aromatic");
    return beside.length === 2 && gives && (!flat || beside.every((n) => this.givesRingTwo(n)));
  }

  /** Whether an atom has electrons to give to another over a bond that takes up none of its valence (`coordinate`: the source says
   * that it does): C~[Fe] is a methyl group on iron, not methane, and Cl~[Pt] a chloride, not HCl. */
  private hasPair(i: number, taker: number, coordinate: boolean): boolean {
    const { z, charge, settled } = this.g.atoms[i]!;
    if (charge || z === HYDROGEN || z === BORON) return charge < 0;
    const used = this.used(i, this.bonds(i).filter((k) => !this.stated(k)), new Set());
    const room = (VALENCE_LISTS[z]!.find((v) => v >= used) ?? used) - used;
    if (!FOUR_BONDS.has(z)) return room !== 1 || !(settled || HALOGENS.has(z));
    const held = new Set(this.bonds(taker).map((k) => this.other(k, taker)));
    const beside = this.bonds(i).filter((k) => held.has(this.other(k, i)));
    if (beside.length) return beside.some((k) => this.g.bonds[k]!.order !== "single");
    return settled ? room > 1 : this.carbene(i) || (coordinate && used === 2);
  }

  /** Bonds of any kind, and of kinds that molecules here do not have: single or coordinate to a metal, to boron and from hydrogen, by
   * what the other atom has to give, and between two metals single, or triple for a quadruple one. A hydrogen keeps one bond. */
  unstated(): void {
    const { atoms, bonds } = this.g;
    const unclear = bonds.flatMap((_, k) => (this.stated(k) ? [] : [k]));
    for (const k of unclear) {
      const bond = bonds[k]!;
      const contact = bond.order === "hydrogen" && this.metal(bond.a) === this.metal(bond.b);
      bond.gone ||= contact || [bond.a, bond.b].some((i) => atoms[i]!.z === HYDROGEN && this.bonds(i).length > 1);
    }
    const takes = (i: number) => (this.metal(i) ? 2 : atoms[i]!.z === BORON ? 1 : 0);
    for (const bond of unclear.map((k) => bonds[k]!).filter((b) => !b.gone)) {
      const coordinate = bond.order === "dative";
      const turned = takes(bond.a) > takes(bond.b) && !(coordinate && takes(bond.b)); // a metal can give boron a pair
      const [donor, taker] = turned ? [bond.b, bond.a] : [bond.a, bond.b];
      if (this.metal(donor)) {
        if (!coordinate) bond.order = bond.order === "quadruple" ? "triple" : "single";
      } else if (bond.order === "quadruple") continue;
      else if ([donor, taker].some((i) => atoms[i]!.z === HYDROGEN && !atoms[i]!.charge)) bond.order = "single";
      else if ((coordinate || takes(taker)) && this.hasPair(donor, taker, coordinate)) [bond.order, bond.turned] = ["dative", turned];
      else bond.order = takes(taker) ? "single" : "any";
    }
  }

  /** C=C and C≡C held side on, and rings held by all their atoms, have one electron pair less per bond. Where the hydrogens are not
   * stated no atom ever has a bond too many: there it is so for all that are bound to one metal three or more in a row. */
  sideOn(): void {
    const { atoms, bonds } = this.g;
    const bound = new Map<number, Set<number>>();
    const [full, free] = [new Set<number>(), new Set<number>()];
    atoms.forEach(({ z, charge, hydrogens, settled }, i) => {
      const metals = this.toMetals(i);
      if (z !== CARBON || !metals.length) return;
      bound.set(i, new Set(metals.map((k) => this.other(k, i))));
      let total = this.weight(this.bonds(i)) + hydrogens;
      if (!settled && !charge) {
        free.add(i);
        total = Math.max(total, 4 + metals.filter((k) => bonds[k]!.order === "dative").length); // its hydrogens fill the valence left
      }
      if (total + Math.abs(charge) > 4) full.add(i);
    });
    const held = bonds.filter(({ a, b, order, gone }) => {
      const common = [...(bound.get(a) ?? [])].filter((m) => bound.get(b)?.has(m));
      if (gone || !common.length || !["double", "triple", "aromatic"].includes(order)) return false;
      const beside = [a, b].flatMap((i) => this.bonds(i).map((k) => this.other(k, i))).filter((n) => n !== a && n !== b);
      return [a, b].every((i) => full.has(i)) || ([a, b].every((i) => full.has(i) || free.has(i)) && beside.some((n) => common.some((m) => bound.get(n)?.has(m))));
    });
    for (const b of held) b.order = b.order === "triple" ? "double" : "single";
    for (const i of new Set(held.flatMap((b) => [b.a, b.b]))) for (const k of this.toMetals(i)) bonds[k]!.order = "single";
  }

  /**
   * M-C≡O, however its charges are written, becomes M=C=O, M-C≡N-R becomes M=C=N-R, and M-N≡O becomes M-N=O. On a metal of the
   * main groups, which has no d electrons to give back, the first two stay as they are.
   */
  carbonyls(): void {
    const { atoms, bonds } = this.g;
    const ends: Record<string, number> = { "6 7": 2, "6 8": 1, "7 8": 1 };
    for (const bond of bonds) {
      const [inner, outer] = [bond.a, bond.b].sort((p, q) => atoms[p]!.z - atoms[q]!.z) as [number, number];
      const [p, q] = [atoms[inner]!, atoms[outer]!];
      const bound = this.toMetals(inner);
      if (bond.order !== "triple" || !bound.length || this.bonds(outer).length !== ends[`${p.z} ${q.z}`]) continue;
      const nitrosyl = p.z === NITROGEN;
      if (!(p.charge === 0 && q.charge === 0) && !(p.charge === (nitrosyl ? 0 : -1) && q.charge === 1)) continue;
      const metal = atoms[this.other(bound[0]!, inner)]!;
      if (!nitrosyl && bound.length === 1 && MAIN_GROUP_METALS.has(metal.z)) {
        bonds[bound[0]!]!.order = "single";
        metal.charge += p.charge + q.charge - 1;
        [p.charge, q.charge] = [0, 1];
        continue;
      }
      bond.order = "double";
      for (const k of bound) bonds[k]!.order = nitrosyl || bound.length > 1 ? "single" : "double";
      metal.charge += p.charge + q.charge; // M-N≡O⁺
      p.charge = q.charge = 0;
    }
  }

  lonePairs(): void {
    const { atoms, bonds } = this.g;
    const taken = new Map<number, number>(); // lone pairs each metal has been given
    const give = (donor: number, k: number) => {
      const metal = this.other(k, donor);
      bonds[k]!.order = "single";
      atoms[donor]!.charge += 1;
      atoms[metal]!.charge -= 1;
      taken.set(metal, (taken.get(metal) ?? 0) + 1);
    };
    bonds.forEach((b, k) => {
      if (b.gone || this.stated(k)) return;
      if (b.order === "dative") return give(b.turned ? b.b : b.a, k);
      const detail = `the bond between atoms ${Math.min(b.a, b.b) + 1} and ${Math.max(b.a, b.b) + 1} is neither single, double, triple nor aromatic`;
      throw new RpcFailure(CHEMISTRY_ERROR, `The structure is not chemically valid: ${detail}`, { code: "SANITIZE_FAILED", detail });
    });
    const plain = new Set<number>();
    atoms.forEach((atom, i) => {
      let { count, bonds: held } = this.beyondValence(i, plain);
      const shares = (atom.z === HYDROGEN || atom.z === CARBON) && atom.charge === 0;
      for (; count > 0; count--) {
        if (shares) { // a hydrogen or a methyl group between two metals keeps its bond to one of them
          const degree = (k: number) => this.bonds(this.other(k, i)).length;
          bonds[[...held].sort((p, q) => degree(q) - degree(p) || q - p)[0]!]!.gone = true;
          held = this.beyondValence(i, plain).bonds;
        } else { // the bridging halides of Al₂Cl₆: one lone pair for each metal
          const least = [...held].sort((p, q) => (taken.get(this.other(p, i)) ?? 0) - (taken.get(this.other(q, i)) ?? 0) || p - q)[0]!;
          held = held.filter((k) => k !== least);
          give(i, least);
        }
      }
    });
  }
}

/** How many of an atom's single bonds to metals (or to a full boron) its valence has no room for, and all of those bonds. */
export const beyondValence = (g: DonorGraph, i: number) => new Rules(g).beyondValence(i);

/** Puts a structure's bonds to metals as molecules here hold them, in place; false where it has nothing they apply to. */
export function state(g: DonorGraph): boolean {
  const rules = new Rules(g);
  const changed = [rules.halfDrawn(), rules.oxides()].includes(true);
  if (!g.atoms.some(({ z }) => z === BORON || isMetal(SYMBOLS[z]!)) && g.bonds.every((_, k) => rules.stated(k))) return changed;
  rules.unstated();
  rules.sideOn();
  rules.carbonyls();
  rules.lonePairs();
  return true;
}

const SYMBOL_ORDER: Record<string, Order> = { "-": "single", "/": "single", "\\": "single", "=": "double", "#": "triple", ":": "aromatic", "$": "quadruple", "->": "dative", "~": "any" };

/** A SMILES with its bonds to metals as molecules here hold them. */
export function stateSmiles(text: string): string {
  const smiles = readSmiles(text);
  if (!smiles || smiles.bonds.some((b) => b.symbol && !SYMBOL_ORDER[b.symbol])) return text;
  const z = smiles.atoms.map((a) => (a.symbol.startsWith("#") ? Number(a.symbol.slice(1)) : (atomicNumber(a.symbol[0]!.toUpperCase() + a.symbol.slice(1)) ?? 0)));
  const given = smiles.bonds.map((b): Order => SYMBOL_ORDER[b.symbol] ?? (isAromatic(smiles.atoms[b.a]!) && isAromatic(smiles.atoms[b.b]!) ? "aromatic" : "single"));
  const g: DonorGraph = {
    atoms: smiles.atoms.map((a, i) => ({ z: z[i]!, charge: a.charge, hydrogens: a.hydrogens, settled: a.bracket, open: a.bracket })),
    bonds: smiles.bonds.map(({ a, b }, k) => ({ a, b, order: given[k]! })),
  };
  if (!state(g)) return text;
  const { tokens } = smiles;
  const left = g.bonds.filter((b) => !b.gone);
  const molecule = {
    atoms: smiles.atoms.map((a, i) => ({ i, el: SYMBOLS[z[i]!]!, charge: g.atoms[i]!.charge, hCount: a.bracket ? a.hydrogens : null })),
    bonds: left.map(({ a, b, order }) => ({ a, b, order })),
  } as Molecule;
  const aromatic = new Set(left.filter((b) => b.order === "aromatic").flatMap((b) => [b.a, b.b]));
  smiles.atoms.forEach((atom, i) => {
    const flat = isAromatic(atom) && !aromatic.has(i);
    const { charge, radical } = g.atoms[i]!;
    if (atom.charge === charge && !flat && !radical) return;
    if (flat) atom.symbol = atom.symbol[0]!.toUpperCase() + atom.symbol.slice(1);
    const plain = !atom.bracket && atom.charge === charge && !radical;
    atom.hydrogens = atom.bracket ? atom.hydrogens : radical ? 0 : implicitHydrogens(molecule, i);
    atom.charge = charge;
    tokens[atom.token] = plain ? atom.symbol : bracketed(atom);
  });
  smiles.bonds.forEach((bond, k) => {
    const { order } = g.bonds[k]!;
    if (order === given[k]) return;
    for (const place of bond.places) tokens[place] = "";
    const both = isAromatic(smiles.atoms[bond.a]!) && isAromatic(smiles.atoms[bond.b]!);
    tokens[bond.places[0]!] = order === "double" ? "=" : order === "triple" ? "#" : both ? "-" : "";
  });
  return without(smiles, smiles.bonds.filter((_, k) => g.bonds[k]!.gone));
}
