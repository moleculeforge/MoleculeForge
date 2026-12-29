// @vitest-environment node
/**
 * The development server prepares the packages it finds from its entries, and does not look inside workers. One that brings
 * a package of its own made the server prepare it with the page already open, and reload the page to use it: on a fresh
 * checkout, in the middle of a browser test.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { UserConfigFnObject } from "vite";
import { expect, it } from "vitest";
import config from "../../../ui/vite.config";

const UI = join(__dirname, "../../../ui");

it("the development server looks for packages in every worker too", () => {
  const { entries } = (config as UserConfigFnObject)({ command: "serve", mode: "lite" }).optimizeDeps!;
  const sources = readdirSync(join(UI, "src"), { recursive: true, encoding: "utf8" }).filter((file) => /\.tsx?$/.test(file)).map((file) => join("src", file));
  const workers = sources.flatMap((file) => [...readFileSync(join(UI, file), "utf8").matchAll(/new (?:Shared)?Worker\(\s*new URL\("([^"]+)"/g)].map((found) => join(dirname(file), found[1]!)));
  expect(workers, "the search finds the worker there is").toContain("src/lite/worker.ts");
  for (const worker of workers) expect(entries).toContain(worker);
});
