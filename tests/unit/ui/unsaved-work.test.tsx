/**
 * Audit loop 44: nothing drawn is lost without a way back. A new molecule, an opened file, a library molecule or a
 * calculation's structure used to replace the open molecule and erase its history; each is now one undoable step,
 * and its notice offers the molecule back. The open molecule is kept on the device, so closing the app, reloading
 * the web trial or the system ending the Android app no longer loses it: the next start opens it again.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

vi.mock("@/ipc/api", () => ({
  api: { validateBonds: vi.fn(), sanitize: vi.fn(), relax: vi.fn(), layout2d: vi.fn(), libraryLoad: vi.fn(), convert: vi.fn() },
}));
vi.mock("@/lib/files", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/files")>()), openTextFile: vi.fn() }));

import { ErrorBoundary } from "@/app/ErrorBoundary";
import { redoEdit, undoEdit } from "@/features/canvas/actions";
import { checkOpenDocument, loadMolecule, newDocument, newMoleculeWayOut, openFromLibrary, openMoleculeFile, restoreLastDocument } from "@/features/canvas/io";
import { api } from "@/ipc/api";
import type { Molecule, ValidationResult } from "@/ipc/schema";
import { openTextFile } from "@/lib/files";
import { initI18n } from "@/lib/i18n";
import { type Doc, emptyDoc } from "@/lib/molecule";
import { useApp } from "@/state/app";
import { useEditor } from "@/state/editor";
import { KEEP_DELAY_MS, KEEP_MAX_WAIT_MS, MAX_KEPT_CHARS, keepLastDocument, readLastDocument, writeLastDocument } from "@/state/lastDocument";
import { useValidation } from "@/state/validation";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KEY = "moleculeforge.document";

function mol(elements: string[], bonds: [number, number][], name = "", coords?: (i: number) => [number, number, number]): Molecule {
  return {
    id: `user-${name || "test"}`,
    name,
    formula: "",
    atoms: elements.map((el, i) => {
      const [x, y, z] = coords?.(i) ?? [i * 1.5, 0, 0];
      return { i, el, x, y, z, charge: 0, isotope: null, hCount: null };
    }),
    bonds: bonds.map(([a, b]) => ({ a, b, order: "single" as const, stereo: "none" as const })),
    props: {},
    meta: { smiles: "", inchi: "", inchikey: "", category: "", source: "user", created: "2026-12-15T00:00:00Z", stereo: "" },
  };
}

const docOf = (molecule: Molecule): Doc => ({ molecule, layout: molecule.atoms.map((a) => [a.x, a.y] as [number, number]) });

/** A carbon chain of `n` atoms, its coordinates written out to full precision as a real structure's are. */
const chain = (n: number) =>
  mol(Array.from({ length: n }, () => "C"), Array.from({ length: n - 1 }, (_v, i) => [i, i + 1] as [number, number]), "chain", (i) => [
    i * 1.2345678901234567,
    Math.sin(i) * 0.9876543210987654,
    Math.cos(i) * 0.1234567890123456,
  ]);

const water = mol(["O", "H", "H"], [[0, 1], [0, 2]], "water");
const methanol = mol(["C", "O"], [[0, 1]], "methanol");
const ethanol = mol(["C", "C", "O"], [[0, 1], [1, 2]], "ethanol");
const benzene = mol(["C", "C", "C", "C", "C", "C"], [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0]], "Benzene");

const valid = (m: Molecule) => ({ status: "valid", molecule: m, issues: [], fixes: [], atomMap: m.atoms.map((_a, i) => i), message: "" }) as unknown as ValidationResult;
const flush = () => new Promise((r) => setTimeout(r, 0));
const labels = () => useEditor.getState().past.map((step) => step.label);
const toasts = () => useApp.getState().toasts;

beforeAll(async () => {
  await (await initI18n()).changeLanguage("en");
});

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  useApp.setState({ toasts: [], view: "build" });
  useEditor.getState().load(emptyDoc());
  useValidation.getState().set({ status: "idle", issues: [], implicitH: [], hybridization: [], livePhysics: false, hideCarbonH: false });
  vi.mocked(api.validateBonds).mockImplementation(async (m: Molecule) => valid(m));
  vi.mocked(api.sanitize).mockImplementation(async (m: Molecule) => ({ atoms: m.atoms.map((_a, atom) => ({ atom, implicitH: 0, hybridization: "SP3" })), issues: [] }) as never);
  vi.mocked(api.layout2d).mockImplementation(async (m: Molecule) => ({ layout2d: m.atoms.map((_a, i) => [i * 2, 1] as [number, number]) }) as never);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("a molecule put in place of the open one is one undoable step", () => {
  it("a new molecule puts the drawing away with its history; the notice's Undo brings both back", () => {
    useEditor.getState().execute("draw", docOf(methanol));
    useEditor.getState().execute("draw", docOf(ethanol));
    useEditor.getState().execute("draw", docOf(water));
    undoEdit(); // the last drawing can be redone, until another molecule takes the canvas
    expect(useEditor.getState().future).toHaveLength(1);
    const drawn = useEditor.getState().doc;
    const history = useEditor.getState().past;
    newDocument();
    expect(useEditor.getState().doc.molecule.atoms).toHaveLength(0);
    expect(labels()).toEqual(["draw", "draw", "New molecule"]);
    expect(useEditor.getState().future).toEqual([]);
    expect(useEditor.getState().dirty).toBe(false);
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]).toMatchObject({ tone: "info", title: "New molecule", action: { label: "Undo" } });
    toasts()[0]!.action!.run();
    expect(useEditor.getState().doc).toBe(drawn);
    expect(useEditor.getState().past).toEqual(history);
    undoEdit();
    expect(useEditor.getState().doc.molecule.name).toBe("methanol");
  });

  it("on an empty canvas a new molecule puts nothing away, so there is no notice", () => {
    newDocument();
    expect(toasts()).toEqual([]);
  });

  it("opening a structure without a drawing is one step, its drawing included", async () => {
    useEditor.getState().execute("draw", docOf(water));
    const before = useEditor.getState().doc;
    const undo = loadMolecule(methanol, null);
    await flush();
    await flush();
    expect(api.layout2d).toHaveBeenCalledTimes(1);
    expect(labels()).toEqual(["draw", "Opened methanol"]);
    // The drawing laid out afresh is part of the opening, not a step of its own.
    expect(useEditor.getState().past[1]!.after).toBe(useEditor.getState().doc);
    expect(useEditor.getState().doc.layout).not.toEqual(docOf(methanol).layout);
    undo!.run();
    expect(useEditor.getState().doc).toBe(before);
    expect(labels()).toEqual(["draw"]);
  });

  it("the notice's Undo takes back the opening with the check's automatic fix and the edits made since", async () => {
    useEditor.getState().execute("draw", docOf(water));
    const before = useEditor.getState().doc;
    const fixed = { ...methanol, atoms: methanol.atoms.map((a) => ({ ...a, hCount: 3 - a.i * 2 })) };
    vi.mocked(api.validateBonds).mockResolvedValueOnce({ ...valid(fixed), status: "fixed", fixes: [] } as unknown as ValidationResult);
    const undo = loadMolecule(methanol, docOf(methanol).layout);
    await flush();
    await flush();
    expect(labels()).toHaveLength(3); // the drawing, the opening, the automatic fix
    useEditor.getState().execute("edit", docOf(ethanol));
    undo!.run();
    expect(useEditor.getState().doc).toBe(before);
    expect(labels()).toEqual(["draw"]);
    expect(useEditor.getState().future).toHaveLength(3);
  });

  it("once the opening is undone the notice's Undo does nothing, and it never takes back a newer edit", async () => {
    useEditor.getState().execute("draw", docOf(water));
    const before = useEditor.getState().doc;
    const undo = loadMolecule(methanol, docOf(methanol).layout);
    await flush();
    undoEdit(); // Ctrl+Z took the opening back already
    undo!.run();
    expect(useEditor.getState().doc).toBe(before);
    expect(labels()).toEqual(["draw"]);
    redoEdit(); // and Ctrl+Y brought it again: the notice can still take it back
    undo!.run();
    expect(useEditor.getState().doc).toBe(before);
    // An edit made after undoing the opening starts from the same molecule, but is not the opening.
    useEditor.getState().execute("edit", docOf(ethanol));
    const edited = useEditor.getState().doc;
    undo!.run();
    expect(useEditor.getState().doc).toBe(edited);
    expect(labels()).toEqual(["draw", "edit"]);
  });

  it("a library molecule opened in place of a drawing reports it, with Undo; on an empty canvas no notice is needed", async () => {
    vi.mocked(api.libraryLoad).mockResolvedValue({ name: "Benzene", molecule: benzene, layout2d: null, source: "prebuilt" } as never);
    await openFromLibrary("benzene", false);
    expect(toasts()).toEqual([]);
    useEditor.getState().execute("draw", docOf(water));
    const before = useEditor.getState().doc;
    await openFromLibrary("benzene", false);
    const notice = toasts().find((toast) => toast.title === "Opened Benzene");
    expect(notice).toMatchObject({ tone: "success", action: { label: "Undo" } });
    notice!.action!.run();
    expect(useEditor.getState().doc).toBe(before);
  });

  it("a file opened in place of a drawing: its notice offers the drawing back", async () => {
    vi.mocked(openTextFile).mockResolvedValue({ name: "methanol.mol", text: "methanol" });
    vi.mocked(api.convert).mockResolvedValue({ molecules: [methanol] } as never);
    useEditor.getState().execute("draw", docOf(water));
    const before = useEditor.getState().doc;
    await openMoleculeFile();
    const notice = toasts().find((toast) => toast.title === "Opened methanol.mol");
    expect(notice).toMatchObject({ tone: "success", action: { label: "Undo" } });
    expect(labels()).toEqual(["draw", "Opened methanol"]);
    await flush();
    vi.mocked(api.validateBonds).mockClear();
    notice!.action!.run();
    expect(useEditor.getState().doc).toBe(before);
    // The molecule brought back is checked, as it is, not fixed.
    await flush();
    expect(vi.mocked(api.validateBonds).mock.calls).toEqual([[before.molecule, [], [], false]]);
  });
});

describe("the molecule kept for the next start", () => {
  it("is read back as it was written, with whether it had unsaved changes", () => {
    writeLastDocument(docOf(water), true);
    expect(readLastDocument()).toEqual({ doc: docOf(water), dirty: true });
    writeLastDocument(docOf(methanol), false);
    expect(readLastDocument()).toEqual({ doc: docOf(methanol), dirty: false });
  });

  it("with whether its drawing is to be laid out afresh, as after building in 3D with the sketch hidden", () => {
    for (const rough of [true, undefined]) {
      writeLastDocument({ ...docOf(ethanol), rough }, true);
      expect(readLastDocument()).toEqual({ doc: { ...docOf(ethanol), rough }, dirty: true });
    }
  });

  it("an empty canvas keeps nothing, and replaces what was kept", () => {
    writeLastDocument(docOf(water), false);
    writeLastDocument(emptyDoc(), false);
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it("thousands of atoms are kept; a structure too large is not, and neither is the one kept before it", () => {
    const thousands = docOf(chain(5_000));
    writeLastDocument(thousands, false);
    expect(readLastDocument()?.doc).toEqual(thousands);
    // Refused by its size, written out...
    const large = chain(12_000);
    expect(JSON.stringify({ version: 1, doc: docOf(large), dirty: false }).length).toBeGreaterThan(MAX_KEPT_CHARS);
    writeLastDocument(docOf(large), false);
    expect(window.localStorage.getItem(KEY)).toBeNull();
    // ...or by its number of atoms alone, without writing it out.
    writeLastDocument(docOf(water), false);
    const stringify = vi.spyOn(JSON, "stringify");
    writeLastDocument(docOf(chain(30_000)), false);
    expect(stringify).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it("storage that is full keeps nothing, so an older molecule does not come back in place of the open one", () => {
    writeLastDocument(docOf(water), false);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    });
    writeLastDocument(docOf(methanol), false);
    vi.restoreAllMocks();
    expect(readLastDocument()).toBeNull();
  });

  it("storage that cannot be used (private browsing) keeps and opens nothing, without an error", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Denied", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("Denied", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("Denied", "SecurityError");
    });
    expect(() => writeLastDocument(docOf(water), false)).not.toThrow();
    expect(readLastDocument()).toBeNull();
    expect(restoreLastDocument()).toBe(false);
  });

  it("a window reloaded opens its own molecule, though another window kept one since; a new window opens that one", () => {
    const other = (doc: Doc) => window.localStorage.setItem(KEY, JSON.stringify({ version: 1, doc, dirty: false }));
    writeLastDocument(docOf(water), true);
    other(docOf(methanol)); // an update reloads every window at once, after each has kept its molecule
    expect(readLastDocument()).toEqual({ doc: docOf(water), dirty: true });
    // A window whose canvas was empty, or whose molecule was too large to keep, opens nothing.
    writeLastDocument(emptyDoc(), false);
    other(docOf(methanol));
    expect(readLastDocument()).toBeNull();
    writeLastDocument(docOf(chain(30_000)), false);
    other(docOf(methanol));
    expect(readLastDocument()).toBeNull();
    // A new window has no copy of its own.
    window.sessionStorage.clear();
    expect(readLastDocument()?.doc).toEqual(docOf(methanol));
    // Nor has a window whose own storage cannot be read.
    writeLastDocument(docOf(water), false);
    other(docOf(methanol));
    vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
      throw new DOMException("Denied", "SecurityError");
    });
    expect(readLastDocument()?.doc).toEqual(docOf(methanol));
  });

  it("anything else is not opened: unreadable text, another version, a broken structure", () => {
    const good = JSON.parse(JSON.stringify({ version: 1, doc: docOf(water), dirty: false }));
    const broken = (change: (kept: typeof good) => void) => {
      const kept = structuredClone(good);
      change(kept);
      return JSON.stringify(kept);
    };
    const cases: Record<string, string> = {
      "not JSON": "{",
      "another version": broken((k) => (k.version = 2)),
      "no molecule": broken((k) => delete k.doc.molecule),
      "a charge out of range": broken((k) => (k.doc.molecule.atoms[0].charge = 99)),
      "no unsaved mark": broken((k) => delete k.dirty),
      "an atom out of its place": broken((k) => (k.doc.molecule.atoms[1].i = 2)),
      "a bond to a missing atom": broken((k) => (k.doc.molecule.bonds[0].b = 7)),
      "a bond from an atom to itself": broken((k) => (k.doc.molecule.bonds[0].b = 0)),
      "a drawing for other atoms": broken((k) => k.doc.layout.pop()),
      "no atoms": broken((k) => {
        k.doc.molecule.atoms = [];
        k.doc.molecule.bonds = [];
        k.doc.layout = [];
      }),
    };
    window.localStorage.setItem(KEY, JSON.stringify(good));
    expect(readLastDocument()).not.toBeNull();
    for (const [name, text] of Object.entries(cases)) {
      window.localStorage.setItem(KEY, text);
      expect(readLastDocument(), name).toBeNull();
    }
  });
});

describe("keeping the open molecule", () => {
  it("is written shortly after each change, and at least every few seconds while changes keep coming", () => {
    vi.useFakeTimers();
    const stop = keepLastDocument();
    useEditor.getState().execute("draw", docOf(water));
    expect(window.localStorage.getItem(KEY)).toBeNull();
    vi.advanceTimersByTime(KEEP_DELAY_MS);
    expect(readLastDocument()?.doc).toEqual(docOf(water));
    // A relaxation moving the atoms every 100 ms for ten seconds.
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    for (let t = 100; t <= 10_000; t += 100) {
      useEditor.getState().preview(docOf(mol(["O", "H", "H"], [[0, 1], [0, 2]], "water", (i) => [i + t / 1e4, 0, 0])));
      vi.advanceTimersByTime(100);
    }
    expect(setItem.mock.calls.length).toBeGreaterThanOrEqual(Math.floor(10_000 / KEEP_MAX_WAIT_MS));
    vi.advanceTimersByTime(KEEP_DELAY_MS);
    expect(readLastDocument()?.doc.molecule.atoms[0]!.x).toBeCloseTo(1);
    stop();
  });

  it("is written at once when the app is hidden or closed, even unchanged, and not after stopping", () => {
    vi.useFakeTimers();
    const stop = keepLastDocument();
    useEditor.getState().execute("draw", docOf(water));
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(readLastDocument()?.doc).toEqual(docOf(water));
    // Another window of the web trial kept its molecule meanwhile; this one, left last, is the one the next start opens.
    window.localStorage.setItem(KEY, JSON.stringify({ version: 1, doc: docOf(methanol), dirty: false }));
    window.dispatchEvent(new Event("pagehide"));
    expect(JSON.parse(window.localStorage.getItem(KEY)!).doc).toEqual(docOf(water));
    hidden.mockRestore();
    stop();
    useEditor.getState().execute("edit", docOf(ethanol));
    vi.advanceTimersByTime(10 * KEEP_MAX_WAIT_MS);
    window.dispatchEvent(new Event("pagehide"));
    expect(readLastDocument()?.doc).toEqual(docOf(water));
  });

  it("a save to the library is kept too: the molecule comes back without its unsaved mark", () => {
    vi.useFakeTimers();
    const stop = keepLastDocument();
    useEditor.getState().execute("draw", docOf(water));
    vi.advanceTimersByTime(KEEP_DELAY_MS);
    expect(readLastDocument()?.dirty).toBe(true);
    useEditor.getState().markSaved();
    vi.advanceTimersByTime(KEEP_DELAY_MS);
    expect(readLastDocument()?.dirty).toBe(false);
    stop();
  });
});

describe("the next start", () => {
  it("opens the kept molecule as it was left, without history, and checks it without changing it", async () => {
    writeLastDocument(docOf(water), true);
    expect(restoreLastDocument()).toBe(true);
    expect(useEditor.getState()).toMatchObject({ doc: docOf(water), dirty: true, past: [], future: [] });
    checkOpenDocument();
    await flush();
    expect(api.validateBonds).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.validateBonds).mock.calls[0]![3]).toBe(false); // reported, not fixed
  });

  it("with nothing kept opens nothing and checks nothing; a molecule checked already is not checked again", async () => {
    expect(restoreLastDocument()).toBe(false);
    checkOpenDocument();
    useEditor.getState().load(docOf(water));
    useValidation.getState().set({ status: "valid" });
    checkOpenDocument();
    await flush();
    expect(api.validateBonds).not.toHaveBeenCalled();
  });
});

describe("an error panel in a part that shows the open molecule", () => {
  it("the app and its views that show the molecule offer the way out; the molecule is restored before the app shows", () => {
    const source = (path: string) => readFileSync(join(__dirname, "../../../ui/src", path), "utf8");
    const app = source("app/App.tsx");
    expect(app).toContain('const MOLECULE_VIEWS = new Set<View>(["build", "simulate", "quantum"]);');
    expect(app).toContain("recover={MOLECULE_VIEWS.has(view) ? newMoleculeWayOut : undefined}");
    const main = source("main.tsx");
    expect(main).toContain('<ErrorBoundary area="app" recover={newMoleculeWayOut}>');
    expect(main).toMatch(/restoreLastDocument\(\);\s*keepLastDocument\(\);\s*createRoot\(/);
    expect(main).toMatch(/setSidecar\("ready"\);\s*checkOpenDocument\(\);/);
  });

  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
  });

  it("offers a new molecule as a way out, which the part can show; the molecule is one Undo away", () => {
    // React and jsdom report the error the panel contains; it is expected here.
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const expected = (event: ErrorEvent) => event.preventDefault();
    window.addEventListener("error", expected);
    onTestFinished(() => window.removeEventListener("error", expected));
    useEditor.getState().load(docOf(water));
    const before = useEditor.getState().doc;
    function FailsOnAtoms() {
      const atoms = useEditor((s) => s.doc.molecule.atoms.length);
      if (atoms > 0) throw new Error("cannot show this structure");
      return <p>shown</p>;
    }
    const container = document.createElement("div");
    act(() => {
      root = createRoot(container);
      root.render(
        <ErrorBoundary area="build" recover={newMoleculeWayOut}>
          <FailsOnAtoms />
        </ErrorBoundary>,
      );
    });
    const button = container.querySelector<HTMLButtonElement>('[data-testid="error-build-recover"]');
    expect(button?.textContent).toBe("New molecule");
    act(() => button!.click());
    expect(container.textContent).toBe("shown");
    expect(toasts()[0]!.action!.label).toBe("Undo");
    toasts()[0]!.action!.run();
    expect(useEditor.getState().doc).toBe(before);
  });

  it("offers nothing more with no molecule open", () => {
    expect(newMoleculeWayOut()).toBeUndefined();
    useEditor.getState().load(docOf(water));
    expect(newMoleculeWayOut()?.label).toBe("New molecule");
  });
});
