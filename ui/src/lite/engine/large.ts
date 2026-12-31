/** Refusing structures whose rings RDKit would use up the memory over, as compute/mfcompute/chem/large.py does. */
import { CHEMISTRY_ERROR, RpcFailure } from "./errors";

/** The most rings and atoms of a network of rings, in which each shares atoms with others: a sheet of graphene of 2,000 atoms, a
 * diamond of 1,200. To find the smallest rings of such a one takes RDKit's web build 4 s and 600 MB, of one twice as large 2 GB,
 * and it never gives memory back. The fewer number is for networks with over eight bonds for each atom, more than solid metals
 * have: sixty atoms bonded to forty others each took the 4 GB there are. The desktop takes more of both (large.py). */
export const MOST_RINGS = 1_000;
const MOST_DENSE_RINGS = 300;
const LARGEST_NETWORK = 10_000;

/** How many atoms and bonds each network of rings has: what stays together where every bond that is in no ring is cut (Tarjan). */
function networks(atoms: number, bonds: readonly { a: number; b: number }[]): [number, number][] {
  const near: number[][] = Array.from({ length: atoms }, () => []);
  for (const { a, b } of bonds) {
    near[a]?.push(b);
    near[b]?.push(a);
  }
  const out: [number, number][] = [];
  const seen = new Int32Array(atoms).fill(-1); // when each atom is come to,
  const back = new Int32Array(atoms); // and the first of those that it leads back to
  const network = new Int32Array(atoms).fill(-1);
  let count = 0;
  for (let start = 0; start < atoms; start++) {
    if (seen[start]! >= 0) continue;
    const open = [start];
    const way = [{ atom: start, before: -1, next: 0 }];
    seen[start] = back[start] = count++;
    while (way.length) {
      const at = way.at(-1)!;
      const { atom, before } = at;
      const other = near[atom]![at.next++];
      if (other !== undefined) {
        if (seen[other]! < 0) {
          seen[other] = back[other] = count++;
          way.push({ atom: other, before: atom, next: 0 });
          open.push(other);
        } else if (other !== before) back[atom] = Math.min(back[atom]!, seen[other]!);
        continue;
      }
      way.pop();
      if (before >= 0) back[before] = Math.min(back[before]!, back[atom]!);
      if (back[atom] !== seen[atom]) continue; // something leads back past it
      const members = open.splice(open.lastIndexOf(atom));
      for (const i of members) network[i] = atom;
      out.push([members.length, members.reduce((sum, i) => sum + near[i]!.filter((k) => network[k] === atom).length, 0) / 2]);
    }
  }
  return out;
}

export function refuseNetworks(atoms: number, bonds: readonly { a: number; b: number }[]): void {
  if (bonds.length <= MOST_DENSE_RINGS) return;
  for (const [atomCount, joined] of networks(atoms, bonds)) {
    const rings = joined - atomCount + 1;
    const limit = joined > 8 * atomCount ? MOST_DENSE_RINGS : MOST_RINGS;
    if (rings > limit || atomCount > LARGEST_NETWORK) {
      const [found, most] = [[atomCount, rings], [LARGEST_NETWORK, limit]].map((pair) => pair.map((n) => n.toLocaleString("en-US")));
      throw new RpcFailure(CHEMISTRY_ERROR, `${found![0]} atoms form one network of ${found![1]} rings; the most is ${most![0]} atoms and ${most![1]} rings`,
        { code: "TOO_MANY_RINGS", atomCount, rings, atomLimit: LARGEST_NETWORK, limit });
    }
  }
}
