/**
 * A player's first visit against a real server: the tour builds water, the referee scores it,
 * the Codex remembers it, and the table says where they stand. The daily mystery gives nothing away.
 */
import { expect, type Page, test } from "@playwright/test";

declare global {
  interface Window {
    __mfViewers?: Record<string, { project: (atom: number) => { x: number; y: number } | null; elements: () => string[] }>;
  }
}

const PASSWORD = "correct horse battery"; // the world's chemists all use it
const addressOf = (handle: string) => `${Buffer.from(handle).toString("hex")}@example.org`;

/** The game with its preferences set: no music, no effects, and the tour either behind or ahead. */
async function open(page: Page, { tour = false } = {}): Promise<void> {
  await page.addInitScript((tourDone) => {
    // The ceremony of last month opens by itself for anyone who has not seen it; these tests are about other things.
    const bangkok = new Date(Date.now() + 7 * 3600_000);
    const lastMonth = new Date(Date.UTC(bangkok.getUTCFullYear(), bangkok.getUTCMonth() - 1, 1));
    const lastCode = `${lastMonth.getUTCFullYear()}-${String(lastMonth.getUTCMonth() + 1).padStart(2, "0")}`;
    const preferences: Record<string, string> = { "moleculeforge.onboarding": "done-3d", "moleculeforge.theme": "quantum-midnight", "moleculeforge.game.theme": "quantum-midnight", "moleculeforge.game.music": "0", "moleculeforge.game.effects": "0", "moleculeforge.game.ceremony": lastCode };
    if (tourDone) preferences["moleculeforge.game.intro"] = "done";
    for (const [key, value] of Object.entries(preferences)) localStorage.setItem(key, value);
  }, !tour);
  await page.goto("/#play");
  await page.getByTestId("game").waitFor({ timeout: 60_000 });
}

const atomCount = (page: Page, n: number) => page.waitForFunction((count) => (window.__mfViewers?.["studio-3d"]?.elements().length ?? 0) === count, n, { timeout: 30_000 });

test("the first visit: water, drawn, scored and remembered", async ({ page }) => {
  await open(page, { tour: true });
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
  await page.getByTestId("studio-fill").click();
  await atomCount(page, 3);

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
  await open(page);
  await page.getByTestId("enter-lab").click();
  await page.getByTestId("hub").waitFor({ timeout: 60_000 });
  await page.getByTestId("sign-in").click();
  await page.getByTestId("auth-form-signIn").waitFor();
  await page.getByTestId("auth-identifier").fill(addressOf("MayFlask"));
  await page.getByTestId("auth-password").fill(PASSWORD);
  await page.getByTestId("auth-submit").click();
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
  await open(page);
  await page.getByTestId("enter-lab").click();
  await page.getByTestId("hub").waitFor({ timeout: 60_000 });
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
