import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FRAGMENTS_3D } from "@/features/canvas/fragments3d";
import { emWidth, hyphenated, nameParts } from "@/lib/breaks";

/**
 * Long names in narrow places. The build palette shows three fragments side by side, 62 px of text
 * each at 11 px; "Cyclopropane", "ไซโคลเพนเทน" and most of their kind do not fit in one line. They go
 * on in the next one between the parts they are made of, never in the middle of one.
 */
const LOCALES = ["en", "th", "zh-Hans", "ja", "ko", "es", "fr", "de", "pt-BR", "ru", "vi", "id"];
const names = (locale: string): Record<string, string> =>
  JSON.parse(readFileSync(join(__dirname, "../../../ui/src/locales", locale, "common.json"), "utf8")).build.fragment;

describe("where a chemical name goes on in the next line", () => {
  it.each([
    ["Cyclopropane", ["Cyclo", "propane"]],
    ["Methoxycarbonyl", ["Methoxy", "carbonyl"]],
    ["Trifluormethyl", ["Trifluor", "methyl"]],
    ["Trifluorométhyle", ["Trifluoro", "méthyle"]],
    ["Phénylalanine", ["Phényl", "alanine"]],
    ["Asparaginsäure", ["Asparagin", "säure"]],
    ["Ácido glutâmico", ["Ácido glutâmico"]],
    ["Метоксикарбонил", ["Метокси", "карбонил"]],
    ["Аспарагиновая кислота", ["Аспара", "гиновая кислота"]],
    ["Sikloheksana", ["Siklo", "heksana"]],
    ["ไซโคลโพรเพน", ["ไซโคล", "โพรเพน"]],
    ["ไดเมทิลอะมิโน", ["ไดเมทิล", "อะมิโน"]],
    ["シクロヘキサン", ["シクロ", "ヘキサン"]],
    ["イソプロピル基", ["イソ", "プロピル基"]],
    ["사이클로펜테인", ["사이클로", "펜테인"]],
    ["트라이플루오로메틸기", ["트라이", "플루오로", "메틸기"]],
    // One part, or a word that only looks as if it had several.
    ["Benzene", ["Benzene"]],
    ["Methyl", ["Methyl"]],
    ["Asparagine", ["Asparagine"]],
    ["Bicyclo", ["Bicyclo"]],
    ["环己烷", ["环己烷"]],
  ])("%s", (name, parts) => {
    expect(nameParts(name)).toEqual(parts);
  });

  it.each(LOCALES)("leaves nothing out and no line too long in the build palette (%s)", (locale) => {
    const all = names(locale);
    for (const { key } of FRAGMENTS_3D) {
      const name = all[key]!;
      const parts = nameParts(name);
      expect(parts.join("")).toBe(name);
      const last = parts.length - 1;
      for (const [i, part] of parts.entries()) {
        // A line may also end at a space, after a hyphen, and before the Japanese word for a group.
        const words = part.split(/(?<=[ -])|(?=基$)/);
        for (const [k, word] of words.entries()) {
          const hyphen = hyphenated(name) && i < last && k === words.length - 1 ? "-" : "";
          expect.soft(emWidth(word.trim() + hyphen) * 11, `${name}: ${word}`).toBeLessThanOrEqual(66);
        }
      }
    }
  });
});

describe("how wide a text is", () => {
  // Drawn by Chromium in the interface's fonts, in ems.
  it.each([
    ["Iron", 1.89],
    ["ฟอสฟอรัส", 4.4],
    ["ヘリウム", 4.09],
    ["코페르니슘", 5],
    ["Иридий", 3.65],
    ["Nhôm", 2.71],
  ])("%s is about %f em", (text, drawn) => {
    expect(emWidth(text) / drawn).toBeGreaterThan(0.95);
    expect(emWidth(text) / drawn).toBeLessThan(1.2);
  });
});
