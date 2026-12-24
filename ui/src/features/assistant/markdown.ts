/**
 * Markdown from the local language model, rendered to sanitised HTML.
 *
 * Model output is untrusted: it can repeat text from opened files, molecule names or library
 * entries (indirect prompt injection). DOMPurify removes scripts and event handlers; on top of
 * that, links, images, media, forms, inline styles and SVG/MathML are dropped (their text is
 * kept), so nothing the model writes can send the user to another page or draw a fake overlay.
 * Fixes F-05 (security review); the desktop shell also cancels any navigation away from the app.
 *
 * Equations in LaTeX ("$2.007\, D$", as small models at times write a value) are drawn by the
 * manual's converter, which escapes all it does not know, and put in after the sanitising.
 */
import DOMPurify from "dompurify";
import { Marked, type Tokens } from "marked";
import { latexToMathML } from "@/features/manual/math";

const FORBID_TAGS = ["a", "area", "img", "picture", "source", "video", "audio", "track", "form", "input", "button",
  "select", "option", "textarea", "label", "style", "link", "meta", "base", "dialog", "details"];
const FORBID_ATTR = ["style", "href", "src", "srcset", "action", "formaction", "xlink:href", "background", "poster",
  "ping", "target", "id", "name"];

/** $$…$$, \[…\], \(…\) and $…$, which stands for dollars where a space or a digit follows ("$5 and $6"). */
const EQUATION = /^(?:\$\$([^$]+)\$\$|\\\[([^]+?)\\\]|\\\(([^]+?)\\\)|\$(?![\s$])((?:\\.|[^$\\\n])*[^$\s\\])\$(?!\d))/;
/** Stand in for an equation while the text is sanitised: characters of no script, with its number between them. */
const [BEGIN, END] = ["\uE000", "\uE001"];

export function renderAssistantMarkdown(text: string): string {
  const equations: string[] = [];
  const marked = new Marked({
    gfm: true,
    breaks: true,
    extensions: [{
      name: "equation",
      level: "inline",
      start: (source: string) => source.search(/\$|\\[([]/),
      tokenizer(source: string) {
        const match = EQUATION.exec(source);
        return match ? { type: "equation", raw: match[0], text: match.slice(1).find(Boolean) ?? "" } : undefined;
      },
      renderer: (token) => `${BEGIN}${equations.push(latexToMathML((token as Tokens.Generic).text, false)) - 1}${END}`,
    }],
  });
  const html = marked.parse(text, { async: false }) as string;
  const drawn = equations.map((equation) => DOMPurify.sanitize(equation, { USE_PROFILES: { mathMl: true }, FORBID_ATTR }));
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS, FORBID_ATTR })
    .replace(new RegExp(`${BEGIN}(\\d+)${END}`, "g"), (_, n) => drawn[Number(n)] ?? "");
}
