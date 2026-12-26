#!/usr/bin/env node
/**
 * The whole red team in one run: V01–V35 and the 15 precision rules, wherever each of them lives.
 *
 *   node scripts/redteam.mjs            # everything, including the browser suite
 *   node scripts/redteam.mjs --no-browser
 *   node scripts/redteam.mjs --json     # machine-readable summary
 *
 * Exits 0 only when every vector and every rule is green.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const args = new Set(process.argv.slice(2));
const asJson = args.has("--json");
const browser = !args.has("--no-browser");
const say = (line) => !asJson && process.stdout.write(`${line}\n`);

/** Where each vector has to be answered. The suites name them in their test titles; one that is missing in a place counts as not green. */
const WHERE = {
  server: ["V01", "V02", "V03", "V04", "V05", "V06", "V07", "V08", "V09", "V10", "V11", "V12", "V13", "V14", "V15", "V16", "V21", "V22", "V24", "V25", "V28", "V29", "V30", "V31", "V32", "V33", "V34", "V35"],
  client: ["V17", "V19", "V23", "V26", "V27", "V32"],
  browser: ["V18", "V19", "V20", "V26", "V27"],
};
const ALL = Array.from({ length: 35 }, (_v, i) => `V${String(i + 1).padStart(2, "0")}`);

function run(command, commandArgs, cwd, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, commandArgs, { cwd, env: { ...process.env, CI: "true", ...extraEnv }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ code: code ?? 1, out }));
  });
}

/** Test titles and their state, from a vitest JSON report. Only a test that ran and passed is green: one that was skipped answers nothing. */
function fromVitest(file) {
  const report = JSON.parse(readFileSync(file, "utf8"));
  return report.testResults.flatMap((suite) => suite.assertionResults.map((t) => ({ name: [...(t.ancestorTitles ?? []), t.title].join(" "), ok: t.status === "passed" })));
}
function fromPlaywright(file) {
  const report = JSON.parse(readFileSync(file, "utf8"));
  const tests = [];
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) tests.push({ name: spec.title, ok: spec.tests.length > 0 && spec.tests.every((t) => t.results.length > 0 && t.results.every((r) => r.status === "passed")) });
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites ?? []) walk(suite);
  return tests;
}

const work = mkdtempSync(join(tmpdir(), "mf-redteam-"));
const suites = [];
try {
  const serverReport = join(work, "server.json");
  const clientReport = join(work, "client.json");
  say("Running the server's vectors and the precision rules …");
  const [server, client] = await Promise.all([
    run("node_modules/.bin/vitest", ["run", "--reporter=json", `--outputFile=${serverReport}`, "tests/redteam", "tests/chem-precision", "tests/game"], join(ROOT, "server")),
    run("node_modules/.bin/vitest", ["run", "--reporter=json", `--outputFile=${clientReport}`, "../tests/game-ui"], join(ROOT, "ui")),
  ]);
  suites.push({ name: "server", code: server.code, out: server.out, tests: fromVitest(serverReport) });
  suites.push({ name: "client", code: client.code, out: client.out, tests: fromVitest(clientReport) });
  if (browser) {
    const browserReport = join(work, "browser.json");
    // The game's other browser tests answer no vector: they run with `pnpm --dir ui e2e:game`.
    say("Running the browser's vectors (a real Chromium against a seeded world) …");
    const started = Date.now();
    const run3 = await run("node_modules/.bin/playwright", ["test", "-c", "playwright.game.config.ts", "--project", "desktop", "--trace", "off", "--reporter=json", "redteam"], join(ROOT, "ui"), { PLAYWRIGHT_JSON_OUTPUT_NAME: browserReport });
    say(`  … ${Math.round((Date.now() - started) / 1000)} s`);
    suites.push({ name: "browser", code: run3.code, out: run3.out, tests: fromPlaywright(browserReport) });
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

const everyTest = suites.flatMap((s) => s.tests);
const state = new Map(ALL.map((v) => [v, { tests: 0, failed: 0, where: [] }]));
for (const suite of suites) {
  for (const test of suite.tests) {
    for (const vector of test.name.match(/V\d\d/g) ?? []) {
      const row = state.get(vector);
      if (!row) continue;
      row.tests++;
      if (!test.ok) row.failed++;
      if (!row.where.includes(suite.name)) row.where.push(suite.name);
    }
  }
}
const rules = everyTest.filter((t) => /^\d+ /.test(t.name) || /rule \d+/i.test(t.name));
const unanswered = suites.flatMap((s) => WHERE[s.name].filter((v) => !s.tests.some((t) => t.name.includes(v))).map((v) => `${v} in ${s.name}`));
const missing = [...ALL.filter((v) => state.get(v).tests === 0), ...unanswered];
const failed = ALL.filter((v) => state.get(v).failed > 0);
const suitesFailed = suites.filter((s) => s.code !== 0).map((s) => s.name);

if (asJson) {
  process.stdout.write(`${JSON.stringify({ vectors: Object.fromEntries([...state].map(([v, r]) => [v, r])), missing, failed, suitesFailed, tests: everyTest.length }, null, 2)}\n`);
} else {
  for (const vector of ALL) {
    const row = state.get(vector);
    const mark = row.tests === 0 ? "no test" : row.failed > 0 ? `FAILED (${row.failed})` : "pass";
    say(`${vector}  ${mark.padEnd(12)} ${row.tests} test${row.tests === 1 ? "" : "s"} in ${row.where.join(", ") || "-"}`);
  }
  say(`\n${everyTest.length} tests in ${suites.map((s) => s.name).join(", ")}; ${rules.length} of them are the precision rules.`);
  for (const suite of suites.filter((s) => s.code !== 0)) say(`\n--- ${suite.name} ---\n${suite.out.split("\n").slice(-40).join("\n")}`);
  say(missing.length === 0 && failed.length === 0 && suitesFailed.length === 0 ? "\n35 / 35 vectors green." : `\nNot green: ${[...new Set([...failed, ...missing])].join(", ") || suitesFailed.join(", ")}`);
}
process.exit(missing.length === 0 && failed.length === 0 && suitesFailed.length === 0 ? 0 : 1);
