#!/usr/bin/env node
/**
 * Updates docs/CLAUDE_EXECUTION_STATE.json, the ledger the Stop hook reads.
 *   node scripts/game_state.mjs done T05 "evidence"      marks tasks complete
 *   node scripts/game_state.mjs converge "evidence"      only when every task is done and no defect is open
 */
import { readFileSync, writeFileSync } from "node:fs";

const FILE = new URL("../docs/CLAUDE_EXECUTION_STATE.json", import.meta.url);
const LEDGER = new URL("../docs/DEFECT_LEDGER.md", import.meta.url);
const TASKS = Array.from({ length: 28 }, (_, i) => `T${String(i + 1).padStart(2, "0")}`);

const load = () => {
  try {
    return JSON.parse(readFileSync(FILE, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return { status: "IN_PROGRESS", pass: 1, tasks: Object.fromEntries(TASKS.map((t) => [t, { status: "PENDING" }])) };
  }
};
const openDefects = () => readFileSync(LEDGER, "utf8").split("\n").filter((line) => /\|\s*OPEN\s*\|\s*$/.test(line)).length;

const [action, arg, evidence = ""] = process.argv.slice(2);
const state = load();
if (action === "done") {
  for (const id of arg.split(",")) {
    if (!TASKS.includes(id)) throw new Error(`unknown task ${id}`);
    state.tasks[id] = { status: "DONE", evidence };
  }
} else if (action === "pass") {
  state.pass = Number(arg);
} else if (action === "converge") {
  const pending = TASKS.filter((t) => state.tasks[t]?.status !== "DONE");
  if (pending.length || openDefects()) throw new Error(`cannot converge: pending ${pending.join(", ") || "none"}, open defects ${openDefects()}`);
  state.status = "CONVERGED_ZERO_DEFECTS";
  state.evidence = arg;
} else if (action !== "init") {
  throw new Error("usage: game_state.mjs init | done <T01,T02> <evidence> | pass <n> | converge <evidence>");
}
state.openDefects = openDefects();
writeFileSync(FILE, `${JSON.stringify(state, null, 2)}\n`);
console.log(state.status, `${Object.values(state.tasks).filter((t) => t.status === "DONE").length}/28`, `open defects: ${state.openDefects}`);
