/**
 * Back: the key or edge swipe of a phone, the button of a browser or a mouse. The app is one page with one address, so Back would
 * leave it from anywhere: from a dialog, from an element's details, from the library. The browser's history therefore holds one
 * entry more, all with the same address, for each thing that Back should close first. Back uses the last one up and closes what
 * lies on top; the last step before leaving is the one to the builder. What is closed in another way takes its entry along.
 */
import { useEffect, useLayoutEffect, useRef } from "react";

/** From the first to close to the last. */
const LEVELS = ["layer", "assistant", "sheet", "view"] as const;
interface Open {
  level: (typeof LEVELS)[number];
  /** How many lie over one another. */
  count: number;
  /** Closes the topmost. */
  close: () => void;
}
const open = new Set<Open>();

/** How many entries lie above the app's own. Each says so itself, so it stays true when the page is loaded again. */
const entries = (): number => (window.history.state as { steps?: number } | null)?.steps ?? 0;
let depth = 0;
/** Entries are being taken back because what they stood for is closed, not because someone went back. */
let tidying = false;

/** Brings the history in line with what is open. */
function settle(): void {
  if (tidying) return;
  const wanted = [...open].reduce((sum, { count }) => sum + count, 0);
  const spare = entries() - wanted;
  if (spare > 0) {
    tidying = true;
    window.history.go(-spare);
    return;
  }
  while (entries() < wanted) window.history.pushState({ steps: entries() + 1 }, "");
  depth = wanted;
}
/** After the present round of changes: one thing may close as the next opens. */
const settleSoon = (): void => queueMicrotask(settle);

function closeTopmost(): void {
  const [top] = [...open].filter(({ count }) => count > 0).reverse().sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level));
  if (!top) return;
  top.count -= 1;
  top.close();
}

window.addEventListener("popstate", () => {
  const back = depth - entries();
  depth = entries();
  if (tidying) tidying = false;
  else for (let n = 0; n < back; n++) closeTopmost();
  settleSoon();
});

/** While `close` is given, it is what Back does once nothing lies above. */
export function useBack(level: Exclude<Open["level"], "layer">, close: (() => void) | null): void {
  const latest = useRef(close);
  useLayoutEffect(() => {
    latest.current = close;
  });
  const on = close !== null;
  useLayoutEffect(() => {
    if (!on) return;
    const mine: Open = { level, count: 1, close: () => latest.current?.() };
    open.add(mine);
    settleSoon();
    return () => {
      open.delete(mine);
      settleSoon();
    };
  }, [level, on]);
}

/** Dialogs, menus and lists of choices. Radix says of each whether it is open, and closes the topmost on Escape. */
const LAYERS = ["dialog", "menu", "listbox"].map((role) => `[role="${role}"][data-state="open"]`).join();

/** For the app as a whole: keeps count of the layers that are open. */
export function useBackThroughLayers(): void {
  useEffect(() => {
    const layers: Open = {
      level: "layer",
      count: 0,
      close: () => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
        window.setTimeout(look); // one that stays open needs its entry again
      },
    };
    function look(): void {
      const count = document.querySelectorAll(LAYERS).length;
      if (count === layers.count) return;
      layers.count = count;
      settleSoon();
    }
    open.add(layers);
    // Layers hang under the body; one that closes says so before it has faded out.
    const added = new MutationObserver(look);
    added.observe(document.body, { childList: true });
    const changed = new MutationObserver(look);
    changed.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-state"] });
    look();
    settleSoon(); // entries that a page loaded again still has
    return () => {
      added.disconnect();
      changed.disconnect();
      open.delete(layers);
    };
  }, []);
}
