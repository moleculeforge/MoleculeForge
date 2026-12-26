// @vitest-environment node
/**
 * The offline cache of MoleculeForge Lite. It must serve the app's own files and never the game's
 * API: an answer from yesterday's cache would show a stale table, or score a molecule twice.
 */
import { describe, expect, it } from "vitest";
import { serviceWorker } from "../../../ui/vite.config";

interface FetchEvent {
  request: { url: string; method: string; mode: string };
  respondWith: (answer: Promise<unknown>) => void;
}

/** Run the generated worker in a scope of our own and hand back its fetch listener. */
function load(files: string[] = ["./", "index.html", "assets/app-abc123.js"]) {
  const listeners = new Map<string, (event: unknown) => void>();
  const cached = new Map(files.map((name) => [new URL(name, "https://lite.example.org/app/").href, `cached ${name}`]));
  const cache = {
    addAll: () => Promise.resolve(),
    match: (request: { url: string } | string, _options: unknown) => Promise.resolve(cached.get(typeof request === "string" ? new URL(request, "https://lite.example.org/app/").href : request.url)),
  };
  const asked: string[] = [];
  const scope = {
    location: { href: "https://lite.example.org/app/sw.js" },
    addEventListener: (name: string, listener: (event: unknown) => void) => listeners.set(name, listener),
    skipWaiting: () => undefined,
    caches: { open: () => Promise.resolve(cache), keys: () => Promise.resolve([]), delete: () => Promise.resolve(true) },
    fetch: (request: { url: string }) => {
      asked.push(request.url);
      return Promise.resolve(`network ${request.url}`);
    },
  };
  // eslint-disable-next-line no-new-func -- the worker is a string this build writes; running it is the test.
  new Function("self", "caches", "fetch", "URL", `${serviceWorker("testversion", files)}`)(scope, scope.caches, scope.fetch, URL);
  const fetchListener = listeners.get("fetch") as ((event: FetchEvent) => void) | undefined;
  return { fetchListener, asked, listeners };
}

async function ask(url: string, { method = "GET", mode = "cors" } = {}): Promise<{ answered: boolean; answer: unknown; asked: string[] }> {
  const { fetchListener, asked } = load();
  let answer: unknown;
  let answered = false;
  fetchListener!({
    request: { url, method, mode },
    respondWith: (given) => {
      answered = true;
      answer = given;
    },
  });
  return { answered, answer: await answer, asked };
}

describe("the offline cache", () => {
  it("serves the app's own files from the cache", async () => {
    const { answered, answer } = await ask("https://lite.example.org/app/assets/app-abc123.js");
    expect(answered).toBe(true);
    expect(answer).toBe("cached assets/app-abc123.js");
  });

  it("leaves the game's API alone", async () => {
    for (const path of ["api/game/codex", "api/auth/refresh", "verify/abc"]) {
      const { answered } = await ask(`https://lite.example.org/app/${path}`);
      expect(answered, path).toBe(false);
    }
  });

  it("leaves other origins and anything but a GET alone", async () => {
    expect((await ask("https://elsewhere.example.org/app/index.html")).answered).toBe(false);
    expect((await ask("https://lite.example.org/app/index.html", { method: "POST" })).answered).toBe(false);
  });

  it("answers a page the cache has never seen with the app itself", async () => {
    const { answered, answer } = await ask("https://lite.example.org/app/deep/link", { mode: "navigate" });
    expect(answered).toBe(true);
    expect(answer).toBe("cached ./");
  });
});
