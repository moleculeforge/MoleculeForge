import { expect, type Page, test } from "@playwright/test";

/**
 * The 3D-first builder (spec item 3): build by clicking in the 3D view, attach a group from the
 * build palette, move a molecule with one undoable drag, set a bond length exactly, and see the 2D
 * sketch catch up with edits made while it was hidden. Atoms are found on screen through the 3D
 * view's development hook (window.__mfViewers), which reports where an atom is drawn and what a
 * click at a point would hit.
 */

// A missing or covered control fails the test quickly instead of waiting for the test timeout.
test.use({ actionTimeout: 30_000 });

interface ViewerHook {
  project(atom: number): { x: number; y: number } | null;
  hit(x: number, y: number): { kind: string; index: number } | null;
  elements(): string[];
}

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

/** Where on screen a click lands on `atom`, or null when other atoms hide it from this side. */
const visiblePoint = (page: Page, atom: number) =>
  page.evaluate((i) => {
    const hook = (window as unknown as { __mfViewers?: Record<string, ViewerHook> }).__mfViewers?.["viewer-3d"];
    const centre = hook?.project(i);
    if (!hook || !centre) return null;
    for (let r = 0; r <= 24; r += 2) {
      for (let k = 0; k < (r ? 16 : 1); k++) {
        const x = centre.x + r * Math.cos((k * Math.PI) / 8);
        const y = centre.y + r * Math.sin((k * Math.PI) / 8);
        const hit = hook.hit(x, y);
        if (hit?.kind === "atom" && hit.index === i) return { x, y };
      }
    }
    // Hidden, then, or drawn where a click meets nothing at all, which turning the view would only pass over.
    if (!hook.hit(centre.x, centre.y)) throw new Error(`atom ${i} is drawn where a click meets nothing`);
    return null;
  }, atom);

/** Every atom can be clicked where it is drawn, unless another one hides it. */
async function expectAtomsWithinReach(page: Page): Promise<void> {
  const count = (await elements(page)).length;
  for (let atom = 0; atom < count; atom++) await visiblePoint(page, atom);
}

/**
 * A point in the 3D view where a click lands on `atom` (not on something in front of it). If the
 * atom is hidden from where the camera is, the view is turned (a drag on empty space) until it shows.
 */
async function atomPoint(page: Page, atom: number): Promise<{ x: number; y: number }> {
  let point = await visiblePoint(page, atom);
  for (let turn = 0; !point && turn < 6; turn++) {
    const box = (await page.getByTestId("viewer-3d").boundingBox())!;
    const from = { x: box.x + 24, y: box.y + box.height / 2 + 40 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 70, from.y + (turn % 2 ? 35 : 0), { steps: 6 });
    await page.mouse.up();
    // The orbit controls ease to a stop.
    await page.waitForTimeout(400);
    point = await visiblePoint(page, atom);
  }
  expect(point, `atom ${atom} can be clicked in the 3D view`).not.toBeNull();
  return point!;
}

const elements = (page: Page) =>
  page.evaluate(() => (window as unknown as { __mfViewers?: Record<string, ViewerHook> }).__mfViewers?.["viewer-3d"]?.elements() ?? []);

const projected = (page: Page, atom: number) =>
  page.evaluate((i) => (window as unknown as { __mfViewers?: Record<string, ViewerHook> }).__mfViewers?.["viewer-3d"]?.project(i) ?? null, atom);

test("build in 3D: place, grow, attach, move, set a bond length, then see it in 2D", async ({ page }) => {
  await start(page);
  // Building in 3D is the default layout; the build palette is open beside it.
  const viewer = page.getByTestId("viewer-3d");
  await expect(viewer).toBeVisible();
  await expect(page.getByTestId("sketch-2d")).toHaveCount(0);
  await expect(page.getByTestId("build-palette")).toBeVisible();

  // Carbon on empty space: methane, with its hydrogens placed tetrahedrally.
  const box = (await viewer.boundingBox())!;
  await page.keyboard.press("c");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByTestId("formula")).toHaveText("CH4");
  await expect(page.getByRole("application", { name: "3D view of CH4, 5 atoms" })).toBeVisible();

  // Carbon on the carbon: a new carbon in place of one of its hydrogens (ethane).
  let at = await atomPoint(page, 0);
  await page.mouse.click(at.x, at.y);
  await expect(page.getByTestId("formula")).toHaveText("C2H6");

  // A hydroxyl from the palette's groups, attached to the first carbon: ethanol.
  await page.getByTestId("build-palette").getByRole("radio", { name: "Groups" }).click();
  await page.getByTestId("fragment-hydroxyl").click();
  await expect(page.getByTestId("fragment-attach")).toBeVisible();
  at = await atomPoint(page, 0);
  await page.mouse.click(at.x, at.y);
  await expect(page.getByTestId("formula")).toHaveText("C2H6O");
  await expect(page.getByRole("application", { name: "3D view of C2H6O, 9 atoms" })).toBeVisible();
  await expectAtomsWithinReach(page);

  // Every edit is one undo step.
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("formula")).toHaveText("C2H6");
  await page.keyboard.press("Control+y");
  await expect(page.getByTestId("formula")).toHaveText("C2H6O");

  // The move tool drags the whole molecule, as one undoable step that keeps its shape.
  await page.keyboard.press("g");
  const before = (await projected(page, 0))!;
  at = await atomPoint(page, 0);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 40, at.y + 10, { steps: 5 });
  await page.mouse.move(at.x + 90, at.y + 20, { steps: 5 });
  await page.mouse.up();
  const moved = (await projected(page, 0))!;
  expect(Math.hypot(moved.x - before.x, moved.y - before.y)).toBeGreaterThan(40);
  await expectAtomsWithinReach(page);
  await page.keyboard.press("Control+z");
  await expect.poll(async () => {
    const back = (await projected(page, 0))!;
    return Math.hypot(back.x - before.x, back.y - before.y);
  }).toBeLessThan(2);
  await expect(page.getByTestId("formula")).toHaveText("C2H6O");

  // Measure the C–O bond, then set it to exactly 2.5 Å from the inspector.
  await page.keyboard.press("m");
  const oxygen = (await elements(page)).indexOf("O");
  expect(oxygen).toBeGreaterThan(0);
  at = await atomPoint(page, 0);
  await page.mouse.click(at.x, at.y);
  at = await atomPoint(page, oxygen);
  await page.mouse.click(at.x, at.y);
  const measurement = page.getByTestId("measurement");
  await expect(measurement).toContainText("Distance");
  // A C–O single bond as built (about 1.4 Å). Value and unit are separate elements, so no space.
  await expect(measurement).toContainText(/Distance\s*1\.[34]\d*\s*Å/);
  await page.getByTestId("geometry-value").fill("2.5");
  await page.getByTestId("geometry-set").click();
  await expect(measurement).toContainText(/Distance\s*2\.5\s*Å/);
  await page.keyboard.press("Control+z");
  await expect(measurement).toContainText(/Distance\s*1\.[34]\d*\s*Å/);
  // A decimal comma is read in English too; "1,450" cannot be 1450 Å, so it is 1.45.
  await page.getByTestId("geometry-value").fill("1,450");
  // A click has no time limit of its own: a field that refused the text would leave it waiting for the whole test.
  await expect(page.getByTestId("geometry-set")).toBeEnabled();
  await page.getByTestId("geometry-set").click();
  await expect(measurement).toContainText(/Distance\s*1\.45\s*Å/);
  await page.keyboard.press("Control+z");
  await expect(measurement).toContainText(/Distance\s*1\.[34]\d*\s*Å/);

  // The 2D sketch, shown again, is redrawn for the edits made in 3D (and the layout is remembered).
  await page.getByRole("radio", { name: "2D and 3D side by side" }).click();
  const sketch = page.getByTestId("sketch-2d");
  await expect(sketch).toBeVisible();
  await expect(sketch.locator('[data-testid^="atom-2d-"]')).not.toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("engine-status")).toHaveClass(/success/, { timeout: 120_000 });
  await expect(page.getByTestId("sketch-2d")).toBeVisible();
});

test("the build palette searches fragments and attaches through a chosen atom", async ({ page }) => {
  await start(page);
  const palette = page.getByTestId("build-palette");
  await page.getByTestId("build-search").fill("pyr");
  await expect(palette.locator('[data-testid^="fragment-"]')).toHaveCount(3);
  await expect(palette.locator('[data-testid^="fragment-"]').filter({ hasText: /Pyridine|Pyrimidine|Pyrrole/ })).toHaveCount(3);
  await page.getByTestId("fragment-pyridine").click();
  // Pyridine on its own, on empty space.
  const viewer = page.getByTestId("viewer-3d");
  const box = (await viewer.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByTestId("formula")).toHaveText("C5H5N");
  // Choosing another attachment atom (any circled atom) changes how it attaches: here, another
  // pyridine onto the first, through a different carbon.
  const choices = page.getByTestId("fragment-attach").locator('[data-testid^="attach-atom-"]');
  await expect(choices).not.toHaveCount(0);
  await choices.last().click();
  await expect(choices.last()).toHaveAttribute("aria-pressed", "true");
  const carbon = (await elements(page)).indexOf("C");
  const at = await atomPoint(page, carbon);
  await page.mouse.click(at.x, at.y);
  await expect(page.getByTestId("formula")).toHaveText("C10H8N2");
  // The palette closes with Shift B and comes back with it.
  await page.keyboard.press("Shift+B");
  await expect(palette).toHaveCount(0);
  await page.keyboard.press("Shift+B");
  await expect(page.getByTestId("build-palette")).toBeVisible();
});

test("symmetry: the point group is kept up to date while building, and Symmetrise makes it exact", async ({ page }) => {
  await start(page);
  const box = (await page.getByTestId("viewer-3d").boundingBox())!;
  await page.keyboard.press("c");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByTestId("formula")).toHaveText("CH4");
  const group = page.getByTestId("point-group");
  const shift = page.getByTestId("symmetry-shift");
  const symmetrise = page.getByTestId("symmetrize");
  await expect(group).toHaveAttribute("data-point-group", "Td");
  await expect(shift).toHaveText("The symmetry is exact.");
  await expect(symmetrise).toBeDisabled();

  // One C–H bond stretched to 1.2 Å: within the normal tolerance, three-fold symmetry is left.
  await page.keyboard.press("m");
  let at = await atomPoint(page, 0);
  await page.mouse.click(at.x, at.y);
  at = await atomPoint(page, 1);
  await page.mouse.click(at.x, at.y);
  const measurement = page.getByTestId("measurement");
  await page.getByTestId("geometry-value").fill("1.2");
  await page.getByTestId("geometry-set").click();
  await expect(measurement).toContainText(/Distance\s*1\.2\s*Å/);
  await expect(group).toHaveAttribute("data-point-group", "C3v");
  await expect(shift).toHaveText("The symmetry is exact.");

  // With the loose tolerance the molecule is tetrahedral again, and Symmetrise makes that exact.
  await page.getByTestId("symmetry").getByRole("radio", { name: "Loose" }).click();
  await expect(group).toHaveAttribute("data-point-group", "Td");
  await expect(shift).toHaveText(/Moves atoms by up to 0\.\d+\s*Å/);
  await symmetrise.click();
  await expect(shift).toHaveText("The symmetry is exact.");
  await expect(measurement).toContainText(/Distance\s*1\.1\d*\s*Å/);

  // It was one step: undo brings the stretched bond back.
  await page.keyboard.press("Control+z");
  await expect(measurement).toContainText(/Distance\s*1\.2\s*Å/);
  await expect(symmetrise).toBeEnabled();
});
