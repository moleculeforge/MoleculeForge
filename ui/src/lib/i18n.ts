/**
 * Internationalisation: i18next + ICU MessageFormat (plurals, select/gender, number formatting,
 * word order). All user-facing strings live in src/locales/<lng>/*.json. English, the fallback, is
 * bundled; every other language is loaded when it is chosen, so each user downloads only their own.
 */
import i18next, { type BackendModule, type ReadCallback } from "i18next";
import ICUModule from "i18next-icu";
import { initReactI18next } from "react-i18next";
import enCommon from "@/locales/en/common.json";
import enElements from "@/locales/en/elements.json";
import enIssues from "@/locales/en/issues.json";
import { browserLanguages, LOCALES, type LocaleCode, preferredLocale } from "./locales";
import { readPreference, writePreference } from "./preferences";

export { LOCALES, type LocaleCode, matchLocale } from "./locales";

// Under some module loaders (Vitest's CommonJS interop) the default import arrives wrapped;
// i18next would then silently ignore the plugin and return raw ICU text.
const ICU = ((ICUModule as unknown as { default?: typeof ICUModule }).default ?? ICUModule) as typeof ICUModule;

const NAMESPACES = ["common", "elements", "issues"] as const;
const RTL = new Set(["ar", "he", "fa", "ur"]);

/** The bundled catalogues: English only. */
export const resources = {
  en: { common: enCommon, elements: enElements, issues: enIssues },
} as const;

// Every other catalogue becomes its own file, fetched the first time its language is used. The game server's texts
// (server.json: e-mails and certificate pages) are written by the server and stay out of the app.
const CATALOGUES = import.meta.glob<{ default: Record<string, unknown> }>(["../locales/*/*.json", "!../locales/en/*.json", "!../locales/*/server.json"]);

/** Loads a language's catalogues on demand (i18next calls it when a language is first used). */
const lazyCatalogues: BackendModule = {
  type: "backend",
  init: () => undefined,
  read(language: string, namespace: string, callback: ReadCallback) {
    const load = CATALOGUES[`../locales/${language}/${namespace}.json`];
    if (!load) {
      callback(null, {});
      return;
    }
    load().then(
      (module) => callback(null, module.default),
      // "true": i18next asks up to five more times, over eleven seconds, before the reader is left with English.
      (err: unknown) => callback(err instanceof Error ? err : new Error(String(err)), true),
    );
  },
};

export function initialLanguage(): LocaleCode {
  return preferredLocale(readPreference("locale"), browserLanguages());
}

export function applyDirection(lng: string): void {
  const dir = RTL.has(lng.slice(0, 2)) ? "rtl" : "ltr";
  document.documentElement.lang = lng;
  document.documentElement.dir = dir;
}

export async function initI18n(): Promise<typeof i18next> {
  const lng = initialLanguage();
  await i18next
    .use(lazyCatalogues)
    .use(ICU)
    .use(initReactI18next)
    .init({
      resources,
      // English is bundled; other languages come from lazyCatalogues.
      partialBundledLanguages: true,
      lng,
      fallbackLng: "en",
      supportedLngs: LOCALES.map((l) => l.code),
      // Load "pt-BR", not "pt-BR" and then "pt": only whole codes have catalogues.
      load: "currentOnly",
      ns: [...NAMESPACES],
      defaultNS: "common",
      interpolation: { escapeValue: false },
      returnNull: false,
      // A message that cannot be formatted (an engine sent too few parameters with a warning or an
      // error) shows the English text given as its defaultValue, never raw ICU syntax.
      i18nFormat: {
        parseErrorHandler: (_err: Error, _key: string, res: string, options?: { defaultValue?: unknown }) =>
          typeof options?.defaultValue === "string" ? options.defaultValue : res,
      },
    });
  applyDirection(lng);
  return i18next;
}

export async function changeLanguage(lng: LocaleCode): Promise<void> {
  writePreference("locale", lng);
  await i18next.changeLanguage(lng);
  applyDirection(lng);
}

/**
 * Locale-aware number formatting. ``fixed`` keeps the decimals so columns of measurements line up
 * (1.390 Å next to 1.351 Å) and a value too small for them reads as zero (the dipole moment of methane is
 * 0.0000 D, not the 4.658 × 10⁻⁷ D a computer's rounding leaves); otherwise insignificant zeros are dropped
 * and a small value is written with an exponent. Nothing is written as minus zero.
 */
export function formatNumber(value: number, lng: string, maximumFractionDigits = 4, fixed = false): string {
  const abs = Math.abs(value);
  if (abs >= 1e7 || (!fixed && abs !== 0 && abs < 1e-3)) {
    return new Intl.NumberFormat(lng, { notation: "scientific", maximumFractionDigits: 3 }).format(value);
  }
  const shown = abs * 10 ** maximumFractionDigits < 0.5 ? 0 : value;
  return new Intl.NumberFormat(lng, { maximumFractionDigits, minimumFractionDigits: fixed ? maximumFractionDigits : 0 }).format(shown);
}

/** A share (0.9893) as a percentage with the language's own sign and spacing: 98.93%, in French 98,93 %. */
export function formatPercent(share: number, lng: string, maximumFractionDigits = 0): string {
  return new Intl.NumberFormat(lng, { style: "percent", maximumFractionDigits }).format(share);
}

/** Lengths of time a half-life is given in, longest first (a year of 365.2425 days, as in scripts/build_elements.py). */
const TIME_UNITS: [number, string][] = [[31556952, "year"], [86400, "day"], [3600, "hour"], [60, "minute"], [1, "second"], [1e-3, "millisecond"]];

/**
 * A length of time in the unit that suits it, with the language's name for the unit: 5,700 years, 6.01 hours,
 * 1.248 × 10⁹ years; below a millisecond in seconds.
 */
export function formatDuration(seconds: number, lng: string): string {
  const [size, unit] = TIME_UNITS.find(([s]) => seconds >= s) ?? [1, "second"];
  const value = seconds / size;
  const format = new Intl.NumberFormat(lng, { style: "unit", unit, unitDisplay: "long", maximumSignificantDigits: 4 });
  if (value >= 1e-3 && value < 1e6) return format.format(value);
  const [mantissa, exponent] = value.toExponential(3).split("e").map(Number) as [number, number];
  const power = String(exponent).replace(/[-\d]/g, (c) => (c === "-" ? "⁻" : "⁰¹²³⁴⁵⁶⁷⁸⁹"[Number(c)]!));
  let written = `${new Intl.NumberFormat(lng, { maximumFractionDigits: 3 }).format(mantissa)}\u00a0×\u00a010${power}`;
  // Around it the unit's name, in the form that goes with a number of this size.
  return format
    .formatToParts(value)
    .map((part) => {
      if (!["integer", "group", "decimal", "fraction"].includes(part.type)) return part.value;
      const once = written;
      written = "";
      return once;
    })
    .join("");
}

/**
 * A number to be edited: `digits` decimals with the language's decimal mark, never grouped or in scientific
 * notation, so that readDecimal takes it back as it is.
 */
export function formatDecimal(value: number, lng: string, digits: number): string {
  try {
    return new Intl.NumberFormat(lng, { useGrouping: false, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
  } catch {
    return value.toFixed(digits);
  }
}

/**
 * A number to be edited as it is: the language's decimal mark and at most 10 decimals, never grouped or in
 * scientific notation, so that readDecimal takes it back (-0 is written 0).
 */
export function formatPlain(value: number, lng: string): string {
  try {
    return new Intl.NumberFormat(lng, { useGrouping: false, maximumFractionDigits: 10 }).format(value + 0);
  } catch {
    return String(value + 0);
  }
}

/**
 * A number as people type it, or NaN: digits with a decimal comma or point, after a hyphen or minus sign (−). Input
 * methods' full-width forms (－１．５) count as their ASCII ones; grouping, exponents and anything else do not.
 */
export function readDecimal(text: string): number {
  const s = typed(text);
  if (!/^[-+]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(s)) return NaN;
  return Number(s.replace(",", "."));
}

/** Typed text as readDecimal reads it: full-width forms folded, spaces trimmed, minus signs as hyphens. */
const typed = (text: string) => text.normalize("NFKC").trim().replace(/[‐‑−]/g, "-");

/**
 * What `text` may mean as a number in language `lng`: readDecimal's reading, and also the whole number it would be
 * where its mark is the language's thousands separator before three digits ("1,000" in English, "1.000" in German),
 * which a person may type for 1000. A field that knows the numbers it takes keeps the one reading it allows and
 * refuses the text when it allows both, rather than guess; none for text that is no number.
 */
export function readDecimalReadings(text: string, lng: string): number[] {
  const value = readDecimal(text);
  if (Number.isNaN(value)) return [];
  const grouped = /^([-+]?)([1-9]\d{0,2})([.,])(\d{3})$/.exec(typed(text));
  if (!grouped || grouped[3] !== groupMark(lng) || grouped[3] === decimalMark(lng)) return [value];
  return [value, Number(`${grouped[1]}${grouped[2]}${grouped[4]}`)];
}

/** The language's thousands separator ("," in English, "." in German, a space in French). */
function groupMark(lng: string): string {
  try {
    return new Intl.NumberFormat(lng).formatToParts(10_000_000).find((p) => p.type === "group")?.value ?? ",";
  } catch {
    return ",";
  }
}

/**
 * Already formatted numbers as a list. Where the decimal mark is a comma, a comma between the
 * numbers would be ambiguous ("0,12, 0,34"), so those languages separate them with semicolons.
 */
export function formatNumberList(values: string[], lng: string): string {
  return values.join(decimalMark(lng) === "," ? "; " : ", ");
}

/** The language's decimal mark, "." for an unknown language tag. */
export function decimalMark(lng: string): string {
  try {
    return new Intl.NumberFormat(lng).formatToParts(1.5).find((p) => p.type === "decimal")?.value ?? ".";
  } catch {
    return ".";
  }
}

/**
 * An element name used as a word inside a sentence ("Click empty space to place carbon").
 * Element names are common nouns: lower case in running text in every interface language except
 * German, which capitalises every noun. Scripts without letter case (Thai, CJK) are unchanged.
 */
export function nameInSentence(name: string, lng: string): string {
  if (lng.split("-")[0] === "de") return name;
  try {
    return name.toLocaleLowerCase(lng);
  } catch {
    return name.toLowerCase();
  }
}

/**
 * Translated sentences shown as one paragraph: a space between them, except after a full-width
 * full stop, exclamation or question mark (Chinese and Japanese leave no space after 。！？).
 */
export function joinSentences(...sentences: string[]): string {
  return sentences.filter(Boolean).reduce((text, s) => (!text ? s : /[。！？]$/.test(text) ? text + s : `${text} ${s}`), "");
}
