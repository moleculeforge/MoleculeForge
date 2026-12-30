/** V34: the same concurrent season on every adapter. Real PostgreSQL and Redis join in when their test URLs are set. */
import { Redis } from "ioredis";
import { describe, expect, it, vi } from "vitest";
import { type Database, PostgresDatabase, SqliteDatabase, nodePostgres, sqliteSchema } from "../../../server/src/adapters/db.ts";
import { MemoryCounters, RedisCounters } from "../../../server/src/adapters/counters.ts";
import { CountedTree, MemoryRanking, type RankingIndex, RedisRanking, type Standing, rankingKey } from "../../../server/src/adapters/ranking.ts";
import type { Ceremony, CodexState, Leaderboard } from "../../../shared/src/api.ts";
import { seasonBounds } from "../../../shared/src/seasons.ts";
import { known } from "../../game/support.ts";
import { pglite } from "./pglite.ts";
import { World, proAnswer } from "./support.ts";

const POSTGRES = process.env.MF_TEST_POSTGRES_URL;
const REDIS = process.env.MF_TEST_REDIS_URL;

async function postgres(): Promise<Database> {
  const admin = nodePostgres(POSTGRES!);
  await admin.script("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await admin.close();
  return PostgresDatabase.open(nodePostgres(POSTGRES!));
}
async function redis(): Promise<{ ranking: RankingIndex; counters: RedisCounters }> {
  const client = new Redis(REDIS!);
  await client.flushdb();
  return { ranking: new RedisRanking(client), counters: new RedisCounters(client) };
}

/** Twelve players, three rounds of simultaneous submissions, a month's end and the next month. */
async function season(db: Database, extra: { ranking?: RankingIndex; counters?: RedisCounters } = {}) {
  const world = await World.open({ db, ...extra });
  try {
    const players = [];
    for (let i = 0; i < 12; i++) players.push(await world.player(`Player-${"ABCDEFGHJKMN"[i]}x`, { school: ["Benchama", "Saint Gabriel", null][i % 3] }));
    const plan = ["water", "benzene", "caffeine", "atp", "aspirin", "menthol", "vanillin", "glucose", "ethanol", "dopamine", "sucrose", "nadh", "paclitaxel", "sodium-chloride", "heme-b"];
    const deltas: unknown[] = [];
    for (let round = 0; round < 3; round++) {
      const nonces = await Promise.all(players.map((p) => Promise.all([p.nonce(), p.nonce(round === 1 ? "STORY_CLINIC" : "RANKED_ARENA")])));
      world.now += 60_000;
      const replies = await Promise.all(players.flatMap((p, i) => {
        // Two different molecules: which of two equal ones arrives first is up to the network.
        const [first, second] = [(i * (round + 2) + round) % plan.length, (i + round) % plan.length];
        const [molecule, other] = [plan[first]!, plan[second === first ? (second + 1) % plan.length : second]!];
        return [
          p.submit(molecule, nonces[i]![0]!, i % 2 === 0 ? { calc: proAnswer(known(molecule)) } : {}),
          p.submit(other, nonces[i]![1]!, { gameMode: round === 1 ? "STORY_CLINIC" : "RANKED_ARENA" }),
        ];
      }));
      deltas.push(replies.map((r) => (r.body.status === "SCORED" ? r.body.score.final : r.body)));
      expect(replies.every((r) => r.status === 200)).toBe(true);
    }
    const live = (await players[0]!.get<Leaderboard>("/api/leaderboard/current")).body;
    const codex = (await players[3]!.get<CodexState>("/api/game/codex")).body;
    world.now = seasonBounds("2026-12").endsAt + 1000;
    const next = (await Promise.all(Array.from({ length: 10 }, () => world.visitor().get<Leaderboard>("/api/leaderboard/current")))).map((r) => r.body);
    await players[0]!.renew();
    const ceremony = (await players[0]!.get<Ceremony>("/api/season/ceremony")).body;
    const strip = (r: Ceremony["rewards"][number]) => ({ ...r, certificateToken: r.certificateToken !== null });
    return JSON.parse(JSON.stringify({
      deltas, live, next: next[0], codex: { ...codex, owned: [...codex.owned].sort(), cards: codex.cards.map((c) => ({ ...c })).sort((a, b) => a.hash.localeCompare(b.hash)) },
      ceremony: { ...ceremony, rewards: ceremony.rewards.map(strip), history: ceremony.history.map(strip) },
    })) as Record<string, unknown> & { live: Leaderboard; next: Leaderboard };
  } finally {
    await world.close();
  }
}

describe("V34 adapters agree", () => {
  it("V34 SQLite and PostgreSQL give identical rankings, scores and rewards", async () => {
    const [lite, pg] = [await season(new SqliteDatabase(":memory:")), await season(await pglite())];
    expect(lite.live.top).toHaveLength(12);
    expect(lite.live.schools).toHaveLength(2);
    expect(lite.next.museum).toHaveLength(10);
    expect(new Set(lite.live.top.map((r) => r.score)).size).toBeGreaterThan(8);
    expect(pg).toEqual(lite);
  }, 60_000);
  if (POSTGRES) it("V34 a real PostgreSQL server agrees with SQLite", async () => {
    expect(await season(await postgres())).toEqual(await season(new SqliteDatabase(":memory:")));
  }, 60_000);
  if (POSTGRES && REDIS) it("V34 PostgreSQL with Redis agrees with SQLite and the in-process tree", async () => {
    expect(await season(await postgres(), await redis())).toEqual(await season(new SqliteDatabase(":memory:")));
  }, 60_000);
  if (POSTGRES) it("loses a transaction, not the server, when PostgreSQL ends the connection in the middle of it", async () => {
    const complaint = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const db = await postgres();
    await expect(db.tx(async (sql) => {
      const { pid } = (await sql.get("SELECT pg_backend_pid() AS pid"))!;
      await db.all("SELECT pg_terminate_backend($1)", [Number(pid)]);
      await expect.poll(() => complaint.mock.calls.flat().join(" "), { message: "noticed between two questions" }).toMatch(/terminating connection/);
      await sql.run("SELECT 1");
    })).rejects.toThrow(/connection|terminat|not queryable/i);
    expect(await db.get("SELECT 1 AS one"), "the next one gets a new connection").toEqual({ one: 1 });
    complaint.mockRestore();
    await db.close();
  });
  it("V34 every table and column of the schema exists in both dialects", async () => {
    const [lite, pg] = [new SqliteDatabase(":memory:"), await pglite()];
    const tables = (await lite.all("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")).map((r) => String(r.name));
    expect(tables).toHaveLength(11);
    for (const table of tables) {
      const a = (await lite.all(`SELECT name FROM pragma_table_info('${table}')`)).map((r) => r.name).sort();
      const b = (await pg.all("SELECT column_name FROM information_schema.columns WHERE table_name = $1 ORDER BY column_name", [table])).map((r) => r.column_name).sort();
      expect(a, table).toEqual(b);
    }
    expect(sqliteSchema("a UUID DEFAULT gen_random_uuid(), b JSONB DEFAULT '{}'::jsonb")).toBe("a TEXT, b TEXT DEFAULT '{}'");
    await lite.close();
    await pg.close();
  }, 30_000);
});

describe("ranking index", () => {
  const standing = (i: number, seed: number): Standing => ({ userId: `user-${String(i).padStart(4, "0")}`, total: (i * seed) % 97, highest: (i * 31) % 11, calcPct: (i * 7) % 101, molecules: i % 5, reachedAt: new Date(1.7e12 + (i % 13) * 1000).toISOString() });
  const order = (a: Standing, b: Standing) =>
    b.total - a.total || b.highest - a.highest || b.calcPct - a.calcPct || b.molecules - a.molecules || Date.parse(a.reachedAt) - Date.parse(b.reachedAt) || (a.userId < b.userId ? -1 : 1);

  async function check(index: RankingIndex) {
    const now = new Map<string, Standing>();
    for (let round = 1; round <= 3; round++) for (let i = 0; i < 1500; i++) {
      const s = standing(i, 7 * round + 3);
      now.set(s.userId, s);
      if (i % 50 === 0) await index.set("b", s);
      else void index.set("b", s);
    }
    await index.set("b", now.get("user-0000")!);
    const expected = [...now.values()].sort(order).map((s) => s.userId);
    expect(await index.top("b", 100)).toEqual(expected.slice(0, 100));
    for (const at of [0, 1, 255, 256, 700, 1499]) expect(await index.rank("b", expected[at]!)).toBe(at + 1);
    expect(await index.rank("b", "nobody")).toBeNull();
    await index.rebuild("b", [...now.values()].slice(0, 700));
    expect(await index.top("b", 5)).toEqual([...now.values()].slice(0, 700).sort(order).slice(0, 5).map((s) => s.userId));
    await index.rebuild("b", []);
    expect(await index.top("b", 5)).toEqual([]);
  }
  it("orders like the database's ranking index", () => check(new MemoryRanking()));
  if (REDIS) it("Redis orders the same way", async () => check((await redis()).ranking));
  it("keeps its tree sorted through additions and removals", () => {
    const tree = CountedTree.from([]);
    const keys = Array.from({ length: 3000 }, (_v, i) => String((i * 7919) % 10007).padStart(5, "0"));
    for (const k of keys) tree.add(k);
    for (const k of keys.filter((_k, i) => i % 3 === 0)) tree.remove(k);
    tree.remove("absent");
    const left = keys.filter((_k, i) => i % 3 !== 0).sort();
    expect(tree.first(5000)).toEqual(left);
    expect(tree.indexOf(left[777]!)).toBe(777);
    expect(rankingKey(standing(1, 1))).toMatch(/:user-0001$/);
  });
  it("counts within a window", async () => {
    let now = 0;
    const counters = new MemoryCounters(() => now);
    expect([await counters.hit("k", 1000), await counters.hit("k", 1000), await counters.peek("k")]).toEqual([1, 2, 2]);
    now = 1000;
    expect([await counters.peek("k"), await counters.hit("k", 1000)]).toEqual([0, 1]);
    await counters.clear("k");
    expect(await counters.peek("k")).toBe(0);
  });
});
