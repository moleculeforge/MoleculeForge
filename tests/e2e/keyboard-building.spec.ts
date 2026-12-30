import { expect, type Page, test } from "@playwright/test";

/**
 * Audit loop 49: building without a pointer, on the desktop app with its engine. The canvas takes a mouse, a pen or
 * touch; the keyboard builds and changes a structure through the inspector's SMILES field, turns and zooms the 3D
 * view, and reaches the build palette.
 */

// A control that is missing fails the test within a minute, not at the 40-minute limit the journey needs.
test.use({ actionTimeout: 60_000 });

async function start(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("moleculeforge.onboarding", "done-3d");
      localStorage.setItem("moleculeforge.locale", "en");
      localStorage.setItem("moleculeforge.theme", "light");
    } catch {
      /* storage unavailable: defaults apply */
    }
  });
  await page.goto("");
  await expect(page.getByTestId("engine-status")).toHaveClass(/success/, { timeout: 120_000 });
}

/**
 * The share of a screenshot of the 3D view that the structure covers: the pixels unlike its background, which is the
 * commonest colour. Decoded by the page itself, so the test needs no image library.
 */
async function covered(page: Page, png: Buffer): Promise<number> {
  return page.evaluate(async (b64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${b64}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    const counts = new Map<number, number>();
    for (let i = 0; i < data.length; i += 4) {
      const colour = ((data[i]! >> 4) << 8) | ((data[i + 1]! >> 4) << 4) | (data[i + 2]! >> 4);
      counts.set(colour, (counts.get(colour) ?? 0) + 1);
    }
    return 1 - Math.max(...counts.values()) / (image.width * image.height);
  }, png.toString("base64"));
}

/** Press Tab until `testId` has the focus, as a keyboard user would reach it; fails if it never does. */
async function tabTo(page: Page, testId: string, limit = 120): Promise<void> {
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press("Tab");
    if (await page.evaluate((id) => (document.activeElement as HTMLElement | null)?.dataset.testid === id, testId)) return;
  }
  throw new Error(`${testId} was not reached with Tab`);
}

test("a structure is built and changed from the keyboard alone", async ({ page }) => {
  await start(page);
  await tabTo(page, "molecule-smiles");
  await page.keyboard.type("c1ccccc1O phenol");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("formula")).toHaveText("C6H6O");
  await expect(page.getByTestId("molecule-name")).toHaveValue("phenol");
  await expect(page.getByTestId("toast-success").filter({ hasText: "Built from SMILES" })).toBeVisible();
  // What a screen reader is told the two views show (the 2D drawing once the layout shows both).
  await expect(page.getByRole("application", { name: "3D view of C6H6O, 13 atoms" })).toBeVisible();
  await page.getByRole("radiogroup", { name: "Layout" }).getByRole("radio", { name: "2D and 3D side by side" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("img", { name: "2D drawing of C6H6O, 13 atoms" })).toBeVisible();
  await tabTo(page, "molecule-smiles");
  // The field then shows the structure's own SMILES, and changing it changes the structure.
  const field = page.getByTestId("molecule-smiles");
  await expect(field).toHaveValue("Oc1ccccc1");
  await page.keyboard.press("Control+a");
  await page.keyboard.type("CCO");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("formula")).toHaveText("C2H6O");
  await expect(field).toHaveValue("CCO");
  // Undo, from the notice, brings phenol back.
  await page.getByTestId("toast-success").filter({ hasText: "Built from SMILES" }).last().getByRole("button", { name: "Undo" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("formula")).toHaveText("C6H6O");
});

test("a SMILES the engine cannot read is refused with the reason, and nothing changes", async ({ page }) => {
  await start(page);
  const field = page.getByTestId("molecule-smiles");
  await field.fill("CCO");
  await field.press("Enter");
  await expect(page.getByTestId("formula")).toHaveText("C2H6O");
  await field.fill("C1CC(");
  await field.press("Enter");
  await expect(page.getByTestId("molecule-smiles-error")).toBeVisible();
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByTestId("formula")).toHaveText("C2H6O");
  await field.press("Escape");
  await expect(field).toHaveValue("CCO");
  await expect(page.getByTestId("molecule-smiles-error")).toHaveCount(0);
});

test("the 3D view turns, zooms and fits from the keyboard", async ({ page }) => {
  await start(page);
  const field = page.getByTestId("molecule-smiles");
  await field.fill("CC(=O)Oc1ccccc1C(=O)O aspirin");
  await field.press("Enter");
  await expect(page.getByTestId("formula")).toHaveText("C9H8O4");
  // The message about it lies over a corner of the view and goes by itself after a while: gone before the first picture.
  await page.getByTestId("toast-success").getByRole("button", { name: "Dismiss" }).click();
  await expect(page.getByTestId("toast-success")).toHaveCount(0);
  const view = page.getByRole("application", { name: /3D view of C9H8O4/ });
  await tabTo(page, "viewer-3d");
  await expect(view).toBeFocused();
  const shot = async () => {
    await page.waitForTimeout(400);
    return view.screenshot({ animations: "disabled" });
  };
  const first = await shot();
  const size = await covered(page, first);
  // The arrows turn the structure: another picture.
  await page.keyboard.press("ArrowRight");
  const turned = await shot();
  expect(turned.equals(first)).toBe(false);
  const turnedSize = await covered(page, turned);
  // Plus brings it nearer (1.25 times as large, so about 1.56 times the area); minus takes it further away.
  await page.keyboard.press("+");
  const nearer = await covered(page, await shot());
  await page.keyboard.press("-");
  await page.keyboard.press("-");
  const further = await covered(page, await shot());
  // 0 fits it to the view: the size it had at first.
  await page.keyboard.press("0");
  const fitted = await covered(page, await shot());
  // Controls drawn over the view cover a constant share of it (about 5% here), so the changes are compared: one
  // press nearer adds about half the structure's area (about 2% of the view for aspirin), two further take more away.
  expect(nearer - turnedSize).toBeGreaterThan(0.01);
  expect(nearer - further).toBeGreaterThan(0.015);
  expect(further).toBeLessThan(turnedSize);
  // Fitting brings back the picture's first size exactly, a full step nearer than it was.
  expect(Math.abs(fitted - size)).toBeLessThan(0.004);
  expect(fitted - further).toBeGreaterThan(0.008);
  // The keys did not reach the Build shortcuts: still the same structure.
  await expect(page.getByTestId("formula")).toHaveText("C9H8O4");
});

test("Shift+B takes the focus into the build palette, and back to its button when it closes from inside", async ({ page }) => {
  await start(page);
  const palette = page.getByTestId("build-palette");
  // The palette starts open on a wide window. A keyboard user who has reached its button with Tab hides it with
  // Shift+B, and shows it again with the focus in its search box.
  await expect(palette).toBeVisible();
  await tabTo(page, "build-palette-toggle");
  await page.keyboard.press("Shift+B");
  await expect(palette).toHaveCount(0);
  await expect(page.getByTestId("build-palette-toggle")).toBeFocused();
  await page.keyboard.press("Shift+B");
  await expect(page.getByTestId("build-search")).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(palette).toContainText("Rings");
  // The focus is on a control inside the palette (not the search box, where Shift+B types a capital B).
  await expect(palette.locator("button:focus, [role=tab]:focus, [role=radio]:focus")).toHaveCount(1);
  await page.keyboard.press("Shift+B");
  await expect(palette).toHaveCount(0);
  await expect(page.getByTestId("build-palette-toggle")).toBeFocused();

  // A mouse user's focus stays where it was, so the next shortcut still reaches the app: 2 picks the double bond.
  await page.getByTestId("formula").click();
  await page.keyboard.press("Shift+B");
  await expect(palette).toBeVisible();
  await expect(page.getByTestId("build-search")).not.toBeFocused();
  await page.keyboard.press("2");
  await expect(page.getByRole("radiogroup", { name: "Bond order" }).getByRole("radio", { name: "Double bond" })).toHaveAttribute("data-state", "on");
});
