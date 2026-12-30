import { expect, type Page, test } from "@playwright/test";
import { openFile } from "./structures";

/**
 * Audit loop 46: numbers typed and numbers written, in every language. The number fields were the browser's own:
 * Chromium (the Windows app) read them in the system's format, so on an English system "298,15" became 29815; bound to
 * the number itself, an emptied field showed 0 and ran a simulation with it ("Invalid params", in English), and
 * selecting 1 and typing 0.98 gave 1.98. Problem messages wrote "2.5 Å" in German.
 */

async function start(page: Page, locale: string): Promise<string[]> {
  const sent: string[] = [];
  page.on("websocket", (ws) => ws.on("framesent", (f) => sent.push(String(f.payload))));
  await page.addInitScript((lng) => {
    try {
      localStorage.setItem("moleculeforge.onboarding", "done-3d");
      localStorage.setItem("moleculeforge.locale", lng);
      localStorage.setItem("moleculeforge.theme", "light");
      localStorage.setItem("moleculeforge.canvasLayout", "split");
    } catch {
      /* storage unavailable: defaults apply */
    }
  }, locale);
  await page.goto("");
  await expect(page.getByTestId("engine-status")).toHaveClass(/success/, { timeout: 120_000 });
  return sent;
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

/** Select what a field holds and type over it key by key, as a person does. */
async function typeOver(page: Page, selector: string, text: string): Promise<void> {
  await page.locator(selector).click();
  await page.keyboard.press("Control+A");
  if (text) await page.keyboard.type(text, { delay: 20 });
  else await page.keyboard.press("Backspace");
}

/** The parameters of the last request for `method` sent to the engine. */
function lastParams(sent: string[], method: string): Record<string, unknown> | undefined {
  for (const frame of [...sent].reverse()) {
    try {
      const message = JSON.parse(frame) as { method?: string; params?: Record<string, unknown> };
      if (message.method === method) return message.params;
    } catch {
      /* not a JSON message */
    }
  }
  return undefined;
}

test("German dynamics settings take a decimal comma, and an emptied field neither shows 0 nor runs with it", async ({ page }) => {
  const sent = await start(page, "de");
  await drawWater(page);
  await page.keyboard.press("Control+4");
  await page.getByRole("radio", { name: "Dynamik" }).click();
  const temperature = page.locator("#md-t");
  await expect(temperature).toHaveValue("300");
  await typeOver(page, "#md-t", "");
  await expect(temperature).toHaveValue("");
  await expect(temperature).toHaveAttribute("aria-invalid", "true");
  await page.keyboard.press("Tab");
  await expect(temperature).toHaveValue("300");
  await expect(temperature).toHaveAttribute("aria-invalid", "false");
  // Chromium's own number field, on an English system, dropped the comma: 29815, out of range.
  await typeOver(page, "#md-t", "298,15");
  await expect(temperature).toHaveValue("298,15");
  await expect(temperature).toHaveAttribute("aria-invalid", "false");
  await page.keyboard.press("ArrowUp");
  await expect(temperature).toHaveValue("299,15");
  await typeOver(page, "#md-steps", "2000");
  await typeOver(page, "#md-t", "");
  await expect(page.getByTestId("run-simulation")).toBeEnabled();
  await page.getByTestId("run-simulation").click();
  // Leaving the emptied field showed the temperature in use again; that is what runs.
  await expect(temperature).toHaveValue("299,15");
  await expect.poll(() => lastParams(sent, "sim.md")?.["temperatureK"]).toBe(299.15);
  expect(lastParams(sent, "sim.md")?.["steps"]).toBe(2000);
  await expect(page.getByText("Invalid params")).toHaveCount(0);
  await expect(page.getByText("Simulation fehlgeschlagen")).toHaveCount(0);
  const cancel = page.getByRole("button", { name: "Abbrechen" });
  if (await cancel.isVisible()) await cancel.click();
  await expect(page.getByTestId("run-simulation")).toBeVisible({ timeout: 60_000 });
});

test("a problem message writes the bond length with the language's decimal mark", async ({ page }) => {
  await start(page, "de");
  // Ethane with a 2.5 Å C–C bond.
  const atoms = [
    [0, 0, 0, "C"], [2.5, 0, 0, "C"],
    [-0.363, 1.028, 0, "H"], [-0.363, -0.514, 0.89, "H"], [-0.363, -0.514, -0.89, "H"],
    [2.863, 1.028, 0, "H"], [2.863, -0.514, 0.89, "H"], [2.863, -0.514, -0.89, "H"],
  ] as const;
  const bonds = [[1, 2], [1, 3], [1, 4], [1, 5], [2, 6], [2, 7], [2, 8]];
  const coordinate = (v: number) => v.toFixed(4).padStart(10);
  const mol = [
    "stretched ethane", "  MoleculeForge", "",
    `${String(atoms.length).padStart(3)}${String(bonds.length).padStart(3)}  0  0  0  0  0  0  0  0999 V2000`,
    ...atoms.map(([x, y, z, el]) => `${coordinate(x)}${coordinate(y)}${coordinate(z)} ${el.padEnd(3)} 0  0  0  0  0  0  0  0  0  0  0  0`),
    ...bonds.map(([a, b]) => `${String(a).padStart(3)}${String(b).padStart(3)}  1  0  0  0  0`),
    "M  END", "",
  ].join("\n");
  await openFile(page, { name: "stretched-ethane.mol", mimeType: "chemical/x-mdl-molfile", buffer: Buffer.from(mol) });
  await expect(page.getByTestId("formula")).toHaveText("C2H6");
  const messages = page.getByTestId("validation-status").locator("xpath=following-sibling::ul");
  await expect(messages).toContainText("Die Bindung 1–2 ist 2,5 Å lang");
  await expect(messages).not.toContainText(/\d\.\d/);
});

test("the vibration controls take 0.98 typed over their number and put back an emptied width when left", async ({ page }) => {
  test.setTimeout(20 * 60_000);
  await start(page, "en");
  await drawWater(page);
  await page.getByTestId("repair-button").click();
  await expect(page.getByTestId("repair-report")).toBeVisible({ timeout: 180_000 });
  await page.getByRole("button", { name: "Done" }).click();
  await page.keyboard.press("Control+5");
  await expect(page.getByTestId("quantum-setup")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("radio", { name: "Optimise" }).click();
  await page.getByTestId("qc-method").selectOption("HF");
  await page.getByTestId("qc-basis").selectOption("STO-3G");
  await page.getByRole("switch", { name: "Vibrational frequencies and thermochemistry" }).click();
  await expect(page.getByTestId("qc-run")).toBeEnabled();
  await page.getByTestId("qc-run").click();
  await expect(page.getByTestId("qc-result")).toBeVisible({ timeout: 900_000 });
  await page.getByTestId("qc-tab-vibrations").click();
  const scale = page.locator("#qc-vib-scale");
  await expect(scale).toHaveValue("1");
  // Before loop 46 the first key, 0, made the number invalid and 1 came back: 1.98.
  await typeOver(page, "#qc-vib-scale", "0.98");
  await expect(scale).toHaveValue("0.98");
  await page.keyboard.press("End");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("7");
  await expect(scale).toHaveValue("0.7");
  await page.keyboard.press("ArrowUp");
  await expect(scale).toHaveValue("0.701");
  const width = page.locator("#qc-vib-width");
  const before = await width.inputValue();
  await typeOver(page, "#qc-vib-width", "");
  await expect(width).toHaveValue("");
  await expect(width).toHaveAttribute("aria-invalid", "true");
  await page.keyboard.press("Tab");
  await expect(width).toHaveValue(before);
});
