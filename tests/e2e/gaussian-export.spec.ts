import { expect, type Page, test } from "@playwright/test";
import { openFile } from "./structures";

/**
 * Audit loop 53: the Gaussian input the Quantum workspace writes. A scan or reaction path computes the energy along
 * it and nothing else, but its set-up still offered frequencies, NMR, excited states and charges: they were not
 * computed, yet the exported input asked Gaussian for them (IRC with Freq is no job Gaussian runs). The set-up now
 * says what a path gives instead, and the route the export will write follows.
 */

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

test("a scan or reaction path offers no properties, and its route asks Gaussian for none", async ({ page }) => {
  await start(page);
  await openFile(page, { name: "water.mol", mimeType: "chemical/x-mdl-molfile", buffer: Buffer.from(WATER) });
  await expect(page.getByTestId("formula")).toHaveText("H2O");
  await page.keyboard.press("Control+5");
  await expect(page.getByTestId("quantum-setup")).toBeVisible({ timeout: 60_000 });

  const frequencies = page.getByRole("switch", { name: "Vibrational frequencies and thermochemistry" });
  const route = page.getByTestId("qc-route");
  await page.getByRole("radio", { name: "Optimise" }).click();
  await frequencies.click();
  await page.getByTestId("qc-pop-chelpg").click();
  await expect(route).toContainText("Freq");
  await expect(route).toContainText("Pop=");

  for (const job of ["Scan", "IRC"]) {
    await page.getByRole("radio", { name: job }).click();
    await expect(page.getByTestId("qc-path-properties")).toHaveText(/gives the energy along it and no other properties/);
    await expect(frequencies).toHaveCount(0);
    await expect(page.getByTestId("qc-pop-chelpg")).toHaveCount(0);
    await expect(route).toContainText(job === "Scan" ? "ModRedundant" : "IRC=(");
    await expect(route).not.toContainText("Freq");
    await expect(route).not.toContainText("Pop=");
  }

  // The properties come back with a job that computes them, as they were left.
  await page.getByRole("radio", { name: "Energy" }).click();
  await expect(page.getByTestId("qc-path-properties")).toHaveCount(0);
  await expect(page.getByTestId("qc-pop-chelpg")).toHaveAttribute("aria-pressed", "true");
  // The preview is the first job step's route: NPA is asked for by default, and CHelpG, a second charge fit,
  // is a further job step of the exported input.
  await expect(route).toContainText("Pop=NPA");
});
