/**
 * The game on a phone: every screen fits, the 3D stage keeps a real height next to the dock, and no
 * control is drawn where a thumb cannot reach it. The sizes are a Pixel 7, a small phone, and a
 * 640 × 360 window — a laptop at 400% zoom, where the studio's column has the least room of all.
 */
import { expect, type Page, test } from "@playwright/test";
import { lab, signIn } from "./support";

test.use({ actionTimeout: 30_000 });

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

/** Labels wider than the button or tab they stand in. */
function tooWide(page: Page): Promise<string[]> {
  return page.evaluate(() => [...document.querySelectorAll<HTMLElement>("button, [role=tab], [role=radio], a[href]")].flatMap((el) => {
    const box = el.getBoundingClientRect();
    if (!el.textContent?.trim() || box.width === 0 || getComputedStyle(el).visibility === "hidden" || el.closest("[aria-hidden=true], [inert]")) return [];
    const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const out: string[] = [];
    while (words.nextNode()) {
      const parent = words.currentNode.parentElement!;
      // An ellipsis is a decision, and text for screen readers alone is a pixel wide.
      if (parent.closest(".truncate, .sr-only, .max-md\\:sr-only, [class*=line-clamp]")) continue;
      const range = document.createRange();
      range.selectNodeContents(words.currentNode);
      const text = range.getBoundingClientRect();
      if (text.width > 0 && (text.left < box.left - 1 || text.right > box.right + 1)) out.push(`"${words.currentNode.textContent!.trim().slice(0, 40)}" is ${Math.round(text.width)} px wide in ${Math.round(box.width)}`);
    }
    return out;
  }));
}

interface Place { readonly name: string; readonly taps: readonly string[]; readonly opens: string; readonly closes?: true }
const GUEST: readonly Place[] = [
  { name: "the lab", taps: [], opens: "hub" },
  { name: "the settings", taps: ["game-settings"], opens: "game-language", closes: true },
  { name: "signing in", taps: ["sign-in"], opens: "auth-form-signIn" },
  { name: "a new account", taps: ["to-sign-up"], opens: "auth-form-signUp" },
  { name: "a forgotten password", taps: ["to-sign-in", "to-forgot"], opens: "auth-form-forgot", closes: true },
  { name: "a guest's profile", taps: ["open-profile"], opens: "pass" },
  { name: "a guest's account", taps: ["tab-account"], opens: "profile-sign-up" },
];
const MEMBER: readonly Place[] = [
  { name: "the museum", taps: ["game-nav-hub", "open-museum"], opens: "museum", closes: true },
  { name: "the clinic", taps: ["mode-STORY_CLINIC"], opens: "clinic", closes: true },
  { name: "the arena's targets", taps: ["mode-RANKED_ARENA"], opens: "arena-picks", closes: true },
  { name: "the albums", taps: ["mode-STICKER_ALBUMS"], opens: "album-KITCHEN_PANTRY" },
  { name: "the Codex", taps: ["tab-molecules"], opens: "codex-search" },
  { name: "a molecule's card", taps: ["tile-water"], opens: "molecule-detail", closes: true },
  { name: "the monthly table", taps: ["game-nav-arena"], opens: "rank-footer" },
  { name: "the trophies", taps: ["open-profile"], opens: "pass" },
  { name: "the wardrobe", taps: ["tab-wardrobe"], opens: "to-decorate" },
  { name: "the papers", taps: ["tab-papers"], opens: "id-card" },
  { name: "the account", taps: ["tab-account"], opens: "save-profile" },
  { name: "decorating", taps: ["tab-wardrobe", "to-decorate"], opens: "save-lab" },
  { name: "the studio", taps: ["game-nav-hub", "game-nav-studio"], opens: "synthesize" },
  { name: "the rings", taps: ["studio-templates"], opens: "ring-benzene", closes: true },
  { name: "the periodic table", taps: ["open-periodic"], opens: "element-Pt", closes: true },
  { name: "the drawer", taps: ["toggle-drawer"], opens: "studio-drawer" },
];

for (const locale of ["en", "th"]) {
  test(`every place in the game fits a phone, in ${locale === "en" ? "English" : "Thai"}`, async ({ page }) => {
    const problems: string[] = [];
    // A place that does not open fails the test: whatever is on the screen instead says nothing about it.
    const visit = async (places: readonly Place[]) => {
      for (const { name, taps, opens, closes } of places) {
        for (const id of taps) await page.getByTestId(id).click({ timeout: 15_000 });
        const there = page.getByTestId(opens).first();
        await expect(there, `${name} opens`).toBeVisible();
        await page.waitForTimeout(350); // what slides in has arrived
        for (const problem of [...(await outOfReach(page)), ...(await tooWide(page))]) problems.push(`${name}: ${problem}`);
        if (closes) {
          await page.keyboard.press("Escape");
          await expect(there, `${name} closes`).toBeHidden();
        }
      }
    };
    await lab(page, { locale });
    await visit(GUEST);
    await page.getByTestId("game-nav-hub").click();
    await signIn(page, "MayFlask");
    await visit(MEMBER);
    expect(problems, problems.join("\n")).toHaveLength(0);
  });
}

test("the 3D stage is the point of the studio, so it is never squeezed to nothing", async ({ page }) => {
  await lab(page);
  await page.getByTestId("game-nav-studio").click();
  await page.getByTestId("studio").waitFor({ timeout: 60_000 });
  await expect.poll(async () => (await page.getByTestId("host-viewport").boundingBox())?.height ?? 0, { message: "the 3D stage has a real height on a phone" }).toBeGreaterThan(120);
  expect((await page.getByTestId("host-viewport").boundingBox())!.width).toBeGreaterThan(200);
  await expect(page.getByTestId("synthesize")).toBeVisible();
  await expect(page.getByTestId("vial-H")).toBeVisible();
});

test("a phone taps its way to a scored molecule", async ({ page }) => {
  await lab(page);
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

/** Where the atoms of the studio are on the page. */
const places = (page: Page) => page.evaluate(() => {
  const viewer = window.__mfViewers!["studio-3d"]!;
  return viewer.elements().map((_el, i) => viewer.project(i)!);
});
/** The studio with one atom of an element in the middle of the stage. */
async function first(page: Page, element: string): Promise<{ x: number; y: number }> {
  await lab(page);
  await page.getByTestId("game-nav-studio").click();
  await page.getByTestId(`vial-${element}`).click();
  const stage = (await page.getByTestId("host-viewport").boundingBox())!;
  await page.touchscreen.tap(stage.x + stage.width / 2, stage.y + stage.height / 2);
  await expect.poll(async () => (await places(page)).length).toBe(1);
  return (await places(page))[0]!;
}

test("a fingertip that lands beside an atom still means it, and one further off does not", async ({ page }) => {
  await first(page, "O");
  await page.getByTestId("vial-H").click();
  await page.waitForTimeout(300);
  const [oxygen] = await places(page);
  const { hit, miss } = await page.evaluate(({ x, y }) => {
    const viewer = window.__mfViewers!["studio-3d"]!;
    // The first point to the right of the ball: the smallest miss there is.
    let gap = 0;
    while (viewer.hit(x + gap, y)) gap++;
    return { hit: gap, miss: gap + 45 };
  }, oxygen!);
  expect(hit, "the ball itself is smaller than a finger").toBeLessThan(44);
  await page.touchscreen.tap(oxygen!.x, oxygen!.y - miss);
  await page.waitForTimeout(400);
  expect(await places(page), "far from the atom, nothing is built").toHaveLength(1);
  await page.touchscreen.tap(oxygen!.x + Math.min(20, hit + 3), oxygen!.y);
  await expect.poll(async () => (await places(page)).length).toBe(2);
  const [o, h] = await places(page);
  expect(h!.x, "the hydrogen grows to the side that was tapped").toBeGreaterThan(o!.x + 8);
});

test("a growing molecule never leaves the stage", async ({ page }) => {
  await first(page, "C");
  const stage = (await page.getByTestId("host-viewport").boundingBox())!;
  const before = await page.evaluate(() => window.__mfViewers!["studio-3d"]!.project(0));
  for (let n = 2; n <= 9; n++) {
    // The outer side of the atom that is furthest to the right.
    const end = (await places(page)).reduce((a, b) => (b.x > a.x ? b : a));
    await page.touchscreen.tap(end.x + 4, end.y);
    await expect.poll(async () => (await places(page)).length).toBe(n);
    await expect.poll(async () => (await places(page)).every((p) => p.x > stage.x && p.x < stage.x + stage.width && p.y > stage.y && p.y < stage.y + stage.height), { message: `${n} atoms, all of them on the stage` }).toBe(true);
  }
  expect(await page.evaluate(() => window.__mfViewers!["studio-3d"]!.project(0)), "the view has stepped back").not.toEqual(before);
});
