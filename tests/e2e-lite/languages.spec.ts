import { expect, test } from "@playwright/test";
import { LOCALES, accessibilityProblems, layoutProblems, startIn } from "./languages";

/**
 * Every interface language fits the layout at a laptop's size (1280 × 720): in each of the 12
 * languages, no navigation label is cut off, no main view scrolls sideways, no message key is shown
 * in place of text, and axe finds nothing serious. phone.spec.ts checks the same at phone size.
 */

test.use({ viewport: { width: 1280, height: 720 } });

for (const locale of LOCALES) {
  test(`every main view fits and passes an accessibility scan in ${locale}`, async ({ page }) => {
    await startIn(page, locale);
    await page.getByTestId("template-benzene").click();
    const problems: string[] = [];
    for (const category of await page.getByTestId("build-palette").getByRole("radio").all()) {
      await category.click();
      problems.push(...(await layoutProblems(page, `fragments, ${await category.textContent()}`)));
    }
    for (const view of ["build", "elements", "library", "simulate", "quantum", "manual"] as const) {
      await page.getByTestId(`nav-${view}`).click();
      await expect(page.getByTestId(`nav-${view}`)).toHaveAttribute("aria-current", "page");
      await page.waitForTimeout(500);
      problems.push(...(await layoutProblems(page, view)), ...(await accessibilityProblems(page, view)));
    }
    expect(problems).toEqual([]);
  });
}
