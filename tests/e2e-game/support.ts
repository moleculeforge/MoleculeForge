/** What the game's browser tests share: opening the game, a molecule on the bench, and a way into the page's own modules. */
import type { Page } from "@playwright/test";

export interface Viewers {
  project: (atom: number) => { x: number; y: number } | null;
  hit: (x: number, y: number) => { kind: "atom" | "bond"; index: number } | null;
  elements: () => string[];
  resources: () => { geometries: number; textures: number; programs: number };
}
declare global {
  interface Window {
    __mfViewers?: Record<string, Viewers>;
    __mod: (path: string) => Promise<Record<string, unknown>>;
  }
}

/** Last month in Bangkok, whose ceremony opens by itself for whoever has not seen it. */
function lastMonth(): string {
  const bangkok = new Date(Date.now() + 7 * 3600_000);
  return new Date(Date.UTC(bangkok.getUTCFullYear(), bangkok.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
}

/** A player who has seen the tour and last month's ceremony, with the sound off. */
const settled = (): Record<string, string> => ({
  onboarding: "done-3d", theme: "quantum-midnight", "game.theme": "quantum-midnight", "game.intro": "done", "game.ceremony": lastMonth(), "game.music": "0", "game.effects": "0",
});

/** The game, loaded and left alone: nobody has clicked anything yet. An empty preference is one that was never chosen. */
export async function cold(page: Page, preferences: Record<string, string> = {}): Promise<void> {
  await page.addInitScript((chosen) => {
    for (const [key, value] of Object.entries(chosen)) if (value) localStorage.setItem(`moleculeforge.${key}`, value);
    // Vite serves an edited module under a new address; this reaches the instance the page itself loaded.
    performance.setResourceTimingBufferSize(5000);
    window.__mod = (path) => {
      const loaded = performance.getEntriesByType("resource").map((e) => e.name).filter((name) => new URL(name).pathname === path);
      return import(/* @vite-ignore */ loaded.at(-1) ?? path) as Promise<Record<string, unknown>>;
    };
  }, { ...settled(), ...preferences });
  await page.goto("/#play");
  await page.getByTestId("game").waitFor({ timeout: 60_000 });
}

/** The same player, in their lab. */
export async function lab(page: Page, preferences: Record<string, string> = {}): Promise<void> {
  await cold(page, preferences);
  await page.getByTestId("enter-lab").click();
  await page.getByTestId("hub").waitFor({ timeout: 60_000 });
}

/** From the lab: one of the seeded world's chemists signs in (`world.ts`, where they all use the same password). */
export async function signIn(page: Page, handle: string): Promise<void> {
  await page.getByTestId("sign-in").click();
  await page.getByTestId("auth-form-signIn").waitFor();
  await page.getByTestId("auth-identifier").fill(`${Buffer.from(handle).toString("hex")}@example.org`);
  await page.getByTestId("auth-password").fill("correct horse battery");
  await page.getByTestId("auth-submit").click();
  await page.getByTestId("sign-in").waitFor({ state: "detached", timeout: 30_000 });
}

/** The same player, in the sandbox, with one molecule on the bench. */
export async function studio(page: Page, molecule = "caffeine", atoms = 11): Promise<void> {
  await lab(page);
  await page.getByTestId("game-nav-studio").click();
  await page.getByTestId("studio").waitFor({ timeout: 60_000 });
  await page.waitForFunction(() => window.__mfViewers?.["studio-3d"] !== undefined, undefined, { timeout: 30_000 });
  await bench(page, molecule, atoms);
}

/** Put a molecule of the catalogue on the bench, through the bridge the game itself uses. */
export async function bench(page: Page, molecule: string, atoms = 11): Promise<void> {
  await page.evaluate(async (key) => {
    const { bridge } = (await window.__mod("/src/game/bridge/adapter.ts")) as { bridge: { start: (doc: unknown) => void } };
    const { docFromStructure } = (await window.__mod("/src/game/bridge/snapshot.ts")) as { docFromStructure: (s: unknown) => unknown };
    const { structures } = (await window.__mod("/src/game/lib/chem.ts")) as { structures: Record<string, unknown> };
    bridge.start(docFromStructure(structures[key]));
  }, molecule);
  await page.waitForFunction((least) => (window.__mfViewers?.["studio-3d"]?.elements().length ?? 0) >= least, atoms, { timeout: 60_000 });
}
