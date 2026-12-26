import { expect, test } from "@playwright/test";
import { startIn } from "./languages";

/**
 * Audit loop 51: the production bundle under its own Content-Security-Policy. The page forbids eval
 * (script-src 'self' 'wasm-unsafe-eval'), and so does the desktop app's (script-src 'self'), but zod's first check
 * probed with new Function, was refused, and fell back: a CSP violation in the console of the desktop app, the web
 * trial and its engine's worker. Nothing a person does in the app may now be refused by the policy.
 */
test("nothing the app does is refused by its Content-Security-Policy", async ({ page }) => {
  const refused: string[] = [];
  // The browser reports a refusal on the page (securitypolicyviolation) and, also for workers, in the console.
  page.on("console", (message) => {
    if (/Content Security Policy|Refused to/i.test(message.text())) refused.push(`console: ${message.text().slice(0, 200)}`);
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      console.error(`Refused to load: ${e.effectiveDirective} ${e.blockedURI || "(inline)"} from ${e.sourceFile}:${e.lineNumber}`);
    });
  });
  await startIn(page, "en");

  const field = page.getByTestId("molecule-smiles");
  await field.fill("CCO ethanol");
  await field.press("Enter");
  await expect(page.getByTestId("formula")).toHaveText("C2H6O");
  await page.getByTestId("nav-library").click();
  await expect(page.locator('[data-testid^="library-card-"]').first()).toBeVisible();
  await page.getByTestId("nav-simulate").click();
  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByTestId("prop-molecularWeight")).toContainText("46.069", { timeout: 120_000 });
  await page.getByTestId("nav-manual").click();
  await expect(page.getByRole("heading", { level: 1 }).last()).toBeVisible();
  await page.getByRole("button", { name: "Language" }).first().click();
  await page.getByRole("menuitem", { name: /日本語/ }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "ja");
  await page.getByTestId("nav-build").click();

  expect(refused).toEqual([]);
});
