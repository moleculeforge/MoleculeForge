/**
 * The sizes between a phone and a wide screen, where parts that stand side by side run out of room first, and a few places where
 * things only belong together because they stand together.
 */
import { expect, type Locator, type Page, test } from "@playwright/test";
import { cold, lab, signIn } from "./support";

const LAPTOPS = [[1024, 768], [1152, 720], [1280, 720], [1366, 625], [1440, 900], [1536, 864], [1920, 1080]] as const;

/** Controls in here that something covers or cuts off, looked for a little inside each edge. */
const covered = (box: Locator) => box.evaluate((el) => [...el.querySelectorAll<HTMLElement>("button")].flatMap((button) => {
  const { left, right, top, bottom } = button.getBoundingClientRect();
  const [x, y] = [(left + right) / 2, (top + bottom) / 2];
  const whole = [[left + 2, y], [right - 2, y], [x, top + 2], [x, bottom - 2]].every(([px, py]) => button.contains(document.elementFromPoint(px!, py!)));
  return whole ? [] : [button.getAttribute("aria-label") ?? button.textContent!.trim()];
}));

for (const [language, locale] of [["English", "en"], ["Thai", "th"]] as const) {
  test(`every element and every tool on the bench is in sight on a laptop, in ${language}`, async ({ page }) => {
    await lab(page, { locale, "game.theme": "daylight-studio" });
    await page.getByTestId("game-nav-studio").click();
    const dock = page.getByTestId("studio-dock");
    await dock.waitFor({ timeout: 60_000 });
    // The fullest bench there is: an element that has no vial of its own gets a tenth.
    await page.getByTestId("open-periodic").click();
    const hydrogen = await page.getByTestId("element-H").evaluate((el) => getComputedStyle(el).boxShadow);
    expect(hydrogen, "a white tile on a white sheet needs an edge").toContain("inset");
    await page.getByTestId("element-Br").click();
    await expect(page.getByTestId("vial-other")).toBeVisible();
    await expect(page.getByTestId("element-Br")).toBeHidden();
    for (const [width, height] of LAPTOPS) {
      await page.setViewportSize({ width, height });
      await expect(async () => expect(await covered(dock), `at ${width} × ${height}`).toEqual([])).toPass({ timeout: 5_000 });
      const words = await page.getByTestId("open-periodic").locator("span").evaluate((el) => el.getClientRects().length);
      expect(words, "the way to all the elements is named in one line").toBe(1);
      expect((await page.getByTestId("host-viewport").boundingBox())!.height, `the stage at ${width} × ${height}`).toBeGreaterThan(height * 0.6);
    }
  });
}

/** The darkest spot, from 0 to 1, in a part of the page: letters and atoms are darker than the morning light behind them. */
async function darkest(page: Page, clip: { x: number; y: number; width: number; height: number }): Promise<number> {
  const picture = (await page.screenshot({ clip })).toString("base64");
  return page.evaluate(async (data) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0))], { type: "image/png" }));
    const pen = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
    pen.drawImage(image, 0, 0);
    const { data: dots } = pen.getImageData(0, 0, image.width, image.height);
    let least = 1;
    for (let i = 0; i < dots.length; i += 4) least = Math.min(least, (0.2126 * dots[i]! + 0.7152 * dots[i + 1]! + 0.0722 * dots[i + 2]!) / 255);
    return least;
  }, picture);
}

test("the game's name and the molecule beside it leave each other room", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await cold(page, { "game.theme": "daylight-studio" });
  const title = page.getByTestId("portal").locator("h1"); // by its tag, since a role is not found while it is hidden
  await expect(page.getByTestId("portal").locator("canvas")).toBeVisible();
  for (const [width, height] of [[768, 1024], [912, 800], ...LAPTOPS] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(400); // the stage takes on its new size
    const clip = await title.evaluate((el) => {
      const words = document.createRange();
      words.selectNodeContents(el);
      const [{ x, width: long }, { y, height: high }] = [words.getBoundingClientRect(), el.getBoundingClientRect()]; // the letters' width, the line's height
      return { x, y, width: long, height: high };
    });
    expect(await darkest(page, clip), "the name is there to be read").toBeLessThan(0.2);
    await title.evaluate((el) => (el.style.visibility = "hidden"));
    expect(await darkest(page, clip), `an atom behind the name at ${width} × ${height}`).toBeGreaterThan(0.75);
    await title.evaluate((el) => (el.style.visibility = ""));
  }
});

test("the monthly pass fills step by step, and each step's gift stands under its own stretch", async ({ page }) => {
  await lab(page);
  await signIn(page, "MayFlask");
  await page.getByTestId("open-profile").click();
  const pass = page.getByTestId("pass");
  await expect(pass).toHaveAttribute("data-tier", /[123]/);
  const points = Number(await pass.getAttribute("aria-valuenow"));
  const stretches = await pass.evaluate((el) => [...el.children].map((stretch) => {
    const { left, width } = stretch.getBoundingClientRect();
    return { left, full: stretch.firstElementChild!.getBoundingClientRect().width / width };
  }));
  const gifts = await pass.locator("xpath=following-sibling::ol[1]/li").evaluateAll((all) => all.map((gift) => gift.getBoundingClientRect().left));
  expect(gifts).toHaveLength(3);
  [0, 1000, 3500, 7500].slice(0, 3).forEach((from, i) => {
    const goal = [1000, 3500, 7500][i]!;
    expect(stretches[i]!.full, `stretch ${i + 1} with ${points} points`).toBeCloseTo(Math.max(0, Math.min(1, (points - from) / (goal - from))), 1);
    expect(Math.abs(gifts[i]! - stretches[i]!.left), `gift ${i + 1} and its stretch`).toBeLessThan(3);
  });
});

test("the shelf of things for the lab reaches the bottom of a wide window, and never lies under the navigation", async ({ page }) => {
  await lab(page);
  await signIn(page, "MayFlask");
  await page.getByTestId("open-profile").click();
  await page.getByTestId("tab-wardrobe").click();
  await page.getByTestId("to-decorate").click();
  await page.getByTestId("save-lab").waitFor();
  const [shelf, navigation] = [page.getByTestId("decorate").locator("aside"), page.getByRole("navigation")];
  for (const [width, height] of LAPTOPS) {
    await page.setViewportSize({ width, height });
    const [things, ways] = [(await shelf.boundingBox())!, (await navigation.boundingBox())!];
    const apart = things.x >= ways.x + ways.width || things.y + things.height <= ways.y;
    expect(apart, `the shelf and the navigation at ${width} × ${height}`).toBe(true);
    if (width >= 1280) expect(things.y + things.height, `the shelf at ${width} × ${height}`).toBeCloseTo(height, 0);
  }
});
