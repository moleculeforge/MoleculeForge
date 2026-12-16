/**
 * The interface languages and how a browser's language is matched to one. Dependency-free on purpose:
 * the start-up error screen (boot-guard.ts) uses it before, and even without, the rest of the app.
 */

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

const CODES = new Set<string>(LOCALES.map((l) => l.code));

/** A supported locale (a Set lookup: "constructor" or "__proto__" never match, Q-10). */
export function isLocale(value: unknown): value is LocaleCode {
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

/** The language to show: the one the person chose (`saved`), else the first of the browser's they can be shown, else English. */
export function preferredLocale(saved: unknown, wanted: readonly unknown[]): LocaleCode {
  if (isLocale(saved)) return saved;
  for (const tag of wanted) {
    const match = typeof tag === "string" ? matchLocale(tag) : null;
    if (match) return match;
  }
  return "en";
}

/** The browser's languages, most wanted first (none outside a browser). */
export function browserLanguages(): unknown[] {
  return typeof navigator !== "undefined" ? [...(navigator.languages ?? []), navigator.language] : [];
}
