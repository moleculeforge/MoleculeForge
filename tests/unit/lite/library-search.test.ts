// @vitest-environment node
/**
 * Audit round 60: the library's search in the web edition. No name with a hyphen, a comma or a bracket was found when typed in full
 * ("L-Alanine", "1,3-Butadiene", "(S)-Nicotine"), nor most SMILES. The same cases as on the desktop (test_library_search.py).
 */
import { beforeAll, expect, it } from "vitest";
import { words } from "@/lib/search";
import { Library } from "@/lite/engine/library";
import { MemoryStore } from "@/lite/engine/storage";
import { loadEngine, readJson, sketch } from "./helpers";

const CASES = readJson<{ words: Record<string, string>; names: string[]; found: Record<string, string[]> }>("tests/fixtures/library_search.json");
const library = new Library(new MemoryStore());
const names = async (query: string, more: object = {}) => (await library.list({ query, ...more })).items.map((i) => i.name);

beforeAll(async () => {
  await loadEngine();
  await library.load(readJson("data/molecules/library.json"));
  for (const [k, name] of CASES.names.entries()) {
    const saved = await library.save({ molecule: { ...sketch("C".repeat(k + 11)), name }, tags: ["ผ้าไหม", "own"] } as Parameters<Library["save"]>[0]);
    expect(saved.saved).toBe(true);
  }
});

it.each(Object.entries(CASES.words))("the words of %j", (text, expected) => {
  expect(words(text)).toBe(expected);
});

it.each(Object.entries(CASES.found))("%j finds the saved molecules it should", async (query, expected) => {
  expect(await names(query, { source: "user" })).toEqual(expected);
});

it("every entry is found by its name, its formula and its SMILES", async () => {
  const entries = (await library.list({ source: "prebuilt" })).items;
  expect(entries).toHaveLength(187);
  for (const entry of entries) for (const text of [entry.name, entry.name.toUpperCase(), entry.formula, entry.smiles!]) expect(await names(text), text).toContain(entry.name);
});

it("tags and families are searched, but a phrase stays in one of them", async () => {
  expect((await names("ไหม")).sort()).toEqual([...CASES.names].sort());
  expect(await names("hydrocarbon own nuoc")).toEqual(["Nước cất"]);
  expect(await names("own-hydrocarbon")).toEqual([]);
});
