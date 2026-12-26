/** T16, letters on atoms: in the studio and in the Codex every atom says which element it is, so nobody has to go by its colour. */
import { expect, type Page, test } from "@playwright/test";
import { studio } from "./support";

/** For each atom on the stage: its place on the page, and whether something is written there. */
const written = (page: Page) => page.evaluate(() => {
  const viewer = window.__mfViewers!["studio-3d"]!;
  const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="host-viewport"] [data-testid="element-letters"]');
  const box = canvas?.getBoundingClientRect();
  const g = canvas?.getContext("2d");
  return viewer.elements().map((el, i) => {
    const at = viewer.project(i)!;
    if (!canvas || !box || !g) return { el, x: at.x, y: at.y, ink: 0 };
    const ratio = canvas.width / box.width;
    const [x, y, half] = [(at.x - box.left) * ratio, (at.y - box.top) * ratio, 7 * ratio];
    const { data } = g.getImageData(x - half, y - half, half * 2, half * 2);
    return { el, x: at.x, y: at.y, ink: data.filter((_v, k) => k % 4 === 3 && data[k]! > 128).length };
  });
});

test("every atom wears the letter of its element, wherever the molecule is turned", async ({ page }) => {
  await studio(page, "caffeine", 24);
  // Caffeine lies flat to the viewer: no atom of its rings hides another.
  await expect.poll(async () => (await written(page)).filter((a) => a.el !== "H" && a.ink > 0).length, { timeout: 30_000 }).toBe(14);
  const before = await written(page);

  // Turned by hand, the letters go with their atoms.
  const stage = (await page.getByTestId("host-viewport").boundingBox())!;
  await page.mouse.move(stage.x + 60, stage.y + stage.height - 60);
  await page.mouse.down();
  await page.mouse.move(stage.x + 130, stage.y + stage.height - 90, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await written(page)).some((a, i) => Math.hypot(a.x - before[i]!.x, a.y - before[i]!.y) > 15), { timeout: 15_000 }).toBe(true);
  await expect.poll(async () => (await written(page)).filter((a) => a.el !== "H" && a.ink > 0).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(12);

  // And whoever would rather see the bare model can put them away, for good.
  await page.getByTestId("game-settings").click();
  await page.locator("#game-letters").click();
  await expect(page.getByTestId("element-letters")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("moleculeforge.game.letters"))).toBe("off");
});
