/**
 * A game server with a past: fifteen chemists, two finished months with their medals, and the current month under way.
 * The browser tests play in it; `node tests/e2e-game/serve.ts` opens it for a look around.
 */
import { fileURLToPath } from "node:url";
import type { GameMode } from "../../shared/src/submission.ts";
import { catalog, known } from "../game/support.ts";
import { type Visitor, World, proAnswer, testConfig } from "../redteam/server/support.ts";
import { previousSeasonCode, seasonBounds, seasonCodeAt } from "../../shared/src/seasons.ts";

export { PASSWORD } from "../redteam/server/support.ts";
/** The e-mail address a seeded chemist signs in with. */
export const addressOf = (handle: string): string => `${Buffer.from(handle).toString("hex")}@example.org`;

interface Chemist {
  readonly handle: string;
  readonly school: string | null;
  /** Molecules made in each of the two finished months and in the current one. */
  readonly months: readonly [number, number, number];
  /** Bands the molecules come from. */
  readonly bands: readonly [number, number];
  /** Works with formulas rather than puzzles. */
  readonly pro: boolean;
}
/** The first is last month's champion, who has a ceremony to see and a molecule to choose. */
export const CHEMISTS: readonly Chemist[] = [
  { handle: "MayFlask", school: "Siam Science School", months: [34, 38, 9], bands: [3, 10], pro: true },
  { handle: "น้ำฝน_เคมี", school: "โรงเรียนวิทยาศาสตร์เชียงใหม่", months: [30, 33, 14], bands: [2, 10], pro: true },
  { handle: "Kaveh.R", school: "Siam Science School", months: [31, 28, 12], bands: [3, 9], pro: false },
  { handle: "orbital_oat", school: null, months: [22, 27, 16], bands: [2, 9], pro: true },
  { handle: "ใบเตย", school: "โรงเรียนวิทยาศาสตร์เชียงใหม่", months: [20, 24, 11], bands: [2, 8], pro: false },
  { handle: "Tetrahedra", school: "Lakeside High", months: [21, 22, 10], bands: [1, 9], pro: false },
  { handle: "sulfur-sue", school: "Lakeside High", months: [18, 20, 8], bands: [1, 8], pro: true },
  { handle: "Pim_Pipette", school: "Siam Science School", months: [16, 18, 9], bands: [1, 8], pro: false },
  { handle: "กาแฟเย็น", school: null, months: [15, 16, 7], bands: [1, 7], pro: false },
  { handle: "JonasK", school: "Lakeside High", months: [14, 15, 6], bands: [1, 7], pro: false },
  { handle: "ester_bunny", school: null, months: [12, 13, 7], bands: [1, 6], pro: true },
  { handle: "NokNoi42", school: "โรงเรียนวิทยาศาสตร์เชียงใหม่", months: [10, 11, 5], bands: [1, 6], pro: false },
  { handle: "benzene.bell", school: "Lakeside High", months: [8, 9, 4], bands: [1, 5], pro: false },
  { handle: "WaterLily", school: null, months: [0, 7, 3], bands: [1, 4], pro: false },
  { handle: "Mole_Patrol", school: null, months: [0, 0, 2], bands: [1, 3], pro: false },
];

/** Different molecules for different chemists, the same ones in every run. */
function choice(chemist: Chemist, index: number): string[] {
  const pool = catalog.entries.filter((e) => e.band >= chemist.bands[0] && e.band <= chemist.bands[1]);
  const step = [7, 11, 13, 17, 19][index % 5]!;
  return pool.map((_e, i) => pool[(index * 5 + i * step) % pool.length]!.key).filter((key, i, all) => all.indexOf(key) === i);
}

async function month(players: readonly (Visitor | undefined)[], which: 0 | 1 | 2, startsAt: number, until: number): Promise<void> {
  // Everyone takes turns, so the clock moves on for all of them alike.
  const turns = Math.max(...CHEMISTS.map((c) => c.months[which]));
  const pause = Math.max(0, (until - startsAt) / turns - CHEMISTS.length * 60_000);
  for (let turn = 0; turn < turns; turn++) {
    for (const [i, chemist] of CHEMISTS.entries()) {
      const player = players[i];
      if (!player || turn >= chemist.months[which]) continue;
      const molecules = choice(chemist, i);
      const key = molecules[(which * 9 + turn) % molecules.length]!;
      const mode: GameMode = turn % 4 === 1 ? "STORY_CLINIC" : turn % 4 === 2 ? "STICKER_ALBUMS" : "RANKED_ARENA";
      await player.renew();
      await player.make(key, { gameMode: mode, ...(chemist.pro && turn % 6 !== 5 ? { calc: proAnswer(known(key)) } : {}) });
    }
    await tick(pause);
  }
  async function tick(ms: number): Promise<void> {
    players[0]!.world.now += ms;
    await players[0]!.world.app.tick();
  }
}

export async function openWorld({ port = 8787, webRoot = fileURLToPath(new URL("../../ui/dist-lite", import.meta.url)) }: { port?: number; webRoot?: string } = {}): Promise<World> {
  const today = Date.now();
  const now = seasonBounds(seasonCodeAt(today));
  const last = seasonBounds(previousSeasonCode(seasonCodeAt(today)));
  const before = seasonBounds(previousSeasonCode(seasonCodeAt(last.startsAt)));
  const HOUR = 3_600_000;

  const world = await World.open({ startAt: before.startsAt + HOUR, config: testConfig({ port: 0, webRoot, secureCookies: false, publicUrl: `http://localhost:${port}` }) });
  const players: Visitor[] = [];
  const join = async (which: 0 | 1 | 2) => {
    for (const [i, c] of CHEMISTS.entries()) {
      if (players[i] || c.months[which] === 0) continue;
      players[i] = await world.player(c.handle, { ...(c.school ? { school: c.school } : {}), lang: /[\u0E00-\u0E7F]/.test(c.handle) ? "TH" : "EN" });
      world.now += 90_000;
    }
  };
  await join(0);
  await month(players, 0, world.now, before.endsAt - 6 * HOUR);
  world.now = last.startsAt + HOUR;
  await world.app.tick();
  await join(1);
  await month(players, 1, world.now, last.endsAt - 6 * HOUR);
  // The current month: as much of it as has passed.
  world.now = now.startsAt + 60_000;
  await world.app.tick();
  await join(2);
  await month(players, 2, world.now, Math.max(world.now, today - HOUR));

  // Two of the three on the podium share a tip, and two labs are worth a visit.
  for (const player of players.slice(0, 2)) await player.renew();
  for (const [i, player] of players.slice(0, 2).entries()) {
    const codex = await player.get<{ cards: { key: string | null }[] }>("/api/game/codex");
    const molecules = codex.body.cards.flatMap((c) => c.key ?? []).slice(0, 5);
    const ring = (k: number) => [Math.cos(k * 1.3) * (1.1 + k * 0.3), Math.sin(k * 1.3) * (1.1 + k * 0.3)] as const;
    await player.send("PUT", `/api/game/lab/${encodeURIComponent(CHEMISTS[i]!.handle)}`, {
      outfit: i === 0 ? "OUTFIT_GOLDEN_COAT" : null,
      items: [
        { item: "DECOR_OAK_DESK", x: 0, z: -0.4, turn: 0 },
        { item: "DECOR_READING_LAMP", x: 0.72, z: -0.55, turn: 2.7 },
        { item: "DECOR_POTTED_FERN", x: -2.6, z: -2.6, turn: 0 },
        ...molecules.map((molecule, k) => ({ item: "TERRARIUM", molecule, x: ring(k)[0], z: ring(k)[1], turn: k * 0.4 })),
      ],
    });
  }
  await players[1]!.post("/api/game/codex/caffeine/tip", { text: "เริ่มจากวงพิวรีน แล้วค่อยเติมหมู่เมทิลสามหมู่" });
  await players[0]!.post("/api/game/codex/caffeine/tip", { text: "Place the purine rings first, then three methyl groups: two on the six-ring, one on the five-ring." });
  world.live();
  await world.moveTo(port);
  return world;
}
