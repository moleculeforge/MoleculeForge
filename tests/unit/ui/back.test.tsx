/**
 * Audit loop 59: Back left the app from anywhere, on a phone as in a browser: with a dialog open, from an element's details,
 * from the library. It now closes what lies on top, then returns to the builder, and only then leaves.
 */
import { useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog } from "@/design-system/overlays";
import { useBack, useBackThroughLayers } from "@/lib/back";
import { initI18n } from "@/lib/i18n";

/** What is open: set from the tests, and closed by Back. */
let set: (next: Partial<typeof state>) => void;
let state: Record<"view" | "sheet" | "dialog" | "over" | "stubborn", boolean>;

function App() {
  const [now, change] = useState({ view: false, sheet: false, dialog: false, over: false, stubborn: false });
  state = now;
  set = (next) => change((old) => ({ ...old, ...next }));
  useBackThroughLayers();
  useBack("view", now.view ? () => set({ view: false }) : null);
  useBack("sheet", now.sheet ? () => set({ sheet: false }) : null);
  return (
    <Dialog open={now.dialog} onOpenChange={(open) => !now.stubborn && set({ dialog: open })} title="A dialog">
      <Dialog open={now.over} onOpenChange={(open) => set({ over: open })} title="A question over it">
        Sure?
      </Dialog>
    </Dialog>
  );
}

let host: HTMLElement;
let root: Root;
/** History moves are carried out a moment later, in jsdom as in browsers, and React draws when it does in the app. */
const rest = () => new Promise<void>((done) => setTimeout(done, 40));
const open = async (next: Parameters<typeof set>[0]) => {
  set(next);
  await rest();
};
const back = async (steps = 1) => {
  window.history.go(-steps);
  await rest();
};
const steps = () => (window.history.state as { steps?: number } | null)?.steps ?? 0;
const mount = async () => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  root.render(<App />);
  await rest();
};

beforeAll(async () => {
  await initI18n("en");
});
beforeEach(async () => {
  window.history.pushState(null, "", "#before"); // stands for the page someone came from
  window.history.pushState(null, "", "#app");
  await mount();
});
const unmount = async () => {
  root.unmount();
  host.remove();
  await rest();
};
afterEach(unmount);

describe("Back", () => {
  it("closes what lies on top, then returns to the builder, then leaves", async () => {
    await open({ view: true });
    await open({ sheet: true });
    await open({ dialog: true });
    expect(steps()).toBe(3);
    await back();
    expect(state).toMatchObject({ view: true, sheet: true, dialog: false });
    await back();
    expect(state).toMatchObject({ view: true, sheet: false });
    expect(steps()).toBe(1);
    await back();
    expect(state).toMatchObject({ view: false });
    expect([steps(), window.location.hash]).toEqual([0, "#app"]); // still here
    await back();
    expect(window.location.hash).toBe("#before");
  });

  it("closes the upper one of two dialogs first", async () => {
    await open({ dialog: true });
    await open({ over: true });
    expect(steps()).toBe(2);
    await back();
    expect([state.dialog, state.over, steps()]).toEqual([true, false, 1]);
    await back(); // while the upper one fades out, Back is still meant for it
    expect([state.dialog, steps(), window.location.hash]).toEqual([true, 1, "#app"]);
    await vi.waitFor(() => expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1));
    await back();
    expect([state.dialog, steps(), window.location.hash]).toEqual([false, 0, "#app"]);
  });

  it("has nothing left to close once something was closed in another way", async () => {
    await open({ view: true });
    await open({ dialog: true });
    await open({ dialog: false });
    expect(steps()).toBe(1);
    await open({ view: false });
    expect([steps(), window.location.hash]).toEqual([0, "#app"]);
    await back();
    expect(window.location.hash).toBe("#before");
  });

  it("counts one step where one thing closes as the next opens", async () => {
    await open({ dialog: true });
    await open({ dialog: false, view: true }); // as the help button of a dialog opens the manual
    expect(steps()).toBe(1);
    await back();
    expect([state.view, steps()]).toEqual([false, 0]);
  });

  it("stays with a dialog that does not close", async () => {
    await open({ dialog: true, stubborn: true });
    await back();
    expect([state.dialog, steps()]).toEqual([true, 1]);
    await open({ stubborn: false });
    await back();
    expect([state.dialog, steps(), window.location.hash]).toEqual([false, 0, "#app"]);
  });

  it("gives the entries back that a page loaded again still has", async () => {
    await open({ view: true });
    await open({ sheet: true });
    await unmount();
    window.history.pushState({ steps: 1 }, ""); // the browser keeps them, with nothing open any more
    window.history.pushState({ steps: 2 }, "");
    await mount();
    expect([steps(), window.location.hash]).toEqual([0, "#app"]);
  });
});
