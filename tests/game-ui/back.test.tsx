/** Back on a phone or in a browser: a step inside the game while there is one to take, and never a way to lose what is on the stage. */
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useGameAddress, useStepBack } from "@/game/state/back";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The game on one of its pages, with something of that page's own to step back from, and with a dialog. */
function Game({ page, work, dialog }: { page?: () => void; work?: () => void; dialog?: () => void }) {
  useGameAddress(page ?? null);
  useStepBack("work", work ?? null);
  return dialog ? <Dialog close={dialog} /> : null;
}
/** What Radix puts under the body, closing on Escape. */
function Dialog({ close }: { close: () => void }) {
  useEffect(() => {
    const layer = document.body.appendChild(document.createElement("div"));
    layer.innerHTML = '<div role="dialog" data-state="open"></div>';
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("keydown", onKey, { capture: true });
    return () => {
      document.removeEventListener("keydown", onKey, { capture: true });
      layer.remove();
    };
  }, [close]);
  return null;
}

let root: Root;
type Shown = Parameters<typeof Game>[0];
const show = (props: Shown) => act(async () => root.render(<Game {...props} />));
/** The browser takes its time: a step back ends with an event. */
const rest = () => act(() => new Promise((done) => setTimeout(done, 30)));
const back = async (entries = 1) => {
  history.go(-entries);
  await rest();
};
/** Entries above the game's own. */
const above = () => (history.state as { gameSteps?: number } | null)?.gameSteps ?? 0;

beforeEach(() => {
  history.pushState(null, "", "/"); // the page the player came from
  history.pushState(null, "", "/");
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  await rest();
});

describe("Back in the game", () => {
  it("is the browser's own on the pages where the game begins", async () => {
    const length = history.length;
    await show({});
    await rest();
    expect([window.location.hash, above(), history.length]).toEqual(["#play", 0, length]);
  });

  it("closes a dialog, then does what the page's work asks for, then leaves the page, and adds nothing on the way", async () => {
    const taken: string[] = [];
    let shown: Shown = {};
    const step = (name: keyof Shown) => () => {
      taken.push(name);
      const { [name]: _, ...left } = shown;
      root.render(<Game {...(shown = left)} />);
    };
    shown = { page: step("page"), work: step("work"), dialog: step("dialog") };
    await show(shown);
    await rest();
    expect(above()).toBe(3);
    const pushed = vi.spyOn(history, "pushState");
    for (const [left, name] of [[2, "dialog"], [1, "work"], [0, "page"]] as const) {
      await back();
      expect([above(), taken.at(-1), taken.length]).toEqual([left, name, 3 - left]);
    }
    expect(window.location.hash).toBe("#play");
    expect(pushed).not.toHaveBeenCalled();
    pushed.mockRestore();
  });

  it("takes as many steps as the player goes back at once", async () => {
    const [page, work] = [vi.fn(), vi.fn()];
    await show({ page, work });
    await rest();
    await back(2);
    expect([work.mock.calls.length, page.mock.calls.length]).toEqual([1, 1]);
  });

  it("takes no step when the player gets there without it, and none is left over", async () => {
    const [page, work] = [vi.fn(), vi.fn()];
    await show({ page, work });
    await rest();
    expect(above()).toBe(2);
    await show({});
    await rest();
    expect([above(), window.location.hash]).toEqual([0, "#play"]);
    // Somewhere else again before the browser has caught up.
    await show({ page });
    await show({});
    await show({ page });
    await rest();
    expect([above(), page.mock.calls.length, work.mock.calls.length]).toEqual([1, 0, 0]);
  });

  it("is not taken for a link to another part of the game, nor for Forward", async () => {
    const page = vi.fn();
    await show({ page });
    await rest();
    window.location.hash = "#play/lab/MayFlask";
    await rest();
    expect(page).not.toHaveBeenCalled();
    history.replaceState(null, "", "#play");
    await show({});
    await rest();
    await show({ page });
    await rest();
    await show({});
    await rest();
    history.forward();
    await rest();
    expect([above(), page.mock.calls.length]).toEqual([0, 0]);
  });

  it("leaves the workbench its own address, from whichever page the player left", async () => {
    for (const shown of [{ page: vi.fn(), work: vi.fn() }, {}]) {
      await show(shown);
      await rest();
      expect(window.location.hash).toBe("#play");
      await act(async () => root.unmount());
      await rest();
      expect([window.location.pathname, window.location.hash, above()]).toEqual(["/", "", 0]);
      root = createRoot(document.createElement("div"));
    }
  });

  it("does not keep entries from before the page was loaded again", async () => {
    history.replaceState(null, "", "#play");
    for (const gameSteps of [1, 2]) history.pushState({ gameSteps }, "");
    await show({});
    await rest();
    expect([above(), window.location.hash]).toEqual([0, "#play"]);
  });
});
