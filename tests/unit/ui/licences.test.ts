// @vitest-environment node
/**
 * Whatever a build contains travels with its licence. The web trial and the Android app show the committed file, so a
 * package that arrives without a run of scripts/collect_licenses.py goes out without its text. (Versions are left to the
 * release, which runs the script again for every installer.)
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "../../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

/** Where Node finds a package that another one asks for. */
function find(name: string, from: string): string {
  for (let at = from; at !== dirname(at); at = dirname(at)) {
    const folder = join(at, "node_modules", name);
    if (existsSync(folder)) return realpathSync(folder);
  }
  throw new Error(`${name} is not installed for ${from}`);
}

/** Everything a workspace package runs on, and what that runs on. */
function shipped(project: string): string[] {
  const names = new Map<string, string>();
  const visit = (folder: string) => {
    const { dependencies = {} } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
    for (const name of Object.keys(dependencies)) {
      const found = find(name, folder);
      if (names.has(found)) continue;
      names.set(found, name);
      visit(found);
    }
  };
  visit(join(ROOT, project));
  return [...new Set(names.values())].sort();
}

/** The rows of one section of the notices: component, version, licence, texts. */
const rows = (title: string) =>
  read("LICENSES/THIRD_PARTY_NOTICES.md").split("\n## ").find((section) => section.startsWith(title))!
    .split("\n").filter((line) => line.startsWith("| ") && !line.startsWith("| Component")).map((line) => line.slice(2, -2).split(" | "));

describe.each([["ui", "User interface (npm)"], ["server", "Game server (npm"]])("the licences of what %s runs on", (project, title) => {
  it("are all in the notices, with their texts", () => {
    const listed = rows(title);
    expect(shipped(project).length).toBeGreaterThan(20);
    expect(shipped(project).filter((name) => !listed.some(([component]) => component === name))).toEqual([]);
    for (const [component, , , texts] of listed) for (const file of texts!.split("<br>")) expect(existsSync(join(ROOT, "LICENSES", file)), `${component}: ${file}`).toBe(true);
  });
});

it("the file the web trial and the Android app show has every package of the interface", () => {
  const shown = read("LICENSES/lite/THIRD_PARTY_LICENSES.txt").split("\n");
  expect(rows("User interface (npm)").filter(([name, version, licence]) => !shown.includes(`${name} ${version} (${licence})`))).toEqual([]);
  expect(shipped("ui").filter((name) => !shown.some((line) => line.startsWith(`${name} `)))).toEqual([]);
});
