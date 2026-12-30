/**
 * The style sheet the app is built with. A screen defined by a raw media query (`short`) silently
 * switched off every `max-*` variant in Tailwind 3, which took the phone layout of the whole app
 * with it: the dock ran off the side of the screen and the element vials collapsed to nothing.
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { LOW_QUERY } from "@/game/lib/low";

const ui = join(__dirname, "../../../ui");
let css = "";

beforeAll(() => {
  css = execFileSync(join(ui, "node_modules/.bin/tailwindcss"), ["-c", join(ui, "tailwind.config.ts"), "-i", join(ui, "src/design-system/global.css")], { cwd: ui, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 32 * 1024 * 1024 });
}, 120_000);

describe("the built style sheet", () => {
  it("has the max-* variants the layouts are written with", () => {
    expect(css).toContain("@media not all and (min-width: 768px)");
    expect(css).toContain(".max-md\\:w-full");
    expect(css).toContain(".max-lg\\:flex-wrap");
  });

  it("has the short-window variant as well", () => {
    expect(css).toContain("@media (max-height: 700px)");
    expect(css).toContain(".short\\:h-10");
  });

  it("lets the lying-down layout win over the ones for width, whichever comes first in the sheet", () => {
    // A phone on its side is narrower or wider than 768 px, so `low:` has to beat both `max-md:` and `md:`.
    const at = css.indexOf(`@media ${LOW_QUERY}`);
    expect(at).toBeGreaterThan(-1);
    expect(css).toContain(":root .low\\:flex-row");
    // One class each on the other side: the extra `:root` decides, not the order.
    expect(css).toMatch(/^\s*\.max-md\\:flex-col\s*\{/m);
    expect(css).not.toMatch(/^\s*\.low\\:/m);
  });
});
