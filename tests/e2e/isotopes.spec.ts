import { expect, type Page, test } from "@playwright/test";
import { openFile } from "./structures";

/**
 * Audit loop 52: isotope labels reach the results. Heavy water opened from a MOL file with an isotope line was
 * computed with water's masses: the same frequencies and zero-point energy. Simulate now redoes GFN2-xTB's
 * vibrational analysis with deuterium's mass. xtb gives no dipole derivatives for the new modes, so they are listed
 * and animated without an IR spectrum, and a note says why.
 */

const HEAVY_WATER = [
  "heavy water",
  "  MoleculeForge",
  "",
  "  3  2  0  0  0  0  0  0  0  0999 V2000",
  "    0.0000    0.0000    0.1173 O   0  0  0  0  0  0  0  0  0  0  0  0",
  "    0.0000    0.7572   -0.4692 H   0  0  0  0  0  0  0  0  0  0  0  0",
  "    0.0000   -0.7572   -0.4692 H   0  0  0  0  0  0  0  0  0  0  0  0",
  "  1  2  1  0",
  "  1  3  1  0",
  "M  ISO  2   2   2   3   2",
  "M  END",
  "",
].join("\n");

async function start(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("moleculeforge.onboarding", "done-3d");
      localStorage.setItem("moleculeforge.locale", "en");
      localStorage.setItem("moleculeforge.theme", "light");
    } catch {
      /* storage unavailable: defaults apply */
    }
  });
  await page.goto("");
  await expect(page.getByTestId("engine-status")).toHaveClass(/success/, { timeout: 120_000 });
}

test("Simulate weighs heavy water with deuterium and lists its modes without an IR spectrum", async ({ page }) => {
  await start(page);
  await openFile(page, { name: "heavy-water.mol", mimeType: "chemical/x-mdl-molfile", buffer: Buffer.from(HEAVY_WATER) });
  await expect(page.getByTestId("formula")).toHaveText("H2O");

  await page.keyboard.press("Control+4");
  await page.getByRole("radio", { name: "Standard" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  // 15.999 + 2 × 2.014 g/mol: water would be 18.015.
  await expect(page.getByTestId("prop-molecularWeight")).toContainText("20.027", { timeout: 300_000 });
  await expect(page.getByTestId("simulation-warnings")).toContainText("IR intensities are left out");

  await page.getByRole("tab", { name: "Spectra" }).click();
  await expect(page.getByRole("heading", { name: "Vibrational frequencies" })).toBeVisible();
  await expect(page.getByText("GFN2-xTB Hessian, isotope masses")).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "km/mol" })).toHaveCount(0);
  const rows = page.getByRole("table").filter({ has: page.getByRole("columnheader", { name: "cm⁻¹" }) }).getByRole("row");
  await expect(rows).toHaveCount(4); // the header and three modes
  // The bend: about 1127 cm⁻¹ for D₂O at GFN2-xTB, against water's 1539.
  const bend = rows.nth(1);
  const wavenumber = Number((await bend.getByRole("cell").nth(1).textContent())!.replace(",", "")); // written 1,127.4 in English
  expect(wavenumber).toBeGreaterThan(1050);
  expect(wavenumber).toBeLessThan(1200);
  await bend.getByRole("button", { name: "Animate" }).click();
  await expect(bend.getByRole("button", { name: "Stop" })).toBeVisible();
});
