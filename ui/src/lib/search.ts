/** How text is compared in every search of the interface: names of elements, building blocks and commands, and the manual. */

/**
 * Text folded for matching: lower case, no accents on Latin and Cyrillic letters (so "energie" finds "énergie" and "ё"
 * matches "е"), wide and other forms of a character as the plain one ("Ｆｅ" as "fe"), with each folded character's
 * position in the original. Other scripts are kept as they are: a Thai vowel or tone mark changes the word.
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
    const cp = ch.codePointAt(0)!;
    let f = (cp < 0x80 ? ch : ch.normalize("NFKC")).toLowerCase();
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

/**
 * Letters of scripts written without spaces between words (Thai to Khmer, Chinese, Japanese; Korean, whose names of substances run
 * together). Ranges as in compute/mfcompute/data/library.py.
 */
const UNSPACED = /[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\u{20000}-\u{3ffff}]/u;

/**
 * The words of a text as the library's search compares them, a space before each; `words` in compute/mfcompute/data/library.py for the
 * desktop. Folded as above. A letter of a script without spaces is a word of its own, so what is typed is found wherever it stands in
 * a name: "酸" in "水杨酸".
 */
export function words(text: string): string {
  let out = "";
  let before = "";
  for (const ch of searchable(text)) {
    if (/\p{M}/u.test(ch)) {
      if (before) out += ch; // stays with its letter
      continue;
    }
    const kind = !/[\p{L}\p{N}]/u.test(ch) ? "" : UNSPACED.test(ch) ? "alone" : "spaced";
    if (kind) out += kind === "spaced" && before === "spaced" ? ch : ` ${ch}`;
    before = kind;
  }
  return out;
}

/** A name, or what is typed to find it, as `fold` compares them. A letter and its marks may be one character or several, as in text copied on a Mac. */
export const searchable = (text: string): string => fold(text.normalize("NFKC").trim()).folded;
