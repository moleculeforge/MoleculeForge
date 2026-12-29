/**
 * Audit loop 47: text that stayed English for readers of the other eleven languages. Errors without a code of
 * their own (the desktop shell's file and engine errors, the RPC client's time limits, the engine stopping, the
 * library and element lookups) showed the English message alone; the start-up error screen and the notice in
 * another site's frame were English only, as was the "Molecule files" type in the open dialog. And opening or
 * exporting a file that failed showed nothing at all: three open actions and two exports had no error handling,
 * and the web edition ignored files over 64 MB without a word.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("@/ipc/api", () => ({ api: { convert: vi.fn() } }));
vi.mock("@/lib/files", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/files")>()), openTextFile: vi.fn() }));

import { ErrorBoundary } from "@/app/ErrorBoundary";
import { correlationLabel } from "@/features/quantum/QuantumResults";
import { showFatal } from "@/boot-guard";
import { openMoleculeFile } from "@/features/canvas/io";
import { api } from "@/ipc/api";
import { RpcClient, RpcError } from "@/ipc/client";
import type { Transport } from "@/ipc/transport";
import { EARLY_TEXT, earlyText } from "@/lib/early-text";
import { errorText } from "@/lib/errors";
import { moleculeFilters, openTextFile } from "@/lib/files";
import { renderFramedNotice } from "@/lib/frame-guard";
import { initI18n, LOCALES } from "@/lib/i18n";
import { useApp } from "@/state/app";

let i18next: Awaited<ReturnType<typeof initI18n>>;
beforeAll(async () => {
  i18next = await initI18n();
});
afterEach(async () => {
  await i18next.changeLanguage("en");
  window.localStorage.clear();
});

const ROOT = join(__dirname, "..", "..", "..");
const CODES = LOCALES.map((l) => l.code);
const english = (key: string, params?: Record<string, unknown>) => i18next.t(key, { ...params, lng: "en" });

/** How the desktop shell rejects a command (app-shell/src-tauri/src/files.rs, sidecar.rs), with parameters as it sends them. */
const SHELL_ERRORS: Record<string, unknown>[] = [
  { code: "FILE_TOO_LARGE", size: 65, limit: 64 },
  { code: "FILE_UNREADABLE", detail: "Permission denied (os error 13)" },
  { code: "FILE_NOT_TEXT" },
  { code: "FILE_UNWRITABLE", detail: "Read-only file system (os error 30)" },
  { code: "EXPORT_TOO_LARGE", limit: 256 },
  { code: "MODEL_UNREADABLE", detail: "No such file or directory (os error 2)" },
  { code: "MODEL_NOT_GGUF" },
  { code: "ENGINE_NOT_RUNNING", detail: "Broken pipe (os error 32)" },
];

describe("errors without a message of their own", () => {
  it("say what failed in every language, with the error's English text after it", async () => {
    for (const lng of CODES) {
      await i18next.changeLanguage(lng);
      const engine = errorText(new RpcError(-32603, "KeyError: 'charge'", { method: "chem.sanitize" }));
      expect([lng, engine]).toEqual([lng, i18next.t("error.detail", { message: i18next.t("error.engine"), detail: "KeyError: 'charge'" })]);
      expect(engine).toContain("KeyError: 'charge'");
      const unexpected = errorText(new TypeError("x is not a function"));
      expect([lng, unexpected]).toEqual([lng, i18next.t("error.detail", { message: i18next.t("error.unexpected"), detail: "x is not a function" })]);
      expect(errorText("request too large")).toBe(i18next.t("error.detail", { message: i18next.t("error.unexpected"), detail: "request too large" }));
      if (lng !== "en") {
        expect([lng, i18next.t("error.engine")]).not.toEqual([lng, english("error.engine")]);
        expect([lng, i18next.t("error.unexpected")]).not.toEqual([lng, english("error.unexpected")]);
      }
    }
    // Chinese and Japanese put the English in full-width brackets.
    await i18next.changeLanguage("ja");
    expect(errorText(new RpcError(-32600, "Invalid JSON-RPC 2.0 request"))).toBe("計算エンジンからエラーが報告されました（Invalid JSON-RPC 2.0 request）");
    await i18next.changeLanguage("zh-Hans");
    expect(errorText(new Error("boom"))).toBe("发生了意外错误（boom）");
  });

  it("keep a long English text short", async () => {
    const text = errorText(new RpcError(-32603, `ValueError: ${"x".repeat(2000)}`));
    expect(text.length).toBeLessThan(english("error.engine").length + 310);
    expect(text.endsWith("…)")).toBe(true);
  });

  it("from the desktop shell are shown in the reader's language, with their parameters", async () => {
    for (const lng of CODES) {
      await i18next.changeLanguage(lng);
      for (const shell of SHELL_ERRORS) {
        const { code, ...params } = shell;
        const text = errorText(shell);
        expect([lng, code, text]).toEqual([lng, code, i18next.t(`error.code.${String(code)}`, params)]);
        expect([lng, code, /[{}]/.test(text)]).toEqual([lng, code, false]);
        if (english(`error.code.${String(code)}`, { detail: "{detail}" }).includes("{detail}")) expect(text).toContain(params.detail);
        if (lng !== "en") expect([lng, code, text]).not.toEqual([lng, code, english(`error.code.${String(code)}`, params)]);
      }
    }
    await i18next.changeLanguage("de");
    expect(errorText(SHELL_ERRORS[0])).toBe("Die Datei ist 65 MB groß; geöffnet werden können nur Dateien bis 64 MB.");
    await i18next.changeLanguage("fr");
    expect(errorText(SHELL_ERRORS[4])).toBe("L'exportation dépasse 256 Mo et n'a pas été enregistrée.");
    await i18next.changeLanguage("ru");
    expect(errorText(SHELL_ERRORS[4])).toBe("Экспортируемые данные больше 256 МБ и не были сохранены.");
    // A code this interface has no message for (a newer shell): its detail, or the code, after the lead.
    await i18next.changeLanguage("en");
    expect(errorText({ code: "FILE_FROM_THE_FUTURE", detail: "disk on fire" })).toBe("An unexpected error occurred (disk on fire)");
    expect(errorText({ code: "FILE_FROM_THE_FUTURE" })).toBe("An unexpected error occurred (FILE_FROM_THE_FUTURE)");
  });

  it("include the RPC client's time limits, counted in each language's plural forms", async () => {
    const silent: Transport = { kind: "bridge", send: async () => undefined, onMessage: () => () => undefined };
    const client = new RpcClient(silent);
    const late = await client.call("system.ping", {}, z.unknown(), { timeoutMs: 30 }).catch((err: unknown) => err);
    expect(late).toMatchObject({ code: -32001, data: { code: "REQUEST_TIMEOUT", seconds: 1 } });
    await i18next.changeLanguage("de");
    expect(errorText(late)).toBe("Die Rechen-Engine hat nicht innerhalb von 1 Sekunde geantwortet.");
    await i18next.changeLanguage("ru");
    const timeout = (seconds: number) => errorText(new RpcError(-32001, "", { code: "REQUEST_TIMEOUT", seconds }));
    expect([timeout(1), timeout(3), timeout(15), timeout(21)]).toEqual([
      "Вычислительный модуль не ответил в течение 1 секунды.",
      "Вычислительный модуль не ответил в течение 3 секунд.",
      "Вычислительный модуль не ответил в течение 15 секунд.",
      "Вычислительный модуль не ответил в течение 21 секунды.",
    ]);
    const notStarted = await client.waitUntilReady(() => Promise.reject(new Error("no answer")), 1_000).catch((err: unknown) => err);
    expect(notStarted).toBeInstanceOf(RpcError);
    expect(notStarted).toMatchObject({ code: -32001, data: { code: "ENGINE_START_TIMEOUT", seconds: 1 } });
    await i18next.changeLanguage("ja");
    expect(errorText(notStarted)).toBe("計算エンジンが1秒以内に起動しませんでした。");
  });

  it("include an engine that stopped, which the app reports in the reader's language", async () => {
    const stopped = new RpcError(-32001, "Compute engine stopped (exit code 9)", { code: "ENGINE_STOPPED", exitCode: 9 });
    for (const lng of CODES) {
      await i18next.changeLanguage(lng);
      expect([lng, errorText(stopped)]).toEqual([lng, i18next.t("error.code.ENGINE_STOPPED")]);
      expect(errorText(stopped)).toContain("MoleculeForge");
    }
    const main = readFileSync(join(ROOT, "ui/src/main.tsx"), "utf8");
    expect(main).toMatch(/code: "ENGINE_STOPPED", exitCode/);
    // The engine-status badge keeps the error itself, translated when it is shown, and the first one: an engine
    // that stopped while starting is not then reported as one that did not start in time.
    expect(main).toMatch(/if \(useApp\.getState\(\)\.sidecar !== "error"\) useApp\.getState\(\)\.setSidecar\("error", err\);/);
    expect(readFileSync(join(ROOT, "ui/src/app/App.tsx"), "utf8")).toMatch(/errorText\(error\)/);
  });
});

describe("screens shown without the app", () => {
  const setLanguages = (languages: string[]) => {
    Object.defineProperty(navigator, "languages", { value: languages, configurable: true });
    Object.defineProperty(navigator, "language", { value: languages[0] ?? "", configurable: true });
  };
  afterEach(() => setLanguages(["en-US", "en"]));

  it("have their text in every language", () => {
    expect(Object.keys(EARLY_TEXT).sort()).toEqual([...CODES].sort());
    for (const lng of CODES) {
      const text = EARLY_TEXT[lng];
      for (const [key, value] of Object.entries(text)) {
        expect([lng, key, value.includes("MoleculeForge"), /[{}]/.test(value)]).toEqual([lng, key, true, false]);
        if (lng !== "en") expect([lng, key, value]).not.toEqual([lng, key, EARLY_TEXT.en[key as keyof typeof text]]);
      }
    }
  });

  it("speak the language chosen in the app, else the browser's, else English", () => {
    window.localStorage.setItem("moleculeforge.locale", "de");
    setLanguages(["fr-FR"]);
    expect(earlyText().lang).toBe("de");
    window.localStorage.setItem("moleculeforge.locale", "klingon");
    expect(earlyText()).toEqual({ lang: "fr", ...EARLY_TEXT.fr });
    window.localStorage.clear();
    setLanguages(["zh-TW", "pt-PT", "en"]); // Traditional Chinese readers are not shown Simplified characters
    expect(earlyText().lang).toBe("pt-BR");
    setLanguages(["sw-KE"]);
    expect(earlyText().lang).toBe("en");
  });

  it("show the start-up error in the reader's language, with the error itself in English", () => {
    window.localStorage.setItem("moleculeforge.locale", "th");
    document.body.innerHTML = '<div id="root"></div>';
    showFatal(new TypeError("x is not a function"));
    const panel = document.querySelector<HTMLElement>("#root [role=alert]")!;
    expect(panel.lang).toBe("th");
    expect(panel.querySelector("strong")!.textContent).toBe("MoleculeForge เริ่มทำงานไม่ได้");
    const detail = panel.querySelector("pre")!;
    expect([detail.lang, detail.textContent]).toEqual(["en", "TypeError: x is not a function"]);
    showFatal(new Error("second"));
    expect(document.querySelectorAll("#root [role=alert]")).toHaveLength(1);
    document.body.innerHTML = "";
  });

  it("mark the English error inside a part of the app that failed, so screen readers pronounce it as English", async () => {
    await i18next.changeLanguage("de");
    function Fails(): never {
      throw new TypeError("Cannot read properties of undefined (reading 'atoms')");
    }
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const expected = (event: ErrorEvent) => event.preventDefault(); // jsdom would print React's rethrow of it
    window.addEventListener("error", expected);
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      act(() => root.render(<ErrorBoundary area="probe"><Fails /></ErrorBoundary>));
      const [title, message] = container.querySelectorAll<HTMLParagraphElement>('[data-testid="error-probe"] p');
      expect([title!.lang, title!.textContent]).toEqual(["", "In diesem Teil der App ist ein Fehler aufgetreten"]);
      expect([message!.lang, message!.textContent]).toEqual(["en", "Cannot read properties of undefined (reading 'atoms')"]);
    } finally {
      act(() => root.unmount());
      window.removeEventListener("error", expected);
      quiet.mockRestore();
    }
  });

  it("show the framed notice in the reader's language", () => {
    window.localStorage.setItem("moleculeforge.locale", "ko");
    const doc = document.implementation.createHTMLDocument("MoleculeForge");
    renderFramedNotice(doc, "https://example.github.io/MoleculeForge/");
    expect(doc.querySelector("main")!.lang).toBe("ko");
    expect(doc.querySelector("p")!.textContent).toBe("MoleculeForge는 다른 페이지 안에서 실행할 수 없습니다.");
    expect(doc.querySelector("a")!.textContent).toBe("새 탭에서 MoleculeForge 열기");
  });
});

describe("file dialogs", () => {
  const real = () => vi.importActual<typeof import("@/lib/files")>("@/lib/files");
  /** Opens the browser's file picker (the web edition's path) and answers it with `file`. */
  async function pick(file: { name: string; size: number; arrayBuffer: () => Promise<ArrayBuffer> } | null) {
    const created: HTMLInputElement[] = [];
    const create = document.createElement.bind(document);
    const spy = vi.spyOn(document, "createElement").mockImplementation((tag: string, options?: ElementCreationOptions) => {
      const element = create(tag, options);
      if (tag === "input") {
        created.push(element as HTMLInputElement);
        vi.spyOn(element as HTMLInputElement, "click").mockImplementation(() => undefined);
      }
      return element;
    });
    try {
      const opened = (await real()).openTextFile([{ name: "x", extensions: ["sdf"] }]);
      const input = created[0]!;
      Object.defineProperty(input, "files", { value: file ? [file] : [] });
      (input.onchange as () => void)();
      return await opened;
    } finally {
      spy.mockRestore();
    }
  }

  it("name the file types in the reader's language", async () => {
    await i18next.changeLanguage("de");
    expect(moleculeFilters()).toEqual([{ name: "Moleküldateien", extensions: ["sdf", "mol", "smi", "smiles", "inchi", "xyz", "pdb"] }]);
    await i18next.changeLanguage("th");
    expect(moleculeFilters()[0]!.name).toBe("ไฟล์โมเลกุล");
  });

  it("name the model file type in the reader's language in the desktop app's dialog", async () => {
    await i18next.changeLanguage("de");
    // @tauri-apps/api's invoke() hands each command to the desktop app through this object.
    const invoke = vi.fn(async () => null);
    window.__TAURI_INTERNALS__ = { invoke };
    try {
      await (await real()).chooseModelFile();
      expect(invoke).toHaveBeenCalledWith("choose_model", { filterName: "GGUF-Sprachmodell" }, undefined);
      // and the molecule types, which the open action asks for each time, so a language chosen since is used
      await i18next.changeLanguage("ja");
      await (await real()).openTextFile(moleculeFilters());
      expect(invoke).toHaveBeenLastCalledWith("open_text_file", { filters: [{ name: i18next.t("io.moleculeFiles"), extensions: ["sdf", "mol", "smi", "smiles", "inchi", "xyz", "pdb"] }] }, undefined);
      expect(i18next.t("io.moleculeFiles")).not.toBe(english("io.moleculeFiles"));
      expect(readFileSync(join(ROOT, "ui/src/features/canvas/io.ts"), "utf8")).toContain("openTextFile(moleculeFilters())");
    } finally {
      delete window.__TAURI_INTERNALS__;
    }
  });

  it("say why a file cannot be opened instead of doing nothing", async () => {
    const holding = (bytes: ArrayLike<number>) => ({ name: "ok.sdf", size: bytes.length, arrayBuffer: async () => Uint8Array.from(bytes).buffer });
    const big = { ...holding([]), name: "huge.sdf", size: 64 * 1024 * 1024 + 1 };
    await expect(pick(big)).rejects.toEqual({ code: "FILE_TOO_LARGE", size: 65, limit: 64 });
    const broken = { name: "gone.sdf", size: 10, arrayBuffer: () => Promise.reject(new DOMException("The file could not be read.", "NotReadableError")) };
    await expect(pick(broken)).rejects.toEqual({ code: "FILE_UNREADABLE", detail: "The file could not be read." });
    await expect(pick(holding([0x43, 0x0a]))).resolves.toEqual({ name: "ok.sdf", text: "C\n" });
    await expect(pick(holding([0x50, 0x4b, 3, 4, 0, 0xb5]))).rejects.toEqual({ code: "FILE_NOT_TEXT" });
    await expect(pick(null)).resolves.toBeNull();
  });

  // Audit round 60. The desktop shell reads the same (text_in_other_encodings_is_read_and_data_is_refused in app-shell/src-tauri/src/files.rs).
  it("read text in other encodings, and refuse only what is no text", async () => {
    const { textOf } = await real();
    const text = (bytes: Iterable<number>) => textOf(Uint8Array.from(bytes));
    const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
    expect(textOf(new TextEncoder().encode("CCO éthanol เอทานอล"))).toBe("CCO éthanol เอทานอล");
    expect(text(ascii("C:\\Users\\M\u00fcller\\job.gjf"))).toBe("C:\\Users\\M\ufffdller\\job.gjf");
    expect(text([0xe0, 0xa1, 0xc5, ...ascii(".xyz")])).toBe("\ufffd\ufffd.xyz");
    const wide = "O R C A é ก 𝛼\r\n";
    const units = [...Array(wide.length).keys()].map((i) => wide.charCodeAt(i));
    expect(text([0xff, 0xfe, ...units.flatMap((u) => [u & 0xff, u >> 8])])).toBe(wide);
    expect(text([0xfe, 0xff, ...units.flatMap((u) => [u >> 8, u & 0xff])])).toBe(wide);
    expect(text([...ascii("PK\u0003\u0004\u0014\0"), 0xb5, 0xff])).toBeNull();
    expect(text([])).toBe("");
  });

  it("report a file that cannot be opened, or holds no molecule, in the reader's language", async () => {
    useApp.setState({ toasts: [] });
    await i18next.changeLanguage("de");
    vi.mocked(openTextFile).mockRejectedValueOnce({ code: "FILE_TOO_LARGE", size: 70, limit: 64 });
    await openMoleculeFile();
    expect(useApp.getState().toasts.at(-1)).toMatchObject({
      tone: "danger",
      title: i18next.t("io.openFailed"),
      body: "Die Datei ist 70 MB groß; geöffnet werden können nur Dateien bis 64 MB.",
    });
    vi.mocked(openTextFile).mockResolvedValueOnce({ name: "leer.mol", text: "" });
    vi.mocked(api.convert).mockResolvedValueOnce({ molecules: [] } as never);
    await openMoleculeFile();
    expect(useApp.getState().toasts.at(-1)).toMatchObject({ tone: "danger", body: "Aus den MOL-Daten konnte kein Molekül gelesen werden." });
  });

  it("are guarded wherever a file is opened or saved", () => {
    // Each place that opens or saves a file reports a failure: none awaits the dialog outside a try block.
    const sources = ["features/canvas/io.ts", "features/library/LibraryView.tsx", "features/quantum/QuantumView.tsx", "features/simulate/SimulateView.tsx", "features/canvas/RepairDialog.tsx"];
    for (const file of sources) {
      const src = readFileSync(join(ROOT, "ui/src", file), "utf8");
      for (const call of src.matchAll(/await (openTextFile|saveFile)\(/g)) {
        const before = src.slice(0, call.index);
        const lastTry = before.lastIndexOf("try {");
        const lastClose = before.lastIndexOf("} catch");
        const fn = Math.max(before.lastIndexOf("async () =>"), before.lastIndexOf("async function"), before.lastIndexOf("async (format"));
        expect([file, call[1], lastTry > fn && lastTry > lastClose]).toEqual([file, call[1], true]);
      }
    }
  });
});

describe("quantum results", () => {
  // Audit loop 55: the correlation energy's row was labelled with the engine's English sentence in every language.
  const mp2 = { total: -1.15, scf: -1.12, correlation: -0.03, correlationLabel: "MP2 correlation", correlationMethod: "MP2" };
  const doubleHybrid = { ...mp2, correlationLabel: "0.27 × MP2 correlation (Kohn–Sham orbitals)", correlationScale: 0.27 };
  it.each(CODES)("name the correlation energy's method in %s", async (lng) => {
    await i18next.changeLanguage(lng);
    const label = correlationLabel(mp2, i18next.t, lng);
    expect(label).toContain("MP2");
    expect(label).toBe(i18next.t("quantum.result.correlationOf", { method: "MP2" }));
    if (lng !== "en") expect(label).not.toBe(english("quantum.result.correlationOf", { method: "MP2" }));
    expect(label).not.toBe(mp2.correlationLabel);
    if (lng !== "en") expect(label).not.toMatch(/\bcorrelation\b/i);
    // A double hybrid's share of MP2 with the language's own decimal mark.
    const scaled = correlationLabel(doubleHybrid, i18next.t, lng);
    expect(scaled).toContain(`${new Intl.NumberFormat(lng, { minimumFractionDigits: 2 }).format(0.27)} × MP2`);
    expect(scaled).not.toContain("Kohn–Sham orbitals");
    // A result without the method (an imported one) says "correlation energy" in the reader's language.
    expect(correlationLabel({ total: -1.15, correlation: -0.03 }, i18next.t, lng)).toBe(i18next.t("quantum.result.correlation"));
  });
});
