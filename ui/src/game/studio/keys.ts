/** Keyboard control of the studio. Keys typed into a field, a menu or a dialog are left alone. */
import { useEffect, useRef } from "react";
import { composing, shortcutKey } from "@/lib/keys";
import { useEditor } from "@/state/editor";
import { bridge } from "../bridge/adapter";
import type { Tools } from "./tools";

export interface StudioKeys {
  readonly tools: Tools;
  readonly synthesize: () => void;
  readonly hint: () => void;
}

/** Elements that use letters, digits or Space themselves. */
const TAKEN = 'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"], [role="slider"]';
const ACTIVATES = 'button, a[href], summary, [role="tab"], [role="radio"]';

export function useStudioKeys(active: boolean, keys: StudioKeys): void {
  const latest = useRef(keys);
  latest.current = keys;
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const at = e.target instanceof Element ? e.target : document.body;
      if (e.defaultPrevented || composing(e) || at.closest(TAKEN) || document.querySelector('[role="dialog"], [role="menu"]')) return;
      const { tools, synthesize, hint } = latest.current;
      const key = shortcutKey(e);
      const run = (work: () => void) => {
        e.preventDefault();
        work();
      };
      // Windows reports AltGr, which types characters, as Ctrl and Alt together.
      if (e.altKey) return;
      if (e.ctrlKey || e.metaKey) {
        if (key === "z") run(() => (e.shiftKey ? bridge.redoEdit() : bridge.undoEdit()));
        else if (key === "y") run(() => bridge.redoEdit());
        return;
      }
      if (e.key === " " || e.key === "Enter") {
        // Someone who walked to a button with Tab means that button.
        if (!e.repeat && !at.closest(ACTIVATES)) run(synthesize);
      } else if (/^[1-9]$/.test(key)) run(() => tools.pickSlot(Number(key)));
      else if (key === "b") run(tools.nextMode);
      else if (key === "r") run(() => bridge.relax());
      else if (key === "h") run(hint);
      else if (key === "v") run(() => useEditor.getState().setTool("select"));
      else if (key === "e") run(() => useEditor.getState().setTool("erase"));
      else if (key === "f") run(() => bridge.addHydrogens());
      else if (e.key === "+" || e.key === "=") run(() => tools.charge(1));
      else if (e.key === "-" || e.key === "−") run(() => tools.charge(-1));
      else if (e.key === "Delete" || e.key === "Backspace") run(() => bridge.removeSelection());
      else if (e.key === "Escape") run(() => useEditor.getState().setSelection({ atoms: [], bonds: [] }));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active]);
}

/** After a click with the mouse the focus leaves the button, so that Space goes on meaning "synthesize". */
export function releaseFocus(event: { detail: number; currentTarget: Element }): void {
  if (event.detail > 0 && document.activeElement instanceof HTMLElement && event.currentTarget.contains(document.activeElement)) document.activeElement.blur();
}
