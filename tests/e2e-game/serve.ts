/** Opens the seeded world on PORT (8787) until it is stopped. Playwright starts this before the browser tests of the game. */
import { addressOf, CHEMISTS, openWorld, PASSWORD } from "./world.ts";

const began = Date.now();
const world = await openWorld({ port: Number(process.env.PORT || 8787) });
console.log(`The game world is open at ${world.base} (seeded in ${((Date.now() - began) / 1000).toFixed(1)} s).`);
console.log(`Sign in as ${CHEMISTS.slice(0, 4).map((c) => c.handle).join(", ")} … with the password "${PASSWORD}" (${CHEMISTS[0]!.handle}: ${addressOf(CHEMISTS[0]!.handle)}).`);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void world.close().then(() => process.exit(0)));
