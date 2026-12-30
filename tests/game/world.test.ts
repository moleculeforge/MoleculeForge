/** The world the browser tests play in: they start as soon as it answers, so it must not answer before it is finished. */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import type { Leaderboard } from "../../shared/src/api.ts";
import { seasonCodeAt } from "../../shared/src/seasons.ts";
import { CHEMISTS, openWorld } from "../e2e-game/world.ts";

const freePort = async (): Promise<number> => {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((done) => server.close(() => done()));
  return port;
};

it("the seeded world answers at its own address only once its months are over", async () => {
  const port = await freePort();
  let open = false;
  const building = openWorld({ port }).finally(() => (open = true));
  let first: Leaderboard | null = null;
  while (!first && !open) {
    first = await fetch(`http://127.0.0.1:${port}/api/leaderboard/current`).then((r) => r.json() as Promise<Leaderboard>, () => null);
    await new Promise((r) => setTimeout(r, 10));
  }
  const world = await building;
  try {
    expect(world.base).toBe(`http://127.0.0.1:${port}`);
    first ??= (await (await fetch(`${world.base}/api/leaderboard/current`)).json()) as Leaderboard;
    expect(first.season.code).toBe(seasonCodeAt(Date.now()));
    expect(first.museum).toHaveLength(10);
    expect(first.top).toHaveLength(CHEMISTS.filter((c) => c.months[2] > 0).length);
  } finally {
    await world.close();
  }
});
