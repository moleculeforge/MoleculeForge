/** Structures the end-to-end tests open as files, and how they open them. */
import type { FileChooser, Page } from "@playwright/test";

/**
 * Open `file` with Ctrl+O. Playwright intercepts the file chooser only while a listener waits for it, and
 * turns interception on without waiting for the browser: a key press sent straight after can reach the page
 * first, and headless Chromium then cancels the chooser the page opens, which leaves the test waiting until
 * it times out (seen about once in 160 tries). A round trip to the page in between lets interception reach
 * the browser first.
 */
export async function openFile(page: Page, file: Parameters<FileChooser["setFiles"]>[0]): Promise<void> {
  const chooser = page.waitForEvent("filechooser");
  await page.evaluate(() => undefined);
  await page.keyboard.press("Control+o");
  await (await chooser).setFiles(file);
}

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
