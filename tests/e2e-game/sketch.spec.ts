/** The flat sketch beside the stage: the same molecule on paper, drawn and changed with the mouse. */
import { expect, test } from "@playwright/test";
import { lab } from "./support";

test("a double bond is one isomer, on paper and on the stage", async ({ page }) => {
  await lab(page);
  await page.getByTestId("game-nav-studio").click();
  const sketch = page.getByTestId("sketch-2d");
  await sketch.waitFor();
  await page.waitForFunction(() => window.__mfViewers?.["studio-3d"] !== undefined);
  const at = async (atom: number) => {
    const box = (await sketch.getByTestId(`atom-2d-${atom}`).boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const drag = async (from: { x: number; y: number }, dx: number, dy: number) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + dx, from.y + dy, { steps: 6 });
    await page.mouse.up();
  };
  /** Which isomer the sketch shows: the two ends (atoms 2 and 3) are on the same side of the bond between atoms 0 and 1, or not. */
  const drawn = async () => {
    const [a, b, x, y] = [await at(0), await at(1), await at(2), await at(3)];
    const side = (p: { x: number; y: number }) => Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));
    return side(x) === side(y) ? "Z" : "E";
  };
  const built = page.getByTestId("studio-drawer").getByRole("listitem").filter({ has: page.getByTestId("flip-double-0") });
  const both = async (isomer: "E" | "Z") => {
    await expect(built).toContainText(`: ${isomer}`);
    await expect(async () => expect(await drawn()).toBe(isomer)).toPass();
  };

  // A chain in a zigzag, then its middle bond double and the hydrogens. It settles on the stage after every stroke.
  const paper = (await sketch.boundingBox())!;
  await page.mouse.click(paper.x + paper.width / 2, paper.y + paper.height / 2);
  await drag(await at(0), 60, 0);
  await expect(sketch.getByTestId("atom-2d-1")).toBeVisible();
  await drag(await at(0), -30, -52);
  await expect(sketch.getByTestId("atom-2d-2")).toBeVisible();
  await drag(await at(1), 30, 52);
  await expect(sketch.getByTestId("atom-2d-3")).toBeVisible();
  const [left, right] = [await at(0), await at(1)];
  await page.mouse.click((left.x + right.x) / 2, (left.y + right.y) / 2);
  await page.getByTestId("studio-fill").click();
  await both("E");
  await expect(page.getByTestId("formula-pill")).toHaveText("C4H8");

  // An end drawn on the other side makes the other isomer, and turning the bond over turns it on paper as well.
  await page.getByTestId("studio-select").click();
  const end = await at(3);
  await drag(end, 24, 2 * ((await at(1)).y - end.y));
  await both("Z");
  await page.getByTestId("flip-double-0").click();
  await both("E");
});
