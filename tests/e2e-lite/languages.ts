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
 * short in the build palette, a page wider than the window, marks above or below a line that its box
 * cuts off, message keys shown in place of text (a translation that is missing), and classes that a
 * component names to no effect.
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

    // Thai tone marks and lower vowels, Vietnamese accents: a box that hides what does not fit cuts them at a tight line.
    const pen = document.createElement("canvas").getContext("2d")!;
    for (const box of document.querySelectorAll<HTMLElement>("body *")) {
      if (!/hidden|clip/.test(getComputedStyle(box).overflowY) || !shown(box)) continue;
      const { top, bottom, height } = box.getBoundingClientRect();
      if (height < 6 || height > 60) continue; // pictures and scrolled areas
      const inside = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      for (let node = inside.nextNode(); node; node = inside.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(node);
        const lines = range.getClientRects();
        if (lines.length !== 1 || !node.textContent?.trim()) continue;
        const { fontWeight, fontSize, fontFamily } = getComputedStyle(node.parentElement!);
        pen.font = `${fontWeight} ${fontSize} ${fontFamily}`;
        const ink = pen.measureText(node.textContent);
        const base = lines[0]!.top + ink.fontBoundingBoxAscent; // the rectangle of a text is as tall as its font
        const over = Math.max(top - (base - ink.actualBoundingBoxAscent), base + ink.actualBoundingBoxDescent - bottom);
        if (over > 0.75) problems.push(`${where}: ${over.toFixed(1)} px of the marks of "${node.textContent.trim()}" are cut off`);
      }
    }

    // Of two classes that set one thing, the style sheet's order decides which holds, not the component's.
    const rules = new Map<string, { at: number; style: CSSStyleDeclaration }>();
    let at = 0;
    for (const sheet of document.styleSheets) for (const rule of sheet.cssRules) {
      const name = rule instanceof CSSStyleRule && /^\.((?:\\.|[\w-])+)$/.exec(rule.selectorText)?.[1];
      if (name) rules.set(name.replace(/\\/g, ""), { at: at++, style: (rule as CSSStyleRule).style });
    }
    const lost = new Set<string>();
    for (const el of document.querySelectorAll("body [class]")) {
      const own = [...el.classList].flatMap((name) => (rules.has(name) && !name.includes(":") ? [{ name, ...rules.get(name)! }] : []));
      own.forEach((first, i) => own.slice(i + 1).forEach((second) => {
        if (first.at < second.at) return;
        for (const property of second.style) {
          const [holds, wanted] = [first, second].map(({ style }) => style.getPropertyValue(property));
          if (!holds || holds === wanted || property.startsWith("--")) continue;
          if ([holds, wanted].every((value) => value!.includes("--tw-ring-shadow"))) continue; // a line and a shadow, drawn together
          if (property === "line-height" && second.name.startsWith("text-")) continue; // a size of text brings a line height that leading-* changes
          lost.add(`${where}: "${first.name}" sets the ${property} that "${second.name}" is there for, on <${el.tagName.toLowerCase()} class="${el.getAttribute("class")!.slice(0, 80)}">`);
        }
      }));
    }
    return [...problems, ...lost];
  }, where);
}

/** Serious and critical WCAG 2 A/AA findings on the screen as it is now (axe). */
export async function accessibilityProblems(page: Page, where: string): Promise<string[]> {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  return results.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${where}: ${v.id} (${v.nodes.length}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(", ")})`);
}
