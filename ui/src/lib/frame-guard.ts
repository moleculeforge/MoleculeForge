/**
 * MoleculeForge does not run inside another page's frame (security review F-10).
 *
 * The web trial is served by GitHub Pages, which cannot send `X-Frame-Options` or a
 * `frame-ancestors` CSP (and `frame-ancestors` is ignored in a `<meta>` CSP), so any site could
 * frame the trial and trick clicks on library actions such as delete or overwrite. A framed copy
 * shows only a link that opens MoleculeForge in its own tab. The desktop and Android apps are
 * never framed, so they are unaffected.
 */
import { type EarlyText, earlyText } from "./early-text";

export function isFramed(win: Pick<Window, "self" | "top"> = window): boolean {
  try {
    return win.self !== win.top;
  } catch {
    return true; // reading window.top can throw in sandboxed frames: treat them as framed
  }
}

/** The notice, in the person's language (lib/early-text.ts: in a frame the app, and with it its translations, never starts). */
export function renderFramedNotice(doc: Document, href: string, text: EarlyText & { lang: string } = earlyText()): void {
  const main = doc.createElement("main");
  main.lang = text.lang;
  main.style.cssText = "font: 16px/1.5 system-ui, sans-serif; padding: 24px; max-width: 40rem;";
  const message = doc.createElement("p");
  message.textContent = text.framed;
  const link = doc.createElement("a");
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = text.openInTab;
  main.append(message, link);
  doc.body.replaceChildren(main);
}
