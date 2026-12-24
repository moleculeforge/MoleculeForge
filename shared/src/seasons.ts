/** Seasons are calendar months, and days begin at midnight, in Asia/Bangkok (UTC+7, no daylight saving). */
import type { Catalog, CatalogEntry } from "./catalog.ts";

export const BANGKOK_OFFSET_MS = 7 * 3_600_000;

const local = (ms: number) => new Date(ms + BANGKOK_OFFSET_MS);
const pad = (n: number) => String(n).padStart(2, "0");

/** "YYYY-MM" of the season an instant belongs to. */
export const seasonCodeAt = (ms: number): string => `${local(ms).getUTCFullYear()}-${pad(local(ms).getUTCMonth() + 1)}`;
/** "YYYY-MM-DD" in Bangkok. */
export const dayCodeAt = (ms: number): string => `${seasonCodeAt(ms)}-${pad(local(ms).getUTCDate())}`;

const parse = (code: string): [number, number] => {
  const match = /^(\d{4})-(\d{2})$/.exec(code);
  if (!match) throw new RangeError(`not a season code: ${code}`);
  return [Number(match[1]), Number(match[2])];
};
/** First instant of a season and of the one after it. */
export function seasonBounds(code: string): { startsAt: number; endsAt: number } {
  const [year, month] = parse(code);
  return { startsAt: Date.UTC(year, month - 1, 1) - BANGKOK_OFFSET_MS, endsAt: Date.UTC(year, month, 1) - BANGKOK_OFFSET_MS };
}
export const nextSeasonCode = (code: string): string => seasonCodeAt(seasonBounds(code).endsAt);
export const previousSeasonCode = (code: string): string => seasonCodeAt(seasonBounds(code).startsAt - 1);
export const nextDayAt = (ms: number): number => {
  const d = local(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - BANGKOK_OFFSET_MS;
};

const THEMES: readonly (readonly [th: string, en: string])[] = [
  ["ผลึกเหมันต์", "Winter Crystals"], ["สารแห่งหัวใจ", "Molecules of the Heart"], ["ฤดูของกลิ่นหอม", "Season of Scents"],
  ["สงกรานต์แห่งสายน้ำ", "Songkran Waters"], ["สวนสมุนไพร", "The Herb Garden"], ["มหาสมุทรและเกลือ", "Oceans and Salts"],
  ["ฝนแรกของห้องแล็บ", "First Rain at the Lab"], ["แสงในความมืด", "Light in the Dark"], ["ครัวของนักเคมี", "The Chemist's Kitchen"],
  ["ยาจากธรรมชาติ", "Medicines from Nature"], ["โคมลอยเหนือเมฆ", "Lanterns above the Clouds"], ["ดาวและบรรยากาศ", "Stars and Atmospheres"],
];
export function seasonTheme(code: string): { th: string; en: string } {
  const [th, en] = THEMES[parse(code)[1] - 1]!;
  return { th, en };
}

/** Until a champion has chosen, the calendar features a well-known molecule of middling difficulty. */
export function calendarFeatured(catalog: Catalog, code: string): CatalogEntry {
  const pool = catalog.entries.filter((e) => e.benchmark && e.band >= 3 && e.band <= 7);
  const [year, month] = parse(code);
  return pool[((year * 12 + month) * 7) % pool.length]!;
}
