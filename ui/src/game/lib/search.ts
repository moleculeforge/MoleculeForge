/** Finding a molecule by its Thai, English or IUPAC name, or by its formula. */
import type { CatalogEntry } from "@shared/catalog.ts";

/** NFKC turns subscript digits into plain ones; spaces, hyphens and brackets are easy to leave out. */
const plain = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/[\s\-‐‑–,.'′()[\]{}]/g, "");

const index = new WeakMap<CatalogEntry, string>();
const textOf = (e: CatalogEntry): string => {
  const known = index.get(e);
  if (known !== undefined) return known;
  const text = [e.en, e.th, e.iupac, e.formula, e.key].map(plain).join("\n");
  index.set(e, text);
  return text;
};

/** Entries in which every word of the query occurs; the order is kept. */
export function search(entries: readonly CatalogEntry[], query: string): readonly CatalogEntry[] {
  const words = query.normalize("NFKC").split(/\s+/).map(plain).filter(Boolean);
  return words.length === 0 ? entries : entries.filter((e) => words.every((w) => textOf(e).includes(w)));
}
