import { expect, type Page, test } from "@playwright/test";

/**
 * The in-app manual (spec item 4): opened from the navigation, Ctrl+6, F1 (at the guide's section
 * for the screen on view) and the help buttons; chapters with equations drawn as MathML; search with
 * highlighted matches; links between documents; previous and next; English shown, with a note, where
 * a translation is missing.
 */

test.use({ actionTimeout: 30_000 });

async function start(page: Page, locale = "en"): Promise<void> {
  await page.addInitScript((lng) => {
    try {
      localStorage.setItem("moleculeforge.onboarding", "done-3d");
      localStorage.setItem("moleculeforge.locale", lng);
      localStorage.setItem("moleculeforge.theme", "light");
      localStorage.removeItem("moleculeforge.manualPlace");
    } catch {
      /* storage unavailable: defaults apply */
    }
  }, locale);
  await page.goto("");
  await expect(page.getByTestId("engine-status")).toHaveClass(/success/, { timeout: 120_000 });
}

const article = (page: Page) => page.getByTestId("manual-article");

test("manual: contents, equations, search, links and context help", async ({ page }) => {
  await start(page);

  // Ctrl+6 opens the manual at the start of the user guide.
  await page.keyboard.press("Control+6");
  await expect(page.getByTestId("manual")).toBeVisible();
  await expect(article(page).locator("h1")).toHaveText("MoleculeForge user guide");
  await expect(page.getByTestId("manual-contents")).toContainText("How it works");

  // A chapter of "How it works" with equations, drawn as MathML.
  const quantum = page.getByTestId("manual-contents").getByRole("button", { name: "Quantum chemistry", exact: true });
  await quantum.first().click();
  await expect(article(page).locator("h2").first()).toHaveText("Quantum chemistry");
  expect(await article(page).locator(".manual-equation math[display=block]").count()).toBeGreaterThanOrEqual(5);
  await expect(article(page).locator("mfrac").first()).toBeAttached();
  // A section in the contents scrolls to its heading.
  await page.getByTestId("manual-contents").getByRole("button", { name: "Density-functional theory" }).click();
  await expect(article(page).locator('h3[data-slug="density-functional-theory"]')).toBeInViewport();

  // Links between documents.
  await article(page).getByRole("link", { name: "Validation report" }).first().click();
  await expect(article(page).locator("h1")).toHaveText("Validation report");

  // Search every document; the matches are highlighted in the chapter opened.
  await page.getByTestId("manual-search").fill("point group");
  await expect(page.getByTestId("manual-hit").first()).toBeVisible();
  await expect(page.getByTestId("manual-results")).toContainText(/\d+ results?/);
  await page.getByTestId("manual-hit").first().click();
  await expect(article(page).locator("mark").first()).toBeInViewport();
  await page.getByTestId("manual-search").fill("qwertyuiop");
  await expect(page.getByTestId("manual-results")).toContainText("Nothing in the manual matches");
  await page.getByTestId("manual-search").press("Escape");
  await expect(page.getByTestId("manual-contents")).toBeVisible();

  // Previous and next.
  const title = await article(page).locator("h1, h2").first().textContent();
  await page.getByTestId("manual-next").click();
  await expect(article(page).locator("h1, h2").first()).not.toHaveText(title ?? "");
  await page.getByTestId("manual-previous").click();
  await expect(article(page).locator("h1, h2").first()).toHaveText(title ?? "");

  // F1 on Build opens the guide's chapter on building.
  await page.keyboard.press("Control+1");
  await page.keyboard.press("F1");
  await expect(page.getByTestId("manual")).toBeVisible();
  await expect(article(page).locator("h2").first()).toHaveText("Building in 3D (Build)");

  // A help button opens the section about its control.
  await page.keyboard.press("Control+5");
  await page.getByTestId("help-quantum-chemistry-quantum").click();
  await expect(article(page).locator("h2").first()).toHaveText("Quantum chemistry (Quantum)");

  // Coming back to the manual returns to where the reader was.
  await page.keyboard.press("Control+3");
  await page.keyboard.press("Control+6");
  await expect(article(page).locator("h2").first()).toHaveText("Quantum chemistry (Quantum)");
});

test("manual: an untranslated part is shown in English, with a note in the reader's language", async ({ page }) => {
  await start(page, "th");
  await page.keyboard.press("Control+6");
  await page.getByTestId("manual-contents").getByRole("button").filter({ hasText: "Repository layout" }).click();
  await expect(page.getByTestId("manual-fallback")).toContainText("ภาษาอังกฤษ");
  await expect(article(page)).toHaveAttribute("lang", "en");
});
