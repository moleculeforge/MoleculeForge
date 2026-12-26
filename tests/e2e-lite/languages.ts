import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

/** The interface languages, as ui/src/lib/i18n.ts lists them. */
export const LOCALES = ["en", "th", "zh-Hans", "ja", "ko", "es", "fr", "de", "pt-BR", "ru", "vi", "id"] as const;

/** Opens the app in a language, with the first-run guide already seen. */
export async function startIn(page: Page, locale: string): Promise<void> {
  await page.addInitScript((code) => {
    try {
      localStorage.setItem("moleculeforge.onboarding", "done-3d");
      localStorage.setItem("moleculeforge.locale", code);
    } catch {
      /* storage unavailable: defaults apply */
    }
  }, locale);
  await page.goto("");
  await expect(page.getByTestId("engine-status")).toHaveClass(/success/, { timeout: 120_000 });
  // The page states its language: screen readers pronounce by it, and browsers choose the Chinese,
  // Japanese or Korean forms of shared characters by it.
  await expect(page.locator("html")).toHaveAttribute("lang", locale);
}

/**
 * What does not fit on the screen as it is now: navigation labels wider than their button, names cut
 * short in the build palette, a page wider than the window, and message keys shown in place of text
 * (a translation that is missing).
 */
export function layoutProblems(page: Page, where: string): Promise<string[]> {
  return page.evaluate((where) => {
    const problems: string[] = [];
    const shown = (el: Element) => (el as HTMLElement).offsetParent !== null || getComputedStyle(el).position === "fixed";
    for (const el of document.querySelectorAll<HTMLElement>("[data-testid^='nav-'], [data-testid^='nav-'] > span")) {
      if (shown(el) && el.scrollWidth > el.clientWidth + 1) {
        problems.push(`${where}: "${el.textContent?.trim()}" is cut off (${el.scrollWidth} px in ${el.clientWidth} px)`);
      }
    }
    // Names under the drawings of the build palette go on in the next line; none is cut short.
    for (const el of document.querySelectorAll<HTMLElement>("[data-testid='build-palette'] li span")) {
      if (shown(el) && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)) {
        problems.push(`${where}: "${el.textContent?.trim()}" is cut off in the build palette`);
      }
    }
    const width = document.documentElement.scrollWidth;
    if (width > window.innerWidth) problems.push(`${where}: the page scrolls sideways (${width} px in ${window.innerWidth} px)`);
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent?.trim() ?? "";
      if (/^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9_]+){1,5}$/.test(text) && node.parentElement && shown(node.parentElement)) {
        problems.push(`${where}: the key "${text}" is shown instead of a message`);
      }
    }
    return problems;
  }, where);
}

/** Serious and critical WCAG 2 A/AA findings on the screen as it is now (axe). */
export async function accessibilityProblems(page: Page, where: string): Promise<string[]> {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  return results.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${where}: ${v.id} (${v.nodes.length}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(", ")})`);
}
