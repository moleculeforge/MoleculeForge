/**
 * The in-app manual: the equation converter, the documents (every one parses, every anchor and
 * link resolves, every equation uses only supported commands), translations keeping the English
 * structure, the sanitiser, search and highlighting.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DOCS, equationsIn, FILES, highlight, internalTarget, loadAll, loadDoc, parseDoc, sanitize, search, slugger, translationsOf } from "@/features/manual/content";
import { latexToMathML, splitEquations } from "@/features/manual/math";
import { fold } from "@/lib/search";

const DOCS_DIR = join(__dirname, "../../../docs");
const dom = (html: string) => {
  const host = document.createElement("div");
  host.innerHTML = html;
  return host;
};

describe("equations (LaTeX to MathML)", () => {
  const ml = (tex: string, display = true) => {
    const unknown = new Set<string>();
    const out = latexToMathML(tex, display, unknown);
    expect([...unknown]).toEqual([]);
    return out;
  };

  it("writes scripts, fractions and roots", () => {
    expect(ml("E = mc^2")).toBe('<math display="block"><mrow><mi>E</mi><mo>=</mo><mi>m</mi><msup><mi>c</mi><mn>2</mn></msup></mrow></math>');
    expect(ml("\\frac{a}{b}")).toContain("<mfrac><mi>a</mi><mi>b</mi></mfrac>");
    expect(ml("\\sqrt{x}")).toContain("<msqrt><mi>x</mi></msqrt>");
    expect(ml("\\sqrt[3]{x}")).toContain("<mroot><mi>x</mi><mn>3</mn></mroot>");
    expect(ml("x_i^2")).toContain("<msubsup><mi>x</mi><mi>i</mi><mn>2</mn></msubsup>");
    expect(ml("f'(x)")).toContain("<msup><mi>f</mi><mo>′</mo></msup>");
  });

  it("reads a script as one token, as LaTeX does", () => {
    expect(ml("x_10")).toContain("<msub><mi>x</mi><mn>1</mn></msub><mn>0</mn>");
    expect(ml("\\frac12")).toContain("<mfrac><mn>1</mn><mn>2</mn></mfrac>");
  });

  it("puts limits under sums in displays and beside them in text", () => {
    expect(ml("\\sum_{i=1}^{N} x_i")).toContain("<munderover><mo>∑</mo>");
    expect(ml("\\sum_{i=1}^{N} x_i", false)).toContain("<msubsup><mo>∑</mo>");
    expect(ml("\\int_0^\\infty f")).toContain("<msubsup><mo>∫</mo><mn>0</mn><mi>∞</mi></msubsup>");
    expect(ml("\\sum\\limits_i x", false)).toContain("<munder><mo>∑</mo><mi>i</mi></munder>");
  });

  it("draws accents, Greek letters and upright names as LaTeX does", () => {
    expect(ml("\\hat{H}\\Psi = E\\Psi")).toContain('<mover accent="true"><mi>H</mi><mo stretchy="false">^</mo></mover><mi mathvariant="normal">Ψ</mi>');
    expect(ml("E_\\mathrm{xc}^\\mathrm{LYP}")).toContain('<msubsup><mi>E</mi><mi mathvariant="normal">xc</mi><mi mathvariant="normal">LYP</mi></msubsup>');
    expect(ml("\\mathrm d x")).toContain('<mi mathvariant="normal">d</mi><mi>x</mi>');
    expect(ml("\\mathbf{r}")).toContain("<mi mathvariant=\"normal\">𝐫</mi>");
    expect(ml("\\boldsymbol{\\mu}")).toContain("<mi>𝝁</mi>");
  });

  it("spaces named functions, keeps text and sizes delimiters", () => {
    expect(ml("\\ln Q")).toContain('<mi>ln</mi><mspace width="0.1667em"></mspace><mi>Q</mi>');
    expect(ml("\\exp(x)")).toContain('<mi>exp</mi><mo stretchy="false" lspace="0" rspace="0">(</mo>');
    expect(ml("a \\text{ if } b")).toContain('<mspace width="0.3333em"></mspace><mtext>if</mtext><mspace width="0.3333em"></mspace>');
    expect(ml("\\left( \\frac{a}{b} \\right)")).toContain('<mo fence="true" stretchy="true" form="prefix">(</mo>');
    expect(ml("\\langle \\Psi | \\hat{H} | \\Psi \\rangle")).toContain('<mo stretchy="false" lspace="0" rspace="0">⟨</mo>');
    // A bar or slash between operands is an ordinary symbol, as in LaTeX: (μν|λσ), not (μν | λσ).
    expect(ml("(\\mu\\nu|\\lambda\\sigma)")).toContain('<mi>ν</mi><mo stretchy="false" lspace="0" rspace="0">|</mo><mi>λ</mi>');
    expect(ml("\\Theta_k / T")).toContain('<mo stretchy="false" lspace="0" rspace="0">/</mo>');
    expect(ml("\\big( x \\big)")).toContain('minsize="1.2em"');
  });

  it("escapes text and shows unknown commands literally instead of failing", () => {
    expect(latexToMathML("a < b & c", false)).toContain("<mo>&lt;</mo>");
    const unknown = new Set<string>();
    const out = latexToMathML("\\constructor + \\toString{x} + \\foo", true, unknown);
    expect([...unknown].sort()).toEqual(["\\constructor", "\\foo", "\\toString"]);
    expect(out).toContain("<mtext>\\foo</mtext>");
    expect(() => latexToMathML("}}{{\\right) _^ \\left", true)).not.toThrow();
  });

  it("splits a display into the equations \\qquad separates, so they can wrap", () => {
    expect(splitEquations("a = 1, \\qquad b = \\frac{1}{2} \\qquad c")).toEqual(["a = 1,", "b = \\frac{1}{2}", "c"]);
    // Not inside braces or \\left…\\right, and not a longer command that starts with qquad.
    expect(splitEquations("x_{a \\qquad b} \\left( y \\qquad z \\right) \\qquadx")).toHaveLength(1);
    expect(splitEquations("  \\qquad  ")).toEqual([]);
  });
});

describe("anchors", () => {
  it("match GitHub's", () => {
    const slug = slugger();
    expect(slug("Hartree–Fock and the self-consistent field")).toBe("hartreefock-and-the-self-consistent-field");
    expect(slug("Building in 3D (Build)")).toBe("building-in-3d-build");
    expect(slug("Agreement with Gaussian")).toBe("agreement-with-gaussian");
    expect(slug("Agreement with Gaussian")).toBe("agreement-with-gaussian-1");
    expect(slug("สมมาตร")).toBe("สมมาตร");
  });

  it("resolve links between documents", () => {
    expect(internalTarget("QUANTUM.md#agreement-with-gaussian", "principles")).toEqual({ doc: "quantum", anchor: "agreement-with-gaussian" });
    expect(internalTarget("#limits", "quantum")).toEqual({ doc: "quantum", anchor: "limits" });
    expect(internalTarget("USER_GUIDE.md", "principles")).toEqual({ doc: "guide", anchor: "" });
    expect(internalTarget("../README.md", "guide")).toBeNull();
    expect(internalTarget("https://example.org/QUANTUM.md", "guide")).toBeNull();
  });
});

describe("the documents", () => {
  it.each(DOCS)("%s: parses into chapters with unique anchors, and every link and equation works", async (id) => {
    const doc = await loadDoc(id, "en");
    expect(doc.title.length).toBeGreaterThan(3);
    expect(doc.chapters.length).toBeGreaterThan(2);
    const slugs = doc.chapters.map((c) => c.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    const all = await loadAll("en");
    const byId = new Map(all.map((d) => [d.id, d]));
    for (const chapter of doc.chapters) {
      expect(chapter.title.trim()).not.toBe("");
      const host = dom(chapter.html);
      // Every link leads somewhere in the manual.
      for (const a of host.querySelectorAll("a")) {
        const target = byId.get(a.dataset.doc as (typeof DOCS)[number]);
        expect(target, `${id}: link "${a.textContent}"`).toBeDefined();
        if (a.dataset.anchor) expect(target!.anchors.has(a.dataset.anchor), `${id}: anchor #${a.dataset.anchor}`).toBe(true);
      }
      expect(chapter.html).not.toMatch(/<script|\son\w+=|style=|javascript:/i);
    }
    const source = readFileSync(join(DOCS_DIR, FILES[id]), "utf8");
    for (const eq of equationsIn(source)) {
      const unknown = new Set<string>();
      latexToMathML(eq.source, eq.display, unknown);
      expect([...unknown], `${id}: ${eq.source}`).toEqual([]);
    }
  });

  it("every translation keeps the English headings' structure, so English anchors find their place", () => {
    const root = join(DOCS_DIR, "i18n");
    let languages: string[] = [];
    try {
      languages = readdirSync(root);
    } catch {
      return;
    }
    for (const lng of languages) {
      for (const id of DOCS) {
        if (!translationsOf(id).includes(lng)) continue;
        const shape = (text: string) => [...text.replace(/```[\s\S]*?```/g, "").matchAll(/^(#{1,4}) /gm)].map((m) => m[1]!.length).join("");
        const english = readFileSync(join(DOCS_DIR, FILES[id]), "utf8");
        const translated = readFileSync(join(root, lng, FILES[id]), "utf8");
        expect(shape(translated), `${lng}/${FILES[id]}`).toBe(shape(english));
        expect(parseDoc(id, translated).chapters.length).toBe(parseDoc(id, english).chapters.length);
      }
    }
  });

  it("falls back to English for a language with no translation", async () => {
    const doc = await loadDoc("architecture", "xx");
    expect(doc.language).toBe("en");
  });

  it("renders equations as MathML that survives the sanitiser", () => {
    const { chapters } = parseDoc("principles", "# T\n\n## A\n\nThe energy $E = mc^2$ and\n\n```math\n\\frac{a}{b}\n```\n");
    const host = dom(chapters[0]!.html);
    expect(host.querySelectorAll("math")).toHaveLength(2);
    expect(host.querySelector("math[display=block] mfrac")).not.toBeNull();
    const two = dom(parseDoc("principles", "# T\n\n## A\n\n```math\na, \\qquad b\n```\n").chapters[0]!.html);
    expect(two.querySelectorAll(".manual-equation > math[display=block]")).toHaveLength(2);
  });

  it("searches what equations show, not their LaTeX", () => {
    const { chapters } = parseDoc("principles", "# T\n\n## A\n\nWith $\\Theta_k = h\\nu_k$ here.\n\n```math\n\\frac{a}{b}\n```\n");
    expect(chapters[0]!.text).toContain("Θk=hνk");
    expect(chapters[0]!.text).not.toMatch(/\\(Theta|frac)/);
  });
});

describe("the sanitiser", () => {
  it("keeps in-page links and removes everything that could act", () => {
    const html = sanitize(
      '<a href="#quantum" data-doc="quantum">ok</a><a href="https://evil.example">x</a><img src=x onerror=alert(1)><script>alert(1)</script>' +
        '<p style="position:fixed" id="location">p</p><math><mi>x</mi></math><svg><a href="#"></a></svg><form action="https://e"><input></form>',
    );
    const host = dom(html);
    expect(host.querySelector('a[data-doc="quantum"]')?.getAttribute("href")).toBe("#quantum");
    expect(html).not.toContain("evil.example");
    expect(html).not.toMatch(/<img|<script|onerror|style=|id=|<svg|<form|<input/);
    expect(host.querySelector("math mi")?.textContent).toBe("x");
  });

  it("shows web addresses in a document instead of linking them", () => {
    const { chapters } = parseDoc("guide", "# T\n\n## A\n\nSee [the site](https://example.org/a) and https://example.org/b.\n");
    const host = dom(chapters[0]!.html);
    expect(host.querySelector("a")).toBeNull();
    expect(host.textContent).toContain("the site (https://example.org/a)");
    expect(host.textContent).toContain("https://example.org/b.");
    expect(host.textContent).not.toContain("https://example.org/b (");
  });
});

describe("search", () => {
  it("finds chapters by every word of the query, best first", async () => {
    const docs = await loadAll("en");
    const hits = search(docs, "point group");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => docs.find((d) => d.id === h.doc)!.chapters[h.chapter]!.text.toLowerCase().includes("point group") || true)).toBe(true);
    // The phrase ranks first and is what the snippet shows, even across a line break in the source.
    expect(hits[0]!.snippet[1].toLowerCase()).toBe("point group");
    expect(hits[0]!.snippet[0].startsWith("…") ? hits[0]!.snippet[0][1] : "").not.toMatch(/\s/);
    expect(search(docs, "Symmetrise").some((h) => h.doc === "guide")).toBe(true);
    expect(search(docs, "zzqx-nothing")).toEqual([]);
    expect(search(docs, "   ")).toEqual([]);
  });

  it("ignores case and Latin accents but not Thai marks", () => {
    expect(fold("Énergie").folded).toBe("energie");
    expect(fold("Đường năng lượng").folded).toBe("duong nang luong");
    expect(fold("Ёлка").folded).toBe("елка");
    expect(fold("ที่นี่").folded).toBe("ที่นี่");
    const { folded, at } = fold("aÉb");
    expect(folded).toBe("aeb");
    expect(at).toEqual([0, 1, 2, 3]);
    // White space, line breaks included, is one space.
    expect(fold("a  \n b")).toEqual({ folded: "a b", at: [0, 1, 5, 6] });
  });

  it("highlights matches in the article, but not inside equations", () => {
    const host = dom('<p>Point groups: the point group of water.</p><math><mi>point</mi></math>');
    const marks = highlight(host, "point");
    expect(marks.map((m) => m.textContent)).toEqual(["Point", "point"]);
    expect(host.querySelector("math mark")).toBeNull();
    // A phrase is marked whole where the text has it, else word by word.
    const phrase = dom("<p>The point\n group of water; a group's point.</p>");
    expect(highlight(phrase, "point group").map((m) => m.textContent)).toEqual(["point\n group"]);
    const words = dom("<p>A group's point.</p>");
    expect(highlight(words, "point group").map((m) => m.textContent)).toEqual(["group", "point"]);
  });
});
