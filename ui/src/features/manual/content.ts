/**
 * The manual's content: the documents in docs/ (user guide, principles, quantum-chemistry
 * reference, validation report, architecture), bundled with the app and loaded the first time they
 * are opened, so they work offline and one source serves both the repository and the app. A
 * translation in docs/i18n/<language>/<FILE>.md replaces a document for that language; without
 * one, the English text is shown with a notice.
 *
 * Each document is split into chapters at its level-2 headings. Headings get GitHub's anchors, so
 * links such as QUANTUM.md#agreement-with-gaussian work both on GitHub and in the app; a
 * translation must keep the English heading structure (the tests check), and English anchors then
 * find the same place in it. The HTML is sanitised: only in-page links survive, and nothing in a
 * document can load a resource, run a script or leave the app.
 */
import DOMPurify from "dompurify";
import { Marked, type Token, type Tokens, type TokenizerAndRendererExtension } from "marked";
import { latexToMathML, splitEquations } from "./math";

export const DOCS = ["guide", "principles", "quantum", "validation", "architecture"] as const;
export type DocId = (typeof DOCS)[number];

export const FILES: Record<DocId, string> = {
  guide: "USER_GUIDE.md",
  principles: "PRINCIPLES.md",
  quantum: "QUANTUM.md",
  validation: "VALIDATION_REPORT.md",
  architecture: "ARCHITECTURE.md",
};
const BY_FILE = new Map<string, DocId>(DOCS.map((id) => [FILES[id], id]));

// Loaded on demand: each document is its own chunk of the build.
const ENGLISH = import.meta.glob<string>(
  ["../../../../docs/USER_GUIDE.md", "../../../../docs/PRINCIPLES.md", "../../../../docs/QUANTUM.md", "../../../../docs/VALIDATION_REPORT.md", "../../../../docs/ARCHITECTURE.md"],
  { query: "?raw", import: "default" },
);
const TRANSLATED = import.meta.glob<string>("../../../../docs/i18n/*/*.md", { query: "?raw", import: "default" });

export const isDocId = (value: unknown): value is DocId => typeof value === "string" && (DOCS as readonly string[]).includes(value);

/** The languages a document has been translated into (besides English). */
export function translationsOf(id: DocId): string[] {
  const suffix = `/${FILES[id]}`;
  return Object.keys(TRANSLATED)
    .filter((path) => path.endsWith(suffix))
    .map((path) => path.split("/").at(-2)!)
    .sort();
}

export interface Section {
  depth: number;
  slug: string;
  title: string;
}

export interface Chapter {
  doc: DocId;
  index: number;
  /** The anchor of the chapter's heading. */
  slug: string;
  title: string;
  /** Level-3 headings inside the chapter, for the contents. */
  sections: Section[];
  /** Sanitised HTML. */
  html: string;
  /** Plain text, for searching. */
  text: string;
}

export interface ManualDoc {
  id: DocId;
  /** The language the text is in: the one asked for, or "en" when there is no translation. */
  language: string;
  title: string;
  chapters: Chapter[];
  /** Where each anchor is: the document's own anchors, and the English ones for a translation. */
  anchors: Map<string, { chapter: number; slug: string }>;
}

// ---- Anchors -------------------------------------------------------------------------------

/** GitHub's heading anchors (github-slugger): lower case, punctuation removed, spaces to hyphens, repeats numbered. */
export function slugger(): (text: string) => string {
  const seen = new Map<string, number>();
  return (text) => {
    const base = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "").replace(/ /g, "-");
    let slug = base;
    while (seen.has(slug)) {
      const n = seen.get(base)! + 1;
      seen.set(base, n);
      slug = `${base}-${n}`;
    }
    seen.set(slug, 0);
    return slug;
  };
}

/** The characters an equation shows (Θk=hνk/kB rather than its LaTeX), for searching. */
function mathText(source: string): string {
  const text = latexToMathML(source, false).replace(/<[^>]*>/g, "");
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

/** The text of inline tokens, without markup. */
function inlineText(tokens: Token[] | undefined): string {
  if (!tokens) return "";
  return tokens
    .map((t) => {
      if (t.type === "html") return "";
      if (t.type === "inlineMath") return mathText((t as InlineMath).text);
      if (t.type === "br") return " ";
      if ("tokens" in t && Array.isArray(t.tokens) && t.tokens.length) return inlineText(t.tokens);
      return "text" in t && typeof t.text === "string" ? t.text : "";
    })
    .join("");
}

/** The text of block tokens, for searching. */
function blockText(tokens: Token[]): string {
  const out: string[] = [];
  for (const t of tokens) {
    switch (t.type) {
      case "heading":
      case "paragraph":
        out.push(inlineText((t as Tokens.Heading | Tokens.Paragraph).tokens));
        break;
      case "text":
        out.push(inlineText((t as Tokens.Text).tokens) || (t as Tokens.Text).text);
        break;
      case "code":
        // Displayed equations are left out: their LaTeX is not what the reader sees.
        if ((t as Tokens.Code).lang?.trim() !== "math") out.push((t as Tokens.Code).text);
        break;
      case "list":
        for (const item of (t as Tokens.List).items) out.push(blockText(item.tokens));
        break;
      case "table": {
        const table = t as Tokens.Table;
        out.push(table.header.map((c) => inlineText(c.tokens)).join(" "));
        for (const row of table.rows) out.push(row.map((c) => inlineText(c.tokens)).join(" "));
        break;
      }
      case "blockquote":
        out.push(blockText((t as Tokens.Blockquote).tokens));
        break;
      default:
        break;
    }
  }
  return out.filter(Boolean).join("\n");
}

// ---- Rendering -----------------------------------------------------------------------------

interface InlineMath extends Tokens.Generic {
  type: "inlineMath";
  text: string;
}

/** $…$ in running text, as GitHub reads it: no space just inside the dollars, no digit just after. */
const inlineMath: TokenizerAndRendererExtension = {
  name: "inlineMath",
  level: "inline",
  start(src) {
    const i = src.indexOf("$");
    return i < 0 ? undefined : i;
  },
  tokenizer(src) {
    const m = /^\$(?![\s$])((?:\\[\s\S]|[^\\$\n])+?)(?<!\s)\$(?![0-9])/.exec(src);
    return m ? ({ type: "inlineMath", raw: m[0], text: m[1]! } satisfies InlineMath) : undefined;
  },
  renderer(token) {
    return latexToMathML((token as InlineMath).text, false);
  },
};

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Where a link in document ``from`` leads, if it is to the manual: a document and an anchor. */
export function internalTarget(href: string, from: DocId): { doc: DocId; anchor: string } | null {
  const [path = "", anchor = ""] = href.split("#", 2);
  if (!path) return { doc: from, anchor: decodeURIComponent(anchor) };
  const file = path.replace(/^\.\//, "").replace(/^(\.\.\/)+docs\//, "");
  const doc = BY_FILE.get(file);
  return doc ? { doc, anchor: decodeURIComponent(anchor) } : null;
}

/** The Markdown renderer for one document: headings carry their anchors, links are resolved. */
function markdown(doc: DocId): Marked {
  return new Marked({
    gfm: true,
    extensions: [inlineMath],
    renderer: {
      heading(token) {
        const slug = (token as Tokens.Heading & { slug?: string }).slug;
        const attr = slug ? ` data-slug="${escapeHtml(slug)}"` : "";
        return `<h${token.depth}${attr}>${this.parser.parseInline(token.tokens)}</h${token.depth}>\n`;
      },
      code(token) {
        // Focusable, so a wide equation can be scrolled sideways from the keyboard.
        if (token.lang?.trim() === "math") {
          const equations = splitEquations(token.text).map((equation) => latexToMathML(equation, true));
          return `<div class="manual-equation" tabindex="0">${equations.join("")}</div>\n`;
        }
        return false;
      },
      link(token) {
        const text = this.parser.parseInline(token.tokens);
        const target = internalTarget(token.href, doc);
        if (target) {
          const anchor = target.anchor ? ` data-anchor="${escapeHtml(target.anchor)}"` : "";
          return `<a href="#${escapeHtml(target.doc)}" data-doc="${target.doc}"${anchor}>${text}</a>`;
        }
        // The app never leaves itself: an address outside the manual is shown, not linked (and a bare
        // address, which GitHub's Markdown turns into a link to itself, is simply its text).
        if (/^https?:\/\//i.test(token.href) && inlineText(token.tokens) !== token.href) {
          return `${text} <span class="manual-url">(${escapeHtml(token.href)})</span>`;
        }
        return text;
      },
      image(token) {
        return escapeHtml(token.text);
      },
    },
  });
}

/** No styles, ids, forms, media or frames; equations as MathML. */
const PURIFY = {
  USE_PROFILES: { html: true, mathMl: true },
  FORBID_TAGS: ["style", "form", "input", "button", "textarea", "select", "option", "img", "picture", "source", "video",
    "audio", "track", "iframe", "frame", "object", "embed", "link", "meta", "base", "dialog", "details", "svg"],
  FORBID_ATTR: ["style", "id", "name", "src", "srcset", "action", "formaction", "target", "ping", "background", "poster", "xlink:href"],
};

let purifier: typeof DOMPurify | null = null;

/** The manual's own sanitiser (its hook must not apply to the assistant's): only in-page links survive. */
function manualPurifier(): typeof DOMPurify {
  if (!purifier) {
    purifier = DOMPurify(window);
    purifier.addHook("afterSanitizeAttributes", (node) => {
      const href = node.getAttribute("href");
      if (href !== null && !href.startsWith("#")) node.removeAttribute("href");
    });
  }
  return purifier;
}

export function sanitize(html: string): string {
  return manualPurifier().sanitize(html, PURIFY) as unknown as string;
}

// ---- Parsing -------------------------------------------------------------------------------

interface Parsed {
  title: string;
  chapters: Chapter[];
  /** Every heading in order, with its chapter. */
  headings: { slug: string; chapter: number }[];
}

/** Splits a document into chapters at its level-2 headings and renders them. */
export function parseDoc(id: DocId, source: string): Parsed {
  const md = markdown(id);
  const tokens = md.lexer(source.replace(/\r\n?/g, "\n"));
  const slug = slugger();
  let title = "";
  const groups: { heading: Tokens.Heading | null; tokens: Token[]; sections: Section[] }[] = [{ heading: null, tokens: [], sections: [] }];
  const headings: Parsed["headings"] = [];
  for (const token of tokens) {
    if (token.type === "heading") {
      const heading = token as Tokens.Heading & { slug?: string };
      const text = inlineText(heading.tokens).trim();
      heading.slug = slug(text);
      if (heading.depth === 1 && !title) title = text;
      if (heading.depth === 2) groups.push({ heading, tokens: [], sections: [] });
      if (heading.depth === 3) groups.at(-1)!.sections.push({ depth: 3, slug: heading.slug, title: text });
      headings.push({ slug: heading.slug, chapter: groups.length - 1 });
    }
    groups.at(-1)!.tokens.push(token);
  }
  // The introduction is a chapter only if it says something besides the title.
  const intro = groups[0]!;
  const hasIntro = intro.tokens.some((t) => t.type !== "space" && !(t.type === "heading" && (t as Tokens.Heading).depth === 1));
  const offset = hasIntro ? 0 : 1;
  const chapters = groups.slice(offset).map((g, index): Chapter => {
    const text = blockText(g.tokens);
    return {
      doc: id,
      index,
      slug: g.heading ? (g.heading as Tokens.Heading & { slug: string }).slug : (headings[0]?.chapter === 0 ? headings[0].slug : ""),
      title: g.heading ? inlineText(g.heading.tokens).trim() : title,
      sections: g.sections,
      html: sanitize(md.parser(g.tokens)),
      text,
    };
  });
  return { title, chapters, headings: headings.map((h) => ({ slug: h.slug, chapter: Math.max(0, h.chapter - offset) })) };
}

/** Every equation in a document (```math blocks and $…$), for the tests. */
export function equationsIn(source: string): { source: string; display: boolean }[] {
  const out: { source: string; display: boolean }[] = [];
  const walk = (tokens: Token[]) => {
    for (const t of tokens) {
      if (t.type === "code" && (t as Tokens.Code).lang?.trim() === "math") out.push({ source: (t as Tokens.Code).text, display: true });
      else if (t.type === "inlineMath") out.push({ source: (t as InlineMath).text, display: false });
      if ("tokens" in t && Array.isArray(t.tokens)) walk(t.tokens);
      if (t.type === "list") for (const item of (t as Tokens.List).items) walk(item.tokens);
      if (t.type === "table") {
        const table = t as Tokens.Table;
        for (const cell of [...table.header, ...table.rows.flat()]) walk(cell.tokens);
      }
    }
  };
  walk(markdown("guide").lexer(source));
  return out;
}

// ---- Loading -------------------------------------------------------------------------------

const cache = new Map<string, Promise<ManualDoc>>();

async function english(id: DocId): Promise<string> {
  const load = ENGLISH[`../../../../docs/${FILES[id]}`];
  if (!load) throw new Error(`The manual has no document ${FILES[id]}`);
  return load();
}

/** The base language of a UI locale code (zh-Hans → zh-Hans, pt-BR → pt-BR; th-TH → th). */
function translationKey(language: string, id: DocId): string | null {
  for (const code of [language, language.split("-")[0]!]) {
    const key = `../../../../docs/i18n/${code}/${FILES[id]}`;
    if (key in TRANSLATED) return key;
  }
  return null;
}

/** A document in the language asked for, or in English when it has not been translated into it. */
export function loadDoc(id: DocId, language: string): Promise<ManualDoc> {
  const key = translationKey(language, id);
  const cacheKey = key ?? `en:${id}`;
  let doc = cache.get(cacheKey);
  if (!doc) {
    doc = (async (): Promise<ManualDoc> => {
      const base = parseDoc(id, await english(id));
      const anchors = new Map<string, { chapter: number; slug: string }>();
      if (!key) {
        for (const h of base.headings) if (!anchors.has(h.slug)) anchors.set(h.slug, { chapter: h.chapter, slug: h.slug });
        return { id, language: "en", title: base.title, chapters: base.chapters, anchors };
      }
      const translated = parseDoc(id, await TRANSLATED[key]!());
      for (const h of translated.headings) if (!anchors.has(h.slug)) anchors.set(h.slug, { chapter: h.chapter, slug: h.slug });
      // English anchors lead to the heading in the same place of the translation.
      base.headings.forEach((h, i) => {
        const local = translated.headings[i];
        if (local && !anchors.has(h.slug)) anchors.set(h.slug, { chapter: local.chapter, slug: local.slug });
      });
      return { id, language: key.split("/").at(-2)!, title: translated.title, chapters: translated.chapters, anchors };
    })();
    // A failed load is tried again next time.
    doc.catch(() => cache.delete(cacheKey));
    cache.set(cacheKey, doc);
  }
  return doc;
}

export function loadAll(language: string): Promise<ManualDoc[]> {
  return Promise.all(DOCS.map((id) => loadDoc(id, language)));
}

// ---- Searching -----------------------------------------------------------------------------

/**
 * Text folded for matching: lower case, and accents removed from Latin and Cyrillic letters (so
 * "energie" finds "énergie" and "ё" matches "е"), with each folded character's position in the
 * original. Other scripts are kept as they are: a Thai vowel or tone mark changes the word.
 */
export function fold(text: string): { folded: string; at: number[] } {
  let folded = "";
  const at: number[] = [];
  let i = 0;
  for (const ch of text) {
    // A run of white space (the line breaks of a paragraph included) is one space, so phrases match.
    if (/\s/.test(ch)) {
      if (!folded.endsWith(" ")) {
        at.push(i);
        folded += " ";
      }
      i += ch.length;
      continue;
    }
    let f = ch.toLowerCase();
    const cp = ch.codePointAt(0)!;
    if ((cp >= 0xc0 && cp <= 0x24f) || (cp >= 0x1e00 && cp <= 0x1eff) || (cp >= 0x400 && cp <= 0x4ff)) {
      f = f.normalize("NFD").replace(/\p{M}/gu, "");
      if (ch === "đ" || ch === "Đ") f = "d";
    }
    for (let k = 0; k < f.length; k++) at.push(i);
    folded += f;
    i += ch.length;
  }
  at.push(i);
  return { folded, at };
}

export function terms(query: string): string[] {
  return [...new Set(fold(query.trim()).folded.split(/\s+/).filter((t) => t.length > 0))];
}

export interface Hit {
  doc: DocId;
  chapter: number;
  title: string;
  /** Text around the first match: before, the match, after. */
  snippet: [string, string, string];
  score: number;
}

function count(haystack: string, needle: string): number {
  let n = 0;
  for (let i = haystack.indexOf(needle); i >= 0 && n < 50; i = haystack.indexOf(needle, i + needle.length)) n++;
  return n;
}

/** The whole query, when it has several words: chapters with the phrase come first and it is what is marked. */
function phraseOf(query: string): string | null {
  const phrase = fold(query.trim()).folded;
  return phrase.includes(" ") ? phrase : null;
}

/** Chapters containing every term of the query, best first: the whole phrase counts most, then words in titles. */
export function search(docs: ManualDoc[], query: string, limit = 50): Hit[] {
  const words = terms(query);
  if (!words.length) return [];
  const phrase = phraseOf(query);
  const hits: Hit[] = [];
  for (const doc of docs) {
    for (const chapter of doc.chapters) {
      const title = fold(chapter.title).folded;
      const body = fold(chapter.text);
      if (!words.every((w) => title.includes(w) || body.folded.includes(w))) continue;
      const phrases = phrase ? count(body.folded, phrase) : 0;
      const score =
        (phrase && title.includes(phrase) ? 100 : 0) + 10 * phrases + words.reduce((s, w) => s + (title.includes(w) ? 20 : 0) + count(body.folded, w), 0);
      // The snippet shows the phrase if the chapter has it, else the earliest word.
      const first =
        phrase && phrases
          ? ([body.folded.indexOf(phrase), phrase.length] as const)
          : words.map((w) => [body.folded.indexOf(w), w.length] as const).filter(([i]) => i >= 0).sort((a, b) => a[0] - b[0])[0];
      let snippet: Hit["snippet"] = [chapter.text.slice(0, 140).replace(/\s+/g, " "), "", ""];
      if (first) {
        const start = body.at[first[0]]!;
        const end = body.at[first[0] + first[1]]!;
        // About 60 characters before and 100 after, cut between words.
        let from = Math.max(0, start - 60);
        if (from > 0) from += chapter.text.slice(from, start).search(/\s|$/) + 1;
        let to = Math.min(chapter.text.length, end + 100);
        if (to < chapter.text.length) to = end + Math.max(0, chapter.text.slice(end, to).search(/\s\S*$/));
        const clean = (s: string) => s.replace(/\s+/g, " ");
        snippet = [
          (from > 0 ? "…" : "") + clean(chapter.text.slice(Math.min(from, start), start)).trimStart(),
          clean(chapter.text.slice(start, end)),
          clean(chapter.text.slice(end, to)).trimEnd() + (to < chapter.text.length ? "…" : ""),
        ];
      }
      hits.push({ doc: doc.id, chapter: chapter.index, title: chapter.title, snippet, score });
    }
  }
  return hits.sort((a, b) => b.score - a.score || DOCS.indexOf(a.doc) - DOCS.indexOf(b.doc) || a.chapter - b.chapter).slice(0, limit);
}

/**
 * Wraps each match of the query in the text of ``root`` in <mark>, skipping equations: the whole
 * phrase where the text has it, else each of its words.
 */
export function highlight(root: HTMLElement, query: string): HTMLElement[] {
  const words = terms(query);
  if (!words.length) return [];
  const phrase = phraseOf(query);
  const marks = phrase ? markAll(root, [phrase]) : [];
  return marks.length ? marks : markAll(root, words);
}

function markAll(root: HTMLElement, words: string[]): HTMLElement[] {
  const marks: HTMLElement[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.parentElement?.closest("math, mark") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  for (const node of nodes) {
    const { folded, at } = fold(node.data);
    const ranges: [number, number][] = [];
    for (const w of words) {
      for (let i = folded.indexOf(w); i >= 0; i = folded.indexOf(w, i + w.length)) ranges.push([at[i]!, at[i + w.length]!]);
    }
    if (!ranges.length) continue;
    ranges.sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const r of ranges) {
      const last = merged.at(-1);
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else merged.push([...r]);
    }
    const fragment = document.createDocumentFragment();
    let pos = 0;
    for (const [a, b] of merged) {
      if (a > pos) fragment.append(node.data.slice(pos, a));
      const mark = document.createElement("mark");
      mark.textContent = node.data.slice(a, b);
      fragment.append(mark);
      marks.push(mark);
      pos = b;
    }
    if (pos < node.data.length) fragment.append(node.data.slice(pos));
    node.replaceWith(fragment);
  }
  return marks;
}
