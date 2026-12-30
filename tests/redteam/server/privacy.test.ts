/** What the manual and the README promise about the data on a game server, held against the server itself. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CodexState } from "../../../shared/src/api.ts";
import { PASSWORD, World } from "./support.ts";

const DAY = 24 * 3_600_000;
const text = (document: string) => readFileSync(join(import.meta.dirname, "../../..", document), "utf8").replace(/\s+/g, " ");

let world: World;
beforeEach(async () => {
  world = await World.open();
});
afterEach(() => world.close());

/** Every row of every table, but for the catalogue. */
async function everything(): Promise<string> {
  const { db } = world.app;
  const tables = (await db.all("SELECT name FROM sqlite_master WHERE type = 'table'")).map((t) => String(t.name)).filter((name) => name !== "molecules_catalog");
  expect(tables).toHaveLength(10);
  return JSON.stringify(await Promise.all(tables.map((name) => db.all(`SELECT * FROM ${name}`))));
}

describe("what a game server keeps", () => {
  it("is a guest's results for as many days as the manual and the README say, and then nothing", async () => {
    const days = Number(/for (\d+) days if you play as a guest/.exec(text("docs/PRINCIPLES.md"))![1]);
    expect(text("README.md")).toContain(`under a random number, for ${days} days`);
    const guest = world.visitor();
    await guest.make("water");
    const id = /^[\w-]+/.exec(decodeURIComponent(guest.cookies.get("mf_guest")!))![0];
    expect(await everything()).toContain(id);

    world.now += days * DAY - 120_000;
    await world.app.tick();
    expect((await guest.get<CodexState>("/api/game/codex")).body.cards.map((c) => c.key)).toEqual(["water"]);

    world.now += 2 * DAY; // rows go within a day of the hour they run out
    await world.app.tick();
    expect(await everything()).not.toContain(id);
  });

  it("is an account's results for as long as the account exists", async () => {
    const player = await world.player("Stayer");
    await player.make("water");
    world.now += 400 * DAY;
    await world.app.tick();
    player.token = null;
    const { body } = await player.post<{ accessToken: string }>("/api/auth/signin", { identifier: "Stayer", password: PASSWORD });
    player.token = body.accessToken;
    expect((await player.get<CodexState>("/api/game/codex")).body.cards.map((c) => c.key)).toEqual(["water"]);
  });

  it("is never a password or a network address", async () => {
    const guest = world.visitor();
    await guest.make("water");
    const player = await world.player("Private");
    await player.make("ethanol");
    await world.visitor().post("/api/auth/signin", { identifier: "Private", password: `${PASSWORD}!` });
    await world.visitor().post("/api/auth/forgot-password", { email: `${Buffer.from("Private").toString("hex")}@example.org` });
    await world.app.idle();
    const kept = await everything();
    expect(kept).toContain("Private");
    expect(kept).not.toContain(PASSWORD);
    expect(kept).not.toMatch(/10\.0\.0\.\d/); // where every visitor of these tests comes from
  });
});
