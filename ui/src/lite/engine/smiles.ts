/**
 * A SMILES text taken apart: its atoms and bonds with the place of each in the text. It tells what RDKit's WebAssembly build
 * does not (which atoms stand in brackets, in what order a centre's label counts its neighbours), and it lets bonds and
 * charges be changed with all else, stereochemistry included, left as written.
 */

export interface SmilesAtom {
  token: number;
  /** As written: in lower case for an aromatic atom. */
  symbol: string;
  bracket: boolean;
  isotope: string;
  /** "@", "@@", "@SP1" or "". */
  label: string;
  /** Those stated in the brackets. */
  hydrogens: number;
  charge: number;
  map: string;
  /** Its neighbours in the order its label counts them, -1 for a hydrogen in the brackets. */
  neighbours: number[];
}

export interface SmilesBond {
  /** The donor, where the bond is dative. */
  a: number;
  b: number;
  /** "" where none is written; a dative bond's is "->". */
  symbol: string;
  /** Where the symbol stands or would stand: before the second atom, or before each of a ring closure's digits. */
  places: number[];
  /** The digits of a ring closure. */
  digits: number[];
}

export interface Smiles {
  tokens: string[];
  atoms: SmilesAtom[];
  bonds: SmilesBond[];
}

const TOKEN = /\[[^\]]*\]|Cl|Br|[BCNOPSFIbcnops*]|->|<-|[-=#$:~/\\]|%\(\d+\)|%\d\d|\d|[().]/y;
const BRACKET = /^\[(\d*)(\*|#\d+|[A-Z][a-z]?|se|as|te|si|[bcnops])(@@|@(?:TH|AL|SP|TB|OH)\d+|@)?(?:H(\d*))?([+-]\d+|\++|-+)?(:\d+)?\]$/;

/** Letters of the Cyrillic and Greek alphabets, and the Latin ones that they look like (as in lookalikes.py). */
const LOOKALIKES = "АВСЕНІЈКМОРЅТУХасеһіјорѕухΑΒΕΖΗΙΚΜΝΟΡΤΥΧο";
const LATIN = "ABCEHIJKMOPSTYXacehijopsyxABEZHIKMNOPTYXo";

/**
 * A SMILES, as typed or pasted, in the Latin letters and plain signs that it is made of; null if anything else is left. RDKit
 * takes the first letter of another script for the end of the text, which makes ethane of ethanol typed with a Cyrillic O.
 */
export function plainSmiles(text: string): string | null {
  const plain = text
    .normalize("NFKC")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, "")
    .replace(/[^!-~]/g, (c) => LATIN[LOOKALIKES.indexOf(c)] ?? c)
    .replace(/^["'“”„‘’«»]+|["'“”„‘’«»]+$/g, "");
  return /^[!-~]+$/.test(plain) ? plain : null;
}

function chargeOf(text = ""): number {
  const sign = text.startsWith("-") ? -1 : 1;
  return /\d/.test(text) ? Number(text) : sign * text.length;
}

/** Null for a text this reader does not know (RDKit then has the last word on it). */
export function readSmiles(text: string): Smiles | null {
  const tokens: string[] = [];
  const atoms: SmilesAtom[] = [];
  const bonds: SmilesBond[] = [];
  const open = new Map<number, { atom: number; place: number; symbol: string; tokens: [number, number] }>();
  const branches: number[] = [];
  let here = -1;
  let symbol = "";
  for (let at = 0; at < text.length; ) {
    TOKEN.lastIndex = at;
    const token = TOKEN.exec(text)?.[0];
    if (!token) return null;
    at += token.length;
    if (token === "(" || token === ")" || token === ".") {
      if (token === "(") branches.push(here);
      else here = token === "." ? -1 : (branches.pop() ?? -1);
      tokens.push(token);
    } else if (/^[-<=#$:~/\\]/.test(token)) {
      symbol = token;
    } else if (/^[%\d]/.test(token)) {
      if (here < 0) return null;
      const digit = Number(token.replace(/[%()]/g, ""));
      const end = { atom: here, place: atoms[here]!.neighbours.push(-1) - 1, symbol, tokens: [tokens.length, tokens.length + 1] as [number, number] };
      tokens.push(symbol, token);
      symbol = "";
      const other = open.get(digit);
      if (!other) {
        open.set(digit, end);
        continue;
      }
      open.delete(digit);
      atoms[here]!.neighbours[end.place] = other.atom;
      atoms[other.atom]!.neighbours[other.place] = here;
      const from = other.symbol ? other : end; // a dative bond's arrow starts at the atom it stands beside
      const to = from === other ? end : other;
      const [a, b] = from.symbol === "<-" ? [to, from] : from.symbol === "->" ? [from, to] : [other, end];
      bonds.push({ a: a.atom, b: b.atom, symbol: from.symbol === "<-" ? "->" : from.symbol, places: [other.tokens[0], end.tokens[0]], digits: [other.tokens[1], end.tokens[1]] });
    } else {
      const parts = token.startsWith("[") ? BRACKET.exec(token) : null;
      if (token.startsWith("[") && !parts) return null;
      const i = atoms.length;
      const hydrogens = parts?.[4] === undefined ? 0 : Number(parts[4] || 1);
      const neighbours: number[] = [];
      if (here >= 0) {
        const [a, b] = symbol === "<-" ? [i, here] : [here, i];
        bonds.push({ a, b, symbol: symbol === "<-" ? "->" : symbol, places: [tokens.length], digits: [] });
        tokens.push(symbol);
        atoms[here]!.neighbours.push(i);
        neighbours.push(here);
      }
      symbol = "";
      neighbours.push(...new Array<number>(hydrogens).fill(-1));
      atoms.push({
        token: tokens.length, symbol: parts?.[2] ?? token, bracket: parts !== null, isotope: parts?.[1] ?? "", label: parts?.[3] ?? "", hydrogens,
        charge: chargeOf(parts?.[5]), map: parts?.[6] ?? "", neighbours,
      });
      tokens.push(token);
      here = i;
    }
  }
  return open.size || symbol ? null : { tokens, atoms, bonds };
}

/** Whether an atom is written as an aromatic one. */
export const isAromatic = (atom: SmilesAtom) => /^[a-z]/.test(atom.symbol);

/** An atom as text, in brackets. */
export function bracketed(atom: SmilesAtom): string {
  const hydrogens = atom.hydrogens ? `H${atom.hydrogens > 1 ? atom.hydrogens : ""}` : "";
  const charge = atom.charge ? `${atom.charge > 0 ? "+" : "-"}${Math.abs(atom.charge) > 1 ? Math.abs(atom.charge) : ""}` : "";
  return `[${atom.isotope}${atom.symbol}${atom.label}${hydrogens}${charge}${atom.map}]`;
}

/** The text without some of its bonds. RDKit reads no dot within a branch, so what hangs on such a bond goes to the end. */
export function without(smiles: Smiles, gone: SmilesBond[]): string {
  const tokens = [...smiles.tokens];
  if (gone.length) { // each ring its own number: a part that moves may hold one end of a ring only
    smiles.bonds.filter((b) => b.digits.length).forEach((b, k) => {
      for (const digit of b.digits) tokens[digit] = k < 9 ? String(k + 1) : k < 99 ? `%${k + 1}` : `%(${k + 1})`;
    });
  }
  for (const bond of gone) for (const k of bond.digits.length ? [...bond.places, ...bond.digits] : bond.places) tokens[k] = "";
  const chain = gone.filter((b) => !b.digits.length).map((b) => b.places[0]!).sort((p, q) => q - p);
  for (const from of chain) {
    let depth = 0;
    let to = from;
    for (; to < tokens.length; to++) {
      if (tokens[to] === "(") depth += 1;
      else if (tokens[to] === ")" && --depth < 0) break;
      else if (tokens[to] === "." && !depth) break;
    }
    const part = tokens.splice(from, to - from);
    if (tokens[from - 1] === "(" && tokens[from] === ")") tokens.splice(from - 1, 2);
    tokens.push(".", ...part);
  }
  return tokens.join("");
}
