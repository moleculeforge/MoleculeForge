/** The server's few texts (mail, the certificate page) live with the interface's translations. */
import { readFileSync } from "node:fs";

export type Language = "TH" | "EN";
const load = (file: string) => JSON.parse(readFileSync(new URL(`../../ui/src/locales/${file}/server.json`, import.meta.url), "utf8")) as Record<string, Record<string, string>>;
const TEXTS: Record<Language, Record<string, Record<string, string>>> = { TH: load("th"), EN: load("en") };

export function text(lang: Language, section: "mail" | "verify", key: string, params: Record<string, string> = {}): string {
  const template = TEXTS[lang][section]?.[key];
  if (template === undefined) throw new Error(`no text ${section}.${key}`);
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => params[name] ?? whole);
}
