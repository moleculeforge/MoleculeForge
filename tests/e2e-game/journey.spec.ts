/**
 * A player's first visit against a real server: the tour builds water, the referee scores it,
 * the Codex remembers it, and the table says where they stand. The daily mystery gives nothing away.
 */
import { expect, type Locator, type Page, test } from "@playwright/test";
import { cold, lab, signIn } from "./support";

const atomCount = (page: Page, n: number) => page.waitForFunction((count) => (window.__mfViewers?.["studio-3d"]?.elements().length ?? 0) === count, n, { timeout: 30_000 });

/** Where the first `n` atoms of the studio appear on the screen, and which of them can be seen at their own middle. */
const seenAtoms = (page: Page, n: number) => page.evaluate((count) => Array.from({ length: count }, (_v, i) => {
  const viewer = window.__mfViewers?.["studio-3d"];
  const at = viewer?.project(i) ?? null;
  const hit = at && viewer ? viewer.hit(at.x, at.y) : null;
  return { x: at?.x ?? Number.NaN, y: at?.y ?? Number.NaN, uncovered: hit?.kind === "atom" && hit.index === i };
}), n);

test("the first visit: water, drawn, scored and remembered", async ({ page }) => {
  await cold(page, { "game.intro": "" });
  await page.getByTestId("enter-lab").click();
  await page.getByTestId("studio").waitFor({ timeout: 60_000 });

  // Orbit's tour: an oxygen on the stage, then a hydrogen with one tap on it, then the rest with +H.
  await page.getByTestId("vial-O").click();
  const stage = (await page.getByTestId("host-viewport").boundingBox())!;
  await page.mouse.click(stage.x + stage.width / 2, stage.y + stage.height / 2);
  await atomCount(page, 1);
  await page.getByTestId("vial-H").click();
  const oxygen = await page.evaluate(() => window.__mfViewers?.["studio-3d"]?.project(0) ?? null);
  expect(oxygen, "the oxygen is on screen").not.toBeNull();
  await page.mouse.click(oxygen!.x, oxygen!.y);
  await atomCount(page, 2);
  await expect.poll(async () => (await seenAtoms(page, 2)).map((a) => a.uncovered), { message: "the new hydrogen stands beside the oxygen, not in front of it" }).toEqual([true, true]);
  await page.getByTestId("studio-fill").click();
  await atomCount(page, 3);

  // "See how it bends", says Orbit: so it has to look bent, the way everybody draws water.
  await expect.poll(async () => (await seenAtoms(page, 3)).map((a) => a.uncovered)).toEqual([true, true, true]);
  const [o, ...hydrogens] = await seenAtoms(page, 3);
  const arms = hydrogens.map((h) => ({ x: h.x - o!.x, y: h.y - o!.y, turned: Math.atan2(h.y - o!.y, h.x - o!.x) }));
  const bend = (Math.abs(arms[0]!.turned - arms[1]!.turned) * 180) / Math.PI;
  expect(bend, "the angle on the screen, in degrees").toBeGreaterThan(95);
  expect(bend, "the angle on the screen, in degrees").toBeLessThan(125);
  for (const arm of arms) expect(arm.y, "a hydrogen hangs below the oxygen").toBeGreaterThan(10);

  await page.getByTestId("synthesize").click();
  await page.getByTestId("calc-panel").waitFor({ timeout: 30_000 });
  await page.getByTestId("pull-O").click();
  await page.getByTestId("polar-yes").click();
  await page.getByTestId("calc-check").click();
  await page.getByTestId("solution-panel").waitFor({ timeout: 30_000 });
  await page.getByTestId("solution-next").click();
  await page.getByTestId("victory-panel").waitFor({ timeout: 30_000 });
  await expect(page.getByTestId("victory-score")).toContainText(/\d/);

  // The molecule is in the Codex, where it can be looked at again.
  await page.getByTestId("victory-next").click();
  await page.getByTestId("game-nav-codex").click();
  await page.getByTestId("codex").waitFor();
  await expect(page.locator('[data-testid="tile-water"][data-built="true"]')).toHaveCount(1);
});

test("a chemist who signs in sees their own month on the table", async ({ page }) => {
  await lab(page);
  await signIn(page, "MayFlask");
  await expect(page.getByTestId("game")).toContainText("MayFlask's lab", { timeout: 30_000 });

  await expect(page.getByTestId("standing")).toContainText(/\d/); // the hub's banner knows the rank
  await page.getByTestId("game-nav-arena").click();
  await page.getByTestId("arena").waitFor();
  await expect(page.getByTestId("champions-podium")).toContainText("MayFlask");
  await expect(page.getByTestId("rank-footer")).toContainText(/#\d/); // their own place, under the table
  // Whoever is on the table, exactly one row can be the player's own, and the rest are other people's.
  await expect(page.locator('tr[aria-current="true"]')).toHaveCount(await page.getByTestId("row-MayFlask").count());
  await expect(page.getByTestId("row-Kaveh.R")).not.toHaveAttribute("aria-current", "true");
});

test("the daily mystery keeps its answer to itself", async ({ page }) => {
  const answers: { url: string; body: string }[] = [];
  page.on("response", async (response) => {
    if (response.url().includes("/api/game/")) answers.push({ url: response.url(), body: await response.text().catch(() => "") });
  });
  await lab(page);
  await page.getByTestId("mode-DAILY_MYSTERY").click();
  await page.getByTestId("studio").waitFor({ timeout: 60_000 });
  await page.getByTestId("mystery-timer").waitFor();

  expect(answers.length).toBeGreaterThan(0);
  for (const { url, body } of answers) {
    expect(body, url).not.toMatch(/"key"|"hash"|"answer"|"molecule"|WL1:/);
  }
  const screen = (await page.getByTestId("studio").textContent()) ?? "";
  expect(screen).not.toMatch(/WL1:/);
});

test("a field with a problem is marked, and the keyboard's ring looks the same on it as on any other", async ({ page }) => {
  await lab(page);
  await page.getByTestId("sign-in").click();
  await page.getByTestId("to-sign-up").click();
  const [name, email] = [page.getByTestId("auth-handle"), page.getByTestId("auth-email")];
  const ring = (field: Locator) => field.evaluate((el) => getComputedStyle(el).boxShadow);
  const plain = await ring(email);
  await page.getByTestId("auth-submit").click();
  await expect(page.getByTestId("auth-handle-problem")).toBeVisible();
  await expect(name).toBeFocused();
  const focused = await ring(name);
  await email.focus();
  const wrong = await ring(name);
  expect(new Set([plain, focused, wrong]).size, `${plain} | ${focused} | ${wrong}`).toBe(3);
  expect(await ring(email), "the keyboard's ring, on a field without a problem and on the one with it").toBe(focused);
});
