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
import { readPreference, writePreference } from "./preferences";

// Under some module loaders (Vitest's CommonJS interop) the default import arrives wrapped;
// i18next would then silently ignore the plugin and return raw ICU text.
const ICU = ((ICUModule as unknown as { default?: typeof ICUModule }).default ?? ICUModule) as typeof ICUModule;

/** The interface languages, each named in itself, in the order of those names. */
export const LOCALES = [
  { code: "id", label: "Bahasa Indonesia", dir: "ltr" },
  { code: "de", label: "Deutsch", dir: "ltr" },
  { code: "en", label: "English", dir: "ltr" },
  { code: "es", label: "Español", dir: "ltr" },
  { code: "fr", label: "Français", dir: "ltr" },
  { code: "pt-BR", label: "Português (Brasil)", dir: "ltr" },
  { code: "vi", label: "Tiếng Việt", dir: "ltr" },
  { code: "ru", label: "Русский", dir: "ltr" },
  { code: "th", label: "ไทย", dir: "ltr" },
  { code: "ja", label: "日本語", dir: "ltr" },
  { code: "zh-Hans", label: "简体中文", dir: "ltr" },
  { code: "ko", label: "한국어", dir: "ltr" },
] as const;
export type LocaleCode = (typeof LOCALES)[number]["code"];

const NAMESPACES = ["common", "elements", "issues"] as const;
const RTL = new Set(["ar", "he", "fa", "ur"]);

/** The bundled catalogues: English only. */
export const resources = {
  en: { common: enCommon, elements: enElements, issues: enIssues },
} as const;

// Every other catalogue becomes its own file, fetched the first time its language is used.
const CATALOGUES = import.meta.glob<{ default: Record<string, unknown> }>(["../locales/*/*.json", "!../locales/en/*.json"]);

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
      (err: unknown) => callback(err instanceof Error ? err : new Error(String(err)), false),
    );
  },
};

const CODES = new Set<string>(LOCALES.map((l) => l.code));

/** A supported locale (a Set lookup: "constructor" or "__proto__" never match, Q-10). */
function isLocale(value: string | null | undefined): value is LocaleCode {
  return typeof value === "string" && CODES.has(value);
}

/**
 * The supported locale for a browser language tag: the same tag, else the same language (de-AT is
 * German, pt-PT and pt are Brazilian Portuguese, in-ID is Indonesian under its old code). Chinese
 * maps to Simplified Chinese except where Traditional characters are written (Hant, TW, HK, MO),
 * whose readers are shown English rather than a script that is not theirs.
 */
export function matchLocale(tag: string): LocaleCode | null {
  const parts = tag.trim().toLowerCase().split(/[-_]/);
  const exact = LOCALES.find((l) => l.code.toLowerCase() === parts.join("-"));
  if (exact) return exact.code;
  const language = parts[0] === "in" ? "id" : parts[0];
  if (language === "zh") return parts.slice(1).some((p) => ["hant", "tw", "hk", "mo"].includes(p)) ? null : "zh-Hans";
  return LOCALES.find((l) => l.code.split("-")[0] === language)?.code ?? null;
}

export function initialLanguage(): LocaleCode {
  const saved = readPreference("locale");
  if (isLocale(saved)) return saved;
  const wanted = typeof navigator !== "undefined" ? [...(navigator.languages ?? []), navigator.language] : [];
  for (const tag of wanted) {
    const match = typeof tag === "string" ? matchLocale(tag) : null;
    if (match) return match;
  }
  return "en";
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
 * Locale-aware number formatting. ``fixed`` keeps trailing zeros so columns of measurements
 * line up (1.390 Å next to 1.351 Å); otherwise insignificant zeros are dropped.
 */
export function formatNumber(value: number, lng: string, maximumFractionDigits = 4, fixed = false): string {
  const abs = Math.abs(value);
  if (abs !== 0 && (abs < 1e-3 || abs >= 1e7)) {
    return new Intl.NumberFormat(lng, { notation: "scientific", maximumFractionDigits: 3 }).format(value);
  }
  return new Intl.NumberFormat(lng, { maximumFractionDigits, minimumFractionDigits: fixed ? maximumFractionDigits : 0 }).format(value);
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
