/**
 * Markdown from the local language model, rendered to sanitised HTML.
 *
 * Model output is untrusted: it can repeat text from opened files, molecule names or library
 * entries (indirect prompt injection). DOMPurify removes scripts and event handlers; on top of
 * that, links, images, media, forms, inline styles and SVG/MathML are dropped (their text is
 * kept), so nothing the model writes can send the user to another page or draw a fake overlay.
 * Fixes F-05 (security review); the desktop shell also cancels any navigation away from the app.
 */
import DOMPurify from "dompurify";
import { marked } from "marked";

const FORBID_TAGS = ["a", "area", "img", "picture", "source", "video", "audio", "track", "form", "input", "button",
  "select", "option", "textarea", "label", "style", "link", "meta", "base", "dialog", "details"];
const FORBID_ATTR = ["style", "href", "src", "srcset", "action", "formaction", "xlink:href", "background", "poster",
  "ping", "target", "id", "name"];

export function renderAssistantMarkdown(text: string): string {
  const html = marked.parse(text, { async: false, gfm: true, breaks: true }) as string;
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS, FORBID_ATTR });
}
