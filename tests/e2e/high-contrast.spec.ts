import { expect, type Locator, type Page, test } from "@playwright/test";

/**
 * Audit loop 50: Windows high contrast and the other forced-colour modes. They repaint text, backgrounds and borders in
 * the person's system colours and drop shadows, but leave SVG strokes and fills as drawn. So the selected tool, element,
 * screen and option (shown only by a background) looked like the others, switches lost their thumb, inputs and cards
 * their edge (a shadow), and structures drawn in the theme's ink vanished on a background of the same shade.
 */

// A control that is missing fails the test within a minute, not at the 40-minute limit the journey needs.
test.use({ actionTimeout: 60_000 });

async function start(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.addInitScript((t) => {
    try {
      localStorage.setItem("moleculeforge.onboarding", "done-3d");
      localStorage.setItem("moleculeforge.locale", "en");
      localStorage.setItem("moleculeforge.theme", t);
    } catch {
      /* storage unavailable: defaults apply */
    }
  }, theme);
  await page.goto("");
  await expect(page.getByTestId("engine-status")).toHaveClass(/success/, { timeout: 120_000 });
}

type Look = { mean: number; spread: number; text: number; rightEdge: number; startEnd: number };

/**
 * How an element is drawn: its mean luminance (0–255), the spread between its darkest and lightest tenth of pixels,
 * the share of its pixels in the system's text colour (within 60 of CanvasText's luminance), and that share in its two
 * rightmost columns of pixels (where a track's outline ends), and how far the mean luminance of its first tenth
 * differs from its last tenth inside its edge pixels (a filled part against an empty one). Decoded by the page.
 */
async function look(page: Page, target: Locator, canvasText: number): Promise<Look> {
  const png = await target.screenshot({ animations: "disabled" });
  return page.evaluate(
    async ([b64, ink]) => {
      const image = new Image();
      image.src = `data:image/png;base64,${b64}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, image.width, image.height);
      const lum: number[] = [];
      for (let i = 0; i < data.length; i += 4) lum.push(0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!);
      const sorted = [...lum].sort((a, b) => a - b);
      const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
      const isInk = (v: number) => Math.abs(v - (ink as number)) < 60;
      const edge = lum.filter((_, i) => i % image.width >= image.width - 2);
      const w = image.width;
      const h = image.height;
      const band = (from: number, to: number) => {
        const v: number[] = [];
        for (let y = 1; y < h - 1; y++) for (let x = Math.max(1, from); x < Math.min(w - 1, to); x++) v.push(lum[y * w + x]!);
        return v.reduce((s, x) => s + x, 0) / Math.max(1, v.length);
      };
      return {
        mean: lum.reduce((s, v) => s + v, 0) / lum.length,
        spread: at(0.9) - at(0.1),
        text: lum.filter(isInk).length / lum.length,
        rightEdge: edge.filter(isInk).length / edge.length,
        startEnd: Math.abs(band(0, Math.ceil(w / 10)) - band(Math.floor((w * 9) / 10), w)),
      };
    },
    [png.toString("base64"), canvasText] as const,
  );
}

// Each theme under each scheme: a drawing in the theme's ink matches the background when they differ, and a selected
// option in the theme's own colours matches it when they agree.
const PAIRINGS = [["light", "dark", 255], ["dark", "light", 0], ["dark", "dark", 255], ["light", "light", 0]] as const;
for (const [theme, scheme, canvasText] of PAIRINGS) {
  test(`in forced colours (${scheme} system colours, ${theme} theme) states, switches, edges and drawings stay visible`, async ({ page }) => {
    await start(page, theme);
    const field = page.getByTestId("molecule-smiles");
    await field.fill("CCO ethanol");
    await field.press("Enter");
    await expect(page.getByTestId("formula")).toHaveText("C2H6O");
    // The notice would cover the inspector's switches, and the field's focus ring is drawn outside its box.
    await page.getByTestId("toast-success").getByRole("button", { name: "Dismiss" }).click();
    await expect(page.getByTestId("toast-success")).toHaveCount(0);
    await field.evaluate((el) => (el as HTMLElement).blur());
    await page.emulateMedia({ forcedColors: "active", colorScheme: scheme });
    const report: Record<string, unknown> = {};

    // The chosen element, screen and render style stand out from the others.
    const carbon = await look(page, page.getByTestId("element-C"), canvasText);
    const hydrogen = await look(page, page.getByTestId("element-H"), canvasText);
    const build = await look(page, page.getByTestId("nav-build"), canvasText);
    const library = await look(page, page.getByTestId("nav-library"), canvasText);
    const style = page.getByRole("radiogroup", { name: "3D style" });
    const ballAndStick = await look(page, style.getByRole("radio", { checked: true }), canvasText);
    const sticks = await look(page, style.getByRole("radio", { checked: false }).first(), canvasText);
    Object.assign(report, { carbon, hydrogen, build, library, ballAndStick, sticks });

    // A switch shows its thumb, on and off; the SMILES box has an edge.
    const on = await look(page, page.getByRole("switch", { checked: true }).first(), canvasText);
    const off = await look(page, page.getByRole("switch", { checked: false }).first(), canvasText);
    const smiles = await look(page, field, canvasText);
    Object.assign(report, { on, off, smiles });

    // A fragment in the build palette and a structure in the library are drawn in the system's text colour.
    const benzene = await look(page, page.getByTestId("fragment-benzene").locator("svg"), canvasText);
    await page.getByTestId("nav-library").click();
    const drawing = page.locator('[data-testid^="library-card-"] svg[role="img"]').first();
    const card = await look(page, drawing, canvasText);
    // An atom label: its letters in the system's text colour on the system's background.
    const label = await look(page, drawing.locator("text").first(), canvasText);
    // Label backgrounds are the system's background colour (the theme's surface would sit under the letters).
    const halos = await page.evaluate(() => {
      const reference = document.createElement("div");
      reference.style.backgroundColor = "Canvas";
      document.body.append(reference);
      const canvas = getComputedStyle(reference).backgroundColor;
      reference.remove();
      const fills = [...document.querySelectorAll('[data-testid^="library-card-"] svg rect')].map((r) => getComputedStyle(r).fill);
      return { count: fills.length, other: fills.filter((f) => f !== canvas) };
    });
    // The 2D sketch too, beside the 3D view.
    await page.getByTestId("nav-build").click();
    await page.getByRole("radiogroup", { name: "Layout" }).getByRole("radio", { name: "2D and 3D side by side" }).click();
    const sketch = await look(page, page.getByTestId("sketch-2d"), canvasText);
    Object.assign(report, { benzene, card, label, sketch });
    // Inside a selected control everything takes the selection's colours: here a command whose key hint has a colour
    // and a background of its own in the theme.
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill("open");
    await expect(page.locator('[role="option"][aria-selected="true"] kbd')).toBeVisible();
    const offColour = await page.evaluate(() =>
      [...document.querySelectorAll('[aria-pressed="true"], [role="radio"][aria-checked="true"], [role="option"][aria-selected="true"], [aria-current="page"]')].flatMap((control) =>
        [...control.querySelectorAll("*")]
          .filter((el) => getComputedStyle(el).color !== getComputedStyle(control).color || !["rgba(0, 0, 0, 0)", "transparent"].includes(getComputedStyle(el).backgroundColor))
          .map((el) => `${control.textContent?.trim().slice(0, 20)}: ${el.tagName}`),
      ),
    );
    await page.keyboard.press("Escape");
    const why = JSON.stringify(report);

    // A selected control is drawn in the system's selection colours, far from its neighbours' background.
    expect(Math.abs(carbon.mean - hydrogen.mean), why).toBeGreaterThan(60);
    expect(Math.abs(build.mean - library.mean), why).toBeGreaterThan(60);
    expect(Math.abs(ballAndStick.mean - sticks.mean), why).toBeGreaterThan(50);
    // Both switches show a thumb against their track.
    expect(on.spread, why).toBeGreaterThan(150);
    expect(off.spread, why).toBeGreaterThan(150);
    // …and its track's outline, at the end the thumb is not at.
    expect(off.rightEdge, why).toBeGreaterThan(0.02);
    // The field's edge, the fragment's bonds and the library structure's bonds are in the system's text colour.
    expect(smiles.text, why).toBeGreaterThan(0.04);
    expect(benzene.text, why).toBeGreaterThan(0.01);
    expect(card.text, why).toBeGreaterThan(0.01);
    expect(label.spread, why).toBeGreaterThan(150);
    expect(sketch.text, why).toBeGreaterThan(0.004);
    expect(offColour).toEqual([]);
    expect(halos.count).toBeGreaterThan(0);
    expect(halos.other).toEqual([]);
  });
}

test("in forced colours a running calculation's progress bar shows how far it has got", async ({ page }) => {
  await start(page, "light");
  const field = page.getByTestId("molecule-smiles");
  await field.fill("CCO ethanol");
  await field.press("Enter");
  await expect(page.getByTestId("formula")).toHaveText("C2H6O");
  await page.emulateMedia({ forcedColors: "active", colorScheme: "dark" });
  await page.getByTestId("nav-simulate").click();
  await page.getByRole("radio", { name: "Thorough" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  const bar = page.getByRole("progressbar");
  await expect(async () => expect(Number(await bar.getAttribute("aria-valuenow"))).toBeGreaterThanOrEqual(10)).toPass({ timeout: 120_000 });
  const progress = await look(page, bar, 255);
  await page.getByRole("button", { name: "Cancel" }).click();
  // The filled part (the system's highlight) stands out from the track, whose outline shows where it ends.
  expect(progress.startEnd, JSON.stringify(progress)).toBeGreaterThan(60);
  expect(progress.rightEdge, JSON.stringify(progress)).toBeGreaterThan(0.1);
});
