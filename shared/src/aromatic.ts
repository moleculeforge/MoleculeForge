/**
 * Kekulé structures, delocalisation and Hückel aromaticity.
 *
 * Two Kekulé drawings of one molecule differ only along alternating cycles, so marking every bond
 * that lies on such a cycle as "delocalised" gives the same marks whichever drawing was made. That
 * is what makes the canonical hash independent of where the double bonds were put (benzene, but
 * also porphyrins, whose metal-bound nitrogens share their charges the same way).
 */
import { elementByZ } from "./chemistryConstants.ts";
import { type Mol, bondOrderSum, neighbors, other } from "./graph.ts";
import type { RingInfo } from "./rings.ts";

/** Upper bound on search steps, so a hostile graph cannot stall the server. */
const STEP_BUDGET = 60_000;

/** Turn bonds drawn as aromatic (order 1.5) into alternating single and double bonds. */
export function kekulize(mol: Mol, aromatic: ReadonlySet<number>): boolean {
  if (aromatic.size === 0) return true;
  const at = new Map<number, number[]>();
  for (const i of aromatic) {
    for (const atom of [mol.bonds[i]!.a, mol.bonds[i]!.b]) at.set(atom, [...(at.get(atom) ?? []), i]);
  }
  // Aromatic bonds count 1 here; the atom needs a double bond when one more bond completes its valence.
  const needs = new Set<number>();
  for (const atom of at.keys()) {
    const { z, charge, coordinate } = mol.atoms[atom]!;
    const allowed = elementByZ(z)?.valence[charge] ?? [];
    const sigma = bondOrderSum(mol, atom);
    if (allowed.includes(sigma)) continue;
    if (allowed.includes(sigma + 1)) needs.add(atom);
    else if (coordinate.length === 0) return false;
  }
  let steps = 0;
  const matched = new Map<number, number>();
  const solve = (): boolean => {
    if (++steps > STEP_BUDGET) return false;
    let pick = -1;
    let options: number[] = [];
    for (const atom of needs) {
      if (matched.has(atom)) continue;
      const open = at.get(atom)!.filter((i) => {
        const to = other(mol.bonds[i]!, atom);
        return needs.has(to) && !matched.has(to);
      });
      if (pick < 0 || open.length < options.length) {
        pick = atom;
        options = open;
      }
      if (options.length === 0) return false;
      if (options.length === 1) break;
    }
    if (pick < 0) return true;
    for (const i of options) {
      const to = other(mol.bonds[i]!, pick);
      matched.set(pick, i);
      matched.set(to, i);
      if (solve()) return true;
      matched.delete(pick);
      matched.delete(to);
    }
    return false;
  };
  if (!solve()) return false;
  for (const i of matched.values()) mol.bonds[i]!.order = 2;
  return true;
}

/** Mark every ring bond on an alternating cycle. */
export function markDelocalized(mol: Mol, info: RingInfo): void {
  const n = mol.atoms.length;
  const inRing = (i: number) => info.smallest[i]! > 0 && mol.bonds[i]!.kind === "covalent" && mol.bonds[i]!.order < 3;
  const partner = new Int32Array(n).fill(-1);
  const partnerBond = new Int32Array(n).fill(-1);
  mol.bonds.forEach((b, i) => {
    if (inRing(i) && b.order === 2) {
      partner[b.a] = b.b;
      partner[b.b] = b.a;
      partnerBond[b.a] = partnerBond[b.b] = i;
    }
  });
  const edges: { to: number; bond: number }[][] = Array.from({ length: n }, () => []);
  mol.bonds.forEach((b, i) => {
    if (!inRing(i)) return;
    edges[b.a]!.push({ to: b.b, bond: i });
    edges[b.b]!.push({ to: b.a, bond: i });
  });
  // Nitrogens bound to the same metal can trade the role of "pyrrole" and "imine" nitrogen: give the
  // unmatched ones a virtual partner that any of them could use instead.
  const virtual: number[] = [];
  mol.atoms.forEach((atom, metal) => {
    const donors = atom.coordinate.map((i) => other(mol.bonds[i]!, metal)).filter((d) => mol.atoms[d]!.z === 7 && edges[d]!.length > 0);
    const donorSet = [...new Set(donors)];
    if (elementByZ(atom.z)?.coordination.length === 0 || donorSet.length < 2) return;
    for (const exposed of donorSet.filter((d) => partner[d] === -1)) {
      const node = n + virtual.length;
      virtual.push(exposed);
      edges.push(donorSet.map((d) => ({ to: d, bond: -1 })));
      for (const d of donorSet) edges[d]!.push({ to: node, bond: -1 });
    }
  });
  const mate = [...partner];
  const mateBond = [...partnerBond];
  virtual.forEach((exposed, k) => {
    mate[n + k] = exposed;
    mate[exposed] = n + k;
    mateBond[n + k] = -1;
  });

  let steps = 0;
  const onPath = new Uint8Array(mate.length);
  /** Extend an alternating path that has just crossed a double bond into `at`, looking for `goal`. */
  const extend = (at: number, goal: number, trail: number[]): boolean => {
    if (++steps > STEP_BUDGET) return false;
    for (const { to, bond } of edges[at]!) {
      if (to === mate[at]) continue;
      if (to === goal) {
        for (const i of [...trail, bond]) if (i >= 0) mol.bonds[i]!.delocalized = true;
        return true;
      }
      if (onPath[to] || mate[to] === -1 || onPath[mate[to]!]) continue;
      const next = mate[to]!;
      onPath[to] = onPath[next] = 1;
      const found = extend(next, goal, [...trail, bond, mateBond[to]!]);
      onPath[to] = onPath[next] = 0;
      if (found) return true;
    }
    return false;
  };
  mol.bonds.forEach((b, i) => {
    if (!inRing(i) || b.delocalized || steps > STEP_BUDGET) return;
    if (b.order === 2) {
      onPath[b.a] = onPath[b.b] = 1;
      extend(b.b, b.a, [i]);
      onPath[b.a] = onPath[b.b] = 0;
      return;
    }
    // Single bond a–b: the cycle leaves through b's double bond and comes back through a's.
    const [afterB, beforeA] = [mate[b.b]!, mate[b.a]!];
    if (afterB < 0 || beforeA < 0) return;
    onPath[b.a] = onPath[b.b] = onPath[afterB] = 1;
    if (extend(afterB, beforeA, [i, mateBond[b.b]!]) && mateBond[b.a]! >= 0) mol.bonds[mateBond[b.a]!]!.delocalized = true;
    onPath[b.a] = onPath[b.b] = onPath[afterB] = 0;
  });
}

/** Oxygens (or sulfurs) that share a charge on one centre are equivalent: carboxylate, nitro, sulfate, phosphate. */
export function markOxoResonance(mol: Mol): void {
  mol.atoms.forEach((centre) => {
    for (const z of [8, 16]) {
      const terminal = centre.covalent.filter((i) => {
        const b = mol.bonds[i]!;
        const end = mol.atoms[b.a] === centre ? b.b : b.a;
        return mol.atoms[end]!.z === z && mol.atoms[end]!.covalent.length === 1;
      });
      const end = (i: number) => mol.atoms[mol.atoms[mol.bonds[i]!.a] === centre ? mol.bonds[i]!.b : mol.bonds[i]!.a]!;
      const double = terminal.filter((i) => mol.bonds[i]!.order === 2 && end(i).charge === 0);
      const minus = terminal.filter((i) => mol.bonds[i]!.order === 1 && end(i).charge === -1);
      if (double.length && minus.length) for (const i of [...double, ...minus]) mol.bonds[i]!.oxo = true;
    }
  });
}

/** Electrons an atom gives to a ring's π system, or null when it cannot take part. */
function piElectrons(mol: Mol, atom: number, system: ReadonlySet<number>): number | null {
  const { z, charge, covalent, coordinate } = mol.atoms[atom]!;
  const double = covalent.filter((i) => mol.bonds[i]!.order === 2);
  if (covalent.some((i) => mol.bonds[i]!.order === 3) || double.length > 1) return null;
  if (double.length === 1) {
    const partner = other(mol.bonds[double[0]!]!, atom);
    if (system.has(partner)) return 1;
    return z === 6 && [7, 8, 16].includes(mol.atoms[partner]!.z) ? 0 : null;
  }
  const degree = covalent.length;
  if (z === 6) return charge === -1 && degree === 3 ? 2 : charge === 1 && degree === 3 ? 0 : null;
  if (z === 7) return (charge === 0 && degree === 3) || (charge === -1 && degree === 2) || (coordinate.length > 0 && degree === 2) ? 2 : null;
  if (z === 8 || z === 16) return charge === 0 && degree === 2 ? 2 : null;
  if (z === 5) return degree === 3 ? 0 : null;
  return null;
}

/** Largest fused system searched ring by ring combination. */
const MAX_FUSED = 9;

/** Rings of the SSSR that belong to a Hückel aromatic (4n+2) system. */
export function aromaticRings(mol: Mol, info: RingInfo): boolean[] {
  const { rings, ringBonds } = info;
  const flags = rings.map(() => false);
  const system = new Set(rings.flat());
  const electrons = new Map<number, number | null>();
  for (const atom of system) electrons.set(atom, piElectrons(mol, atom, system));
  const usable = rings.map((ring) => ring.length <= 20 && ring.every((a) => electrons.get(a) !== null));
  const huckel = (members: number[]): boolean => {
    // Only the perimeter counts: bonds shared by two rings of the union are inside it.
    const uses = new Map<number, number>();
    for (const r of members) for (const b of ringBonds[r]!) uses.set(b, (uses.get(b) ?? 0) + 1);
    const perimeter = new Set<number>();
    for (const [b, count] of uses) {
      if (count === 1) {
        perimeter.add(mol.bonds[b]!.a);
        perimeter.add(mol.bonds[b]!.b);
      }
    }
    const sum = [...perimeter].reduce((s, a) => s + (electrons.get(a) ?? 0), 0);
    return sum % 4 === 2;
  };
  rings.forEach((_ring, i) => {
    if (usable[i] && huckel([i])) flags[i] = true;
  });
  const fused = (x: number, y: number) => ringBonds[x]!.some((b) => ringBonds[y]!.includes(b));
  const adjacent = rings.map((_r, i) => rings.map((_s, j) => j).filter((j) => j !== i && usable[i] && usable[j] && fused(i, j)));
  // Grow connected unions of fused rings (azulene, porphyrins) that contain a ring not yet explained.
  const seen = new Set<string>();
  const grow = (members: number[]): void => {
    if (seen.size > 4000) return;
    const key = [...members].sort((x, y) => x - y).join(",");
    if (seen.has(key)) return;
    seen.add(key);
    if (members.length > 1 && huckel(members)) for (const r of members) flags[r] = true;
    if (members.length >= MAX_FUSED) return;
    for (const next of new Set(members.flatMap((r) => adjacent[r]!))) if (!members.includes(next)) grow([...members, next]);
  };
  rings.forEach((_r, i) => {
    if (usable[i] && !flags[i]) grow([i]);
  });
  return flags;
}

/** True when a lone pair on the atom is spread into a neighbouring π bond, which flattens it (amides, anilines, pyrroles). */
export function lonePairDelocalized(mol: Mol, atom: number): boolean {
  const { z, charge } = mol.atoms[atom]!;
  if (charge > 0 || (z !== 7 && z !== 8)) return false;
  if (mol.atoms[atom]!.covalent.some((i) => mol.bonds[i]!.order > 1)) return false;
  return neighbors(mol, atom).some((n) => mol.atoms[n]!.covalent.some((i) => mol.bonds[i]!.order >= 2 && other(mol.bonds[i]!, n) !== atom));
}
