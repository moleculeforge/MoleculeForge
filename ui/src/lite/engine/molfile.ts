/** The atoms, bonds and coordinates of an MDL molfile, read from its text. */
import type { Vec3 } from "./vectors";

interface MolfileAtom {
  el: string;
  x: number;
  y: number;
  z: number;
}

/** The fields of each entry of a V3000 file's atoms or bonds. A line that ends with a hyphen goes on in the next. */
function entries(lines: string[], part: "ATOM" | "BOND"): string[][] {
  const texts: string[] = [];
  let [inside, open] = [false, false];
  for (const line of lines) {
    if (!line.startsWith("M  V30 ")) continue;
    const text = line.slice(7).trim();
    if (text === `BEGIN ${part}`) inside = true;
    else if (text === `END ${part}`) inside = false;
    else if (inside) {
      const more = text.endsWith("-");
      const own = more ? text.slice(0, -1) : text;
      if (open) texts.push(`${texts.pop()!} ${own}`);
      else texts.push(own);
      open = more;
    }
  }
  return texts.map((text) => text.trim().split(/\s+/));
}

/** Atom symbols and coordinates from a molfile (V2000 or V3000), and whether they are three-dimensional: as RDKit has it, where
 * the second line says so or an atom is off the plane of the page, as many programs leave that line empty. */
export function molfileAtoms(block: string): { atoms: MolfileAtom[]; wedges: Map<string, number>; threeD: boolean } {
  const lines = block.split("\n");
  const threeD = () => /^3d$/i.test((lines[1] ?? "").slice(20, 22)) || atoms.some(({ z }) => Math.abs(z) > 1e-3);
  const atoms: MolfileAtom[] = [];
  const wedges = new Map(molfileBonds(block).flatMap(({ a, b, stereo }) => (stereo === 1 || stereo === 6 ? [[`${a}-${b}`, stereo] as const] : [])));
  const counts = lines[3] ?? "";
  if (counts.includes("V3000")) {
    for (const f of entries(lines, "ATOM")) atoms.push({ el: f[1]!, x: Number(f[2]), y: Number(f[3]), z: Number(f[4]) });
    return { atoms, wedges, threeD: threeD() };
  }
  const nAtoms = Number(counts.slice(0, 3));
  for (let i = 0; i < nAtoms; i++) {
    const line = lines[4 + i] ?? "";
    atoms.push({ x: Number(line.slice(0, 10)), y: Number(line.slice(10, 20)), z: Number(line.slice(20, 30)), el: line.slice(31, 34).trim() });
  }
  return { atoms, wedges, threeD: threeD() };
}

/** The bonds of a molfile: atoms, Kekulé type and wedge flag (1 wedge, 6 hash). */
export function molfileBonds(block: string): { a: number; b: number; type: number; stereo: number }[] {
  const lines = block.split("\n");
  const counts = lines[3] ?? "";
  const out: { a: number; b: number; type: number; stereo: number }[] = [];
  if (counts.includes("V3000")) {
    const place = new Map(entries(lines, "ATOM").map((f, i) => [Number(f[0]), i])); // atoms have any numbers there, each its own
    return entries(lines, "BOND").map((f) => {
      const wedge = f.find((field) => field.startsWith("CFG="));
      return { a: place.get(Number(f[2]))!, b: place.get(Number(f[3]))!, type: Number(f[1]), stereo: wedge === "CFG=1" ? 1 : wedge === "CFG=3" ? 6 : 0 };
    });
  }
  const nAtoms = Number(counts.slice(0, 3));
  const nBonds = Number(counts.slice(3, 6));
  for (let i = 0; i < nBonds; i++) {
    const line = lines[4 + nAtoms + i] ?? "";
    out.push({ a: Number(line.slice(0, 3)) - 1, b: Number(line.slice(3, 6)) - 1, type: Number(line.slice(6, 9)), stereo: Number(line.slice(9, 12)) || 0 });
  }
  return out;
}

/** Replace the coordinates in an RDKit-written molfile. */
export function setMolfileCoords(block: string, coords: Vec3[], dimension: "2D" | "3D" = "3D"): string {
  const lines = block.split("\n");
  lines[1] = (lines[1] ?? "").padEnd(22).slice(0, 20) + dimension + (lines[1] ?? "").slice(22);
  if ((lines[3] ?? "").includes("V3000")) {
    let inAtoms = false;
    return lines
      .map((line) => {
        if (line.startsWith("M  V30 BEGIN ATOM")) inAtoms = true;
        else if (line.startsWith("M  V30 END ATOM")) inAtoms = false;
        else if (inAtoms && line.startsWith("M  V30 ")) {
          const f = line.slice(7).trim().split(/\s+/);
          const [x, y, z] = coords[Number(f[0]) - 1]!;
          f.splice(2, 3, x.toFixed(4), y.toFixed(4), z.toFixed(4));
          return `M  V30 ${f.join(" ")}`;
        }
        return line;
      })
      .join("\n");
  }
  const nAtoms = Number((lines[3] ?? "").slice(0, 3));
  for (let i = 0; i < nAtoms; i++) {
    const line = lines[4 + i] ?? "";
    const [x, y, z] = coords[i]!;
    lines[4 + i] = x.toFixed(4).padStart(10) + y.toFixed(4).padStart(10) + z.toFixed(4).padStart(10) + line.slice(30);
  }
  return lines.join("\n");
}
