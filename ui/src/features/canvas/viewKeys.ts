/**
 * What a key does to the 3D view while the view has keyboard focus (Viewer3D): the arrow keys turn the structure,
 * plus and minus zoom, and 0 or Home fit it to the view. None of these keys is a Build shortcut (CanvasView), and
 * a key with Ctrl, ⌘ or Alt is left to the app. Turning with Shift takes smaller steps.
 */
import { shortcutKey } from "@/lib/keys";

export type ViewKeyAction = { kind: "turn"; azimuth: number; polar: number } | { kind: "zoom"; factor: number } | { kind: "fit" };

/** One turn, in radians (15°); a third of it with Shift. */
export const TURN_STEP = Math.PI / 12;
/** How much one press brings the camera nearer (plus) or takes it further away (minus). */
export const ZOOM_STEP = 1.25;

type KeyLike = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"> & { getModifierState?: (key: string) => boolean };

export function viewKey(e: KeyLike): ViewKeyAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  const step = e.shiftKey ? TURN_STEP / 3 : TURN_STEP;
  switch (e.key) {
    case "ArrowLeft":
      return { kind: "turn", azimuth: -step, polar: 0 };
    case "ArrowRight":
      return { kind: "turn", azimuth: step, polar: 0 };
    case "ArrowUp":
      return { kind: "turn", azimuth: 0, polar: -step };
    case "ArrowDown":
      return { kind: "turn", azimuth: 0, polar: step };
    case "+":
    case "=":
      return { kind: "zoom", factor: 1 / ZOOM_STEP };
    case "-":
    case "_":
      return { kind: "zoom", factor: ZOOM_STEP };
    case "Home":
      return { kind: "fit" };
  }
  // 0 is the key in 0's place, whatever it types (à on a French keyboard), as for the bond-order digits.
  return e.code === "Numpad0" || shortcutKey(e) === "0" ? { kind: "fit" } : null;
}
