/**
 * Audit round 60: what is typed to find something. The manual and the library found "énergie" by "energie", but the periodic table
 * and the building blocks did not: in Portuguese, 99 of 118 elements could only be found with their accents. The command palette's
 * exports and languages answered to "export" and "language" alone, whatever the reader saw on the screen.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/ipc/api", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/ipc/api")>();
  return { ...real, api: { ...real.api, libraryList: vi.fn(), layout2d: vi.fn(async () => ({ layout2d: [] })) } };
});

import { CommandPalette } from "@/app/CommandPalette";
import { BuildPalette } from "@/features/canvas/BuildPalette";
import { PeriodicTableView } from "@/features/periodic/PeriodicTableView";
import { api, ElementSchema } from "@/ipc/api";
import { initI18n, LOCALES } from "@/lib/i18n";
import { fold, searchable } from "@/lib/search";
import { useApp } from "@/state/app";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ELEMENTS = (JSON.parse(readFileSync(join(__dirname, "../../../data/elements.json"), "utf8")) as { elements: unknown[] }).elements.map((e) => ElementSchema.parse(e));

let i18next: Awaited<ReturnType<typeof initI18n>>;
let host: HTMLDivElement;
let root: Root;

beforeAll(async () => {
  i18next = await initI18n();
  // What cmdk uses and jsdom lacks.
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  Element.prototype.scrollIntoView ??= () => {};
});
beforeEach(() => {
  useApp.setState({ elements: ELEMENTS });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  useApp.setState({ paletteOpen: false });
  await i18next.changeLanguage("en");
});

const speak = (lng: string) => act(async () => { await i18next.changeLanguage(lng); });
/** `name` as someone types it who leaves out the accents, in capital letters. */
const bare = (name: string) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toUpperCase();

function type(input: HTMLInputElement, text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("compares names without their case, accents and width", () => {
  expect(["Oxygène", "Hidrogênio", "Đồng", "Ёлка", "Ｆｅ", " １２ "].map(searchable)).toEqual(["oxygene", "hidrogenio", "dong", "елка", "fe", "12"]);
  expect(searchable("5 µm")).toBe(searchable("5 μm")); // the micro sign of a keyboard, and the Greek letter
  expect(searchable("ทองคำ")).toBe(searchable("ทองค\u0e4d\u0e32")); // the vowel in one character, or in two
  expect(searchable("ที่นี่")).toBe("ที่นี่");
  expect(["ベリリウム", "금", "é"].map((text) => searchable(text.normalize("NFD")))).toEqual(["ベリリウム", "금", "e"]);
  expect(fold("ﬁt")).toEqual({ folded: "fit", at: [0, 0, 1, 2] });
});

describe("the periodic table", () => {
  /** The elements that are not dimmed. */
  const found = () => ELEMENTS.map((e) => e.symbol).filter((symbol) => !host.querySelector(`[data-testid="element-tile-${symbol}"]`)!.className.includes("opacity-"));

  it("finds an element by its name in the reader's language, typed without accents", async () => {
    act(() => root.render(<PeriodicTableView />));
    const input = host.querySelector<HTMLInputElement>("[data-testid=periodic-search]")!;
    const languages = [];
    for (const { code } of LOCALES) {
      await speak(code);
      const accented = ELEMENTS.map((e) => [e.symbol, i18next.t(`elements:element.${e.symbol}`)] as const).filter(([, name]) => bare(name) !== name.toUpperCase());
      if (accented.length === 0) continue;
      languages.push(code);
      const [symbol, name] = accented.at(-1)!;
      type(input, bare(name));
      expect(found(), `${code} ${bare(name)}`).toContain(symbol);
      expect(found().length, `${code} ${bare(name)}`).toBeLessThan(12);
    }
    expect(languages).toEqual(expect.arrayContaining(["es", "fr", "de", "pt-BR", "ru", "vi"]));
    type(input, "７９");
    expect(found()).toEqual(["Au"]);
    type(input, "");
    expect(found()).toHaveLength(118);
  }, 30_000);
});

it("the building blocks are found by the names on them, typed without accents", async () => {
  await speak("fr");
  act(() => root.render(<BuildPalette />));
  const shown = () => [...host.querySelectorAll('[data-testid^="fragment-"]')].map((b) => b.getAttribute("data-testid")!.slice(9));
  type(host.querySelector<HTMLInputElement>("input[type=search]")!, "methyle");
  expect(shown()).toContain("methyl");
  await speak("pt-BR");
  type(host.querySelector<HTMLInputElement>("input[type=search]")!, bare(i18next.t("build.fragment.carboxyl")));
  expect(shown()).toEqual(["carboxyl"]);
});

describe("the command palette", () => {
  const items = () => [...document.querySelectorAll("[cmdk-item]")].filter((e) => !e.closest("[hidden]")).map((e) => e.textContent!);
  async function open(lng: string) {
    const entry = (id: string, name: string) => ({ id, name, formula: "C2H6O", smiles: "CCO" });
    vi.mocked(api.libraryList).mockResolvedValue({ items: [entry("1", "Ethanol"), entry("2", "Ethanol"), entry("ab7c", "Éther")], total: 3 } as never);
    await speak(lng);
    await act(async () => {
      root.render(<CommandPalette />);
      useApp.setState({ paletteOpen: true });
    });
    return document.querySelector<HTMLInputElement>("[data-testid=palette-input]")!;
  }

  it("finds an export and a language by the words on the screen, in every language", async () => {
    for (const { code, label } of LOCALES) {
      const input = await open(code);
      const written = i18next.t("palette.export", { format: "SDF" });
      type(input, bare(written));
      expect(items()[0], code).toBe(written);
      const language = i18next.t("palette.language", { language: label });
      type(input, bare(language));
      expect(items()[0], code).toBe(language);
      type(input, "sdf export");
      expect(items(), code).toEqual([written]);
      type(input, "export");
      expect(items().filter((text) => /SDF|MOL|SMILES|INCHI|XYZ|PDB/i.test(text)).length, code).toBeGreaterThanOrEqual(6);
      await act(async () => useApp.setState({ paletteOpen: false }));
    }
  }, 30_000);

  it("tells two library molecules of one name apart, and does not search their identifiers", async () => {
    const input = await open("en");
    type(input, "ethanol");
    expect(items().filter((text) => text.startsWith("Ethanol"))).toHaveLength(2);
    expect(document.querySelectorAll('[cmdk-item][aria-selected="true"]')).toHaveLength(1);
    type(input, "ether"); // which cmdk also finds in "Help for this screen"
    expect(items()).toEqual([expect.stringContaining("Éther")]);
    type(input, "c2h6o ether");
    expect(items()).toHaveLength(1);
    type(input, "ab7c");
    expect(items()).toEqual([]);
  });
});
