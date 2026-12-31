import { expect, type Page, test } from "@playwright/test";

/**
 * Audit loop 50: narrow windows, zoom and text spacing. The app turns page scrolling off and scrolls inside each screen,
 * so anything a screen pushes past the window is lost. Below 768 px (a phone, or a laptop window at 200% zoom) the
 * column under the header could not shrink below its content: Elements, Library and Quantum grew past the window,
 * which took the tab bar, Quantum's Run button and the lower rows of the periodic table out of reach, and on the
 * Library the browser moved the page to keep the tab bar in view, which took the header away instead.
 */

// A control that is missing fails the test within a minute, not at the 40-minute limit the journey needs.
test.use({ actionTimeout: 60_000 });

async function start(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("moleculeforge.onboarding", "done-3d");
      localStorage.setItem("moleculeforge.locale", "en");
    } catch {
      /* storage unavailable: defaults apply */
    }
  });
  await page.goto("");
  await expect(page.getByTestId("engine-status")).toHaveClass(/success/, { timeout: 120_000 });
}

/** Controls drawn outside the window with no scrolling container that could bring them into view. */
function outOfReach(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const scrolls = (el: Element, axis: "x" | "y") => {
      const s = getComputedStyle(el);
      const o = axis === "x" ? s.overflowX : s.overflowY;
      return (o === "auto" || o === "scroll") && (axis === "x" ? el.scrollWidth > el.clientWidth + 1 : el.scrollHeight > el.clientHeight + 1);
    };
    for (const el of document.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href], [tabindex='0'], [role=tab], [role=radio], [role=switch]")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || getComputedStyle(el).visibility === "hidden" || el.closest("[aria-hidden=true], [inert]")) continue;
      const outX = r.right > innerWidth + 1 || r.left < -1;
      const outY = r.bottom > innerHeight + 1 || r.top < -1;
      if (!outX && !outY) continue;
      let canX = false;
      let canY = false;
      for (let a = el.parentElement; a; a = a.parentElement) {
        canX ||= scrolls(a, "x");
        canY ||= scrolls(a, "y");
      }
      if ((outX && !canX) || (outY && !canY)) {
        const name = (el.getAttribute("aria-label") || el.textContent || el.getAttribute("data-testid") || el.tagName).trim().replace(/\s+/g, " ").slice(0, 40);
        out.push(`"${name}" at ${Math.round(r.left)},${Math.round(r.top)}`);
      }
    }
    if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`the page is ${document.documentElement.scrollWidth} px wide in ${innerWidth}`);
    return out;
  });
}

// A small phone (and a 1280 px window at 400% zoom), and a 1280 × 720 laptop window at 200% zoom.
for (const [width, height] of [[320, 568], [640, 360]] as const) {
  test(`at ${width} × ${height} every control of every screen can be reached`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await start(page);
    const problems: string[] = [];
    for (const view of ["build", "elements", "library", "simulate", "quantum"]) {
      await page.getByTestId(`nav-${view}`).click();
      await page.waitForTimeout(500);
      for (const p of await outOfReach(page)) problems.push(`${view}: ${p}`);
    }
    // On a phone layout the manual opens from the header.
    await page.getByTestId("open-manual").click();
    await page.waitForTimeout(500);
    for (const p of await outOfReach(page)) problems.push(`manual: ${p}`);
    expect(problems).toEqual([]);
  });
}

test("with WCAG's text spacing no text is cut off", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await start(page);
  // WCAG 1.4.12: line height 1.5, letter spacing 0.12 em, word spacing 0.16 em, paragraph spacing 2 em.
  await page.addStyleTag({ content: "* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }" });
  const problems: string[] = [];
  for (const view of ["build", "elements", "library", "simulate", "quantum", "manual"]) {
    await page.getByTestId(`nav-${view}`).click();
    await page.waitForTimeout(500);
    const cut = await page.evaluate(() => {
      const out: string[] = [];
      for (const el of document.querySelectorAll<HTMLElement>("body *")) {
        if (![...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim())) continue;
        const s = getComputedStyle(el);
        if (el.getBoundingClientRect().width === 0 || s.visibility === "hidden" || el.closest("[aria-hidden=true], .sr-only")) continue;
        const clipsY = (s.overflowY === "hidden" || s.overflowY === "clip") && el.scrollHeight > el.clientHeight + 2;
        const clipsX = (s.overflowX === "hidden" || s.overflowX === "clip") && el.scrollWidth > el.clientWidth + 2 && s.textOverflow !== "ellipsis";
        if (clipsY || clipsX) out.push(`"${el.textContent!.trim().slice(0, 40)}"`);
      }
      return out;
    });
    for (const c of cut) problems.push(`${view}: ${c}`);
  }
  expect(problems).toEqual([]);
});
