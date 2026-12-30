import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

/**
 * End-to-end tests run the real UI against the real compute sidecar through the dev bridge
 * (loopback WebSocket with a per-run token). The installed desktop app is exercised separately by
 * scripts/launch_check.py (cold start and the offline socket check over the whole process tree).
 */
// The config is evaluated by the runner and again by every worker: the runner's token and data
// directory reach the workers through the environment so the browser and the bridge agree.
const token = process.env.MF_E2E_TOKEN ?? `e2e-${Date.now().toString(36)}`;
// The browser preinstalled in the development container; CI sets PW_CHROMIUM="" to use Playwright's own.
const chromium = process.env.PW_CHROMIUM ?? "/opt/pw-browsers/chromium";
const dataDir = process.env.MF_E2E_DATA_DIR ?? mkdtempSync(join(tmpdir(), "moleculeforge-e2e-"));
// Other ports let parts of the suite run side by side, each with its own bridge and page server.
const bridgePort = process.env.MF_E2E_BRIDGE_PORT ?? "8766";
const port = process.env.MF_E2E_PORT ?? "5173";
process.env.MF_E2E_TOKEN = token;
process.env.MF_E2E_DATA_DIR = dataDir;

export default defineConfig({
  testDir: "../tests/e2e",
  timeout: 40 * 60 * 1000,
  expect: { timeout: 60_000 },
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${port}/?bridgePort=${bridgePort}&bridgeToken=${token}`,
    viewport: { width: 1440, height: 900 },
    trace: "off",
    launchOptions: chromium ? { executablePath: chromium } : {},
  },
  webServer: [
    {
      command: `node scripts/dev-bridge.mjs --port ${bridgePort}`,
      url: `http://127.0.0.1:${bridgePort}/health`,
      env: { BRIDGE_TOKEN: token, MF_DATA_DIR: dataDir },
      timeout: 120_000,
      reuseExistingServer: false,
    },
    { command: `pnpm dev --port ${port}`, url: `http://127.0.0.1:${port}`, timeout: 120_000, reuseExistingServer: true },
  ],
});
