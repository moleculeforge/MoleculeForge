import { expect, type Page, test } from "@playwright/test";
import { openFile } from "./structures";

/**
 * Audit loop 44: the molecule on the canvas is never lost without a way back. A new molecule, a file or a
 * library molecule replaces it as one undoable step, and it is there again when the app starts next time.
 */

async function start(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("moleculeforge.onboarding", "done-3d");
      localStorage.setItem("moleculeforge.locale", "en");
      localStorage.setItem("moleculeforge.theme", "light");
      localStorage.setItem("moleculeforge.canvasLayout", "split");
    } catch {
      /* storage unavailable: defaults apply */
    }
  });
  await page.goto("");
  await expect(page.getByTestId("engine-status")).toHaveClass(/success/, { timeout: 120_000 });
}

async function drawWater(page: Page): Promise<void> {
  const box = (await page.getByTestId("sketch-2d").boundingBox())!;
  const o = { x: box.x + box.width * 0.45, y: box.y + box.height * 0.45 };
  await page.keyboard.press("o");
  await page.mouse.click(o.x, o.y);
  await page.keyboard.press("h");
  for (const [dx, dy] of [[70, 0], [-45, 55]] as const) {
    await page.mouse.move(o.x, o.y);
    await page.mouse.down();
    await page.mouse.move(o.x + dx / 2, o.y + dy / 2, { steps: 4 });
    await page.mouse.move(o.x + dx, o.y + dy, { steps: 4 });
    await page.mouse.up();
  }
  await expect(page.getByTestId("formula")).toHaveText("H2O");
}

test("a new molecule, a file and a library molecule each replace the canvas as one undoable step", async ({ page }) => {
  await start(page);
  await drawWater(page);
  const formula = page.getByTestId("formula");

  // A new molecule, from the command palette.
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("New molecule");
  await page.keyboard.press("Enter");
  await expect(formula).toHaveText("—");
  await page.keyboard.press("Control+z");
  await expect(formula).toHaveText("H2O");

  // A file: undo brings the water back, redo the file.
  await openFile(page, { name: "neopentyl-alcohol.smi", mimeType: "text/plain", buffer: Buffer.from("CC(C)(C)CO neopentyl alcohol\n") });
  await expect(formula).toHaveText("C5H12O");
  await page.keyboard.press("Control+z");
  await expect(formula).toHaveText("H2O");
  await page.keyboard.press("Control+y");
  await expect(formula).toHaveText("C5H12O");

  // A library molecule: its notice offers the way back.
  await page.keyboard.press("Control+3");
  await page.getByTestId("library-search").fill("Benzene");
  await page.getByRole("button", { name: "Open Benzene", exact: true }).click();
  await expect(formula).toHaveText("C6H6");
  // The notice and its Undo must come (a click alone would wait as long as the test may run).
  const undo = page.getByTestId("toast-success").filter({ hasText: "Opened Benzene" }).getByRole("button", { name: "Undo" });
  await expect(undo).toBeVisible();
  await undo.click();
  await expect(formula).toHaveText("C5H12O");
});

test("the molecule on the canvas is there again the next time the app starts", async ({ page }) => {
  await start(page);
  await drawWater(page);
  await page.reload();
  await expect(page.getByTestId("engine-status")).toHaveClass(/success/, { timeout: 120_000 });
  await expect(page.getByTestId("formula")).toHaveText("H2O");
  // Still marked as not saved to the library, and checked once the engine is ready.
  await expect(page.getByRole("heading", { level: 1 })).toContainText("•");
  await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "valid");
  // A new molecule is kept too: the next start shows an empty canvas, not the water.
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("New molecule");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("formula")).toHaveText("—");
  await page.reload();
  await expect(page.getByTestId("engine-status")).toHaveClass(/success/, { timeout: 120_000 });
  await expect(page.getByTestId("formula")).toHaveText("—");
});
