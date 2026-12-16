/**
 * Keys on every keyboard: which shortcut a key press means, and which key presses belong to an input method.
 *
 * `KeyboardEvent.key` is the character the keyboard layout types: "я" for the Z key on a Russian keyboard, "น" for
 * the O key on a Thai one, "é" for the 2 key on a French one. Shortcuts follow what the operating systems do:
 *   - a key that types a Latin letter or a digit is that letter or digit, wherever it sits (Z on a German keyboard is
 *     where Y is on an English one, and Ctrl+Z there is still undo);
 *   - a letter key that types another script (Cyrillic, Greek, Thai, Hangul, kana, Arabic, Hebrew…) is the Latin
 *     letter of its place, given by `KeyboardEvent.code`, as Ctrl+Z on a Russian keyboard is the key in Z's place;
 *   - a key on the number row is its digit whatever it types without Shift (é, &, ě, ą…), as on French and Czech
 *     keyboards;
 *   - anything typed with AltGr is a character, not a shortcut (² and ó are AltGr+2 and AltGr+O on German and Polish
 *     keyboards). Windows reports AltGr as Ctrl and Alt together, so shortcuts with Ctrl must also check `altKey`.
 */

/** Script letters and marks that are not Latin: such a key is a shortcut by its place on the keyboard. */
const OTHER_SCRIPT = /^[\p{L}\p{M}]+$/u;
const LATIN = /\p{Script=Latin}/u;

type KeyLike = Pick<KeyboardEvent, "key" | "code"> & { getModifierState?: (key: string) => boolean };

/**
 * The shortcut a key press means: a lower-case Latin letter or a digit when it is one of those, else `key` itself
 * ("Enter", "Escape", "F1", ",", "ö"…). Shift and Caps Lock do not change a letter.
 */
export function shortcutKey(e: KeyLike): string {
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (/^[a-z0-9]$/.test(key)) return key;
  if (e.getModifierState?.("AltGraph")) return key;
  const digit = /^Digit([0-9])$/.exec(e.code);
  if (digit) return digit[1]!;
  const letter = /^Key([A-Z])$/.exec(e.code);
  if (letter && OTHER_SCRIPT.test(key) && !LATIN.test(key)) return letter[1]!.toLowerCase();
  return key;
}

type NativeOrReact = KeyboardEvent | { nativeEvent: KeyboardEvent };

/**
 * Whether an input method (Japanese, Chinese, Korean, Vietnamese…) is using this key press to compose text: Enter
 * then chooses a conversion and Escape drops one, so neither may send, open, rename or close anything. Safari, and
 * so the macOS app, sends the Enter that ends a composition just after the composition has ended; only its key code,
 * 229, then tells.
 */
export function composing(e: NativeOrReact): boolean {
  const native = "nativeEvent" in e ? e.nativeEvent : e;
  return native.isComposing || native.keyCode === 229;
}

/** For a Radix dialog's `onEscapeKeyDown`: Escape that drops a composition does not also close the dialog. */
export function keepOpenWhileComposing(e: KeyboardEvent): void {
  if (composing(e)) e.preventDefault();
}

/**
 * Whether the person is moving through the interface with the keyboard: Tab was pressed since the last press of a
 * mouse, pen or finger. A shortcut that shows a panel moves the focus into it only then, so that a mouse user's next
 * shortcut (Shift+B and then 2, a double bond) still reaches the app rather than being typed into the panel's search.
 */
let tabbing = false;
if (typeof window !== "undefined") {
  window.addEventListener("keydown", (e) => e.key === "Tab" && (tabbing = true), { capture: true });
  window.addEventListener("pointerdown", () => (tabbing = false), { capture: true });
}

export function navigatingByKeyboard(): boolean {
  return tabbing;
}
