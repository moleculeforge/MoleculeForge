/**
 * The specification's eight screens, in its three themes and two languages, on the page a player really gets: the built
 * one, handed out by the game server itself. Nothing is missing (no 404, no error in the console, nothing asked of another
 * site), every control can be reached, no label is cut off, no key stands in for a text, and axe finds nothing serious.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { cold, crowded, cutLetters, GUEST, lab, MEMBER, outOfReach, outranked, signIn, tooWide, tour } from "./support";

/** Everything the player's pages ask for that does not arrive, or that is not the game server's to give, and every error they report. */
function listen(page: Page): string[] {
  const faults: string[] = [];
  const home = new URL(test.info().project.use.baseURL!).origin;
  const context = page.context();
  context.on("request", (request) => {
    const { origin, protocol } = new URL(request.url());
    if (origin !== home && protocol !== "data:" && protocol !== "blob:") faults.push(`asks another site for ${request.url()}`);
  });
  context.on("response", (response) => {
    if (response.status() >= 400) faults.push(`${response.status()} for ${response.request().method()} ${new URL(response.url()).pathname}`);
  });
  context.on("requestfailed", (request) => faults.push(`${request.method()} ${request.url()} failed: ${request.failure()?.errorText}`));
  context.on("console", (message) => {
    if (message.type() === "error") faults.push(`console: ${message.text()}`);
  });
  context.on("weberror", (error) => faults.push(`error: ${error.error().message}`));
  return faults;
}

/** The first part of every text's name, so that a name shown in place of its text is told apart from a player called "benzene.bell". */
function textGroups(): string[] {
  const english = join(test.info().project.testDir, "../../ui/src/locales/en");
  return readdirSync(english).flatMap((file) => Object.keys(JSON.parse(readFileSync(join(english, file), "utf8")) as object));
}

/** Words that mean a text, a number or an object did not make it onto the page. */
const slips = (page: Page) => page.evaluate((groups) => {
  const out: string[] = [];
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const words = texts.currentNode.textContent!.trim();
    const holder = texts.currentNode.parentElement!;
    if (!words || holder.closest("script, style") || !holder.checkVisibility({ visibilityProperty: true })) continue;
    const isName = /^(?:\w+:)?\w+(?:\.[\w-]+)+$/.test(words) && groups.includes(words.replace(/^\w+:/, "").split(".")[0]!);
    if (isName || /\{\{|\bundefined\b|\bNaN\b|\[object /.test(words)) out.push(`"${words.slice(0, 60)}" on the page`);
  }
  return out;
}, textGroups());

async function unreadable(page: Page): Promise<string[]> {
  // A colour on its way to another is neither. What moves for ever, like a pulse, is an animation and no transition.
  await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished)));
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  return violations.filter((v) => v.impact === "serious" || v.impact === "critical").flatMap((v) => v.nodes.slice(0, 4).map((n) => `${v.id}: ${n.target.join(" ")} ${n.any[0]?.message ?? n.all[0]?.message ?? ""}`));
}

/** Three chemists with a certificate; their accounts take on a theme here, so the other tests sign in as somebody else. */
const LOOKS = [["quantum-midnight", "Kaveh.R"], ["cozy-botanical", "orbital_oat"], ["daylight-studio", "Tetrahedra"]] as const;

for (const [theme, handle] of LOOKS) for (const [language, locale] of [["English", "en"], ["Thai", "th"]] as const) {
  const looker = (page: Page, faults: string[]) => async (where: string) => {
    await expect(page.locator("html")).toHaveAttribute("data-game-theme", theme);
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    for (const problem of [...(await outOfReach(page)), ...(await tooWide(page)), ...(await crowded(page)), ...(await cutLetters(page)), ...(await slips(page)), ...(await outranked(page)), ...(await unreadable(page))]) faults.push(`${where}: ${problem}`);
  };

  test(`a guest finds nothing missing and nothing unreadable, from the title to a scored molecule, in ${theme} and ${language}`, async ({ page }) => {
    const faults = listen(page);
    const look = looker(page, faults);
    await cold(page, { locale, "game.theme": theme });
    await expect(page.getByTestId("portal")).toBeVisible();
    await look("the title");
    await page.getByTestId("enter-lab").click();
    await tour(page, GUEST, look);

    // The studio, the calculation both ways, its worked solution, and the card.
    await page.getByTestId("game-nav-studio").click();
    await page.getByTestId("vial-O").click();
    const stage = (await page.getByTestId("host-viewport").boundingBox())!;
    await page.mouse.click(stage.x + stage.width / 2, stage.y + stage.height / 2);
    await page.getByTestId("studio-fill").click();
    await expect(page.getByTestId("formula-pill")).toHaveText("H2O");
    await look("the studio, with water");
    await page.getByTestId("synthesize").click();
    const calculation = page.getByTestId("calc-panel");
    await calculation.waitFor();
    await look("the puzzle");
    await calculation.getByRole("radio").nth(1).click();
    await expect(calculation.getByRole("textbox").first()).toBeVisible();
    await look("the formula");
    await calculation.getByRole("radio").nth(0).click();
    await page.getByTestId("pull-O").click();
    await page.getByTestId("polar-yes").click();
    await page.getByTestId("calc-check").click();
    await page.getByTestId("solution-panel").waitFor();
    await look("the worked solution");
    await page.getByTestId("solution-next").click();
    await page.getByTestId("victory-panel").waitFor();
    await expect(page.getByTestId("victory-card")).toHaveAttribute("data-face", "front");
    await look("the card");
    expect(faults, faults.join("\n")).toEqual([]);
  });

  test(`a chemist with an account finds nothing missing and nothing unreadable, in ${theme} and ${language}`, async ({ page }) => {
    const faults = listen(page);
    const look = looker(page, faults);
    await lab(page, { locale });
    await signIn(page, handle);
    await page.getByTestId("game-settings").click();
    await page.getByTestId(`theme-${theme}`).click();
    await page.keyboard.press("Escape");
    // On a desktop the drawer is open from the start, so the look at the studio takes it in.
    await tour(page, MEMBER.filter((place) => place.opens !== "studio-drawer"), look);

    // What the code on a certificate opens, in a window of its own.
    await page.getByTestId("studio-back").click();
    await page.getByTestId("open-profile").click();
    await page.getByTestId("tab-papers").click();
    const opened = page.waitForEvent("popup");
    await page.locator('a[href*="/verify/"]').first().click();
    const proof = await opened;
    await expect(proof.getByRole("heading")).toHaveCount(2); // in Thai and in English
    for (const problem of [...(await tooWide(proof)), ...(await cutLetters(proof)), ...(await slips(proof)), ...(await unreadable(proof))]) faults.push(`the certificate's page: ${problem}`);
    await proof.close();

    await page.getByTestId("tab-trophies").click();
    await page.getByTestId("replay-ceremony").click();
    const ceremony = page.getByTestId("ceremony");
    for (const step of ["0", "1", "2"]) {
      await expect(ceremony).toHaveAttribute("data-step", step);
      await look(`the ceremony, step ${step}`);
      await page.getByTestId("ceremony-next").click();
    }
    await expect(ceremony).toBeHidden();
    expect(faults, faults.join("\n")).toEqual([]);
  });
}

test.describe("on a line that fails", () => {
  // The worker that keeps the app's files for later would answer in the line's place.
  test.use({ serviceWorkers: "block" });

  test("a screen that did not arrive is asked for again, and the workbench stays in reach", async ({ page, context }) => {
    await cold(page, { locale: "th" });
    await context.setOffline(true);
    await page.getByTestId("enter-lab").click();
    const panel = page.getByTestId("error-game-hub");
    await expect(panel).toContainText("โหลดส่วนนี้ไม่สำเร็จ");
    await panel.getByRole("button", { name: "ลองอีกครั้ง" }).click();
    await expect(panel).toBeVisible();
    await page.getByTestId("error-game-hub-recover").click();
    await page.getByTestId("nav-play").click();
    await expect(panel).toBeVisible();
    await context.setOffline(false);
    await panel.getByRole("button", { name: "ลองอีกครั้ง" }).click();
    await page.getByTestId("hub").waitFor();
  });

  test("a screen whose file is gone, as after a new version, brings the new page", async ({ page }) => {
    let gone = true;
    await page.route(/\/assets\/HubScreen-[\w-]+\.js$/, (route) => (gone ? route.fulfill({ status: 404 }) : route.continue()));
    await cold(page);
    await page.getByTestId("enter-lab").click();
    const again = page.getByTestId("error-game-hub").getByRole("button", { name: "Try again" });
    await again.waitFor();
    const anew = page.waitForEvent("load");
    await again.click();
    await anew;
    gone = false;
    await page.getByTestId("enter-lab").click();
    await page.getByTestId("hub").waitFor();
  });

  test("the reader's language is asked for again", async ({ page }) => {
    let asked = 0;
    await page.route(/\/assets\/game-[\w-]+\.js$/, (route) => (asked++ ? route.continue() : route.abort("connectionreset")));
    await cold(page, { locale: "th" });
    await expect(page.getByTestId("enter-lab")).toHaveText("กลับไปที่แล็บของฉัน");
    expect(asked).toBe(2);
  });
});
