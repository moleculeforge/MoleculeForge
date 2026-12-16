/**
 * Audit loop 48: stored data that is damaged, or that the browser will not keep. The Library view listed nothing,
 * and said nothing, when the library could not be read (its loads had no error handling), and neither did a
 * favourite that could not be changed; a card without a drawing showed a loading placeholder for ever; the web
 * edition kept saved molecules only until the tab closed, after saying they were saved, when the browser refused
 * storage; and a desktop library found damaged must say where it was set aside and what was kept.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/ipc/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/ipc/api")>()),
  api: { libraryCategories: vi.fn(), libraryList: vi.fn(), libraryLoad: vi.fn(), libraryFavorite: vi.fn() },
}));
// The web edition, where the storage banner is shown.
vi.mock("@/lib/edition", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/edition")>()), IS_LITE: true }));

import { StorageBanner } from "@/app/LiteNotice";
import { TooltipProvider } from "@/design-system/primitives";
import { LibraryView } from "@/features/library/LibraryView";
import { api, type LibraryItem, LibraryListSchema } from "@/ipc/api";
import { RpcClient, RpcError } from "@/ipc/client";
import type { Transport } from "@/ipc/transport";
import { initI18n } from "@/lib/i18n";
import { useApp } from "@/state/app";

let i18next: Awaited<ReturnType<typeof initI18n>>;
beforeAll(async () => {
  i18next = await initI18n();
});

const ROOT = join(__dirname, "..", "..", "..");
let root: Root | null = null;
let container: HTMLDivElement;

afterEach(async () => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
  vi.mocked(api.libraryCategories).mockReset();
  vi.mocked(api.libraryList).mockReset();
  vi.mocked(api.libraryLoad).mockReset();
  vi.mocked(api.libraryFavorite).mockReset();
  useApp.setState({ capabilities: null, toasts: [] });
  await i18next.changeLanguage("en");
});

function render(node: React.ReactNode): void {
  container = document.createElement("div");
  document.body.append(container);
  act(() => {
    root = createRoot(container);
    root.render(<TooltipProvider>{node}</TooltipProvider>);
  });
}

/** Let pending answers and the list's zero-delay timer run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

const water: LibraryItem = {
  id: "user-1", name: "kept water", formula: "H2O", inchikey: null, smiles: "O", category: "inorganic", source: "user",
  favorite: false, tags: [], created: "", descriptors: null,
};
const entry = (layout2d: [number, number][] | null) => ({
  ...water,
  molecule: { id: "user-1", name: "kept water", formula: "H2O", atoms: [{ i: 0, el: "O", x: 0, y: 0, z: 0, charge: 0, isotope: null, hCount: null }], bonds: [], props: {}, meta: {} },
  layout2d,
  wedges: [],
});

function libraryAnswers(list: () => Promise<unknown>): void {
  vi.mocked(api.libraryCategories).mockResolvedValue({ categories: [] } as never);
  vi.mocked(api.libraryList).mockImplementation(list as never);
  vi.mocked(api.libraryLoad).mockResolvedValue(entry(null) as never);
}

describe("the Library view", () => {
  it("says the library could not be loaded, in the reader's language, and loads it again on request", async () => {
    await i18next.changeLanguage("de");
    let calls = 0;
    libraryAnswers(async () => {
      calls += 1;
      if (calls === 1) throw new RpcError(-32603, "The library file is damaged", { code: "LIBRARY_DAMAGED" });
      return { total: 1, items: [water] };
    });
    render(<LibraryView />);
    await settle();
    const alert = container.querySelector<HTMLElement>('[data-testid="library-load-failed"]')!;
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("Die Bibliothek konnte nicht geladen werden");
    expect(alert.textContent).toContain(i18next.t("error.code.LIBRARY_DAMAGED"));
    act(() => alert.querySelector("button")!.click());
    await settle();
    expect(container.querySelector('[data-testid="library-load-failed"]')).toBeNull();
    expect(container.querySelector('[data-testid="library-card-user-1"]')).not.toBeNull();
    expect(calls).toBe(2);
  });

  it("says where a damaged library was set aside and how many saved molecules were kept", async () => {
    await i18next.changeLanguage("de");
    const file = "/home/ana/.local/share/moleculeforge/library-damaged-20261216-051200.sqlite";
    libraryAnswers(async () => ({ total: 0, items: [], recovered: { file, kept: 3 } }));
    render(<LibraryView />);
    await settle();
    const note = container.querySelector<HTMLElement>('[data-testid="library-recovered"]')!;
    expect(note.textContent).toContain("Die Bibliotheksdatei war beschädigt");
    expect(note.textContent).toContain("den 3 gespeicherten Molekülen, die sich noch lesen ließen");
    expect(note.textContent).toContain(file);
    // every language counts what was kept in its own plural forms, and names the file
    for (const lng of ["en", "th", "zh-Hans", "ja", "ko", "es", "fr", "de", "pt-BR", "ru", "vi", "id"]) {
      await i18next.changeLanguage(lng);
      for (const kept of [0, 1, 2, 5, 21]) {
        const text = i18next.t("library.recoveredBody", { kept, file: "F.sqlite" });
        expect([lng, kept, text.includes("F.sqlite"), /[{}#]/.test(text)]).toEqual([lng, kept, true, false]);
        if (kept > 1) expect([lng, kept, text.includes(String(kept))]).toEqual([lng, kept, true]);
      }
    }
    await i18next.changeLanguage("ru");
    expect(i18next.t("library.recoveredBody", { kept: 2, file: "F" })).toContain("и 2 сохранёнными молекулами");
    expect(i18next.t("library.recoveredBody", { kept: 21, file: "F" })).toContain("и 21 сохранённой молекулой");
  });

  it("warns, in the web edition, that saved molecules last only as long as the tab when the browser refuses storage", async () => {
    libraryAnswers(async () => ({ total: 0, items: [] }));
    useApp.setState({ capabilities: { storage: { persistent: false } } as never });
    render(<LibraryView />);
    await settle();
    expect(container.querySelector('[data-testid="storage-temporary"]')?.textContent).toContain(i18next.t("lite.storage.title"));
    act(() => root!.unmount());
    root = null;
    render(<StorageBanner />);
    const banner = container.querySelector<HTMLElement>('[data-testid="storage-banner"]')!;
    expect(banner.textContent).toContain("Saved molecules will be lost when this tab is closed");
    act(() => banner.querySelector<HTMLButtonElement>('[data-testid="storage-banner-dismiss"]')!.click());
    expect(container.querySelector('[data-testid="storage-banner"]')).toBeNull();
    act(() => root!.unmount());
    root = null;
    useApp.setState({ capabilities: { storage: { persistent: true } } as never });
    render(<StorageBanner />);
    expect(container.querySelector('[data-testid="storage-banner"]')).toBeNull();
  });

  it("says when a favourite could not be changed", async () => {
    libraryAnswers(async () => ({ total: 1, items: [water] }));
    vi.mocked(api.libraryFavorite).mockRejectedValue(new RpcError(-32603, "The library file is damaged", { code: "LIBRARY_DAMAGED" }));
    render(<LibraryView />);
    await settle();
    act(() => container.querySelector<HTMLButtonElement>(`[aria-label="${i18next.t("library.favorite")}"]`)!.click());
    await settle();
    expect(useApp.getState().toasts.at(-1)).toMatchObject({ tone: "danger", title: i18next.t("library.favoriteFailed"), body: i18next.t("error.code.LIBRARY_DAMAGED") });
  });

  it("shows the answer to the latest request, not an earlier one that arrives after it", async () => {
    const answers: ((value: unknown) => void)[] = [];
    libraryAnswers(() => new Promise((resolve) => answers.push(resolve)));
    render(<LibraryView />);
    await settle();
    act(() => [...container.querySelectorAll("button")].find((b) => b.textContent === i18next.t("library.sourceUser"))!.click());
    await settle();
    expect(answers).toHaveLength(2);
    await act(async () => answers[1]!({ total: 1, items: [water] })); // "Mine": the latest
    await act(async () => answers[0]!({ total: 2, items: [water, { ...water, id: "prebuilt-x", name: "built in", source: "prebuilt" }] }));
    await settle();
    expect(container.querySelector('[data-testid="library-card-prebuilt-x"]')).toBeNull();
    expect(container.querySelector('[data-testid="library-card-user-1"]')).not.toBeNull();
  });

  it("keeps the notice of a recovered library through the response check", () => {
    // zod drops keys a schema does not name: the notice must be one of them.
    const parsed = LibraryListSchema.parse({ total: 0, items: [], recovered: { file: "/x/library-damaged-1.sqlite", kept: 2 }, extra: 1 });
    expect(parsed).toEqual({ total: 0, items: [], recovered: { file: "/x/library-damaged-1.sqlite", kept: 2 } });
  });

  it("shows no endless loading placeholder for a molecule without a drawing, or one that cannot be read", async () => {
    libraryAnswers(async () => ({ total: 2, items: [water, { ...water, id: "user-2", name: "unreadable" }] }));
    vi.mocked(api.libraryLoad).mockImplementation(async (id: string) => {
      if (id === "user-2") throw new RpcError(-32603, "The library file is damaged", { code: "LIBRARY_DAMAGED" });
      return entry(null) as never;
    });
    render(<LibraryView />);
    await settle();
    for (const id of ["user-1", "user-2"]) {
      const card = container.querySelector(`[data-testid="library-card-${id}"]`)!;
      expect([id, card.querySelector(".skeleton")]).toEqual([id, null]);
    }
  });
});

describe("requests whose failure was lost", () => {
  it("cancelling a job of an engine that cannot be reached is not an error", async () => {
    const gone: Transport = { kind: "bridge", send: () => Promise.reject({ code: "ENGINE_NOT_RUNNING", detail: "Broken pipe" }), onMessage: () => () => undefined };
    await expect(new RpcClient(gone).cancel("job-1")).resolves.toBeUndefined();
  });

  it("the web edition's engine says whether its storage lasts", () => {
    const worker = readFileSync(join(ROOT, "ui/src/lite/worker.ts"), "utf8");
    expect(worker).toMatch(/setStoragePersistent\(store\.persistent\);\s*const library = new Library\(store\);/);
  });

  it("are reported where the library is listed for docking and where a log is copied", () => {
    // Both views need the full app to render; their sources are checked instead.
    const simulate = readFileSync(join(ROOT, "ui/src/features/simulate/SimulateView.tsx"), "utf8");
    expect(simulate).toMatch(/api\.libraryList\(\{ limit: 400 \}\)\.then\(\s*\(r\) => setLibrary\(r\.items\),\s*(\/\/[^\n]*\n\s*)?\(err: unknown\) => [^\n]*library\.loadFailed/);
    const results = readFileSync(join(ROOT, "ui/src/features/quantum/QuantumResults.tsx"), "utf8");
    expect(results).toMatch(/navigator\.clipboard\?\.writeText\(lines\.join\("\\n"\)\) \?\? Promise\.reject/);
    expect(results).toMatch(/\(\) => pushToast\(\{ tone: "danger", title: t\("quantum\.logCopyFailed"\) \}\)/);
  });
});
