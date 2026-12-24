/**
 * Audit loop 45: keys on every keyboard. Shortcuts read `KeyboardEvent.key`, the character the layout types, so on a
 * Russian, Thai, Korean or Greek keyboard Ctrl+Z, Ctrl+K and the one-letter tools did nothing, and on a French one the
 * number keys (which type é, &, " without Shift) chose no bond order or screen. They now follow the letter on the key
 * where the keyboard types Latin letters and the key's place where it types another script, as the operating systems
 * do. Enter and Escape that an input method (Japanese, Chinese, Korean, Vietnamese…) uses to choose or drop a
 * conversion used to send the question to the assistant, rename the molecule before the name was typed, open a search
 * result, clear the manual's search or close the command palette; they are now left to the input method.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { Dialog } from "@/design-system/overlays";
import { initI18n } from "@/lib/i18n";
import { composing, keepOpenWhileComposing, shortcutKey } from "@/lib/keys";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const key = (character: string, code: string, altGraph = false) => ({
  key: character,
  code,
  getModifierState: (modifier: string) => altGraph && modifier === "AltGraph",
});

describe("the shortcut a key press means", () => {
  it.each([
    ["English", "z", "KeyZ", "z"],
    ["English with Shift or Caps Lock", "Z", "KeyZ", "z"],
    ["English, a number key", "1", "Digit1", "1"],
    ["German: Z, which is where Y is on an English keyboard", "z", "KeyY", "z"],
    ["German: Y, which is where Z is on an English keyboard", "y", "KeyZ", "y"],
    ["French: A, which is where Q is on an English keyboard", "a", "KeyQ", "a"],
    ["Dvorak: O, which is where S is on an English keyboard", "o", "KeyS", "o"],
    ["French: the 1 key types &", "&", "Digit1", "1"],
    ["French: the 2 key types é", "é", "Digit2", "2"],
    ['French: the 3 key types "', '"', "Digit3", "3"],
    ["French: Shift and the 2 key", "2", "Digit2", "2"],
    ["Czech: the 2 key types ě", "ě", "Digit2", "2"],
    ["Lithuanian: the 1 key types ą", "ą", "Digit1", "1"],
    ["Vietnamese: the 1 key types ă", "ă", "Digit1", "1"],
    ["Thai: the 2 key types /", "/", "Digit2", "2"],
    ["Russian: я in Z's place", "я", "KeyZ", "z"],
    ["Russian with Shift: Я in Z's place", "Я", "KeyZ", "z"],
    ["Ukrainian: і in S's place", "і", "KeyS", "s"],
    ["Greek: α in A's place", "α", "KeyA", "a"],
    ["Greek: ς in W's place", "ς", "KeyW", "w"],
    ["Thai: น in O's place", "น", "KeyO", "o"],
    ["Thai: a vowel sign (ั) in Y's place", "ั", "KeyY", "y"],
    ["Korean: ㅊ in C's place", "ㅊ", "KeyC", "c"],
    ["Japanese kana input: ち in A's place", "ち", "KeyA", "a"],
    ["Arabic: ش in A's place", "ش", "KeyA", "a"],
    ["Hebrew: ש in A's place", "ש", "KeyA", "a"],
    ["Hindi: a vowel sign (ौ) in Q's place", "ौ", "KeyQ", "q"],
  ])("%s", (_layout, character, code, expected) => {
    expect(shortcutKey(key(character, code))).toBe(expected);
  });

  it.each([
    ["French: , in M's place", ",", "KeyM"],
    ["Hebrew: / in Q's place", "/", "KeyQ"],
    ["Greek: ; in Q's place", ";", "KeyQ"],
    ["Turkish: ğ in E's place", "ğ", "KeyE"],
    ["Turkish: ı in I's place", "ı", "KeyI"],
    ["Spanish: ñ beside L", "ñ", "Semicolon"],
    ["German: ö beside L", "ö", "Semicolon"],
    ["Russian: ж beside L", "ж", "Semicolon"],
    ["a key that is not a character", "Enter", "Enter"],
    ["Escape", "Escape", "Escape"],
    ["F1", "F1", "F1"],
    ["a key an input method takes, as Chromium reports it on Windows", "Process", "KeyA"],
    ["a dead key", "Dead", "KeyE"],
    ["a key from a phone's on-screen keyboard", "Unidentified", ""],
  ])("is no shortcut: %s", (_layout, character, code) => {
    expect(shortcutKey(key(character, code))).toBe(character.length === 1 ? character.toLowerCase() : character);
  });

  it("is no shortcut for a character typed with AltGr where the browser reports it (² is AltGr+2 on German keyboards)", () => {
    expect(shortcutKey(key("²", "Digit2", true))).toBe("²");
    expect(shortcutKey(key("€", "KeyE", true))).toBe("€");
    expect(shortcutKey(key("²", "Digit2"))).toBe("2");
  });
});

describe("keys an input method is composing with", () => {
  it("Chromium and Firefox mark them while the composition lasts", () => {
    expect(composing(new KeyboardEvent("keydown", { key: "Enter", isComposing: true }))).toBe(true);
    expect(composing(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, keyCode: 229 }))).toBe(true);
  });

  it("Safari, and so the macOS app, sends the Enter that ends a composition just after it, with key code 229", () => {
    expect(composing(new KeyboardEvent("keydown", { key: "Enter", isComposing: false, keyCode: 229 }))).toBe(true);
  });

  it("other key presses are not", () => {
    expect(composing(new KeyboardEvent("keydown", { key: "Enter", keyCode: 13 }))).toBe(false);
    expect(composing(new KeyboardEvent("keydown", { key: "Escape", keyCode: 27 }))).toBe(false);
  });

  it("React's events are read through their native event", () => {
    expect(composing({ nativeEvent: new KeyboardEvent("keydown", { key: "Enter", isComposing: true }) })).toBe(true);
    expect(composing({ nativeEvent: new KeyboardEvent("keydown", { key: "Enter", keyCode: 229 }) })).toBe(true);
    expect(composing({ nativeEvent: new KeyboardEvent("keydown", { key: "Enter", keyCode: 13 }) })).toBe(false);
  });

  it("an Escape that drops a composition keeps a Radix dialog open; any other closes it", () => {
    const dropping = new KeyboardEvent("keydown", { key: "Escape", keyCode: 229, cancelable: true });
    keepOpenWhileComposing(dropping);
    expect(dropping.defaultPrevented).toBe(true);
    const closing = new KeyboardEvent("keydown", { key: "Escape", keyCode: 27, cancelable: true });
    keepOpenWhileComposing(closing);
    expect(closing.defaultPrevented).toBe(false);
  });
});

describe("a dialog with a field", () => {
  beforeAll(async () => {
    await initI18n("en");
  });

  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  it("stays open when Escape drops what an input method is composing in the field, and closes on Escape", () => {
    let open = true;
    const container = document.body.appendChild(document.createElement("div"));
    const render = () =>
      root!.render(
        <Dialog
          open={open}
          onOpenChange={(next) => {
            open = next;
            render();
          }}
          title="Name"
        >
          <input data-testid="field" />
        </Dialog>,
      );
    act(() => {
      root = createRoot(container);
      render();
    });
    const field = document.querySelector<HTMLInputElement>('[data-testid="field"]')!;
    act(() => field.focus());
    for (const init of [{ isComposing: true, keyCode: 229 }, { isComposing: false, keyCode: 229 }]) {
      act(() => {
        field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...init }));
      });
      expect(open).toBe(true);
    }
    act(() => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", keyCode: 27, bubbles: true, cancelable: true }));
    });
    expect(open).toBe(false);
  });
});

describe("every key handler in the interface", () => {
  const src = join(__dirname, "../../../ui/src");
  const files = (readdirSync(src, { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => ({ path: f.replaceAll("\\", "/"), text: readFileSync(join(src, f), "utf8") }));

  it("reads shortcuts through shortcutKey, so that they work on every keyboard layout", () => {
    expect(files.length).toBeGreaterThan(50);
    for (const { path, text } of files) {
      if (path === "lib/keys.ts") continue;
      // A key press (`e`), not a fragment's or a template's `key`.
      expect(text, path).not.toMatch(/\be\.key\.toLowerCase\(\)/);
      expect(text, path).not.toMatch(/\be\.key\s*===\s*["'][a-z0-9]["']/);
      expect(text, path).not.toMatch(/\.includes\(e\.key\)/);
    }
    for (const path of ["app/App.tsx", "features/canvas/CanvasView.tsx"]) {
      const text = files.find((f) => f.path === path)!.text;
      expect(text, path).toContain("const key = shortcutKey(e);");
      // AltGr is Ctrl and Alt together on Windows: what it types is a character, not a Ctrl shortcut.
      expect(text, path).toContain("const mod = (e.ctrlKey || e.metaKey) && !e.altKey;");
    }
  });

  it("leaves Enter and Escape to an input method while it composes", () => {
    // Keys on the atoms drawn in the build palette's fragments: no text is typed there.
    const noTextField = new Set(["features/canvas/BuildPalette.tsx"]);
    const handling = files.filter(({ text }) => /\be\.key\s*===\s*"(Enter|Escape)"/.test(text));
    expect(handling.map((f) => f.path).sort()).toEqual([
      "features/assistant/AssistantPanel.tsx",
      "features/canvas/BuildPalette.tsx",
      "features/canvas/CanvasView.tsx",
      "features/canvas/SmilesField.tsx",
      "features/manual/ManualView.tsx",
      "features/periodic/PeriodicTableView.tsx",
      "game/studio/keys.ts",
    ]);
    for (const { path, text } of handling) {
      if (noTextField.has(path)) continue;
      expect(text, path).toMatch(/\bcomposing\(e\)/);
    }
  });

  it("closes no dialog on an Escape that drops a composition", () => {
    const dialogs = files.filter(({ text }) => text.includes("<RadixDialog.Content"));
    expect(dialogs.map((f) => f.path).sort()).toEqual(["app/CommandPalette.tsx", "design-system/overlays.tsx", "game/screens/Ceremony.tsx"]);
    for (const { path, text } of dialogs) expect(text, path).toContain("onEscapeKeyDown={keepOpenWhileComposing}");
  });
});
