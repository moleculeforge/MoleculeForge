/**
 * Where a long chemical name may go on in the next line: between the parts it is made of
 * (cyclo|propane, трифтор|метил, ไซโคล|เพนเทน, シクロ|ペンタン). Hyphenation dictionaries know few such
 * names, not every web view brings any, and scripts written without spaces would break anywhere.
 */
const PARTS = [
  // Latin
  "[cs][iy](?:cl|kl)o",
  "dim[eé]th?[iy]l",
  "m[eé]t(?:h?ox[iy]|oksi)",
  "triflu[oó]ro?",
  "m[eé]th?[iy]l(?=sul)",
  "(?:ph[eé]n[iy]|feni)l",
  "tr[iy]pt[oó]",
  "na(?:phth?|ft)a",
  "carba",
  "(?:asparag|glutam)in(?=s)",
  // Cyrillic
  "цикло",
  "диметил",
  "метокси",
  "трифтор",
  "метил(?=с)",
  "фенил",
  "пири",
  "аспара(?=гино)",
  "глута(?=мино)",
  // Thai
  "ไซโคล",
  "ไดเมทิล",
  "เมทอกซี",
  "ไตรฟลูออโร",
  "เมทิล(?=ซัล)",
  "ฟีนิล",
  "กรด",
  // Japanese
  "シクロ",
  "ジメチル",
  "メトキシ",
  "トリ(?=フルオロ)",
  "フルオロ",
  "メチル(?=スル|チオ)",
  "フェニル",
  "イソ",
  "トリプト",
  "ヒドロ",
  "カルボ(?=キシ)",
  "カルバ",
  "イミダ",
  "アスパラ",
  "グルタ(?=ミン酸)",
  // Korean
  "사이클로",
  "다이메틸",
  "메톡시",
  "트라이",
  "플루오로",
  "메틸(?=[설싸])",
  "페닐",
  "아이소",
  "하이드",
  "아스파",
];

const LETTER = "[\\p{L}\\p{M}ー]";
/** One of them at the start of a word, or after another that is already marked. */
const PART = new RegExp(`(?<!${LETTER})(?:${PARTS.join("|")})(?=${LETTER}{2})`, "giu");

/** The name cut into the parts it is made of; joined, they are the name again. */
export function nameParts(name: string): string[] {
  let marked = name;
  for (let before: string | null = null; marked !== before; ) {
    before = marked;
    marked = marked.replace(PART, "$&\0");
  }
  return marked.split("\0");
}

/** Whether a word continued in the next line gets a hyphen, as in the Latin and Cyrillic scripts. */
export const hyphenated = (name: string) => /[\p{Script=Latin}\p{Script=Cyrillic}]/u.test(name) && !/[\p{Script=Thai}\p{Script=Katakana}\p{Script=Hangul}]/u.test(name);

/** About how wide a text is, in ems of the interface's font (seldom less than it is drawn): for fitting a text into a space it is too long for. */
export function emWidth(text: string): number {
  let width = 0;
  for (const c of text) {
    if (/\p{M}/u.test(c)) continue;
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー]/u.test(c)) width += 1.03;
    else if (/[mwMWшщжюмыфШЩЖЮМЫФ]/u.test(c)) width += 0.86;
    else if (/[fijlrtI.,:'’ -]/u.test(c)) width += 0.36;
    else if (/\p{Script=Thai}/u.test(c)) width += 0.62;
    else width += /\p{Lu}/u.test(c) ? 0.68 : 0.58;
  }
  return width;
}
