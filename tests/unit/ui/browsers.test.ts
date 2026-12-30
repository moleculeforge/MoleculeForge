// @vitest-environment node
/**
 * The oldest browsers the user guide names for the web trial can read what the trial is built into. No older browser runs in
 * CI, and on one of them the page would stay empty, so the promise is compared with the build's own target.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { UserConfigFnObject } from "vite";
import { expect, it } from "vitest";
import config from "../../../ui/vite.config";

/**
 * Chrome and Edge, Firefox, Safari. All of ES2022 came with Chrome 94, Firefox 93 and Safari 16.4 (static blocks in classes;
 * Safari learnt lookbehind in the same version). Workers written as modules came to Firefox with 114, structuredClone to
 * Chrome with 98.
 */
const KNOWN: Readonly<Record<string, readonly number[]>> = { es2022: [98, 114, 16.4] };

it("the user guide names no browser too old for the web trial", () => {
  const guide = readFileSync(join(__dirname, "../../../docs/USER_GUIDE.md"), "utf8").replace(/\s+/g, " ");
  const named = /It needs Chrome or Edge ([\d.]+), Firefox ([\d.]+), Safari ([\d.]+) or newer/.exec(guide)!.slice(1).map(Number);
  const target = String((config as UserConfigFnObject)({ command: "build", mode: "lite" }).build!.target);
  expect(Object.keys(KNOWN), "a new target needs its browsers here and in the guide").toContain(target);
  KNOWN[target]!.forEach((oldest, i) => expect(named[i]).toBeGreaterThanOrEqual(oldest));
});
