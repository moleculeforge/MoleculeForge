// @vitest-environment node
/**
 * The web trial is published, and the Android app built and started, when something they are made of changes. Which
 * folders those are is read from the build itself: the game brought shared/, and neither workflow watched it.
 * On the emulator nothing may wait without a limit, or the run ends after an hour without a word about the reason.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { expect, it } from "vitest";

const ROOT = join(__dirname, "../../..");
const UI = join(ROOT, "ui");
const WORKFLOWS = join(ROOT, ".github/workflows");

/** What the interface takes from outside its own folder. */
function borrowed(): string[] {
  const config = [...readFileSync(join(UI, "vite.config.ts"), "utf8").matchAll(/here\("([^"]+)"\)/g)].map((found) => resolve(UI, found[1]!));
  const sources = readdirSync(join(UI, "src"), { recursive: true, encoding: "utf8" }).filter((file) => /\.tsx?$/.test(file)).map((file) => join(UI, "src", file))
    .flatMap((file) => [...readFileSync(file, "utf8").matchAll(/["'`]((?:\.\.\/)+[^"'`\s]+)["'`]/g)].map((found) => resolve(dirname(file), found[1]!)));
  return [...new Set([...config, ...sources].map((path) => relative(ROOT, path).split(sep).join("/")).filter((path) => !/^(\.\.|ui\/|node_modules\/)/.test(path)))].sort();
}

it("the web trial and the Android app are built again when a part of them changes", () => {
  const parts = borrowed();
  for (const folder of ["LICENSES", "data", "docs", "shared"]) expect(parts.map((path) => path.split("/")[0]), "the search finds the parts there are").toContain(folder);
  const watched = readdirSync(WORKFLOWS).flatMap((name) => {
    const workflow = readFileSync(join(WORKFLOWS, name), "utf8");
    return workflow.includes("build:lite") ? [...workflow.matchAll(/^ +paths: \[(.+)\]$/gm)].map((found) => ({ name, paths: [...found[1]!.matchAll(/"([^"]+)"/g)].map((path) => path[1]!) })) : [];
  });
  expect(watched.map(({ name }) => name)).toEqual(["android.yml", "android.yml", "pages.yml"]);
  for (const { name, paths } of watched) {
    const covers = (part: string) => paths.some((path) => (path.endsWith("/**") ? `${part}/`.startsWith(path.slice(0, -2)) : path === part));
    expect(["ui/src", ...parts].filter((part) => !covers(part)), name).toEqual([]);
  }
});

it("a test on the emulator that waits for ever ends by itself, and says where it waited", () => {
  const step = readFileSync(join(WORKFLOWS, "android.yml"), "utf8").split(/^ {6}- /m).find((part) => part.includes("android-emulator-runner@"));
  expect(step).toMatch(/^ {8}timeout-minutes: \d+/m);
  const tests = join(ROOT, "android/app/src/androidTest");
  const sources = readdirSync(tests, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".kt")).map((file) => readFileSync(join(tests, file), "utf8"));
  expect(sources.length).toBeGreaterThan(0);
  for (const source of sources) {
    expect(source).toMatch(/@get:Rule\(order = 0\)\s+val \w+: Timeout = Timeout\.seconds\(\d+\)/);
    // A scenario waits until the main thread is idle, and a page that keeps moving never lets it be: one look, before the test begins.
    expect(source.match(/\.scenario\b/g) ?? []).toHaveLength(1);
    expect(source).toMatch(/@Before\s+fun \w+\(\) \{\s+activity\.scenario\.onActivity/);
  }
});
