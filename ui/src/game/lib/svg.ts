/** Helpers for pictures that are built as text. */

/** Characters that XML does not allow at all: controls, lone surrogates and the two non-characters. */
const forbidden = (c: string): boolean => {
  const code = c.codePointAt(0)!;
  return (code < 0x20 && code !== 9 && code !== 10 && code !== 13) || (code >= 0xd800 && code <= 0xdfff) || code === 0xfffe || code === 0xffff;
};
/** Anything a person typed goes through here before it becomes part of a picture. */
export const escapeXml = (text: string): string => [...text].filter((c) => !forbidden(c)).map((c) => (/[&<>"']/.test(c) ? `&#${c.charCodeAt(0)};` : c)).join("");

export const svgUrl = (markup: string): string => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;

/** Roughly how wide a text is in units of its font size. Thai vowels and tone marks above and below take no room. */
export function textWidth(text: string): number {
  let width = 0;
  for (const c of text) width += /[\u0e31\u0e34-\u0e3a\u0e47-\u0e4e]|\p{M}/u.test(c) ? 0 : /[ilI.,:;'|!\s()[\]]/.test(c) ? 0.32 : /[mwMW@%]/.test(c) ? 0.9 : /\p{Lu}|\p{N}/u.test(c) ? 0.66 : 0.6;
  return width;
}
/** The letter that stands for a name. Thai writes some vowels before the consonant they follow; the consonant is the initial. */
export const monogram = (name: string): string => [...name].find((c) => /[\p{L}\p{N}]/u.test(c) && !/[\u0e40-\u0e44]/.test(c))?.toUpperCase() ?? "?";
/** The largest size up to `size` at which the text fits. */
export const fitSize = (text: string, room: number, size: number): number => Math.floor(Math.min(size, room / Math.max(0.1, textWidth(text))));

/** Break a text into lines. Thai has no spaces between words, so the browser's own segmenter finds them. */
export function wrapText(text: string, room: number, size: number, lang: string): string[] {
  const words = typeof Intl.Segmenter === "function" ? [...new Intl.Segmenter(lang, { granularity: "word" }).segment(text)].map((s) => s.segment) : text.split(/(?<=\s)/);
  const lines = [""];
  for (const word of words) {
    const line = lines.at(-1)! + word;
    if (textWidth(line.trimEnd()) * size > room && lines.at(-1)!.trim()) lines.push(word.trimStart());
    else lines[lines.length - 1] = line;
  }
  return lines.map((l) => l.trim());
}
