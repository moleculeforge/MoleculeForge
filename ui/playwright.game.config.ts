import { defineConfig, devices } from "@playwright/test";

/**
 * The game in a real browser, against a real game server: a seeded world (tests/e2e-game/world.ts)
 * behind the development server, which announces its API the way `server/` does. These are the
 * red-team vectors that only a browser can answer — leaked graphics memory, pointer drift, the
 * frame budget, the sound limiter and autoplay — and the first visit a player makes.
 */
const chromium = process.env.PW_CHROMIUM ?? "/opt/pw-browsers/chromium";
const port = Number(process.env.MF_GAME_PORT ?? 5175);
const world = Number(process.env.MF_GAME_WORLD_PORT ?? 8787);

export default defineConfig({
  testDir: "../tests/e2e-game",
  testMatch: /\.spec\.ts$/,
  // The longest test takes a minute and a half in CI, whose machines are now and then five times slower. No test has limits of
  // its own: they would measure the machine.
  timeout: 10 * 60 * 1000,
  expect: { timeout: 60_000, toPass: { timeout: 60_000 } },
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${port}/`,
    viewport: { width: 1440, height: 900 },
    trace: "off",
    actionTimeout: 2 * 60 * 1000,
    launchOptions: chromium ? { executablePath: chromium } : {},
  },
  projects: [
    { name: "desktop", testIgnore: /(phone|screens)\.spec\.ts/ },
    { name: "phone", testMatch: /phone\.spec\.ts/, use: { ...devices["Pixel 7"] } },
    // The built page, as the game server hands it out: file names, headers and all.
    { name: "served", testMatch: /screens\.spec\.ts/, use: { baseURL: `http://127.0.0.1:${world}/` } },
  ],
  webServer: [
    {
      // Built first, so that the page the server hands out is today's.
      command: `pnpm exec vite build --mode lite --logLevel error && node --disable-warning=ExperimentalWarning --disable-warning=MODULE_TYPELESS_PACKAGE_JSON ../tests/e2e-game/serve.ts`,
      url: `http://127.0.0.1:${world}/api/health`,
      env: { PORT: String(world) },
      timeout: 300_000,
      reuseExistingServer: true,
    },
    {
      command: `pnpm exec vite --mode lite --config vite.game.config.ts --port ${port} --strictPort`,
      url: `http://127.0.0.1:${port}/`,
      env: { MF_GAME_API: `http://127.0.0.1:${world}`, MF_GAME_PORT: String(port) },
      timeout: 180_000,
      reuseExistingServer: true,
    },
  ],
});
