import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openFile } from "./structures";

/**
 * Audit loop 55: results read back from Gaussian outputs, against what each file says. Checked against real Gaussian
 * 16 outputs, the import gave a CCSD(T) job the MP4(SDQ) energy it printed on the way, labelled every DFT job
 * "B/3/L/Y/P", and read an input of several job steps (as every input the workspace exports is) as one optimisation
 * of all the steps' structures, at the level of the charge step that re-read the checkpoint. The files read here are
 * written in Gaussian 16's layout for the tests (tests/fixtures/gaussian; no Gaussian run produced them).
 */

const fixture = (name: string): string => join(test.info().project.testDir, "..", "fixtures", "gaussian", name);

const WATER = [
  "water",
  "  MoleculeForge",
  "",
  "  3  2  0  0  0  0  0  0  0  0999 V2000",
  "    0.0000    0.0000    0.1173 O   0  0  0  0  0  0  0  0  0  0  0  0",
  "    0.0000    0.7572   -0.4692 H   0  0  0  0  0  0  0  0  0  0  0  0",
  "    0.0000   -0.7572   -0.4692 H   0  0  0  0  0  0  0  0  0  0  0  0",
  "  1  2  1  0",
  "  1  3  1  0",
  "M  END",
  "",
].join("\n");

async function quantum(page: Page): Promise<void> {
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
  await openFile(page, { name: "water.mol", mimeType: "chemical/x-mdl-molfile", buffer: Buffer.from(WATER) });
  await expect(page.getByTestId("formula")).toHaveText("H2O");
  await page.keyboard.press("Control+5");
  await expect(page.getByTestId("quantum-setup")).toBeVisible({ timeout: 60_000 });
}

/** The total energy's value cell (the row's first cell is its label). */
const total = (page: Page) => page.getByTestId("qc-total-energy").locator("td").last();

async function importOutput(page: Page, file: string | { name: string; mimeType: string; buffer: Buffer }): Promise<void> {
  const chooser = page.waitForEvent("filechooser");
  await page.evaluate(() => undefined); // let the interception reach the browser first (see openFile)
  await page.getByTestId("qc-import").click();
  await (await chooser).setFiles(file);
  await expect(page.getByTestId("qc-result")).toBeVisible({ timeout: 60_000 });
}

test("a CCSD(T) output is read at its own level, with the CCSD(T) energy", async ({ page }) => {
  await quantum(page);
  await importOutput(page, fixture("ccsdt-water.log"));
  const result = page.getByTestId("qc-result");
  await expect(result).toContainText("RCCSD(T)-FC/STO-3G");
  // CCSD(T) to the digits the output printed it with (its archive entry keeps 7), not MP4(SDQ)'s −75.01463153.
  await expect(total(page)).toHaveText("-75.01637829 Eh");
  await expect(page.getByTestId("qc-warnings")).toHaveCount(0);
});

test("a formatted checkpoint is read at its level, with its total energy", async ({ page }) => {
  await quantum(page);
  await importOutput(page, fixture("water-ccsdt.fchk"));
  // Its header's level (it read "/STO-3G") and its Total Energy (it read the SCF energy, −74.96294666).
  await expect(page.getByTestId("qc-result")).toContainText("RCCSD(T)-FC/STO-3G");
  await expect(total(page)).toHaveText("-75.01637829 Eh");
});

test("an exported input's output: its optimisation, thermochemistry in Gaussian's units and charges", async ({ page }) => {
  await quantum(page);
  await importOutput(page, fixture("multistep-water.log"));
  // The frequency step's level, not "RB3LYP/ChkBas" from the charge step after it.
  await expect(page.getByTestId("qc-result")).toContainText("RB3LYP/6-31G(d)");
  await expect(total(page)).toHaveText("-76.40895330 Eh");

  // The optimisation's three structures, each with its own energy (not the stability, frequency and charge steps').
  await page.getByTestId("qc-tab-profile").click();
  await expect(page.getByTestId("qc-profile-slider")).toHaveAttribute("max", "2");

  await page.getByTestId("qc-tab-thermo").click();
  const row = page.getByTestId("qc-thermo-total").locator("td");
  // As Gaussian printed them: 15.056 kcal/mol, 6.009 and 45.127 cal mol⁻¹ K⁻¹.
  await expect(row.nth(1)).toHaveText("15.056");
  await expect(row.nth(2)).toHaveText("6.009");
  await expect(row.nth(3)).toHaveText("45.127");

  await page.getByTestId("qc-tab-charges").click();
  await expect(page.getByText("Merz–Kollman").first()).toBeVisible();
  await expect(page.getByTestId("qc-result")).toContainText("337");
});

test("a file that ends before Gaussian's normal end says so", async ({ page }) => {
  await quantum(page);
  const text = readFileSync(fixture("mp2-opt-water.log"), "utf8");
  const unfinished = text.slice(0, text.indexOf(" Optimization completed."));
  await importOutput(page, { name: "unfinished.log", mimeType: "text/plain", buffer: Buffer.from(unfinished) });
  const warnings = page.getByTestId("qc-warnings");
  await expect(warnings).toContainText("did not end normally");
  await expect(warnings).toContainText("did not converge");
  // Its steps' energies are MP2's, the energy it optimised (the last printed −75.00228213).
  await expect(total(page)).toHaveText("-75.00228213 Eh");
});
