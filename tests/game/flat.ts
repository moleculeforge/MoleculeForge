/** How flat a relaxed molecule is. */
import { analyze } from "../../shared/src/canonical.ts";
import { type Snapshot, dot, neighbors, scale, sub, unit } from "../../shared/src/graph.ts";

/** The largest angle, in degrees, between a double or aromatic bond's outer atoms and one common plane: 0 when every such bond is flat. */
export function twistOf(s: Snapshot): number {
  const { mol } = analyze(s);
  return Math.max(0, ...mol.bonds.flatMap((bond) => {
    if (bond.kind !== "covalent" || (bond.order !== 2 && !bond.delocalized)) return [];
    const at = (i: number) => mol.atoms[i]!.pos;
    const axis = unit(sub(at(bond.b), at(bond.a)));
    const aside = (end: number, far: number) => neighbors(mol, end).filter((i) => i !== far).map((i) => {
      const v = sub(at(i), at(end));
      return unit(sub(v, scale(axis, dot(v, axis))));
    });
    const [left, right] = [aside(bond.a, bond.b), aside(bond.b, bond.a)];
    // Sulfur's and phosphorus' double bonds have three more neighbours, which cannot all lie in one plane.
    if (left.length > 2 || right.length > 2) return [];
    return left.flatMap((u) => right.map((v) => (Math.acos(Math.min(1, Math.abs(dot(u, v)))) * 180) / Math.PI));
  }));
}
