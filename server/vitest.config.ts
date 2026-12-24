import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// Everything that needs no browser: the shared chemistry core, the game rules and the server itself.
export default defineConfig({
  resolve: { alias: { "@electric-sql/pglite": here("./node_modules/@electric-sql/pglite"), jsqr: here("./node_modules/jsqr"), jose: here("./node_modules/jose"), ioredis: here("./node_modules/ioredis") } },
  test: {
    environment: "node",
    include: ["../tests/chem-precision/**/*.test.ts", "../tests/game/**/*.test.ts", "../tests/baseline/**/*.test.ts", "../tests/redteam/server/**/*.test.ts"],
    pool: "forks",
    testTimeout: 20_000,
  },
});
