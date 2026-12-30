/**
 * A part of the app that loads when it is first opened (the game, its screens, the manual), on a line that fails at that
 * moment. The panel used to say so in the browser's words, and its "Try again" showed the same panel for ever: React's
 * lazy() remembers a failure. In the game, whose screens hold every way to the others, that was the end of it.
 */
import { act, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { ErrorBoundary } from "@/app/ErrorBoundary";
import { initI18n } from "@/lib/i18n";
import { part } from "@/lib/part";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LOST = "Failed to fetch dynamically imported module: https://example.org/assets/Screen-abc.js";
const screen = { default: () => <p>the screen</p> };

beforeAll(async () => {
  await (await initI18n()).changeLanguage("en");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The part, shown as the app shows it, once it has loaded or failed. */
async function show(load: () => Promise<typeof screen>) {
  vi.spyOn(console, "error").mockImplementation(() => undefined); // the boundary reports what it caught
  const expected = (event: ErrorEvent) => event.preventDefault(); // jsdom would print React's rethrow of it
  window.addEventListener("error", expected);
  onTestFinished(() => window.removeEventListener("error", expected));
  const startAnew = vi.fn();
  const Screen = part(load, startAnew);
  const host = document.createElement("div");
  const root = createRoot(host);
  onTestFinished(() => act(() => root.unmount()));
  await act(async () => root.render(<ErrorBoundary area="screen"><Suspense fallback={null}><Screen /></Suspense></ErrorBoundary>));
  const button = () => host.querySelector("button");
  return { host, startAnew, tryAgain: () => act(async () => button()!.click()) };
}
/** Whether the page itself can still be had. */
const page = (there: () => Promise<Response>) => vi.stubGlobal("fetch", vi.fn(there));
const offline = () => Promise.reject(new TypeError("Failed to fetch"));

describe("a part whose files did not arrive", () => {
  it("says so in plain words, and comes when it is asked for again", async () => {
    page(offline);
    const load = vi.fn<() => Promise<typeof screen>>().mockRejectedValueOnce(new TypeError(LOST)).mockResolvedValue(screen);
    const { host, startAnew, tryAgain } = await show(load);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("This part could not be loadedIts files did not arrive. Check your connection, then try again.Try again");
    await tryAgain();
    expect(host.textContent).toBe("the screen");
    expect(load).toHaveBeenCalledTimes(2);
    expect(startAnew).not.toHaveBeenCalled();
  });

  it("can be asked for as often as it takes while there is no connection", async () => {
    page(offline);
    let line = false;
    const { host, startAnew, tryAgain } = await show(() => (line ? Promise.resolve(screen) : Promise.reject(new TypeError(LOST))));
    for (let i = 0; i < 3; i++) await tryAgain();
    expect(host.textContent).toContain("could not be loaded");
    line = true;
    await tryAgain();
    expect(host.textContent).toBe("the screen");
    expect(startAnew).not.toHaveBeenCalled();
  });

  it("starts the page anew when it is gone although the page is there, as after a new version", async () => {
    page(() => Promise.resolve(new Response("<!doctype html>")));
    const { host, startAnew, tryAgain } = await show(() => Promise.reject(new TypeError(LOST)));
    expect(startAnew).not.toHaveBeenCalled(); // never by itself: that could go on for ever
    await tryAgain();
    expect(startAnew).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("could not be loaded");
  });

  it("does not come without the style sheet it needs, which Vite asks for only once", async () => {
    page(() => Promise.resolve(new Response("<!doctype html>")));
    const load = vi.fn<() => Promise<typeof screen>>().mockRejectedValueOnce(new Error("Unable to preload CSS for /assets/GameApp-abc.css")).mockResolvedValue(screen);
    const { host, startAnew, tryAgain } = await show(load);
    await tryAgain();
    expect(host.textContent).not.toContain("the screen");
    expect(startAnew).toHaveBeenCalledTimes(1);
  });

  it("is told apart from a part that arrived and then failed", async () => {
    const { host } = await show(() => Promise.resolve({ default: (): never => { throw new Error("a fault of its own"); } }));
    expect(host.textContent).toBe("This part of the app hit an errora fault of its ownTry again");
  });
});
