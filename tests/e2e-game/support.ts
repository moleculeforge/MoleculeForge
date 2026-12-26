/** What the game's browser tests share: opening the game, a molecule on the bench, and a way into the page's own modules. */
import { expect, type Page } from "@playwright/test";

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

/** Controls drawn outside the window with no scrolling container that could bring them into view. */
export function outOfReach(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const scrolls = (el: Element, axis: "x" | "y") => {
      const style = getComputedStyle(el);
      const overflow = axis === "x" ? style.overflowX : style.overflowY;
      return (overflow === "auto" || overflow === "scroll") && (axis === "x" ? el.scrollWidth > el.clientWidth + 1 : el.scrollHeight > el.clientHeight + 1);
    };
    for (const el of document.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href], [tabindex='0'], [role=tab], [role=radio], [role=switch]")) {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0 || getComputedStyle(el).visibility === "hidden" || el.closest("[aria-hidden=true], [inert]")) continue;
      const outX = box.right > innerWidth + 1 || box.left < -1;
      const outY = box.bottom > innerHeight + 1 || box.top < -1;
      if (!outX && !outY) continue;
      let canX = false;
      let canY = false;
      for (let parent = el.parentElement; parent; parent = parent.parentElement) {
        canX ||= scrolls(parent, "x");
        canY ||= scrolls(parent, "y");
      }
      if ((outX && !canX) || (outY && !canY)) {
        const name = (el.getAttribute("aria-label") || el.textContent || el.getAttribute("data-testid") || el.tagName).trim().replace(/\s+/g, " ").slice(0, 40);
        out.push(`"${name}" at ${Math.round(box.left)},${Math.round(box.top)}`);
      }
    }
    if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`the page is ${document.documentElement.scrollWidth} px wide in ${innerWidth}`);
    return out;
  });
}

/** Labels wider than the button or tab they stand in. */
export function tooWide(page: Page): Promise<string[]> {
  return page.evaluate(() => [...document.querySelectorAll<HTMLElement>("button, [role=tab], [role=radio], a[href]")].flatMap((el) => {
    const box = el.getBoundingClientRect();
    if (!el.textContent?.trim() || box.width === 0 || getComputedStyle(el).visibility === "hidden" || el.closest("[aria-hidden=true], [inert]")) return [];
    const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const out: string[] = [];
    while (words.nextNode()) {
      const parent = words.currentNode.parentElement!;
      // An ellipsis is a decision, and text for screen readers alone is a pixel wide.
      if (parent.closest(".truncate, .sr-only, .max-md\\:sr-only, [class*=line-clamp]")) continue;
      const range = document.createRange();
      range.selectNodeContents(words.currentNode);
      const text = range.getBoundingClientRect();
      if (text.width > 0 && (text.left < box.left - 1 || text.right > box.right + 1)) out.push(`"${words.currentNode.textContent!.trim().slice(0, 40)}" is ${Math.round(text.width)} px wide in ${Math.round(box.width)}`);
    }
    return out;
  }));
}

export interface Place { readonly name: string; readonly taps: readonly string[]; readonly opens: string; readonly closes?: true }
/** Everywhere a guest can go, one place after another: each step starts where the one before it ended. */
export const GUEST: readonly Place[] = [
  { name: "the lab", taps: [], opens: "hub" },
  { name: "the settings", taps: ["game-settings"], opens: "game-language", closes: true },
  { name: "signing in", taps: ["sign-in"], opens: "auth-form-signIn" },
  { name: "a new account", taps: ["to-sign-up"], opens: "auth-form-signUp" },
  { name: "a forgotten password", taps: ["to-sign-in", "to-forgot"], opens: "auth-form-forgot", closes: true },
  { name: "a guest's profile", taps: ["open-profile"], opens: "pass" },
  { name: "a guest's account", taps: ["tab-account"], opens: "profile-sign-up" },
];
/** The same for somebody who has signed in. */
export const MEMBER: readonly Place[] = [
  { name: "the museum", taps: ["game-nav-hub", "open-museum"], opens: "museum", closes: true },
  { name: "the clinic", taps: ["mode-STORY_CLINIC"], opens: "clinic", closes: true },
  { name: "the arena's targets", taps: ["mode-RANKED_ARENA"], opens: "arena-picks", closes: true },
  { name: "the albums", taps: ["mode-STICKER_ALBUMS"], opens: "album-KITCHEN_PANTRY" },
  { name: "the Codex", taps: ["tab-molecules"], opens: "codex-search" },
  { name: "a molecule's card", taps: ["tile-water"], opens: "molecule-detail", closes: true },
  { name: "the monthly table", taps: ["game-nav-arena"], opens: "rank-footer" },
  { name: "the trophies", taps: ["open-profile"], opens: "pass" },
  { name: "the wardrobe", taps: ["tab-wardrobe"], opens: "to-decorate" },
  { name: "the papers", taps: ["tab-papers"], opens: "id-card" },
  { name: "the account", taps: ["tab-account"], opens: "save-profile" },
  { name: "decorating", taps: ["tab-wardrobe", "to-decorate"], opens: "save-lab" },
  { name: "the studio", taps: ["game-nav-hub", "game-nav-studio"], opens: "synthesize" },
  { name: "the rings", taps: ["studio-templates"], opens: "ring-benzene", closes: true },
  { name: "the periodic table", taps: ["open-periodic"], opens: "element-Pt", closes: true },
  { name: "the drawer", taps: ["toggle-drawer"], opens: "studio-drawer" },
];

/** Go to one place after another and look at each. One that does not open fails the test: what is on the screen instead says nothing about it. */
export async function tour(page: Page, places: readonly Place[], look: (where: string) => Promise<void>): Promise<void> {
  for (const { name, taps, opens, closes } of places) {
    for (const id of taps) await page.getByTestId(id).click({ timeout: 15_000 });
    const there = page.getByTestId(opens).first();
    await expect(there, `${name} opens`).toBeVisible();
    await page.waitForTimeout(350); // what slides in has arrived
    await look(name);
    if (closes) {
      await page.keyboard.press("Escape");
      await expect(there, `${name} closes`).toBeHidden();
    }
  }
}
