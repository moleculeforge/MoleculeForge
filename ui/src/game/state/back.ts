/**
 * Back: the key or edge swipe of a phone, the button of a browser. The game has many pages under one address, so Back would
 * leave all of them at once, and a swipe that was meant to turn a molecule would throw it away. So the browser's history
 * holds one entry, all with the same address, for each thing that can be stepped back from: a dialog, a drawer, a
 * calculation, a molecule on the stage, a page. Back uses the last one up and the game takes that step. An entry comes with
 * the tap that opened something and never as an answer to Back itself; browsers pass over entries that try to hold people.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

/** From the first to give way to the last. */
const LEVELS = ["layer", "drawer", "panel", "work", "page"] as const;
type Level = (typeof LEVELS)[number];

const steps: Partial<Record<Level, () => void>> = {};
const open = () => LEVELS.filter((level) => steps[level]);
/** A step is gone as soon as it is taken, however long what it closes needs to fade out. */
function take(level: Level): void {
  const step = steps[level];
  delete steps[level];
  step?.();
}
/** How many entries lie above the game's own. Each says so itself, and so it stays true when the page is loaded again. */
const entries = (): number => (history.state as { readonly gameSteps?: number } | null)?.gameSteps ?? 0;

let playing = false;
/** The game has just been left, and its address goes too. */
let leaving = false;
/** Entries are on their way out because nothing needs them any more, not because the player went back. */
let tidying = false;
let depth = entries();
let address = "";

/** Bring the browser's history in line with what is open. */
function settle(): void {
  if (tidying) return;
  const wanted = playing ? open().length : 0;
  if (entries() > wanted) {
    tidying = true;
    history.go(wanted - entries());
    return;
  }
  while (entries() < wanted) history.pushState({ gameSteps: entries() + 1 }, "");
  depth = wanted;
  address = window.location.href;
  if (leaving && !playing) history.replaceState(null, "", window.location.pathname + window.location.search);
  leaving = false;
}
/** After the current round of changes: one thing may close as the next opens. */
const settleSoon = (): void => queueMicrotask(settle);

window.addEventListener("popstate", () => {
  const back = depth - entries();
  depth = entries();
  if (tidying) tidying = false;
  // Following a link to another part of the game raises the same event, with another address.
  else if (playing && back > 0 && window.location.href === address) open().slice(0, back).forEach(take);
  settleSoon();
});

/** While `step` is given, it is what Back does once everything above it has given way. */
export function useStepBack(level: Level, step: (() => void) | null): void {
  const latest = useRef(step);
  useLayoutEffect(() => {
    latest.current = step;
  });
  const on = step !== null;
  useLayoutEffect(() => {
    if (!on) return;
    steps[level] = () => latest.current?.();
    settleSoon();
    return () => {
      delete steps[level];
      settleSoon();
    };
  }, [level, on]);
}

const layer = (): Element | null => document.querySelector('[role="dialog"][data-state="open"]');
/** Every dialog and popover of the game hangs under the body and closes on Escape. */
function useOpenLayer(): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const look = () => setShown(layer() !== null);
    const observer = new MutationObserver(look);
    observer.observe(document.body, { childList: true });
    look();
    return () => observer.disconnect();
  }, []);
  return shown;
}
const escape = (): void => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

/** For the game as a whole: its address while it is on screen, and the steps that every page has. */
export function useGameAddress(home: (() => void) | null): void {
  useEffect(() => {
    // The address says that this is the game, so reloading the page comes back to it.
    if (!window.location.hash.startsWith("#play")) history.replaceState(null, "", "#play");
    playing = true;
    leaving = false;
    settleSoon();
    return () => {
      playing = false;
      leaving = true;
      settleSoon();
    };
  }, []);
  useStepBack("page", home);
  useStepBack("layer", useOpenLayer() ? escape : null);
}
