/**
 * The game on a phone: every screen fits, the 3D stage keeps a real height next to the dock, and no
 * control is drawn where a thumb cannot reach it. The sizes are a Pixel 7, a small phone, and a
 * 640 × 360 window — a laptop at 400% zoom, where the studio's column has the least room of all.
 */
import { expect, type Page, test } from "@playwright/test";

test.use({ actionTimeout: 60_000 });

async function start(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const bangkok = new Date(Date.now() + 7 * 3600_000);
    const lastMonth = new Date(Date.UTC(bangkok.getUTCFullYear(), bangkok.getUTCMonth() - 1, 1));
    const lastCode = `${lastMonth.getUTCFullYear()}-${String(lastMonth.getUTCMonth() + 1).padStart(2, "0")}`;
    for (const [key, value] of Object.entries({ "moleculeforge.onboarding": "done-3d", "moleculeforge.game.intro": "done", "moleculeforge.theme": "quantum-midnight", "moleculeforge.game.theme": "quantum-midnight", "moleculeforge.game.music": "0", "moleculeforge.game.effects": "0", "moleculeforge.game.ceremony": lastCode })) localStorage.setItem(key, value);
  });
  await page.goto("/#play");
  await page.getByTestId("game").waitFor({ timeout: 60_000 });
  await page.getByTestId("enter-lab").click();
  await page.getByTestId("hub").waitFor({ timeout: 60_000 });
}

/** Controls drawn outside the window with no scrolling container that could bring them into view. */
function outOfReach(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const scrolls = (el: Element, axis: "x" | "y") => {
      const style = getComputedStyle(el);
      const overflow = axis === "x" ? style.overflowX : style.overflowY;
      return (overflow === "auto" || overflow === "scroll") && (axis === "x" ? el.scrollWidth > el.clientWidth + 1 : el.scrollHeight > el.clientHeight + 1);
    };
    for (const el of document.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href], [tabindex='0'], [role=tab], [role=radio], [role=switch]")) {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0 || getComputedStyle(el).visibility === "hidden" || el.closest("[aria-hidden=true], [inert]")) continue;
      const outX = box.right > innerWidth + 1 || box.left < -1;
      const outY = box.bottom > innerHeight + 1 || box.top < -1;
      if (!outX && !outY) continue;
      let canX = false;
      let canY = false;
      for (let parent = el.parentElement; parent; parent = parent.parentElement) {
        canX ||= scrolls(parent, "x");
        canY ||= scrolls(parent, "y");
      }
      if ((outX && !canX) || (outY && !canY)) {
        const name = (el.getAttribute("aria-label") || el.textContent || el.getAttribute("data-testid") || el.tagName).trim().replace(/\s+/g, " ").slice(0, 40);
        out.push(`"${name}" at ${Math.round(box.left)},${Math.round(box.top)}`);
      }
    }
    if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`the page is ${document.documentElement.scrollWidth} px wide in ${innerWidth}`);
    return out;
  });
}

test("every screen of the game fits a phone, and the stage keeps its height", async ({ page }) => {
  await start(page);
  const problems: string[] = [];
  for (const screen of ["hub", "codex", "arena", "lab", "profile"] as const) {
    await page.getByTestId(`game-nav-${screen}`).click().catch(() => undefined);
    await page.waitForTimeout(600);
    for (const problem of await outOfReach(page)) problems.push(`${screen}: ${problem}`);
  }

  // The studio: the 3D stage is the point of the screen, so it may never be squeezed to nothing.
  await page.getByTestId("game-nav-studio").click();
  await page.getByTestId("studio").waitFor({ timeout: 60_000 });
  await page.waitForTimeout(800);
  const stage = (await page.getByTestId("host-viewport").boundingBox())!;
  expect(stage.height, "the 3D stage has a real height on a phone").toBeGreaterThan(120);
  expect(stage.width).toBeGreaterThan(200);
  await expect(page.getByTestId("synthesize")).toBeVisible();
  await expect(page.getByTestId("vial-H")).toBeVisible();
  for (const problem of await outOfReach(page)) problems.push(`studio: ${problem}`);

  expect(problems, problems.join("\n")).toHaveLength(0);
});

test("a phone taps its way to a scored molecule", async ({ page }) => {
  await start(page);
  await page.getByTestId("game-nav-studio").click();
  await page.getByTestId("studio").waitFor({ timeout: 60_000 });
  await page.getByTestId("vial-O").click();
  const stage = (await page.getByTestId("host-viewport").boundingBox())!;
  await page.touchscreen.tap(stage.x + stage.width / 2, stage.y + stage.height / 2);
  await page.waitForFunction(() => (window.__mfViewers?.["studio-3d"]?.elements().length ?? 0) === 1, undefined, { timeout: 30_000 });
  await page.getByTestId("studio-fill").click();
  await page.waitForFunction(() => (window.__mfViewers?.["studio-3d"]?.elements().length ?? 0) === 3, undefined, { timeout: 30_000 });
  await page.getByTestId("synthesize").click();
  await page.getByTestId("calc-panel").waitFor({ timeout: 30_000 });
  // The sandbox asks for nothing: the panel's own skip button is what a player taps.
  await expect(page.getByTestId("calc-check")).toBeVisible();
  await expect(await outOfReach(page), "the calculation fits the phone too").toHaveLength(0);
});
