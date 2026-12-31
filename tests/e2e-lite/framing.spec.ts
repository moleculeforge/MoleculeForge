import { expect, test } from "@playwright/test";

/**
 * Security review F-10: GitHub Pages cannot send X-Frame-Options or frame-ancestors, so the web
 * trial itself refuses to start inside another page's frame and offers a link to open it in its
 * own tab. Opened directly (every other test), it starts as usual.
 */
test("does not start inside another page's frame", async ({ page, baseURL }) => {
  await page.setContent(`<!doctype html><title>Some other site</title><iframe id="trial" src="${baseURL}" width="900" height="600"></iframe>`);
  const frame = page.frameLocator("#trial");
  await expect(frame.getByText("MoleculeForge cannot run inside another page.")).toBeVisible();
  const link = frame.getByRole("link", { name: "Open MoleculeForge in its own tab" });
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("href", baseURL!);
  await expect(frame.getByTestId("engine-status")).toHaveCount(0);
  await expect(frame.locator("#root")).toHaveCount(0);
});

test.describe("in the reader's language", () => {
  // Inside another site's frame the trial's storage is that site's (partitioned), so the browser's language decides.
  test.use({ locale: "de-DE" });
  test("names what happened and the way out in German", async ({ page, baseURL }) => {
    await page.setContent(`<!doctype html><title>Eine andere Website</title><iframe id="trial" src="${baseURL}" width="900" height="600"></iframe>`);
    const frame = page.frameLocator("#trial");
    await expect(frame.getByText("MoleculeForge kann nicht innerhalb einer anderen Seite ausgeführt werden.")).toBeVisible();
    await expect(frame.locator("main")).toHaveAttribute("lang", "de");
    await expect(frame.getByRole("link", { name: "MoleculeForge in einem eigenen Tab öffnen" })).toHaveAttribute("target", "_blank");
  });
});

test("starts normally when opened directly", async ({ page }) => {
  await page.goto("");
  await expect(page.getByTestId("engine-status")).toHaveClass(/success/, { timeout: 120_000 });
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
});
