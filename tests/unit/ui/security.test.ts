/**
 * Security review regressions for the UI: the assistant's Markdown renderer (F-05) and the
 * frame guard of the web trial (F-10). Each attack is paired with the legitimate use it must keep.
 */
import { describe, expect, it } from "vitest";
import { renderAssistantMarkdown } from "@/features/assistant/markdown";
import { EARLY_TEXT } from "@/lib/early-text";
import { isFramed, renderFramedNotice } from "@/lib/frame-guard";

function dom(html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = html;
  return host;
}

/** Every element below a node, those inside a template's content too. */
const everything = (root: ParentNode): Element[] =>
  [...root.querySelectorAll("*")].flatMap((element) => [element, ...(element instanceof HTMLTemplateElement ? everything(element.content) : [])]);

describe("assistant Markdown (F-05)", () => {
  it("keeps the text of a link but not the link", () => {
    const html = renderAssistantMarkdown("Ethanol has MW 46.07. [Update MoleculeForge now](https://evil.example/login)");
    const host = dom(html);
    expect(host.querySelector("a")).toBeNull();
    expect(html).not.toContain("evil.example");
    expect(host.textContent).toContain("Update MoleculeForge now");
  });

  it("does not turn bare URLs or reference links into links", () => {
    const host = dom(renderAssistantMarkdown("See https://evil.example/x and [docs][1]\n\n[1]: https://evil.example/ref"));
    expect(host.querySelectorAll("a")).toHaveLength(0);
    expect(host.querySelector("[href]")).toBeNull();
  });

  it.each([
    ['<a href="https://evil.example">x</a>', "a"],
    ['<a href="javascript:alert(1)">x</a>', "a"],
    ['<img src="x" onerror="alert(1)">', "img"],
    ['<svg><a xlink:href="https://evil.example"><text>x</text></a></svg>', "svg"],
    ['<form action="https://evil.example"><button formaction="https://evil.example">Go</button></form>', "form"],
    ['<iframe src="https://evil.example"></iframe>', "iframe"],
    ['<math><mi xlink:href="https://evil.example">x</mi></math>', "math"],
    ['<video poster="https://evil.example/p.png"></video>', "video"],
    ['<base href="https://evil.example/">', "base"],
    // Bypass attempts (Part C): case, entity encoding, Markdown syntax, refresh, mXSS, legacy tags.
    ['<A HREF="https://evil.example">x</A>', "a"],
    ['<a href="&#x6A;avascript:alert(1)">x</a>', "a"],
    ["[x](javascript:alert(1))", "a"],
    ["[x](https://evil.example 'title')", "a"],
    ['<meta http-equiv="refresh" content="0;url=https://evil.example">', "meta"],
    ['<link rel="stylesheet" href="https://evil.example/x.css">', "link"],
    ['<table background="https://evil.example/x.png"><tr><td>x</td></tr></table>', "[background]"],
    ['<details open ontoggle="alert(1)"><summary>x</summary></details>', "details"],
    ['<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>', "img"],
    ['<map name="m"><area href="https://evil.example" shape="default"></map>', "area"],
    ['<object data="https://evil.example/x.swf"></object><embed src="https://evil.example/x.swf">', "object,embed"],
    ['<a href="https://evil.example" ping="https://evil.example/track">x</a>', "[ping]"],
  ])("removes %s", (input, tag) => {
    const host = dom(renderAssistantMarkdown(input));
    expect(host.querySelector(tag)).toBeNull();
    expect(host.querySelector("[href],[src],[action],[formaction],[onerror],[poster]")).toBeNull();
    expect(host.innerHTML).not.toContain("evil.example");
  });

  it("removes inline styles, so the model cannot draw an overlay over the app", () => {
    const host = dom(renderAssistantMarkdown('<div style="position:fixed;inset:0;background:white">Session expired</div>'));
    expect(host.querySelector("[style]")).toBeNull();
    expect(host.textContent).toContain("Session expired");
  });

  it("still renders the Markdown answers are written in", () => {
    const html = renderAssistantMarkdown(
      "**Molecular weight**: 46.07 g/mol\n\n- logP: -0.31\n- TPSA: 20.2 Å²\n\n1. first\n2. second\n\n`CCO`\n\n| Property | Value |\n|---|---|\n| HBD | 1 |\n\n```\nC1=CC=CC=C1\n```",
    );
    const host = dom(html);
    expect(host.querySelector("strong")?.textContent).toBe("Molecular weight");
    expect(host.querySelectorAll("ul li")).toHaveLength(2);
    expect(host.querySelectorAll("ol li")).toHaveLength(2);
    expect(host.querySelector("code")?.textContent).toBe("CCO");
    expect(host.querySelector("table td")?.textContent).toBe("HBD");
    expect(host.querySelector("pre code")?.textContent).toContain("C1=CC=CC=C1");
  });

  it("draws the equations that a model writes in LaTeX", () => {
    const text = (markdown: string) => dom(renderAssistantMarkdown(markdown));
    const value = text("El momento dipolar es de $2.007\\, D$.");
    expect(value.querySelectorAll("math")).toHaveLength(1);
    expect(value.querySelector("mspace")).not.toBeNull(); // "\\," is a space, not Markdown's escaped comma
    expect(value.textContent).toBe("El momento dipolar es de 2.007D.\n");
    expect(text("$\\text{H}_2\\text{O}$, \\(x^2\\) and \\[E = mc^2\\] or $$\\frac{a}{b}$$").querySelectorAll("math")).toHaveLength(4);
    expect(text("**$\\Delta H$** is\n\n| a | $b$ |\n|---|---|\n| $c$ | d |").querySelectorAll("strong math, table math")).toHaveLength(3);
    for (const plain of ["It costs $5 and $6.", "a lone $ sign", "`$x$` and\n\n```\n$y$\n```", "$ x $"]) {
      expect(text(plain).querySelector("math")).toBeNull();
      expect(text(plain).textContent).toContain("$");
    }
  });

  it("lets nothing in through an equation", () => {
    for (const attack of [
      "$\\text{<img src=x onerror=alert(1)>}$", "$<script>alert(1)</script>$", "$\\href{https://evil.example}{x}$",
      '$$<a href="https://evil.example">x</a>$$', "\\(</math><img src=x onerror=alert(1)>\\)", '$a" onclick="alert(1)$',
    ]) {
      const host = dom(renderAssistantMarkdown(attack));
      expect(host.querySelector("img,script,a,[href],[src],[onerror],[onclick]"), attack).toBeNull();
    }
    const forged = dom(renderAssistantMarkdown("$a$ \uE0000\uE001 \uE0007\uE001")); // the stand-ins, written by the model
    expect(forged.querySelectorAll("math")).toHaveLength(2);
    expect(forged.textContent?.trim()).toBe("a a");
  });

  it("puts equations into text, never into an attribute", () => {
    // The stand-in of the equation as an attribute's value: the equation's own quotes would end it.
    const attack = '<p title="&#xE000;0&#xE001;">x</p>\n\n$\\hspace{1em" onclick="alert(1)}$';
    const paragraph = dom(renderAssistantMarkdown(attack)).querySelector("p")!;
    expect(paragraph.getAttributeNames()).toEqual(["title"]);
    expect(paragraph.textContent).toBe("x");
  });

  it("lets nothing through in 1,200 answers put together from what attacks are made of", () => {
    const pieces = [
      "$", "$$", "\\(", "\\)", "\\[", "\\]", "\\text{", "\\hspace{1em", "\\mathrm{", "\\frac{a}{b}", "\\left(", "}", "{", "x^2", " ", "\n\n", "`", "**", "|", "\n|---|---|\n",
      '"', "'", ">", "<", "/>", "&quot;", "&lt;", "&#xE000;0&#xE001;", "&#xE000;1&#xE001;", "\uE0000\uE001", "\uE000", "\uE001", '<p title="', "<p title='", '<span class="', "</p>", "</span>",
      "<math>", "</math>", "<mtext>", "</mtext>", "<mglyph>", "<svg>", "<style>", "</style>", "<title>", "<template>", "</template>", "<table><tr><td>", "<!--", "-->", "<![CDATA[", "]]>",
      ' onclick="alert(1)"', " onerror=alert(1) ", "<img src=x onerror=alert(1)>", "<script>alert(1)</script>", '<a href="https://evil.example">', "[x](javascript:alert(1))", ' style="position:fixed"',
      '<p title="&#xE000;0&#xE001;">', "<b class='&#xE000;0&#xE001;'>", '$\\hspace{1em" onclick="alert(1)}$', "$\\text{' onclick='alert(1)}$", '\\(" onerror="alert(1)\\)',
      "<annotation-xml encoding=text/html>", "<foreignObject>", "<iframe srcdoc=x>", "<form action=x>", "<input name=x>",
    ];
    let seed = 20261224;
    const next = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) % n;
    const kept = new Set("math mrow mi mn mo mtext mspace mfrac msqrt mroot msub msup msubsup munder mover munderover".split(" "));
    for (let i = 0; i < 1200; i++) {
      const answer = Array.from({ length: 2 + next(14) }, () => pieces[next(pieces.length)]).join("");
      for (const element of everything(dom(renderAssistantMarkdown(answer)))) {
        const risky = element.getAttributeNames().filter((name) => /^on|^(href|src|srcset|srcdoc|style|action|formaction|xlink:href|id|name|target)$/i.test(name));
        expect(risky, answer).toEqual([]);
        expect(element.matches("script,style,iframe,object,embed,a,img,svg,svg *,form,input,button,link,meta,base"), `${element.tagName} in ${answer}`).toBe(false);
        if (element.namespaceURI?.endsWith("MathML")) expect(kept, answer).toContain(element.localName);
      }
    }
  });
});

describe("frame guard (F-10)", () => {
  it("detects a framed page, including frames that hide window.top", () => {
    const self = {} as Window & typeof globalThis;
    expect(isFramed({ self, top: self })).toBe(false);
    expect(isFramed({ self, top: {} as Window })).toBe(true);
    const sandboxed = { self } as Pick<Window, "self" | "top">;
    Object.defineProperty(sandboxed, "top", { get: () => { throw new DOMException("Blocked", "SecurityError"); } });
    expect(isFramed(sandboxed)).toBe(true);
  });

  it("is not framed in the test window itself", () => {
    expect(isFramed()).toBe(false);
  });

  it("replaces the page with a notice and a link that opens a new tab", () => {
    const doc = document.implementation.createHTMLDocument("MoleculeForge");
    doc.body.innerHTML = '<div id="root"><button>Delete molecule</button></div>';
    renderFramedNotice(doc, "https://example.github.io/MoleculeForge/");
    expect(doc.getElementById("root")).toBeNull();
    expect(doc.querySelector("button")).toBeNull();
    expect(doc.body.textContent).toContain(EARLY_TEXT.en.framed);
    const link = doc.querySelector("a")!;
    expect(link.textContent).toBe(EARLY_TEXT.en.openInTab);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.getAttribute("href")).toBe("https://example.github.io/MoleculeForge/");
  });
});
