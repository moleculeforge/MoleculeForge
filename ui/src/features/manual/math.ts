/**
 * LaTeX equations to MathML, for the manual. The documents in docs/ write equations the way GitHub
 * renders them (```math blocks and $…$ in text); this turns the subset they use into MathML, which
 * every engine the app runs on draws natively (WebView2, WKWebView, WebKitGTK, and current Chrome,
 * Firefox and Safari), so no maths library or font has to be shipped.
 *
 * Covered: letters, numbers and operators; sub- and superscripts and primes; \frac, \sqrt (with an
 * optional index), \binom; sums, products and integrals with limits; accents (\hat, \bar, \vec, …);
 * \mathrm, \mathbf, \boldsymbol, \text, \operatorname; Greek letters; relations, arrows and spaces;
 * \left…\right and \big-sized delimiters; \overset and \underset. Anything else is shown as its
 * literal text, never interpreted, and reported to the caller so the tests can refuse it.
 */

const GREEK: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ϵ", varepsilon: "ε", zeta: "ζ", eta: "η", theta: "θ",
  vartheta: "ϑ", iota: "ι", kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", varpi: "ϖ", rho: "ρ",
  varrho: "ϱ", sigma: "σ", varsigma: "ς", tau: "τ", upsilon: "υ", phi: "ϕ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π", Sigma: "Σ", Upsilon: "Υ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
};

/** Ordinary symbols, drawn as identifiers. */
const IDENTIFIERS: Record<string, string> = {
  infty: "∞", partial: "∂", nabla: "∇", hbar: "ℏ", ell: "ℓ", emptyset: "∅", Re: "ℜ", Im: "ℑ", aleph: "ℵ",
  AA: "Å", degree: "°", angle: "∠", triangle: "△", square: "□",
};

/** Operators, relations, arrows and punctuation. */
const OPERATORS: Record<string, string> = {
  le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠", approx: "≈", sim: "∼", simeq: "≃", cong: "≅",
  equiv: "≡", propto: "∝", ll: "≪", gg: "≫", times: "×", cdot: "⋅", pm: "±", mp: "∓", div: "÷", ast: "∗",
  star: "⋆", circ: "∘", bullet: "∙", dagger: "†", otimes: "⊗", oplus: "⊕", wedge: "∧", vee: "∨", neg: "¬",
  to: "→", rightarrow: "→", leftarrow: "←", gets: "←", Rightarrow: "⇒", Leftarrow: "⇐", leftrightarrow: "↔",
  Leftrightarrow: "⇔", rightleftharpoons: "⇌", longrightarrow: "⟶", mapsto: "↦", uparrow: "↑", downarrow: "↓",
  in: "∈", notin: "∉", ni: "∋", subset: "⊂", subseteq: "⊆", supset: "⊃", cup: "∪", cap: "∩", setminus: "∖",
  forall: "∀", exists: "∃", perp: "⊥", parallel: "∥", mid: "∣", prime: "′",
  ldots: "…", cdots: "⋯", dots: "…", vdots: "⋮", ddots: "⋱",
};

/** Delimiters: drawn at their natural size unless \left, \right or \big… stretch them. */
const DELIMITERS: Record<string, string> = {
  "(": "(", ")": ")", "[": "[", "]": "]", "|": "|", "/": "/",
  "\\{": "{", "\\}": "}", "\\|": "‖", "\\langle": "⟨", "\\rangle": "⟩", "\\lvert": "|", "\\rvert": "|",
  "\\vert": "|", "\\lVert": "‖", "\\rVert": "‖", "\\Vert": "‖", "\\lfloor": "⌊", "\\rfloor": "⌋",
  "\\lceil": "⌈", "\\rceil": "⌉",
};

/** Large operators: ``limits`` puts the limits above and below in a displayed equation, as LaTeX does. */
const LARGE: Record<string, { char: string; limits: boolean }> = {
  sum: { char: "∑", limits: true }, prod: { char: "∏", limits: true }, coprod: { char: "∐", limits: true },
  bigcup: { char: "⋃", limits: true }, bigcap: { char: "⋂", limits: true },
  int: { char: "∫", limits: false }, iint: { char: "∬", limits: false }, iiint: { char: "∭", limits: false },
  oint: { char: "∮", limits: false },
};

/** Named functions, upright; those with ``true`` take their limits underneath in displays (lim, max…). */
const FUNCTIONS: Record<string, boolean> = {
  exp: false, ln: false, log: false, lg: false, sin: false, cos: false, tan: false, cot: false, sec: false,
  csc: false, sinh: false, cosh: false, tanh: false, coth: false, arcsin: false, arccos: false, arctan: false,
  arg: false, deg: false, dim: false, ker: false, hom: false, det: true, gcd: true, lim: true, liminf: true,
  limsup: true, max: true, min: true, sup: true, inf: true, Pr: true,
};

const SPACES: Record<string, string> = {
  ",": "0.1667em", thinspace: "0.1667em", ":": "0.2222em", ">": "0.2222em", medspace: "0.2222em",
  ";": "0.2778em", thickspace: "0.2778em", " ": "0.3333em", enspace: "0.5em", quad: "1em", qquad: "2em",
};

const ACCENTS: Record<string, { char: string; stretchy: boolean }> = {
  hat: { char: "^", stretchy: false }, widehat: { char: "^", stretchy: true }, check: { char: "ˇ", stretchy: false },
  tilde: { char: "~", stretchy: false }, widetilde: { char: "~", stretchy: true }, bar: { char: "¯", stretchy: false },
  overline: { char: "‾", stretchy: true }, vec: { char: "→", stretchy: false }, overrightarrow: { char: "→", stretchy: true },
  dot: { char: "˙", stretchy: false }, ddot: { char: "¨", stretchy: false }, breve: { char: "˘", stretchy: false },
  acute: { char: "´", stretchy: false }, grave: { char: "`", stretchy: false },
};

const BIG: Record<string, string> = {
  big: "1.2em", bigl: "1.2em", bigr: "1.2em", bigm: "1.2em", Big: "1.623em", Bigl: "1.623em", Bigr: "1.623em", Bigm: "1.623em",
  bigg: "2.047em", biggl: "2.047em", biggr: "2.047em", biggm: "2.047em", Bigg: "2.470em", Biggl: "2.470em", Biggr: "2.470em", Biggm: "2.470em",
};

/** Escaped characters: \% is a per cent sign, and so on. */
const ESCAPED: Record<string, string> = { "%": "%", "#": "#", "&": "&", $: "$", _: "_" };

/** Commands that only change spacing or style in ways MathML handles itself. */
const IGNORED = new Set(["displaystyle", "textstyle", "!", "nonumber", "notag"]);

/** An own key of a table (never one inherited from Object.prototype, such as "constructor"). */
const has = (table: object, key: string) => Object.prototype.hasOwnProperty.call(table, key);

type Tok =
  | { t: "cmd"; v: string }
  | { t: "raw"; cmd: string; v: string }
  | { t: "open" }
  | { t: "close" }
  | { t: "sub" }
  | { t: "sup" }
  | { t: "prime"; n: number }
  | { t: "num"; v: string }
  | { t: "char"; v: string };

/** Commands whose argument is text, read verbatim (spaces kept, no maths inside). */
const RAW_ARGUMENT = new Set(["text", "textrm", "textit", "textbf", "mbox", "operatorname", "hspace"]);

function escape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** The source in braces starting at ``start`` (which must be ``{``), and the index after the closing brace. */
function braced(src: string, start: number): [string, number] | null {
  if (src[start] !== "{") return null;
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === "\\") {
      i++;
      continue;
    }
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return [src.slice(start + 1, i), i + 1];
  }
  return null;
}

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
    } else if (c === "\\") {
      const name = /^[A-Za-z]+/.exec(src.slice(i + 1))?.[0];
      if (name) {
        i += 1 + name.length;
        if (RAW_ARGUMENT.has(name)) {
          let j = i;
          while (j < src.length && /\s/.test(src[j]!)) j++;
          const arg = braced(src, j);
          if (arg) {
            out.push({ t: "raw", cmd: name, v: arg[0] });
            i = arg[1];
            continue;
          }
        }
        out.push({ t: "cmd", v: name });
      } else if (i + 1 < src.length) {
        out.push({ t: "cmd", v: src[i + 1]! });
        i += 2;
      } else {
        out.push({ t: "char", v: "\\" });
        i++;
      }
    } else if (c === "{") {
      out.push({ t: "open" });
      i++;
    } else if (c === "}") {
      out.push({ t: "close" });
      i++;
    } else if (c === "_") {
      out.push({ t: "sub" });
      i++;
    } else if (c === "^") {
      out.push({ t: "sup" });
      i++;
    } else if (c === "'") {
      let n = 0;
      while (src[i] === "'") {
        n++;
        i++;
      }
      out.push({ t: "prime", n });
    } else if (/[0-9]/.test(c)) {
      const num = /^[0-9]+(?:\.[0-9]+)?/.exec(src.slice(i))![0];
      out.push({ t: "num", v: num });
      i += num.length;
    } else {
      const ch = String.fromCodePoint(src.codePointAt(i)!);
      out.push({ t: "char", v: ch });
      i += ch.length;
    }
  }
  return out;
}

const mi = (text: string, normal = false) => `<mi${normal ? ' mathvariant="normal"' : ""}>${escape(text)}</mi>`;
const mo = (text: string, attrs = "") => `<mo${attrs}>${escape(text)}</mo>`;
const mrow = (items: string[]) => (items.length === 1 ? items[0]! : `<mrow>${items.join("")}</mrow>`);
const space = (width: string) => `<mspace width="${width}"></mspace>`;
/**
 * A delimiter at its natural size, which LaTeX spaces as an ordinary symbol: MathML's operator
 * dictionary would put space around | and / between operands, as in (μν | λσ) or e^(−Θ / T).
 */
const ORDINARY = ' stretchy="false" lspace="0" rspace="0"';

/** Mathematical bold (upright) and bold italic forms of Latin letters, digits and Greek letters. */
function bold(text: string, italic: boolean): string {
  return [...text]
    .map((ch) => {
      const c = ch.codePointAt(0)!;
      if (c >= 0x41 && c <= 0x5a) return String.fromCodePoint((italic ? 0x1d468 : 0x1d400) + c - 0x41);
      if (c >= 0x61 && c <= 0x7a) return String.fromCodePoint((italic ? 0x1d482 : 0x1d41a) + c - 0x61);
      if (c >= 0x30 && c <= 0x39) return String.fromCodePoint(0x1d7ce + c - 0x30);
      if (c >= 0x391 && c <= 0x3a9) return String.fromCodePoint((italic ? 0x1d71c : 0x1d6a8) + c - 0x391);
      if (c >= 0x3b1 && c <= 0x3c9) return String.fromCodePoint((italic ? 0x1d736 : 0x1d6c2) + c - 0x3b1);
      return ch;
    })
    .join("");
}

interface Atom {
  node: string;
  /** Takes its limits above and below in a displayed equation (sums, lim, max…). */
  limits?: boolean;
  /** A named function: followed by a thin space unless an argument in parentheses follows. */
  fn?: boolean;
}

type Style = "normal" | "upright" | "bold" | "boldsymbol";

class Parser {
  private i = 0;

  constructor(
    private readonly toks: Tok[],
    private readonly display: boolean,
    private readonly unknown: Set<string>,
  ) {}

  /** Everything up to the end, a closing brace, \right or a token the caller stops at. */
  row(stop: (t: Tok) => boolean = () => false, style: Style = "normal"): string[] {
    const items: string[] = [];
    while (this.i < this.toks.length) {
      const t = this.toks[this.i]!;
      if (t.t === "close" || (t.t === "cmd" && t.v === "right") || stop(t)) break;
      items.push(...this.scripted(style));
    }
    return items;
  }

  parseAll(): string {
    const items: string[] = [];
    while (this.i < this.toks.length) {
      items.push(...this.row());
      const t = this.toks[this.i];
      if (t) {
        // A stray closing brace or \right: shown as written.
        this.i++;
        items.push(t.t === "close" ? mo("}") : this.literal("\\right"));
      }
    }
    return mrow(items.length ? items : ["<mrow></mrow>"]);
  }

  private literal(text: string): string {
    this.unknown.add(text);
    return `<mtext>${escape(text)}</mtext>`;
  }

  /** One atom with any sub- and superscripts; a function is followed by its space. */
  private scripted(style: Style): string[] {
    const base = this.atom(style);
    if (base === null) return [];
    // \sum\limits_… puts the limits underneath even in running text; \nolimits beside.
    let under = !!base.limits && this.display;
    const modifier = this.toks[this.i];
    if (modifier?.t === "cmd" && (modifier.v === "limits" || modifier.v === "nolimits")) {
      this.i++;
      under = modifier.v === "limits";
    }
    let sub: string | null = null;
    let sup: string | null = null;
    for (;;) {
      const t = this.toks[this.i];
      if (t?.t === "sub" && sub === null) {
        this.i++;
        sub = this.argument(style);
      } else if (t?.t === "sup" && sup === null) {
        this.i++;
        sup = this.argument(style);
      } else if (t?.t === "prime" && sup === null) {
        this.i++;
        const primes = mo("′".repeat(t.n));
        if (this.toks[this.i]?.t === "sup") {
          this.i++;
          sup = mrow([primes, this.argument(style)]);
        } else {
          sup = primes;
        }
      } else {
        break;
      }
    }
    let node = base.node;
    if (sub !== null || sup !== null) {
      if (sub !== null && sup !== null) node = under ? `<munderover>${node}${sub}${sup}</munderover>` : `<msubsup>${node}${sub}${sup}</msubsup>`;
      else if (sub !== null) node = under ? `<munder>${node}${sub}</munder>` : `<msub>${node}${sub}</msub>`;
      else node = under ? `<mover>${node}${sup}</mover>` : `<msup>${node}${sup}</msup>`;
    }
    if (base.fn) {
      const next = this.toks[this.i];
      const paren = next?.t === "char" && next.v === "(";
      const delimiter = next?.t === "cmd" && (next.v === "left" || has(BIG, next.v));
      if (!paren && !delimiter && next !== undefined && next.t !== "close") return [node, space("0.1667em")];
    }
    return [node];
  }

  /** A script or a command's argument: a {group}, or a single token (x_10 is x₁ followed by 0, as in LaTeX). */
  private argument(style: Style): string {
    const t = this.toks[this.i];
    if (t?.t === "num" && t.v.length > 1) {
      this.toks[this.i] = { t: "num", v: t.v.slice(1) };
      return `<mn>${escape(t.v[0]!)}</mn>`;
    }
    return this.atom(style)?.node ?? "<mrow></mrow>";
  }

  private group(style: Style): string {
    const items = this.row(() => false, style);
    if (this.toks[this.i]?.t === "close") this.i++;
    return mrow(items.length ? items : ["<mrow></mrow>"]);
  }

  /** A delimiter after \left, \right or \big: its character, or "" for the invisible ".". */
  private delimiter(): string | null {
    const t = this.toks[this.i];
    if (!t) return null;
    let key: string | null = null;
    if (t.t === "char") key = t.v === "." ? "." : t.v;
    else if (t.t === "cmd") key = `\\${t.v}`;
    if (key === ".") {
      this.i++;
      return "";
    }
    if (key !== null && has(DELIMITERS, key)) {
      this.i++;
      return DELIMITERS[key]!;
    }
    return null;
  }

  private letters(style: Style, first: string, merge = true): string {
    if (style === "bold" || style === "boldsymbol") return mi(bold(first, style === "boldsymbol"), style === "bold");
    if (style === "upright" && !merge) return mi(first, true);
    if (style === "upright") {
      // A run of letters is one upright name (\mathrm{LYP}).
      let run = first;
      for (let t = this.toks[this.i]; t?.t === "char" && /\p{L}/u.test(t.v); t = this.toks[this.i]) {
        run += t.v;
        this.i++;
      }
      return mi(run, true);
    }
    // Capital Greek letters are upright, as in LaTeX.
    return mi(first, /[Α-Ω]/.test(first));
  }

  private atom(style: Style): Atom | null {
    const t = this.toks[this.i];
    if (!t) return null;
    this.i++;
    switch (t.t) {
      case "open":
        return { node: this.group(style) };
      case "close":
        this.i--;
        return null;
      case "sub":
      case "sup":
        // A script with no base (_x at the start) attaches to an empty one.
        this.i--;
        return { node: "<mrow></mrow>" };
      case "prime":
        return { node: mo("′".repeat(t.n)) };
      case "num":
        return { node: `<mn>${escape(style === "bold" ? bold(t.v, false) : t.v)}</mn>` };
      case "raw":
        return this.raw(t.cmd, t.v);
      case "char": {
        if (/\p{L}/u.test(t.v)) return { node: this.letters(style, t.v) };
        if (has(DELIMITERS, t.v)) return { node: mo(t.v, ORDINARY) };
        const char = t.v === "-" ? "−" : t.v === "*" ? "∗" : t.v;
        return { node: mo(char) };
      }
      case "cmd":
        return this.command(t.v, style);
    }
  }

  private raw(cmd: string, text: string): Atom {
    if (cmd === "operatorname") return { node: mi(text.trim(), text.trim().length === 1), fn: true };
    if (cmd === "hspace") {
      const width = /^\s*(-?[0-9.]+)\s*(em|ex|pt|mu)\s*$/.exec(text);
      return { node: width ? space(width[2] === "mu" ? `${Number(width[1]) / 18}em` : `${width[1]}${width[2]}`) : this.literal(`\\hspace{${text}}`) };
    }
    // \text: spaces at either end are kept as space (a token element would trim them).
    const body = `<mtext>${escape(text.trim().replace(/\s+/g, " "))}</mtext>`;
    const items = [...(/^\s/.test(text) ? [space("0.3333em")] : []), body, ...(/\s$/.test(text) && text.trim() ? [space("0.3333em")] : [])];
    return { node: mrow(items) };
  }

  private command(name: string, style: Style): Atom {
    if (has(GREEK, name)) {
      const ch = GREEK[name]!;
      if (style === "bold" || style === "boldsymbol") return { node: mi(bold(ch, style === "boldsymbol"), style === "bold") };
      return { node: mi(ch, /[\u0391-\u03a9]/.test(ch) || style === "upright") };
    }
    if (has(IDENTIFIERS, name)) return { node: mi(IDENTIFIERS[name]!, name === "AA" || name === "degree") };
    if (has(OPERATORS, name)) return { node: mo(OPERATORS[name]!) };
    if (has(ESCAPED, name)) return { node: mo(ESCAPED[name]!) };
    if (has(DELIMITERS, `\\${name}`)) return { node: mo(DELIMITERS[`\\${name}`]!, ORDINARY) };
    if (has(SPACES, name)) return { node: space(SPACES[name]!) };
    if (has(LARGE, name)) return { node: mo(LARGE[name]!.char), limits: LARGE[name]!.limits };
    if (has(FUNCTIONS, name)) return { node: mi(name), limits: FUNCTIONS[name], fn: true };
    if (has(ACCENTS, name)) {
      const accent = ACCENTS[name]!;
      return { node: `<mover accent="true">${this.argument(style)}${mo(accent.char, accent.stretchy ? ' stretchy="true"' : ' stretchy="false"')}</mover>` };
    }
    if (has(BIG, name)) {
      const d = this.delimiter();
      if (d === null) return { node: this.literal(`\\${name}`) };
      const size = BIG[name]!;
      return { node: d ? mo(d, ` stretchy="true" symmetric="true" minsize="${size}" maxsize="${size}"`) : "<mrow></mrow>" };
    }
    if (IGNORED.has(name)) return { node: "<mrow></mrow>" };
    switch (name) {
      case "frac":
      case "dfrac":
      case "tfrac": {
        const num = this.argument(style);
        const den = this.argument(style);
        return { node: `<mfrac>${num}${den}</mfrac>` };
      }
      case "binom": {
        const n = this.argument(style);
        const k = this.argument(style);
        return { node: `<mrow>${mo("(")}<mfrac linethickness="0">${n}${k}</mfrac>${mo(")")}</mrow>` };
      }
      case "sqrt": {
        const t = this.toks[this.i];
        if (t?.t === "char" && t.v === "[") {
          this.i++;
          const index = this.row((x) => x.t === "char" && x.v === "]", style);
          if (this.toks[this.i]?.t === "char") this.i++;
          const radicand = this.argument(style);
          return { node: `<mroot>${radicand}${mrow(index.length ? index : ["<mrow></mrow>"])}</mroot>` };
        }
        return { node: `<msqrt>${this.argument(style)}</msqrt>` };
      }
      case "overset":
      case "stackrel": {
        const over = this.argument(style);
        return { node: `<mover>${this.argument(style)}${over}</mover>` };
      }
      case "underset": {
        const under = this.argument(style);
        return { node: `<munder>${this.argument(style)}${under}</munder>` };
      }
      case "mathrm":
      case "rm":
        return { node: this.styled("upright") };
      case "mathbf":
        return { node: this.styled("bold") };
      case "boldsymbol":
      case "bm":
        return { node: this.styled("boldsymbol") };
      case "mathit":
        return { node: this.styled("normal") };
      case "left": {
        const open = this.delimiter();
        if (open === null) return { node: this.literal("\\left") };
        const body = this.row(() => false, style);
        let close = "";
        if (this.toks[this.i]?.t === "cmd" && (this.toks[this.i] as { v: string }).v === "right") {
          this.i++;
          close = this.delimiter() ?? "";
        }
        const fence = (d: string, form: string) => (d ? mo(d, ` fence="true" stretchy="true" form="${form}"`) : "");
        return { node: `<mrow>${fence(open, "prefix")}${body.join("")}${fence(close, "postfix")}</mrow>` };
      }
      case "middle": {
        const d = this.delimiter();
        return { node: d ? mo(d, ' stretchy="true"') : "<mrow></mrow>" };
      }
      default:
        return { node: this.literal(`\\${name}`) };
    }
  }

  /** The argument of a style command (\mathrm{…}, \mathbf{…}), drawn in that style. */
  private styled(style: Style): string {
    const t = this.toks[this.i];
    if (t?.t === "open") {
      this.i++;
      return this.group(style);
    }
    // Without braces the style applies to one token only.
    if (t?.t === "char" && /\p{L}/u.test(t.v)) {
      this.i++;
      return this.letters(style, t.v, false);
    }
    return this.atom(style)?.node ?? "<mrow></mrow>";
  }
}

/**
 * The equations of a display, split where the source separates them with \\qquad outside any braces
 * or \\left…\\right pair, so that each can be drawn on its own and they wrap on a narrow screen.
 */
export function splitEquations(source: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    if (c === "{") depth++;
    else if (c === "}") depth = Math.max(0, depth - 1);
    else if (c === "\\") {
      const name = /^[A-Za-z]+/.exec(source.slice(i + 1))?.[0];
      if (!name) {
        i++; // \{, \}, \, and the like
        continue;
      }
      if (name === "left") depth++;
      else if (name === "right") depth = Math.max(0, depth - 1);
      else if (name === "qquad" && depth === 0) {
        parts.push(source.slice(start, i));
        start = i + 1 + name.length;
      }
      i += name.length;
    }
  }
  parts.push(source.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

/**
 * MathML for a LaTeX equation: ``display`` for an equation on its own line. Commands outside the
 * supported subset are added to ``unknown`` (if given) and shown literally.
 */
export function latexToMathML(source: string, display: boolean, unknown: Set<string> = new Set()): string {
  const body = new Parser(tokenize(source), display, unknown).parseAll();
  return `<math${display ? ' display="block"' : ""}>${body}</math>`;
}
