/**
 * Audit round 60: what a notice says of a file that was opened, and how long it can be read. An XYZ file that states no charge can
 * hold an ion or a radical; what the app took it for was written nowhere. And a notice of two sentences was gone after five
 * seconds, whether its reader had come to the end or not.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/ipc/api", () => ({ api: { validateBonds: vi.fn(), sanitize: vi.fn(), layout2d: vi.fn(), convert: vi.fn() } }));
vi.mock("@/lib/files", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/files")>()), openTextFile: vi.fn() }));

import { readingTime, Toaster } from "@/design-system/overlays";
import { openMoleculeFile } from "@/features/canvas/io";
import { api } from "@/ipc/api";
import type { Molecule } from "@/ipc/schema";
import { openTextFile } from "@/lib/files";
import { initI18n, LOCALES } from "@/lib/i18n";
import { useApp } from "@/state/app";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let i18next: Awaited<ReturnType<typeof initI18n>>;
let root: Root | null = null;

const helium = (): Molecule => ({
  id: "m", name: "", formula: "He", bonds: [], props: {},
  atoms: [{ i: 0, el: "He", x: 0, y: 0, z: 0, charge: 0, isotope: null, hCount: null }],
  meta: { smiles: "", inchi: "", inchikey: "", category: "", source: "user", created: "2026-12-26T00:00:00Z", stereo: "" },
});

/** The notice of a file the engine read so. */
async function opened(assumed?: { charge: number; unpaired: number; stated?: number }, molecules = 1) {
  useApp.setState({ toasts: [] });
  vi.mocked(api.convert).mockResolvedValue({ molecules: Array.from({ length: molecules }, helium), assumed } as never);
  await openMoleculeFile();
  expect(useApp.getState().toasts).toHaveLength(1);
  return useApp.getState().toasts[0]!;
}

beforeAll(async () => {
  i18next = await initI18n();
});

beforeEach(async () => {
  await i18next.changeLanguage("en");
  vi.mocked(openTextFile).mockResolvedValue({ name: "ion.xyz", text: "…" });
  vi.mocked(api.validateBonds).mockImplementation(async (molecule: Molecule) => ({ status: "valid", molecule, issues: [], fixes: [], atomMap: [0], message: "" }) as never);
  vi.mocked(api.sanitize).mockResolvedValue({ atoms: [], issues: [] } as never);
  vi.mocked(api.layout2d).mockResolvedValue({ layout2d: [[0, 0]] } as never);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
  vi.useRealTimers();
  useApp.setState({ toasts: [] });
});

describe("a file whose charge had to be worked out", () => {
  it("says what it was taken for and how to state it", async () => {
    const notice = await opened({ charge: 1, unpaired: 0 });
    expect(notice).toMatchObject({ tone: "warning", title: "Opened ion.xyz" });
    expect(notice.body).toBe(
      "The file does not state a charge. From its atoms' positions, it was read with charge +1 and no unpaired electrons. If that is wrong, write the charge on the file's second line (for example charge=-1) and open the file again.",
    );
    expect((await opened({ charge: 0, unpaired: 1 })).body).toContain("with charge 0 and 1 unpaired electron. If");
    expect((await opened({ charge: -2, unpaired: 2 })).body).toContain("with charge -2 and 2 unpaired electrons. If");
  });

  it("says so where the charge the file states does not fit its atoms", async () => {
    const notice = await opened({ charge: 0, unpaired: 0, stated: 3 });
    expect(notice.tone).toBe("warning");
    expect(notice.body).toBe("The file states a charge of +3, which does not fit its atoms: it was read with a charge of 0. Check the charges of the atoms before you calculate anything.");
  });

  it("adds it to the number of structures, and is silent where there is nothing to check", async () => {
    expect((await opened({ charge: 0, unpaired: 1 }, 3)).body).toContain("contains 3 molecules; the first one is open. The file does not state a charge.");
    expect(await opened()).toMatchObject({ tone: "success", body: undefined });
  });

  it("puts no space between two sentences in Chinese and Japanese", async () => {
    for (const code of ["zh-Hans", "ja"]) {
      await i18next.changeLanguage(code);
      expect((await opened({ charge: 0, unpaired: 1 }, 3)).body, code).toMatch(/3[^。]*。\p{Script=Han}|3[^。]*。\p{Script=Hiragana}/u);
    }
    await i18next.changeLanguage("ko");
    expect((await opened({ charge: 0, unpaired: 1 }, 3)).body).toMatch(/3[^.]*\. \p{Script=Hangul}/u);
  });

  it("says it in every language, with the numbers", async () => {
    for (const { code } of LOCALES) {
      await i18next.changeLanguage(code);
      const assumed = (await opened({ charge: -1, unpaired: 5 })).body!;
      const stated = (await opened({ charge: 0, unpaired: 0, stated: 2 })).body!;
      expect(assumed, code).toMatch(/[-−]1.*5.*charge=-1/);
      expect(stated, code).toMatch(/\+2.*0/);
      expect(assumed + stated, code).not.toMatch(/[{}]|io\./);
      if (code !== "en") expect(assumed + stated, code).not.toContain("The file");
    }
  });
});

describe("how long a notice stays", () => {
  it("is as long as reading it takes, and never less than before", () => {
    expect(readingTime({ tone: "success", title: "Opened water.xyz" })).toBe(5200);
    expect(readingTime({ tone: "danger", title: "Could not open the file" })).toBe(9000);
    expect(readingTime({ tone: "warning", title: "a".repeat(20), body: "b".repeat(280) })).toBe(300 * 65);
    expect(readingTime({ tone: "warning", title: "電荷", body: "原子の位置から電荷を決めました。".repeat(4) })).toBeGreaterThan(60 * 190);
    expect(readingTime({ tone: "warning", title: "전하", body: "원자의위치를근거로".repeat(6) })).toBe(56 * 200);
  });

  /** A notice on the screen, on a clock of its own. */
  function show(notice: { title: string; body?: string; action?: { label: string; run: () => void } }) {
    vi.useFakeTimers();
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => root!.render(<Toaster />));
    act(() => void useApp.getState().pushToast({ tone: "info", ...notice }));
    return { card: document.querySelector('[data-testid="toast-info"]')!, shown: () => useApp.getState().toasts.length };
  }

  it("stays while a long text is read, and is gone after it", () => {
    const { shown } = show({ title: "Opened ion.xyz", body: "b".repeat(286) });
    act(() => vi.advanceTimersByTime(19_000));
    expect(shown()).toBe(1);
    act(() => vi.advanceTimersByTime(1000));
    expect(shown()).toBe(0);
  });

  it("goes when the pointer has left it", () => {
    const { card, shown } = show({ title: "New molecule" });
    act(() => void card.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
    act(() => vi.advanceTimersByTime(60_000));
    act(() => void card.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: document.body })));
    act(() => vi.advanceTimersByTime(5300));
    expect(shown()).toBe(0);
  });

  it("starts again when the pointer or the focus leaves the notice", () => {
    const { card, shown } = show({ title: "New molecule", action: { label: "Undo", run: () => {} } });
    act(() => vi.advanceTimersByTime(5000));
    act(() => void card.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
    act(() => vi.advanceTimersByTime(60_000));
    expect(shown()).toBe(1);
    act(() => void card.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: document.body })));
    act(() => vi.advanceTimersByTime(5000));
    expect(shown()).toBe(1);
    act(() => card.querySelector("button")!.focus());
    act(() => vi.advanceTimersByTime(60_000));
    expect(shown()).toBe(1);
    act(() => card.querySelector("button")!.blur());
    act(() => vi.advanceTimersByTime(5300));
    expect(shown()).toBe(0);
  });
});
