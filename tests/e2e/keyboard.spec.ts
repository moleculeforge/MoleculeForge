import { type CDPSession, expect, type Page, test } from "@playwright/test";

/**
 * Audit loop 45: keys typed on any keyboard. Shortcuts follow the letter on the key where the keyboard types Latin
 * letters, and the key's place where it types another script (Russian, Thai, Korean, Greek…), as the operating
 * system's own shortcuts do. The number keys work on French and Czech keyboards, which type letters on them unless
 * Shift is held. A key that an input method (Japanese, Chinese, Korean, Vietnamese…) uses while it composes text is
 * left to it: Enter that chooses a conversion does not send, open or rename, and Escape that drops one does not close
 * a window or undo the typing.
 *
 * Keys go through the DevTools protocol so that each carries the character a real layout gives (`key`) with the place
 * of the key (`code`) and what Windows reports for it (`windowsVirtualKeyCode`). Input methods are driven the same
 * way: a composition is set, then ended by inserting its text, as an input method does.
 */

const ALT = 1;
const CTRL = 2;

async function start(page: Page): Promise<CDPSession> {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("moleculeforge.onboarding", "done-3d");
      localStorage.setItem("moleculeforge.locale", "en");
      localStorage.setItem("moleculeforge.theme", "light");
      localStorage.setItem("moleculeforge.canvasLayout", "split");
    } catch {
      /* storage unavailable: defaults apply */
    }
  });
  await page.goto("");
  await expect(page.getByTestId("engine-status")).toHaveClass(/success/, { timeout: 120_000 });
  return page.context().newCDPSession(page);
}

/** One key as a layout types it: its character, its place, and Windows' code for it. */
async function press(cdp: CDPSession, key: string, code: string, vk: number, modifiers = 0): Promise<void> {
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: vk, modifiers });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers });
}

/**
 * Enter or Escape taken by an input method: browsers give such a key the key code 229. Chromium sends it while the
 * composition lasts; Safari, and so the macOS app, sends it just after the composition has ended.
 */
async function pressForInputMethod(cdp: CDPSession, key: "Enter" | "Escape"): Promise<void> {
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code: key, windowsVirtualKeyCode: 229 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: key === "Enter" ? 13 : 27 });
}

/** The text an input method shows while it composes ("" drops it); `commit` ends the composition with `text`. */
const compose = (cdp: CDPSession, text: string) => cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
const commit = (cdp: CDPSession, text: string) => cdp.send("Input.insertText", { text });

/** Two frames: whatever the keys sent before would have done is on the screen. */
const settle = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

async function drawCarbon(page: Page): Promise<void> {
  const box = (await page.getByTestId("sketch-2d").boundingBox())!;
  await page.keyboard.press("c");
  await page.mouse.click(box.x + box.width * 0.45, box.y + box.height * 0.45);
  await expect(page.getByTestId("formula")).toHaveText("CH4");
}

test("shortcuts work on keyboards that type other scripts, and on the number keys of French keyboards", async ({ page }) => {
  const cdp = await start(page);
  const formula = page.getByTestId("formula");
  const box = (await page.getByTestId("sketch-2d").boundingBox())!;

  // Thai: the key in O's place types น. It picks oxygen, which a click then draws.
  await press(cdp, "น", "KeyO", 79);
  await expect(page.getByTestId("element-O")).toHaveAttribute("aria-pressed", "true");
  await page.mouse.click(box.x + box.width * 0.45, box.y + box.height * 0.45);
  await expect(formula).toHaveText("H2O");

  // Russian: Ctrl and the key in Z's place (я) undo; Ctrl and the key in Y's place (н) redo.
  await press(cdp, "я", "KeyZ", 90, CTRL);
  await expect(formula).toHaveText("—");
  await press(cdp, "н", "KeyY", 89, CTRL);
  await expect(formula).toHaveText("H2O");

  // Korean picks carbon with the key in C's place (ㅊ), Greek nitrogen with the key in N's place (ν).
  await press(cdp, "ㅊ", "KeyC", 67);
  await expect(page.getByTestId("element-C")).toHaveAttribute("aria-pressed", "true");
  await press(cdp, "ν", "KeyN", 78);
  await expect(page.getByTestId("element-N")).toHaveAttribute("aria-pressed", "true");
  // Russian Shift and the key in B's place (И) hides the build palette, as Shift+B does.
  const palette = page.getByTestId("build-palette");
  await expect(palette).toBeVisible();
  await press(cdp, "И", "KeyB", 66, 8);
  await expect(palette).toBeHidden();
  await press(cdp, "И", "KeyB", 66, 8);
  await expect(palette).toBeVisible();

  // French: the 2 key types é unless Shift is held. It still picks the double bond.
  await press(cdp, "é", "Digit2", 50);
  await expect(page.getByRole("radiogroup", { name: "Bond order" }).getByRole("radio", { name: "Double bond" })).toHaveAttribute("data-state", "on");
  // Ctrl and the 3 key (") open the library; Ctrl and the 1 key (&) the builder again.
  await press(cdp, '"', "Digit3", 51, CTRL);
  await expect(page.getByTestId("nav-library")).toHaveAttribute("aria-current", "page");
  await press(cdp, "&", "Digit1", 49, CTRL);
  await expect(page.getByTestId("nav-build")).toHaveAttribute("aria-current", "page");

  // Russian Ctrl and the key in K's place (л) open the command palette.
  await press(cdp, "л", "KeyK", 75, CTRL);
  await expect(page.getByTestId("palette-input")).toBeFocused();
  await press(cdp, "Escape", "Escape", 27);
  await expect(page.getByTestId("palette-input")).toBeHidden();
});

test("on keyboards that type Latin letters the letter on the key counts, and characters typed with AltGr are not shortcuts", async ({ page }) => {
  const cdp = await start(page);
  const formula = page.getByTestId("formula");
  await drawCarbon(page);

  // German: Z is where Y is on an English keyboard. Ctrl+Z undoes (it is not Ctrl+Y), and Ctrl+Y redoes.
  await press(cdp, "z", "KeyY", 90, CTRL);
  await expect(formula).toHaveText("—");
  await press(cdp, "y", "KeyZ", 89, CTRL);
  await expect(formula).toHaveText("CH4");

  // Dvorak: O is where S is on an English keyboard. It picks oxygen, not sulfur.
  await press(cdp, "o", "KeyS", 79);
  await expect(page.getByTestId("element-O")).toHaveAttribute("aria-pressed", "true");

  // Characters, not shortcuts: the French "," (in M's place), the Turkish ğ (in E's place), and with AltGr (Ctrl and
  // Alt on Windows) the German ² (on the 2 key) and the Polish ó (on the O key).
  let chooser = false;
  page.on("filechooser", () => (chooser = true));
  // Playwright watches for file choosers without waiting for the browser: a round trip lets it start (see openFile).
  await page.evaluate(() => undefined);
  await press(cdp, ",", "KeyM", 188);
  await press(cdp, "ğ", "KeyE", 219);
  await press(cdp, "²", "Digit2", 50, CTRL | ALT);
  await press(cdp, "ó", "KeyO", 79, CTRL | ALT);
  // AltGr and the key in Z's place on a Russian keyboard: not Ctrl+Z.
  await press(cdp, "я", "KeyZ", 90, CTRL | ALT);
  // A shortcut after them: once it has worked, the keys before it have been handled.
  await press(cdp, "n", "KeyN", 78);
  await expect(page.getByTestId("element-N")).toHaveAttribute("aria-pressed", "true");
  await settle(page);
  await expect(page.getByTestId("tool-measure")).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("tool-erase")).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("radiogroup", { name: "Bond order" }).getByRole("radio", { name: "Single bond" })).toHaveAttribute("data-state", "on");
  await expect(page.getByTestId("nav-build")).toHaveAttribute("aria-current", "page");
  expect(chooser).toBe(false);
  await expect(formula).toHaveText("CH4");
});

test("Enter and Escape that an input method uses while composing are left to it", async ({ page }) => {
  const cdp = await start(page);
  await drawCarbon(page);
  const heading = page.getByRole("heading", { level: 1 });

  // The molecule's name, in Japanese: Enter chooses the conversion, and only the next Enter renames.
  const name = page.getByTestId("molecule-name");
  await name.click();
  await compose(cdp, "めたん");
  await pressForInputMethod(cdp, "Enter");
  await commit(cdp, "メタン");
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("メタン");
  await page.keyboard.press("Enter");
  await expect(name).not.toBeFocused();
  await expect(heading).toContainText("メタン");
  // Escape drops the conversion being composed; the name being typed stays, with its other changes.
  await name.click();
  await page.keyboard.press("End");
  await compose(cdp, "がす");
  await pressForInputMethod(cdp, "Escape");
  await compose(cdp, "");
  await expect(name).toBeFocused();
  await commit(cdp, "ガス");
  await page.keyboard.press("Enter");
  await expect(heading).toContainText("メタンガス");

  // The command palette, in Safari's order (Escape just after the composition ends): it stays open.
  await page.keyboard.press("Control+k");
  const command = page.getByTestId("palette-input");
  await expect(command).toBeFocused();
  await compose(cdp, "しん");
  await compose(cdp, "");
  await pressForInputMethod(cdp, "Escape");
  await settle(page);
  await expect(command).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(command).toBeHidden();

  // The assistant, in Safari's order: the Enter that ends the composition does not send the question.
  await page.keyboard.press("Control+j");
  const ask = page.getByTestId("assistant-input");
  await ask.click();
  await compose(cdp, "ふってん");
  // Microsoft's Japanese input method turns what it composes into half-width katakana with Ctrl+O: no file opens.
  let chooser = false;
  page.on("filechooser", () => (chooser = true));
  await page.evaluate(() => undefined);
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "o", code: "KeyO", windowsVirtualKeyCode: 229, modifiers: CTRL });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "o", code: "KeyO", windowsVirtualKeyCode: 79, modifiers: CTRL });
  await settle(page);
  expect(chooser).toBe(false);
  await expect(ask).toBeFocused();
  await commit(cdp, "沸点");
  await pressForInputMethod(cdp, "Enter");
  await settle(page);
  await expect(page.getByTestId("assistant-user-turn")).toHaveCount(0);
  await expect(ask).toHaveValue("沸点");
  await commit(cdp, "は？");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("assistant-user-turn")).toHaveText("沸点は？");
  await page.keyboard.press("Control+j");

  // The periodic table's search, with Chinese pinyin, which shows the letters typed until a character is chosen.
  await page.keyboard.press("Control+2");
  const elements = page.getByTestId("periodic-search");
  await elements.click();
  await compose(cdp, "tan");
  await settle(page);
  await pressForInputMethod(cdp, "Enter");
  await commit(cdp, "碳");
  await settle(page);
  await expect(page.getByTestId("element-detail")).toHaveCount(0);
  await elements.fill("carbon");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("element-detail")).toBeVisible();

  // The manual's search: Enter that commits the pinyin letters does not open the first result; the next one does.
  await page.keyboard.press("Control+6");
  const search = page.getByTestId("manual-search");
  await search.click();
  await compose(cdp, "point");
  await expect(page.getByTestId("manual-hit").first()).toBeVisible();
  await pressForInputMethod(cdp, "Enter");
  await commit(cdp, "point");
  await settle(page);
  const article = page.getByTestId("manual-article");
  await expect(article.locator("mark")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(article.locator("mark").first()).toBeAttached();
  // Escape while composing does not clear the search either.
  await search.click();
  await page.keyboard.press("End");
  await compose(cdp, " gr");
  await pressForInputMethod(cdp, "Escape");
  await compose(cdp, "");
  await settle(page);
  await expect(search).toHaveValue("point");
});
