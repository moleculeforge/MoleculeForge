/** Structures the end-to-end tests open as files. */

/** A box of water molecules as PDB text (O–H 0.9572 Å, H–O–H 104.52°, 3.1 Å grid). */
export function waterBox(count: number): string {
  const lines: string[] = [];
  const side = Math.ceil(Math.cbrt(count));
  const angle = (104.52 * Math.PI) / 180;
  const fmt = (v: number) => v.toFixed(3).padStart(8);
  let serial = 0;
  const conect: string[] = [];
  for (let n = 0; n < count; n++) {
    const [x, y, z] = [(n % side) * 3.1, (Math.floor(n / side) % side) * 3.1, Math.floor(n / side / side) * 3.1];
    const atoms: [string, string, number, number, number][] = [
      [" O  ", "O", x, y, z],
      [" H1 ", "H", x + 0.9572, y, z],
      [" H2 ", "H", x + 0.9572 * Math.cos(angle), y + 0.9572 * Math.sin(angle), z],
    ];
    const first = serial + 1;
    for (const [name, el, ax, ay, az] of atoms) {
      serial += 1;
      lines.push(`HETATM${String(serial).padStart(5)} ${name} HOH A${String(n + 1).padStart(4)}    ${fmt(ax)}${fmt(ay)}${fmt(az)}  1.00  0.00          ${el.padStart(2)}`);
    }
    conect.push(`CONECT${String(first).padStart(5)}${String(first + 1).padStart(5)}${String(first + 2).padStart(5)}`);
  }
  return [...lines, ...conect, "END", ""].join("\n");
}
