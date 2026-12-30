import { writeFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { openFile } from "./structures";

/**
 * Audit loop 47: a file too large to open used to do nothing at all (the web edition ignored it, and in the desktop
 * app the shell's English error was lost before it reached the screen). Now the reader is told why, in their
 * language, wherever a file is opened.
 */

async function start(page: Page, locale: string): Promise<void> {
  await page.addInitScript((lng) => {
    try {
      localStorage.setItem("moleculeforge.onboarding", "done-3d");
      localStorage.setItem("moleculeforge.locale", lng);
      localStorage.setItem("moleculeforge.theme", "light");
    } catch {
      /* storage unavailable: defaults apply */
    }
  }, locale);
  await page.goto("");
  await expect(page.getByTestId("engine-status")).toHaveClass(/success/, { timeout: 120_000 });
}

/** A file one byte over the 64 MB limit (Playwright passes files over 50 MB by path, not as a buffer). */
function hugeFile(path: string): string {
  writeFileSync(path, Buffer.alloc(64 * 1024 * 1024 + 1, 0x43));
  return path;
}

test("a molecule file too large to open is reported in the reader's language", async ({ page }, testInfo) => {
  await start(page, "de");
  await openFile(page, hugeFile(testInfo.outputPath("riesig.sdf")));
  const toast = page.getByTestId("toast-danger").filter({ hasText: "Die Datei konnte nicht geöffnet werden" });
  await expect(toast).toContainText("Die Datei ist 65 MB groß; geöffnet werden können nur Dateien bis 64 MB.");
});

test("a library file too large to import is reported in the reader's language", async ({ page }, testInfo) => {
  await start(page, "fr");
  await page.getByTestId("nav-library").click();
  const importButton = page.getByRole("button", { name: "Importer" });
  await expect(importButton).toBeEnabled();
  const chooser = page.waitForEvent("filechooser");
  await page.evaluate(() => undefined); // let the interception reach the browser first (see openFile)
  await importButton.click();
  await (await chooser).setFiles(hugeFile(testInfo.outputPath("enorme.sdf")));
  const toast = page.getByTestId("toast-danger").filter({ hasText: "Échec de l'importation" });
  // French sets a narrow no-break space before the semicolon (U+202F).
  await expect(toast).toContainText("Le fichier fait 65 Mo\u202f; seuls les fichiers de 64 Mo au plus peuvent être ouverts.");
});
