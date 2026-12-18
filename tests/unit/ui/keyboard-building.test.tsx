/**
 * Audit loop 49: building without a pointer. The 2D sketch and the 3D view took only a mouse, a pen or touch, and
 * nothing else could add, remove or change an atom, so a keyboard or screen-reader user could open molecules but
 * never build or edit one; nor could they turn or zoom the 3D view. The inspector's SMILES field now shows the
 * structure and builds the one typed, the 3D view turns, zooms and fits from the keyboard, and both views tell a
 * screen reader what they show.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";

vi.mock("@/ipc/api", async (importOriginal) => {
  // Checks and layouts that never answer: these tests are about what is built, not about checking it.
  const pending = () => new Promise<never>(() => undefined);
  return {
    ...(await importOriginal<typeof import("@/ipc/api")>()),
    api: { convert: vi.fn(), validateBonds: vi.fn(pending), sanitize: vi.fn(pending), relax: vi.fn(pending), layout2d: vi.fn(pending) },
  };
});

import { buildFromSmiles, MAX_SMILES_LENGTH, smilesOf } from "@/features/canvas/io";
import { Sketch2D } from "@/features/canvas/Sketch2D";
import { SmilesField } from "@/features/canvas/SmilesField";
import { Viewer3D } from "@/features/canvas/Viewer3D";
import { TURN_STEP, viewKey, ZOOM_STEP } from "@/features/canvas/viewKeys";
import { TooltipProvider } from "@/design-system/primitives";
import { api } from "@/ipc/api";
import type { Molecule } from "@/ipc/schema";
import { initI18n } from "@/lib/i18n";
import { navigatingByKeyboard } from "@/lib/keys";
import { emptyDoc, layoutFrom3D } from "@/lib/molecule";
import { useApp } from "@/state/app";
import { useEditor } from "@/state/editor";

let i18next: Awaited<ReturnType<typeof initI18n>>;
beforeAll(async () => {
  i18next = await initI18n();
  // jsdom has no ResizeObserver, which both canvases use to follow their size.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

let root: Root | null = null;
let container: HTMLDivElement;
afterEach(async () => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
  vi.mocked(api.convert).mockReset();
  useEditor.getState().load(emptyDoc());
  useApp.setState({ toasts: [] });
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

const settle = async (ms = 0) => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
};

const meta = { smiles: "", inchi: "", inchikey: "", category: "", source: "user" as const, created: "", stereo: "" as const };
const atom = (i: number, el: string, x: number, y = 0, z = 0) => ({ i, el, x, y, z, charge: 0, isotope: null, hCount: null });
const water: Molecule = {
  id: "w", name: "water", formula: "H2O", atoms: [atom(0, "O", 0), atom(1, "H", 0.96), atom(2, "H", -0.24, 0.93)],
  bonds: [{ a: 0, b: 1, order: "single", stereo: "none" }, { a: 0, b: 2, order: "single", stereo: "none" }], props: {}, meta,
};
const ethanol: Molecule = {
  id: "e", name: "ethanol", formula: "C2H6O", atoms: [atom(0, "C", 0), atom(1, "C", 1.5), atom(2, "O", 2.2, 1.2)],
  bonds: [{ a: 0, b: 1, order: "single", stereo: "none" }, { a: 1, b: 2, order: "single", stereo: "none" }], props: {}, meta,
};

/** The engine's chem.convertFormat, for the molecules above. */
function engineConverts(): void {
  vi.mocked(api.convert).mockImplementation((async (params: Record<string, unknown>) => {
    if (params.source === "smiles") {
      const text = String(params.data);
      if (text.startsWith("C1CC")) return { molecules: [] };
      const name = text.split(/\s+/)[1] ?? "";
      return { molecules: [{ ...ethanol, name }] };
    }
    const m = params.molecule as Molecule;
    return { data: `${m.atoms.length === 3 && m.atoms[0]!.el === "O" ? "O" : "CCO"} ${m.name}\n` };
  }) as never);
}

const type = (input: HTMLInputElement, text: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const press = (el: HTMLElement, key: string, init: KeyboardEventInit = {}) =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  });

describe("the 3D view's keys", () => {
  const k = (key: string, extra: Partial<KeyboardEvent> = {}) =>
    viewKey({ key, code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...extra } as KeyboardEvent);

  it("turn with the arrows, zoom with plus and minus, and fit with 0 or Home", () => {
    expect(k("ArrowLeft")).toEqual({ kind: "turn", azimuth: -TURN_STEP, polar: 0 });
    expect(k("ArrowRight")).toEqual({ kind: "turn", azimuth: TURN_STEP, polar: 0 });
    expect(k("ArrowUp")).toEqual({ kind: "turn", azimuth: 0, polar: -TURN_STEP });
    expect(k("ArrowDown", { shiftKey: true })).toEqual({ kind: "turn", azimuth: 0, polar: TURN_STEP / 3 });
    for (const key of ["+", "="]) expect(k(key)).toEqual({ kind: "zoom", factor: 1 / ZOOM_STEP });
    for (const key of ["-", "_"]) expect(k(key)).toEqual({ kind: "zoom", factor: ZOOM_STEP });
    expect(k("Home")).toEqual({ kind: "fit" });
    expect(k("0", { code: "Digit0" })).toEqual({ kind: "fit" });
    expect(k("à", { code: "Digit0" })).toEqual({ kind: "fit" }); // a French keyboard's 0 key
    expect(k("0", { code: "Numpad0" })).toEqual({ kind: "fit" });
  });

  it("leave the Build shortcuts and any key with Ctrl, ⌘ or Alt to the app", () => {
    for (const [key, code] of [["c", "KeyC"], ["h", "KeyH"], ["v", "KeyV"], ["g", "KeyG"], ["1", "Digit1"], ["4", "Digit4"], ["Delete", "Delete"], ["Escape", "Escape"], ["Enter", "Enter"]]) {
      expect([key, k(key!, { code })]).toEqual([key, null]);
    }
    for (const mod of ["ctrlKey", "metaKey", "altKey"] as const) expect([mod, k("ArrowLeft", { [mod]: true })]).toEqual([mod, null]);
  });
});

describe("moving through the interface with the keyboard", () => {
  it("is told apart from using a mouse, a pen or a finger: Tab starts it and a pointer press ends it", () => {
    window.dispatchEvent(new Event("pointerdown"));
    expect(navigatingByKeyboard()).toBe(false);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", shiftKey: true }));
    expect(navigatingByKeyboard()).toBe(false);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }));
    expect(navigatingByKeyboard()).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    expect(navigatingByKeyboard()).toBe(true);
    // A press on any element ends it, even where the element stops the event from going further.
    const button = document.createElement("button");
    button.addEventListener("pointerdown", (e) => e.stopPropagation());
    document.body.append(button);
    onTestFinished(() => button.remove());
    button.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(navigatingByKeyboard()).toBe(false);
  });
});

describe("building from SMILES", () => {
  it("builds the structure in place of the open one, as one step that Undo takes back", async () => {
    engineConverts();
    useEditor.getState().load({ molecule: water, layout: layoutFrom3D(water) });
    const before = useEditor.getState().doc;
    await buildFromSmiles("  CCO ethanol  ");
    expect(vi.mocked(api.convert)).toHaveBeenCalledWith({ source: "smiles", target: "molecule", data: "CCO ethanol", name: "" });
    const after = useEditor.getState().doc;
    expect([after.molecule.formula, after.molecule.name]).toEqual(["C2H6O", "ethanol"]);
    expect(after.molecule.id).not.toBe(ethanol.id);
    const toast = useApp.getState().toasts.at(-1)!;
    expect([toast.tone, toast.title]).toEqual(["success", "Built from SMILES"]);
    act(() => toast.action!.run());
    expect(useEditor.getState().doc).toBe(before);
  });

  it("says why a SMILES it cannot read is refused, and leaves the structure as it was", async () => {
    engineConverts();
    useEditor.getState().load({ molecule: water, layout: layoutFrom3D(water) });
    const before = useEditor.getState().doc;
    await expect(buildFromSmiles("C1CC")).rejects.toMatchObject({ data: { code: "PARSE_FAILED", format: "smiles" } });
    expect(useEditor.getState().doc).toBe(before);
  });

  it("reads the open structure's SMILES without its name, and nothing for an empty canvas", async () => {
    engineConverts();
    expect(await smilesOf(water)).toBe("O");
    expect(await smilesOf(emptyDoc().molecule)).toBe("");
    expect(vi.mocked(api.convert)).toHaveBeenCalledTimes(1);
  });

  it("never passes the molecule's name off as its SMILES when the engine could not write one", async () => {
    // The web edition writes "" plus the name when RDKit fails on a structure: " phenol".
    vi.mocked(api.convert).mockResolvedValue({ data: " phenol\n" } as never);
    expect(await smilesOf(water)).toBe("");
    vi.mocked(api.convert).mockResolvedValue({ data: "O\tdrawn\nC\n" } as never);
    expect(await smilesOf(water)).toBe("O");
  });
});

describe("the SMILES field", () => {
  it("follows the structure, builds what is typed on Enter, and says in the reader's language why it cannot", async () => {
    engineConverts();
    await i18next.changeLanguage("de");
    useEditor.getState().load({ molecule: water, layout: layoutFrom3D(water) });
    render(<SmilesField id="molecule-smiles" />);
    await settle(450);
    const input = container.querySelector<HTMLInputElement>("#molecule-smiles")!;
    expect(container.querySelector("label")!.htmlFor).toBe("molecule-smiles");
    expect(input.value).toBe("O");
    expect(input.getAttribute("aria-describedby")).toBe("molecule-smiles-hint");
    expect(input.maxLength).toBe(MAX_SMILES_LENGTH);

    type(input, "C1CC");
    press(input, "Enter");
    await settle();
    const error = container.querySelector<HTMLElement>('[data-testid="molecule-smiles-error"]')!;
    expect([error.getAttribute("role"), error.textContent]).toEqual(["alert", "Aus den SMILES-Daten konnte kein Molekül gelesen werden."]);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe("molecule-smiles-hint molecule-smiles-error");
    expect(useEditor.getState().doc.molecule.name).toBe("water");

    press(input, "Escape");
    expect([input.value, container.querySelector('[data-testid="molecule-smiles-error"]')]).toEqual(["O", null]);

    type(input, "CCO ethanol");
    press(input, "Enter", { isComposing: true } as KeyboardEventInit); // an input method choosing a conversion
    await settle();
    expect(useEditor.getState().doc.molecule.name).toBe("water");
    press(input, "Enter");
    await settle();
    expect(useEditor.getState().doc.molecule.name).toBe("ethanol");
    // A moment later the field shows the new structure's SMILES.
    for (let i = 0; i < 20 && input.value !== "CCO"; i++) await settle(100);
    expect(input.value).toBe("CCO");
  });

  it("shows what was built at once, and keeps text typed while a build runs without blaming it for that build's error", async () => {
    engineConverts();
    const builds: { resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];
    const engine = vi.mocked(api.convert).getMockImplementation()!;
    vi.mocked(api.convert).mockImplementation(((params: Record<string, unknown>) =>
      params.source === "smiles" ? new Promise((resolve, reject) => builds.push({ resolve, reject })) : engine(params as never)) as never);
    useEditor.getState().load({ molecule: water, layout: layoutFrom3D(water) });
    render(<SmilesField id="molecule-smiles" />);
    await settle(450);
    const input = container.querySelector<HTMLInputElement>("#molecule-smiles")!;

    // Built: the field shows the SMILES typed (not water's "O") until the engine's own one arrives.
    type(input, "OCC ethanol");
    press(input, "Enter");
    expect(input.getAttribute("aria-busy")).toBe("true");
    press(input, "Enter"); // a second Enter while it runs starts nothing
    expect(builds).toHaveLength(1);
    await act(async () => builds[0]!.resolve({ molecules: [{ ...ethanol, name: "ethanol" }] }));
    expect([useEditor.getState().doc.molecule.name, input.value, input.getAttribute("aria-busy")]).toEqual(["ethanol", "OCC", null]);
    await settle(450);
    expect(input.value).toBe("CCO");

    // Text typed while a build runs stays, and that build's success does not wipe it.
    type(input, "CC");
    press(input, "Enter");
    type(input, "CCN");
    await act(async () => builds[1]!.resolve({ molecules: [{ ...ethanol, name: "" }] }));
    expect(input.value).toBe("CCN");

    // Nor is it blamed for that build's failure.
    press(input, "Enter");
    type(input, "CCCl");
    await act(async () => builds[2]!.reject(Object.assign(new Error("no"), { code: -32002, data: { code: "PARSE_FAILED", format: "smiles" } })));
    expect([input.value, container.querySelector('[data-testid="molecule-smiles-error"]'), input.getAttribute("aria-invalid")]).toEqual(["CCCl", null, null]);
  });

  it("builds nothing when Enter is pressed on the open structure's own SMILES", async () => {
    engineConverts();
    useEditor.getState().load({ molecule: water, layout: layoutFrom3D(water) });
    render(<SmilesField id="molecule-smiles" />);
    await settle(450);
    const input = container.querySelector<HTMLInputElement>("#molecule-smiles")!;
    type(input, " O ");
    press(input, "Enter");
    await settle();
    expect(vi.mocked(api.convert).mock.calls.filter(([p]) => (p as { source: string }).source === "smiles")).toHaveLength(0);
  });
});

describe("what a screen reader is told about the views", () => {
  it("the 2D drawing names its formula and atoms, or that it is empty", () => {
    render(<Sketch2D formula="C6H6" atoms={12} />);
    expect(container.querySelector("svg")!.getAttribute("aria-label")).toBe("Empty 2D drawing");
    act(() => useEditor.getState().load({ molecule: water, layout: layoutFrom3D(water) }));
    const svg = container.querySelector("svg")!;
    expect([svg.getAttribute("role"), svg.getAttribute("aria-label")]).toEqual(["img", "2D drawing of C6H6, 12 atoms"]);
  });

  it("the 3D view is a focusable widget that names what it shows and says which keys turn it", async () => {
    // No WebGL here: the view says so (webglMissing) and keeps its name, role and keys.
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    onTestFinished(() => getContext.mockRestore());
    await i18next.changeLanguage("ru");
    render(<Viewer3D molecule={water} formula="H2O" />);
    const view = container.querySelector<HTMLElement>('[data-testid="viewer-3d"]')!;
    expect([view.getAttribute("role"), view.tabIndex, view.getAttribute("aria-label")]).toEqual(["application", 0, "3D-вид H2O, 3 атома"]);
    const help = document.getElementById(view.getAttribute("aria-describedby")!)!;
    expect(help.textContent).toBe(i18next.t("canvas.viewerKeys"));
    act(() => root!.render(<TooltipProvider><Viewer3D molecule={emptyDoc().molecule} /></TooltipProvider>));
    expect(container.querySelector('[data-testid="viewer-3d"]')!.getAttribute("aria-label")).toBe("Пустой 3D-вид");
  });
});
