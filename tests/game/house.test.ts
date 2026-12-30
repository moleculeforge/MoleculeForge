/**
 * The house rules of the game's code (invariant 7 of CLAUDE.md): nothing silences the compiler, the linter or an error,
 * no test is left out, and nothing is promised that is not there.
 */
import { readdirSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "../..");
const PLACES = ["shared", "server/src", "ui/src/game", "tests/game", "tests/game-ui", "tests/redteam", "tests/chem-precision", "tests/e2e-game", "scripts"];
const files = PLACES.flatMap((place) =>
  readdirSync(join(ROOT, place), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && /\.(ts|tsx|mjs|css)$/.test(f.name) && !f.parentPath.includes("node_modules") && f.name !== basename(import.meta.filename))
    .map((f) => join(f.parentPath, f.name)),
);

const RULES: Readonly<Record<string, RegExp>> = {
  "a compiler error that is silenced": /@ts-(ignore|expect-error|nocheck)\b/,
  "a value whose type is thrown away": /\bas any\b|<any>|:\s*any\b/,
  "a lint rule that is switched off": /eslint-disable|biome-ignore|stylelint-disable/,
  "an error that nobody hears of": /\bcatch\s*(\([^)]*\))?\s*\{\s*\}|\.catch\(\(\)\s*=>\s*(\{\s*\}|undefined|null)\s*\)/,
  "a test that is left out, or the only one that runs": /\b(it|test|describe)\.(skip|only|todo|fixme|skipIf|runIf)\b|\bx(it|describe)\(/,
  "work that is put off": /\b(TODO|FIXME|XXX|HACK)\b/,
  "text that stands in for the real one": /lorem ipsum|coming soon|เร็ว ๆ นี้|placeholder text/i,
};

const lines = (rule: RegExp, among = files): string[] =>
  among.flatMap((file) => readFileSync(file, "utf8").split("\n").flatMap((line, i) => (rule.test(line) ? [`${relative(ROOT, file)}:${i + 1}: ${line.trim().slice(0, 120)}`] : [])));

describe("the house rules", () => {
  it("are checked on the whole game", () => {
    expect(files.length).toBeGreaterThan(120);
    for (const part of ["shared/src/scoring.ts", "server/src/app.ts", "ui/src/game/bridge/adapter.ts", "tests/redteam/server/vectors.test.ts"]) expect(files.map((f) => relative(ROOT, f))).toContain(part);
  });

  it.each(Object.entries(RULES))("allow no %s", (_what, rule) => {
    expect(lines(rule)).toEqual([]);
  });

  // It is set in ui/playwright.game.config.ts, with room for a machine five times slower. A shorter one would measure the machine.
  it("leave it to the configuration how long a step in the browser may take", () => {
    const suite = files.filter((file) => relative(ROOT, file).startsWith(join("tests", "e2e-game")));
    expect(suite.length).toBeGreaterThan(8);
    expect(lines(/\b(timeout|\w+Timeout): ?\d|\btest\.(setTimeout|slow)\(/, suite)).toEqual([]);
  });
});
