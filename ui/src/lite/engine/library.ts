/**
 * The molecule library: bundled prebuilt molecules plus the user's own, kept on the device
 * (IndexedDB). A port of compute/mfcompute/data/library.py, with the same search, sorting,
 * recognition of what is saved already and auto-categorisation.
 */
import { words } from "@/lib/search";
import { z } from "@/lib/zod";
import { BondSchema, type Molecule } from "@/ipc/schema";
import { CATEGORIES, CATEGORY_IDS, categorize } from "./categorize";
import { annotate, MAX_ATOMS, MAX_RECORDS, moleculeName, nowIso, parse, singleLine, toRDKitStrict, write } from "./convert";
import { computeRDKit } from "./descriptors";
import { layout2d, wedges as wedgesOf } from "./depict";
import { CONFLICT, INVALID_PARAMS, NOT_FOUND, RpcFailure } from "./errors";
import type { JobContext } from "./jobs";
import { atomicNumber, withMol } from "./rdkit";
import { METALS } from "./shapes";
import type { Store } from "./storage";
import { say } from "./progress";

export interface LibraryRecord {
  id: string;
  name: string;
  formula: string;
  inchikey: string | null;
  smiles: string | null;
  category: string;
  source: "prebuilt" | "user";
  created: string;
  updated: number;
  favorite: boolean;
  tags: string[];
  molecule: Molecule;
  layout2d: [number, number][] | null;
  descriptors: Record<string, unknown> | null;
  wedges: Record<string, unknown>[] | null;
}

interface BundleEntry {
  molecule: Molecule;
  layout2d?: [number, number][];
  tags?: string[];
  descriptors?: Record<string, unknown>;
  wedges?: Record<string, unknown>[];
}

/** Å. Rounding, as in an SDF file, moves an atom by less. */
const SAME_PLACE = 0.01;

function samePlaces(a: Molecule, b: Molecule): boolean {
  return a.atoms.length === b.atoms.length && a.atoms.every((p, i) => {
    const q = b.atoms[i]!;
    return p.el === q.el && Math.abs(p.x - q.x) < SAME_PLACE && Math.abs(p.y - q.y) < SAME_PLACE && Math.abs(p.z - q.z) < SAME_PLACE;
  });
}

/** The pairs of ligand atoms that stand opposite each other at a metal: what cisplatin and transplatin differ in. */
function opposite({ atoms, bonds }: Molecule): string {
  const pairs: string[] = [];
  atoms.forEach((metal, i) => {
    if (!METALS.has(atomicNumber(metal.el) ?? 0)) return;
    const around = bonds.flatMap((b) => (b.a === i ? [atoms[b.b]!] : b.b === i ? [atoms[b.a]!] : []));
    around.forEach((p, k) => {
      for (const q of around.slice(k + 1)) {
        const u = [p.x - metal.x, p.y - metal.y, p.z - metal.z] as const, v = [q.x - metal.x, q.y - metal.y, q.z - metal.z] as const;
        const over134 = u[0] * v[0] + u[1] * v[1] + u[2] * v[2] < -0.7 * Math.hypot(...u) * Math.hypot(...v);
        if (over134) pairs.push([p.el, q.el].sort().join("–"));
      }
    });
  });
  return pairs.sort().join(" ");
}

function validLayout(layout: unknown, nAtoms: number): layout is [number, number][] {
  return Array.isArray(layout) && layout.length === nAtoms && layout.every((p) => Array.isArray(p) && p.length === 2 && p.every((v) => typeof v === "number" && Number.isFinite(v)));
}

function record(mol: Molecule, options: { layout: unknown; tags: string[]; descriptors: Record<string, unknown> | null; favorite: boolean; wedges?: unknown }): LibraryRecord {
  const layout = validLayout(options.layout, mol.atoms.length) ? options.layout : null;
  const wedges = layout && Array.isArray(options.wedges) ? (options.wedges as Record<string, unknown>[]) : null;
  return {
    id: mol.id, name: mol.name ?? "", formula: mol.formula ?? "", inchikey: mol.meta.inchikey || null, smiles: mol.meta.smiles || null,
    category: mol.meta.category || "other", source: mol.meta.source ?? "user", created: mol.meta.created ?? "", updated: Date.now(),
    favorite: options.favorite, tags: options.tags, molecule: mol, layout2d: layout, descriptors: options.descriptors, wedges,
  };
}

/**
 * A saved molecule whole enough to list and open, as record() writes it (1.0.x wrote the same). Anything else in the
 * store (the favourites of the built-in molecules, or an entry damaged in the browser's storage) is left out, so
 * that it cannot stop the whole library from being listed.
 */
function isUserRecord(v: unknown): v is LibraryRecord {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  const molecule = r.molecule as { atoms?: unknown; bonds?: unknown } | null | undefined;
  const text = (x: unknown) => typeof x === "string";
  return (
    text(r.id) && text(r.name) && text(r.formula) && text(r.category) && text(r.created) && r.source === "user" &&
    typeof r.updated === "number" && typeof r.favorite === "boolean" && Array.isArray(r.tags) && r.tags.every(text) &&
    (r.inchikey === null || text(r.inchikey)) && (r.smiles === null || text(r.smiles)) &&
    (r.descriptors === null || (typeof r.descriptors === "object" && !Array.isArray(r.descriptors))) &&
    typeof molecule === "object" && molecule !== null && Array.isArray(molecule.atoms) && Array.isArray(molecule.bonds)
  );
}

/** SQLite's COLLATE NOCASE: ASCII letters fold, everything else compares by code point. */
function nocase(a: string, b: string): number {
  const fold = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const x = fold(a);
  const y = fold(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export interface ListParams {
  query?: string;
  category?: string | null;
  source?: "prebuilt" | "user" | "all";
  favoritesOnly?: boolean;
  sort?: "default" | "name" | "recent" | "weight";
  limit?: number;
  offset?: number;
}

/**
 * A molecule in an imported library file, with the limits of the desktop engine's model
 * (compute/mfcompute/models.py): imported JSON is untrusted and is checked before anything is
 * stored (security review F-12). Unknown fields are dropped; omitted optional fields get the
 * desktop's defaults.
 */
const MAX_TEXT = 200_000;
const ImportedAtom = z.object({
  i: z.number().int().nonnegative(),
  el: z.string().min(1).max(3).regex(/^[A-Za-z]+$/),
  x: z.number(),
  y: z.number(),
  z: z.number(),
  charge: z.number().int().min(-8).max(8).default(0),
  isotope: z.number().int().min(1).max(350).nullable().default(null),
  hCount: z.number().int().min(0).max(12).nullable().default(null),
});
const label = (max: number) => z.string().max(max).default("").transform(singleLine);
const ImportedMeta = z.object({
  smiles: label(MAX_TEXT),
  inchi: label(MAX_TEXT),
  inchikey: label(64),
  category: label(64),
  source: z.enum(["prebuilt", "user"]).default("user"),
  created: label(64),
  stereo: z.enum(["coordinates", "defined", "partial", "none", ""]).default(""),
});
const ImportedMolecule = z.object({
  // eslint-disable-next-line no-control-regex
  id: z.string().min(1).max(128).regex(/^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]+$/, "control characters are not allowed"),
  // A longer name is cut short, as the desktop does (moleculeName).
  name: z.string().default("").transform(moleculeName),
  formula: label(256),
  atoms: z.array(ImportedAtom).max(MAX_ATOMS),
  bonds: z.array(BondSchema).max(MAX_ATOMS * 4).default([]),
  props: z.record(z.string(), z.unknown()).default({}),
  meta: ImportedMeta.optional(),
}).superRefine((molecule, ctx) => {
  // Every bond joins two different atoms of this molecule, so nothing is stored half-imported.
  molecule.bonds.forEach((bond, index) => {
    if (bond.a >= molecule.atoms.length || bond.b >= molecule.atoms.length || bond.a === bond.b) {
      ctx.addIssue({ code: "custom", path: ["bonds", index], message: "bond does not join two atoms of the molecule" });
    }
  });
});

function importFailure(message: string, details: { code: string } & Record<string, unknown>): RpcFailure {
  return new RpcFailure(INVALID_PARAMS, message, details);
}

/** The molecules of a library JSON file (an export, or a list of molecules), validated. */
export function importedMolecules(data: string): Molecule[] {
  let payload: unknown;
  try {
    payload = JSON.parse(data);
  } catch {
    throw importFailure("The file is not valid JSON", { code: "IMPORT_NOT_JSON" });
  }
  const items = payload !== null && typeof payload === "object" && !Array.isArray(payload) && "molecules" in payload
    ? (payload as { molecules: unknown }).molecules
    : payload;
  if (!Array.isArray(items)) throw importFailure("The file holds no list of molecules", { code: "IMPORT_NO_MOLECULES" });
  if (items.length > MAX_RECORDS) {
    throw importFailure(`The file has more than ${MAX_RECORDS.toLocaleString("en-US")} molecules; split it into smaller files`, { code: "TOO_MANY_RECORDS", format: "json", limit: MAX_RECORDS });
  }
  return items.map((item, index) => {
    const candidate = item !== null && typeof item === "object" && "molecule" in item ? (item as { molecule: unknown }).molecule : item;
    const result = ImportedMolecule.safeParse(candidate);
    if (!result.success) {
      const issue = result.error.issues[0];
      const message = issue?.message ?? "invalid";
      const detail = issue?.path.length ? `${issue.path.join(".")}: ${message}` : message;
      throw importFailure(`Molecule ${index + 1} in the file is not valid: ${detail}`, { code: "IMPORT_INVALID_MOLECULE", position: index + 1, detail });
    }
    const { meta, ...rest } = result.data;
    return { ...rest, meta: meta ?? ImportedMeta.parse({}) } as Molecule;
  });
}

/** What an imported entry may bring along with its molecule (as the desktop takes it, compute/mfcompute/data/library.py). */
const MAX_TAGS = 32;
const MAX_TAG_LENGTH = 64;

/** A molecule of a library file, with the 2D drawing, tags and favourite mark a JSON export keeps for it. */
export interface ImportedEntry {
  molecule: Molecule;
  layout2d: [number, number][] | null;
  tags: string[];
  favorite: boolean;
}

/** Tags as an export wrote them: single-line text of up to 64 characters each, at most 32, no repeats. */
function importedTags(value: unknown): string[] {
  const tags: string[] = [];
  for (const tag of Array.isArray(value) ? value : []) {
    const text = typeof tag === "string" ? Array.from(singleLine(tag)).slice(0, MAX_TAG_LENGTH).join("") : "";
    if (text && !tags.includes(text) && tags.length < MAX_TAGS) tags.push(text);
  }
  return tags;
}

/**
 * The entries of a library JSON file (an export, or a list of molecules): each molecule validated (importedMolecules),
 * with the drawing, tags and favourite mark an export kept for it, left out where they are not as an export writes them.
 */
export function importedEntries(data: string): ImportedEntry[] {
  const molecules = importedMolecules(data);
  const payload = JSON.parse(data) as unknown;
  const items = (payload !== null && typeof payload === "object" && !Array.isArray(payload) && "molecules" in payload
    ? (payload as { molecules: unknown }).molecules
    : payload) as unknown[];
  return molecules.map((molecule, index) => {
    const item = items[index];
    const extra = item !== null && typeof item === "object" && "molecule" in item ? (item as Record<string, unknown>) : {};
    const drawn = extra["layout2d"];
    const layout = validLayout(drawn, molecule.atoms.length) && drawn.every((point) => point.every((v) => Math.abs(v) < 1e6))
      ? drawn.map(([x, y]) => [x, y] as [number, number])
      : null;
    return { molecule, layout2d: layout, tags: importedTags(extra["tags"]), favorite: extra["favorite"] === true };
  });
}

export class Library {
  private prebuilt: LibraryRecord[] = [];
  private favourites = new Set<string>();
  /** The words an entry is found by, for each text they were made from. */
  private readonly foundBy = new Map<string, string>();

  constructor(private readonly store: Store) {}

  async load(bundle: { molecules: BundleEntry[] }): Promise<void> {
    this.favourites = new Set((await this.store.get<string[]>("meta:prebuiltFavorites")) ?? []);
    this.prebuilt = bundle.molecules.map((e) =>
      record(e.molecule, { layout: e.layout2d, tags: e.tags ?? [], descriptors: e.descriptors ?? null, favorite: false, wedges: e.wedges }),
    );
    this.prebuilt.forEach((r) => (r.updated = 0));
  }

  private async users(): Promise<LibraryRecord[]> {
    return (await this.store.values<unknown>()).filter(isUserRecord);
  }

  /** Whether what this library saves outlives the page (storage.ts). */
  get persistent(): boolean {
    return this.store.persistent;
  }

  private async all(): Promise<LibraryRecord[]> {
    const prebuilt = this.prebuilt.map((r) => ({ ...r, favorite: this.favourites.has(r.id) }));
    return [...prebuilt, ...(await this.users())];
  }

  private static summary(r: LibraryRecord) {
    return {
      id: r.id, name: r.name, formula: r.formula, inchikey: r.inchikey, smiles: r.smiles, category: r.category, source: r.source,
      favorite: r.favorite, tags: r.tags, created: r.created, descriptors: r.descriptors,
    };
  }

  async list(params: ListParams) {
    let rows = await this.all();
    const query = (params.query ?? "").trim();
    if (query) {
      // Each word typed begins a word of the name, the formula, the SMILES, a tag or the family. Signs alone are in none.
      const asked = query.split(/\s+/).map(words).filter(Boolean);
      rows = asked.length === 0 ? [] : rows.filter((r) => {
        const text = [r.name, r.formula, r.smiles ?? "", ...r.tags, r.category].join("\n");
        const found = this.foundBy.get(text) ?? text.split("\n").map(words).join("\n");
        this.foundBy.set(text, found);
        return asked.every((term) => found.includes(term));
      });
    }
    if (params.category) rows = rows.filter((r) => r.category === params.category);
    if (params.source && params.source !== "all") rows = rows.filter((r) => r.source === params.source);
    if (params.favoritesOnly) rows = rows.filter((r) => r.favorite);
    const weight = (r: LibraryRecord) => {
      const v = r.descriptors?.["molecularWeight"];
      return typeof v === "number" ? v : null;
    };
    const sort = params.sort ?? "default";
    rows.sort((a, b) => {
      if (sort === "default" && a.source !== b.source) return a.source === "user" ? -1 : 1;
      if (sort === "recent" && a.updated !== b.updated) return b.updated - a.updated;
      if (sort === "weight") {
        const wa = weight(a);
        const wb = weight(b);
        if ((wa === null) !== (wb === null)) return wa === null ? 1 : -1;
        if (wa !== null && wb !== null && wa !== wb) return wa - wb;
      }
      return nocase(a.name, b.name);
    });
    const offset = params.offset ?? 0;
    const limit = params.limit ?? 500;
    return { total: rows.length, items: rows.slice(offset, offset + limit).map(Library.summary) };
  }

  async get(id: string): Promise<LibraryRecord> {
    const prebuilt = this.prebuilt.find((r) => r.id === id);
    if (prebuilt) return { ...prebuilt, favorite: this.favourites.has(id) };
    const user = await this.store.get<LibraryRecord>(`mol:${id}`);
    if (!user) throw new RpcFailure(NOT_FOUND, "Molecule not found", { code: "LIBRARY_NOT_FOUND", id });
    return user;
  }

  async loadOne(id: string) {
    const r = await this.get(id);
    return { ...Library.summary(r), molecule: r.molecule, layout2d: r.layout2d, wedges: r.wedges ?? [] };
  }

  async categories() {
    const counts = new Map<string, number>();
    for (const r of await this.all()) counts.set(r.category, (counts.get(r.category) ?? 0) + 1);
    return { categories: CATEGORIES.map((c) => ({ ...c, count: counts.get(c.id) ?? 0 })) };
  }

  /**
   * The InChIKey does not say whether a structure is saved already: conformers have one in common, tautomers, an amino acid and its
   * zwitterion, cisplatin and transplatin. The SMILES tells tautomers and charges apart, `opposite` most isomers of metal complexes;
   * `byPlace` compares where the atoms are instead, which tells the rest.
   */
  async save(
    params: { molecule: Molecule; layout2d?: [number, number][] | null; wedges?: Record<string, unknown>[]; tags?: string[]; favorite?: boolean; overwrite?: boolean },
    byPlace = false,
  ) {
    const molecule = params.molecule;
    // Everything RDKit computes happens before the first await: the WebAssembly molecule is freed here.
    const { annotated, category, props } = withMol(toRDKitStrict(molecule), (rd) => {
      const annotated = annotate(molecule, rd);
      const category = CATEGORY_IDS.has(annotated.meta.category) && annotated.meta.category !== "other" ? annotated.meta.category : categorize(annotated, rd);
      return { annotated, category, props: computeRDKit(annotated, rd) };
    });
    const everything = await this.all();
    let existing = everything.find((r) => r.id === annotated.id) ?? null;
    const { inchikey, smiles } = annotated.meta, isomer = opposite(annotated);
    const duplicate = inchikey && !params.overwrite
      ? everything.find((r) => r.inchikey === inchikey && r.id !== annotated.id && (byPlace ? samePlaces(annotated, r.molecule) : r.smiles === smiles && opposite(r.molecule) === isomer)) ?? null
      : null;
    if (existing?.source === "prebuilt") existing = null;
    if (duplicate) return { saved: false, duplicateOf: { id: duplicate.id, name: duplicate.name, source: duplicate.source }, inchikey };
    // An id that no entry has: one saved in the same moment as another shape of the molecule would take that one's place.
    const stem = `user-${inchikey.slice(0, 14) || annotated.id}`;
    let at = Date.now();
    while (everything.some((r) => r.id === `${stem}-${at}`)) at += 1;
    const molId = existing?.id ?? (annotated.id.startsWith("user-") ? annotated.id : `${stem}-${at}`);
    const final: Molecule = { ...annotated, id: molId, meta: { ...annotated.meta, category, source: "user" } };
    const summary = Object.fromEntries(["molecularWeight", "logP", "tpsa", "hBondDonors", "hBondAcceptors", "qed"].map((k) => [k, props[k]!.value]));
    await this.store.set(`mol:${molId}`, record(final, { layout: params.layout2d, tags: params.tags ?? [], descriptors: summary, favorite: params.favorite ?? false, wedges: params.wedges }));
    return { saved: true, id: molId, category, molecule: final };
  }

  async delete(id: string) {
    if (this.prebuilt.some((r) => r.id === id)) throw new RpcFailure(CONFLICT, "Prebuilt molecules are read-only", { code: "LIBRARY_READ_ONLY", id });
    if (!(await this.store.get(`mol:${id}`))) throw new RpcFailure(NOT_FOUND, "Molecule not found", { code: "LIBRARY_NOT_FOUND", id });
    await this.store.delete(`mol:${id}`);
    return { deleted: true, id };
  }

  async favorite(id: string, favorite: boolean) {
    if (this.prebuilt.some((r) => r.id === id)) {
      if (favorite) this.favourites.add(id);
      else this.favourites.delete(id);
      await this.store.set("meta:prebuiltFavorites", [...this.favourites]);
      return { id, favorite };
    }
    const r = await this.store.get<LibraryRecord>(`mol:${id}`);
    if (!r) throw new RpcFailure(NOT_FOUND, "Molecule not found", { code: "LIBRARY_NOT_FOUND", id });
    await this.store.set(`mol:${id}`, { ...r, favorite });
    return { id, favorite };
  }

  async importData(params: { format: "sdf" | "json"; data: string }, ctx: JobContext) {
    const entries: ImportedEntry[] = params.format === "json"
      ? importedEntries(params.data)
      : parse("sdf", params.data, { embed3d: true }).map((molecule) => ({ molecule, layout2d: null, tags: [], favorite: false }));
    const saved: string[] = [];
    const duplicates: unknown[] = [];
    for (const [idx, entry] of entries.entries()) {
      const molecule = entry.molecule;
      await ctx.tick();
      ctx.progress((100 * idx) / Math.max(1, entries.length), "import", say("importing", { name: molecule.name || molecule.id }));
      const fresh = { ...molecule, id: `user-import-${idx}-${Date.now()}` };
      let layout: [number, number][] | null = entry.layout2d;
      let stereo: Record<string, unknown>[] = [];
      try {
        layout ??= layout2d(fresh); // a drawing the export kept is kept; else one is drawn
        stereo = wedgesOf(fresh, layout);
      } catch (err) {
        if (!(err instanceof RpcFailure)) throw err;
      }
      // A shape that the file gave is kept, though the library has the molecule in another. One made here is not.
      const given = params.format === "json" || molecule.meta.stereo === "coordinates";
      const result = await this.save({ molecule: fresh, layout2d: layout, wedges: stereo, tags: entry.tags, favorite: entry.favorite }, given);
      if (result.saved) saved.push(result.id!);
      else duplicates.push(result.duplicateOf);
    }
    return { imported: saved.length, duplicates, ids: saved };
  }

  async exportData(params: { format: "sdf" | "json"; ids?: string[] }) {
    const rows = params.ids?.length ? await Promise.all(params.ids.map((id) => this.get(id).catch(() => null))) : await this.users();
    const records = rows.filter((r): r is LibraryRecord => r !== null);
    const molecules = records.map((r) => r.molecule);
    const data = params.format === "json"
      ? JSON.stringify({ format: "moleculeforge.library/1", molecules: records.map((r) => ({ molecule: r.molecule, layout2d: r.layout2d, tags: r.tags, favorite: r.favorite })) }, null, 1)
      : molecules.length ? write("sdf", molecules) : "";
    return { format: params.format, count: molecules.length, data };
  }
}

export { nowIso };
