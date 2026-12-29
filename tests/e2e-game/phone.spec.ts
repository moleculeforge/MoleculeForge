/**
 * The game on a phone: every screen fits, the 3D stage can be seen and tapped, and no control is
 * drawn where a thumb cannot reach it. The sizes are a Pixel 7, a small phone, the same phone lying
 * down, and a 640 × 360 window: a laptop at 300% zoom.
 */
import { expect, type Page, test } from "@playwright/test";
import { crowded, cutLetters, GUEST, lab, MEMBER, outOfReach, outranked, signIn, tooWide, tour } from "./support";

test.use({ actionTimeout: 30_000 });

const [SMALL, LYING] = [{ width: 320, height: 568 }, { width: 740, height: 340 }];
for (const [how, locale, size] of [
  ["in English", "en", null], ["in Thai", "th", null], ["a small one, in English", "en", SMALL], ["a small one, in Thai", "th", SMALL], ["lying down, in English", "en", LYING], ["lying down, in Thai", "th", LYING],
] as const) {
  test(`every place in the game fits a phone, ${how}`, async ({ page }) => {
    if (size) await page.setViewportSize(size);
    const problems: string[] = [];
    const look = async (where: string) => {
      for (const problem of [...(await outOfReach(page)), ...(await tooWide(page)), ...(await crowded(page)), ...(await cutLetters(page)), ...(await outranked(page))]) problems.push(`${where}: ${problem}`);
    };
    await lab(page, { locale });
    await tour(page, GUEST, look);
    await page.getByTestId("game-nav-hub").click();
    await signIn(page, "MayFlask");
    await tour(page, MEMBER, look);
    expect(problems, problems.join("\n")).toHaveLength(0);
  });
}

for (const [how, size] of [["upright", null], ["lying down", LYING]] as const) {
  test(`the ceremony starts each step at its title and lays nothing on top of anything, ${how}`, async ({ page }) => {
    if (size) await page.setViewportSize(size);
    await lab(page, { "game.ceremony": "" });
    await signIn(page, "MayFlask"); // the champion of last month, who has the most to be told
    const ceremony = page.getByTestId("ceremony");
    await ceremony.waitFor({ timeout: 30_000 });
    for (const step of ["0", "1", "2", "3"]) {
      await expect(ceremony).toHaveAttribute("data-step", step);
      await expect(ceremony.getByRole("heading").first()).toBeInViewport();
      // Title, note, contents and button, from the top down.
      const overlaps = await ceremony.evaluate((el) => {
        const boxes = [...el.children].slice(1).map((child) => ({ what: child.tagName, box: child.getBoundingClientRect(), inner: [...child.children].map((c) => c.getBoundingClientRect()) }));
        return boxes.flatMap(({ what, box, inner }, i) => {
          const above = boxes[i - 1]?.box.bottom ?? -Infinity;
          const spills = inner.some((c) => c.top < box.top - 1 || c.bottom > box.bottom + 1);
          return [...(box.top < above - 1 ? [`${what} ${i} starts ${Math.round(above - box.top)} px inside the one above it`] : []), ...(spills ? [`${what} ${i} is taller than its place`] : [])];
        });
      });
      expect(overlaps, `step ${step}`).toEqual([]);
      const next = page.getByTestId("ceremony-next");
      await next.scrollIntoViewIfNeeded();
      await next.click();
    }
    await expect(ceremony).toBeHidden();
  });
}

const SIZES = { "a Pixel 7": null, "a small phone": SMALL, "a phone lying down": LYING, "a laptop at 300% zoom": { width: 640, height: 360 } } as const;
for (const [device, size] of Object.entries(SIZES)) {
  test(`the 3D stage is the point of the studio, so it is never squeezed to nothing on ${device}`, async ({ page }) => {
    if (size) await page.setViewportSize(size);
    await lab(page);
    await page.getByTestId("game-nav-studio").click();
    await page.getByTestId("studio").waitFor({ timeout: 60_000 });
    const height = async () => (await page.getByTestId("host-viewport").boundingBox())?.height ?? 0;
    await expect.poll(height, { message: "the 3D stage has a real height" }).toBeGreaterThanOrEqual(160);
    expect((await page.getByTestId("host-viewport").boundingBox())!.width).toBeGreaterThan(200);
    // The first element, the way to all the others, and the button that makes it real.
    for (const id of ["vial-H", "open-periodic", "synthesize"]) await expect(page.getByTestId(id)).toBeInViewport({ ratio: 0.99 });
    expect([...(await outOfReach(page)), ...(await tooWide(page))]).toEqual([]);
    // One atom, its hydrogens, and the question that follows: the way through the studio is open on this window too.
    await page.getByTestId("vial-O").click();
    await page.getByTestId("host-viewport").scrollIntoViewIfNeeded();
    const stage = (await page.getByTestId("host-viewport").boundingBox())!;
    await page.touchscreen.tap(stage.x + stage.width / 2, stage.y + stage.height / 2);
    await page.getByTestId("studio-fill").click();
    await page.waitForFunction(() => window.__mfViewers?.["studio-3d"]?.elements().length === 3, undefined, { timeout: 30_000 });
    await page.getByTestId("synthesize").click();
    await page.getByTestId("calc-panel").waitFor({ timeout: 30_000 });
    await page.getByTestId("calc-check").scrollIntoViewIfNeeded();
    await expect(page.getByTestId("calc-check")).toBeInViewport();
    expect([...(await outOfReach(page)), ...(await tooWide(page))]).toEqual([]);
    // What is being scored can be looked at, not changed.
    await page.getByTestId("host-viewport").scrollIntoViewIfNeeded();
    const [oxygen] = await places(page);
    await page.touchscreen.tap(oxygen!.x, oxygen!.y);
    await page.waitForTimeout(400);
    expect(await places(page)).toHaveLength(3);
  });
}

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

test("Back closes what is open, warns before it takes a molecule away, and leads home before it leads out", async ({ page }) => {
  const at = (screen: string) => expect(page.getByTestId("game")).toHaveAttribute("data-screen", screen);
  const [detail, atoms] = [page.getByTestId("molecule-detail"), async () => (await places(page)).length];
  await lab(page); // from the empty page every tab starts with
  await page.getByTestId("game-nav-codex").click();
  await page.getByTestId("tile-water").click();
  await expect(detail).toBeVisible();
  await page.goBack();
  await expect(detail).toBeHidden();
  await at("codex");
  await page.goBack();
  await at("hub");

  await page.getByTestId("game-nav-studio").click();
  await page.getByTestId("vial-O").click();
  const stage = (await page.getByTestId("host-viewport").boundingBox())!;
  await page.touchscreen.tap(stage.x + stage.width / 2, stage.y + stage.height / 2);
  await page.getByTestId("studio-fill").click();
  await expect.poll(atoms).toBe(3);
  await page.getByTestId("synthesize").click();
  await page.getByTestId("calc-panel").waitFor({ timeout: 30_000 });
  await page.goBack();
  await expect(page.getByTestId("studio")).toHaveAttribute("data-phase", "draw");
  await page.goBack();
  await expect(page.getByTestId("toast-info")).toBeVisible();
  await at("studio");
  expect(await atoms(), "the molecule is still there").toBe(3);
  // A finger on the page means that the player goes on, so the next Back only warns again.
  await page.getByTestId("vial-C").click();
  await page.goBack();
  await at("studio");
  // On a keyboard Back is Alt with an arrow, and those keys do not mean that the player goes on.
  await page.keyboard.press("Alt+ArrowLeft");
  await page.goBack();
  await at("hub");
  await expect(page.getByTestId("toast-info"), "the notice is taken away; by itself it would stay six seconds").toHaveCount(0, { timeout: 4000 });
  await page.goBack();
  await expect(page).toHaveURL("about:blank");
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
