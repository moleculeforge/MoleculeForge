/** Structures the end-to-end tests open as files or draw by hand, and how they do it. */
import { expect, type FileChooser, type Page } from "@playwright/test";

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

type Point = { x: number; y: number };

/** Where atom `i` is drawn in the 2D sketch. */
async function inSketch(page: Page, i: number): Promise<Point> {
  const box = (await page.getByTestId(`atom-2d-${i}`).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Whether the sketch has atoms `a` and `d` on the same side of the bond from `b` to `c`. */
async function drawnAs(page: Page, atoms: [number, number, number, number]): Promise<"cis" | "trans"> {
  const [a, b, c, d] = (await Promise.all(atoms.map((i) => inSketch(page, i)))) as [Point, Point, Point, Point];
  const side = (p: Point) => Math.sign((c.x - b.x) * (p.y - b.y) - (c.y - b.y) * (p.x - b.x));
  return side(a) === side(d) ? "cis" : "trans";
}

/**
 * Draw but-2-ene at a person's pace, live physics relaxing the structure between the steps, then turn its double bond in 3D: the
 * structure is the isomer that is drawn, and the sketch shows the one that it is turned to. (Up to 1.0.1 the trans isomer drawn
 * became cis, and the sketch went on showing it as trans.)
 */
export async function drawAndTurnButene(page: Page): Promise<void> {
  const pause = () => page.waitForTimeout(900);
  const smiles = page.getByTestId("molecule-smiles");
  const names = { trans: "C/C=C/C", cis: "C/C=C\\C" };
  const steps = { trans: [[52, -30], [52, 30], [52, -30]], cis: [[30, -52], [60, 0], [30, 52]] } as const;
  for (const shape of ["trans", "cis"] as const) {
    const box = (await page.getByTestId("sketch-2d").boundingBox())!;
    await page.keyboard.press("c");
    await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.5);
    await pause();
    for (const [k, [dx, dy]] of steps[shape].entries()) {
      const from = await inSketch(page, k);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + dx / 2, from.y + dy / 2, { steps: 4 });
      await page.mouse.move(from.x + dx, from.y + dy, { steps: 4 });
      await page.mouse.up();
      await expect(page.getByTestId(`atom-2d-${k + 1}`)).toBeVisible();
      await pause();
    }
    await expect(page.getByTestId("formula")).toHaveText("C4H10");
    const [b, c] = [await inSketch(page, 1), await inSketch(page, 2)];
    await page.keyboard.press("b");
    await page.mouse.click((b.x + c.x) / 2, (b.y + c.y) / 2);
    await expect(page.getByTestId("formula")).toHaveText("C4H8");
    await pause();
    await expect(smiles).toHaveValue(names[shape]);
    expect(await drawnAs(page, [0, 1, 2, 3])).toBe(shape);

    const other = shape === "trans" ? "cis" : "trans";
    await page.keyboard.press("m");
    for (const i of [0, 1, 2, 3]) {
      const at = await inSketch(page, i);
      await page.mouse.click(at.x, at.y);
    }
    await page.getByTestId("geometry-value").fill(other === "cis" ? "0" : "180");
    await page.getByTestId("geometry-set").click();
    await expect(smiles).toHaveValue(names[other]);
    expect(await drawnAs(page, [0, 1, 2, 3])).toBe(other);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+z");
    await expect(smiles).toHaveValue(names[shape]);
    expect(await drawnAs(page, [0, 1, 2, 3])).toBe(shape);
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill("New molecule");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("atom-2d-0")).toHaveCount(0);
  }
}
