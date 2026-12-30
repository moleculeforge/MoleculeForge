/**
 * Ctrl + wheel over a canvas zooms the drawing, not the window. A touchpad pinch arrives as Ctrl + wheel, and the
 * desktop app lets Ctrl + wheel zoom the whole interface (zoomHotkeysEnabled): cancelling the wheel event keeps
 * WebView2 (Windows) and browsers from zooming the page, and stopping WebKit's legacy mousewheel event keeps it from
 * Tauri's zoom script, which listens on the window, on macOS and Linux. Plain wheel events are left alone. Returns the
 * function that removes the listeners.
 */
export function keepCtrlWheel(el: Element): () => void {
  const wheel = (e: Event) => {
    if ((e as WheelEvent).ctrlKey) e.preventDefault();
  };
  const legacy = (e: Event) => {
    if ((e as WheelEvent).ctrlKey) e.stopPropagation();
  };
  el.addEventListener("wheel", wheel, { passive: false });
  el.addEventListener("mousewheel", legacy);
  return () => {
    el.removeEventListener("wheel", wheel);
    el.removeEventListener("mousewheel", legacy);
  };
}
