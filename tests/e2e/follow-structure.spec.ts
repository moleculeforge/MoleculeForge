import { expect, type Page, test } from "@playwright/test";
import { drawAndTurnButene } from "./structures";

/**
 * Audit loop 43: what is shown for a structure is that structure's, and jobs left running while another view
 * is open can still be followed and cancelled.
 */

async function start(page: Page): Promise<string[]> {
  const sent: string[] = [];
  page.on("websocket", (ws) => ws.on("framesent", (f) => sent.push(String(f.payload))));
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
  return sent;
}

/** Click at a point of the 2D sketch, given as fractions of its size. */
async function sketchPoint(page: Page): Promise<{ x: number; y: number }> {
  const box = (await page.getByTestId("sketch-2d").boundingBox())!;
  return { x: box.x + box.width * 0.45, y: box.y + box.height * 0.45 };
}

async function drawWater(page: Page): Promise<void> {
  const o = await sketchPoint(page);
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

const cancels = (sent: string[]) => sent.filter((s) => s.includes('"job.cancel"')).length;

test("undo shows the hydrogens of the structure it brings back", async ({ page }) => {
  await start(page);
  const sketch = page.getByTestId("sketch-2d");
  const n = await sketchPoint(page);
  await page.keyboard.press("n");
  await page.mouse.click(n.x, n.y);
  await expect(sketch).toContainText("NH3");
  await page.keyboard.press("q");
  await page.mouse.click(n.x, n.y);
  await expect(page.getByTestId("formula")).toHaveText("H4N+");
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("formula")).toHaveText("H3N");
  // Before loop 43 the nitrogen was drawn with the hydrogens of the structure before the undo: here none.
  await expect(sketch).toContainText("NH3");
});

test("a double bond is built as it is drawn, and drawn as it is turned in 3D", async ({ page }) => {
  await start(page);
  await drawAndTurnButene(page);
});

test("a simulation left running while another view is open can be followed and cancelled", async ({ page }) => {
  const sent = await start(page);
  await drawWater(page);
  await page.keyboard.press("Control+4");
  await page.getByRole("radio", { name: "Dynamics" }).click();
  await page.locator("#md-steps").fill("1000000");
  await page.getByRole("button", { name: "Run" }).click();
  const detail = page.getByTestId("sim-progress-detail");
  await expect(detail).toBeVisible();
  await page.keyboard.press("Control+1");
  await expect(page.getByTestId("sketch-2d")).toBeVisible();
  await page.keyboard.press("Control+4");
  // Before loop 43 the job ran on unseen, with no way to cancel it, and its result was thrown away.
  await expect(detail).toBeVisible();
  const before = cancels(sent);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect.poll(() => cancels(sent)).toBe(before + 1);
  await expect(page.getByRole("button", { name: "Run" })).toBeVisible({ timeout: 60_000 });
});

test("a simulation's results are shown for the structure computed, and again once it is back", async ({ page }) => {
  await start(page);
  await drawWater(page);
  await page.keyboard.press("Control+4");
  await page.getByRole("radio", { name: "Fast" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  const mw = page.getByTestId("prop-molecularWeight");
  await expect(mw).toContainText("18.015", { timeout: 300_000 });
  // A carbon (methane) joins the water: the results are water's, not this structure's.
  await page.keyboard.press("Control+1");
  const box = (await page.getByTestId("sketch-2d").boundingBox())!;
  await page.keyboard.press("c");
  await page.mouse.click(box.x + box.width * 0.1, box.y + box.height * 0.12);
  await expect(page.getByTestId("formula")).toHaveText("CH6O");
  await page.keyboard.press("Control+4");
  await expect(page.getByRole("button", { name: "Run" })).toBeVisible();
  await expect(mw).toHaveCount(0);
  // Undo brings water back, and with it the results computed for it.
  await page.keyboard.press("Control+1");
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("formula")).toHaveText("H2O");
  await page.keyboard.press("Control+4");
  await expect(mw).toContainText("18.015");
});

test("a quantum calculation left running while another view is open can still be cancelled", async ({ page }) => {
  const sent = await start(page);
  await drawWater(page);
  await page.getByTestId("repair-button").click();
  await expect(page.getByTestId("repair-report")).toBeVisible({ timeout: 180_000 });
  await page.getByRole("button", { name: "Done" }).click();
  await page.keyboard.press("Control+5");
  await expect(page.getByTestId("quantum-setup")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("radio", { name: "Optimise" }).click();
  await page.getByTestId("qc-method").selectOption("B3LYP");
  await page.getByTestId("qc-basis").selectOption("def2-TZVP");
  await page.getByRole("switch", { name: "Vibrational frequencies and thermochemistry" }).click();
  await page.getByTestId("qc-run").click();
  await expect(page.getByTestId("qc-cancel")).toBeVisible();
  await page.keyboard.press("Control+1");
  await expect(page.getByTestId("sketch-2d")).toBeVisible();
  await page.keyboard.press("Control+5");
  const before = cancels(sent);
  await page.getByTestId("qc-cancel").click();
  // Before loop 43 the button no longer reached the calculation, which ran on, possibly for hours.
  await expect.poll(() => cancels(sent)).toBe(before + 1);
  await expect(page.getByTestId("qc-run")).toBeVisible({ timeout: 60_000 });
});
