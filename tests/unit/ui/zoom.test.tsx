/**
 * Audit loop 50: zoom. Tauri leaves page zoom off unless a window asks for it, so the desktop app could not be zoomed
 * at all (WCAG 1.4.4, text resized to 200%): Ctrl + and Ctrl − did nothing. The window now asks for it, with the one
 * permission macOS and Linux need for it, and the canvases keep Ctrl + wheel (how a touchpad pinch arrives) for their
 * own zoom rather than zooming the whole window.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";

import { Sketch2D } from "@/features/canvas/Sketch2D";
import { Viewer3D } from "@/features/canvas/Viewer3D";
import { TooltipProvider } from "@/design-system/primitives";
import type { Molecule } from "@/ipc/schema";
import { initI18n } from "@/lib/i18n";
import { keepCtrlWheel } from "@/lib/wheel";

const shell = (path: string) => JSON.parse(readFileSync(join(__dirname, "../../../app-shell/src-tauri", path), "utf8"));

describe("the desktop app's zoom", () => {
  it("is on for its window, with Tauri's zoom command its only webview permission", () => {
    const config = shell("tauri.conf.json");
    expect(config.app.windows.map((w: { label: string; zoomHotkeysEnabled?: boolean }) => [w.label, w.zoomHotkeysEnabled])).toEqual([["main", true]]);
    const capability = shell("capabilities/main.json");
    expect(capability.permissions.filter((p: string) => p.startsWith("core:webview:"))).toEqual(["core:webview:allow-set-webview-zoom"]);
  });
});

const wheel = (el: Element, ctrlKey: boolean) => {
  const e = new WheelEvent("wheel", { deltaY: -40, ctrlKey, bubbles: true, cancelable: true });
  el.dispatchEvent(e);
  return e.defaultPrevented;
};
/** Whether WebKit's legacy mousewheel event, as Tauri's zoom script hears it on the window, gets there. */
const reachesWindow = (el: Element, ctrlKey: boolean) => {
  let heard = false;
  const listen = () => (heard = true);
  window.addEventListener("mousewheel", listen);
  const e = new WheelEvent("mousewheel", { deltaY: -40, ctrlKey, bubbles: true, cancelable: true });
  el.dispatchEvent(e);
  window.removeEventListener("mousewheel", listen);
  return heard;
};

describe("Ctrl + wheel over a canvas", () => {
  it("is kept from zooming the window; plain wheel and everything after removal are left alone", () => {
    const el = document.createElement("div");
    document.body.append(el);
    onTestFinished(() => el.remove());
    const release = keepCtrlWheel(el);
    expect([wheel(el, true), wheel(el, false)]).toEqual([true, false]);
    expect([reachesWindow(el, true), reachesWindow(el, false)]).toEqual([false, true]);
    release();
    expect([wheel(el, true), reachesWindow(el, true)]).toEqual([false, true]);
  });

  let root: Root | null = null;
  let container: HTMLDivElement;
  beforeAll(async () => {
    await initI18n();
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container?.remove();
  });
  const render = (node: React.ReactNode) => {
    container = document.createElement("div");
    document.body.append(container);
    act(() => {
      root = createRoot(container);
      root.render(<TooltipProvider>{node}</TooltipProvider>);
    });
  };

  it("zooms the 2D drawing and the 3D view, not the window", () => {
    render(<Sketch2D />);
    const svg = container.querySelector("svg")!;
    expect([wheel(svg, true), reachesWindow(svg, true), wheel(svg, false)]).toEqual([true, false, false]);
    act(() => root?.unmount());
    root = null;

    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    onTestFinished(() => getContext.mockRestore());
    const atom = (i: number, el: string, x: number) => ({ i, el, x, y: 0, z: 0, charge: 0, isotope: null, hCount: null });
    const meta = { smiles: "", inchi: "", inchikey: "", category: "", source: "user" as const, created: "", stereo: "" as const };
    const molecule: Molecule = { id: "h2", name: "", formula: "H2", atoms: [atom(0, "H", 0), atom(1, "H", 0.74)], bonds: [{ a: 0, b: 1, order: "single", stereo: "none" }], props: {}, meta };
    render(<Viewer3D molecule={molecule} formula="H2" />);
    const view = container.querySelector('[role="application"]')!;
    expect([wheel(view, true), reachesWindow(view, true)]).toEqual([true, false]);
  });
});
