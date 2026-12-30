/** The documents a chemist can take away: ID card, certificates and transcript. The drawing code is loaded when it is needed. */
import type { TFunction } from "i18next";
import { formatNumber } from "@/lib/i18n";
import type { CodexState, EarnedReward, GameTheme, Profile } from "@shared/api.ts";
import type { CatalogEntry } from "@shared/catalog.ts";
import { mastery, type Mastery } from "@shared/mastery.ts";
import { laureateStars, type MedalCode } from "@shared/rewards.ts";
import type { IdCardFacts } from "../cards/idCard";
import { catalog, nameOf, structureOf } from "../lib/chem";

export const builtEntries = (codex: CodexState | null): CatalogEntry[] => codex?.cards.flatMap((c) => (c.key && catalog.get(c.key)) || []) ?? [];

/** "13 of 16", and once there are enough of a kind, how many there are. */
export const masteryText = ({ found, goal }: Mastery, t: TFunction): string => t(found < goal ? "game:mastery.value" : "game:mastery.full", { found, goal });

const month = (code: string, lang: string) => new Date(`${code}-15T00:00:00Z`).toLocaleDateString(lang, { month: "long", year: "numeric" });
const day = (iso: string, lang: string) => new Date(iso).toLocaleDateString(lang, { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Bangkok" });

/** One line for each kind of honour in a player's history. */
export function emblemsOf(history: readonly EarnedReward[], t: TFunction): { text: string; shiny: boolean }[] {
  const has = (key: EarnedReward["key"], flag?: string) => history.some((r) => r.key === key && (!flag || r.metadata[flag] === true));
  return [
    ...(has("R14_RIBBON_STREAK_AND_STORY", "streak") ? [{ text: t("game:ribbon.streak.name"), shiny: true }] : []),
    ...(has("R14_RIBBON_STREAK_AND_STORY", "helper") ? [{ text: t("game:ribbon.helper.name"), shiny: true }] : []),
    ...(has("R11_RIBBON_CALCULATOR") ? [{ text: t("game:ribbon.calculator.name"), shiny: false }] : []),
    ...(has("R12_RIBBON_PIONEER") ? [{ text: t("game:ribbon.pioneer.name"), shiny: false }] : []),
    ...(has("R13_RIBBON_RISING_ROOKIE") ? [{ text: t("game:ribbon.rookie.name"), shiny: false }] : []),
  ];
}

export function idCardFacts({ profile, codex, history, theme, t, lang }: { profile: Profile | null; codex: CodexState | null; history: readonly EarnedReward[]; theme: GameTheme; t: TFunction; lang: string }): IdCardFacts {
  const cards = codex?.cards ?? [];
  const best = [...cards].filter((c) => c.key !== null).sort((a, b) => b.best - a.best)[0];
  const n = (v: number) => formatNumber(v, lang, 0);
  const medals = new Map<MedalCode, true>();
  for (const r of history) if (r.medal) medals.set(r.medal, true);
  const stars = laureateStars(profile?.laureateMonths ?? 0);
  const first = cards.map((c) => c.discoveredAt).sort()[0];
  return {
    handle: profile?.handle ?? t("game:guest.name"), school: profile?.school ?? null, frame: profile?.frame ?? "DEFAULT", theme, scores: cards.map((c) => c.best),
    showpiece: best?.key ? { snapshot: structureOf(best.key)!, name: nameOf(best.key, lang) } : null,
    medals: [...medals.keys()].map((code) => ({ code, stars })),
    stats: [
      [t("game:profile.molecules"), n(cards.length)], [t("game:profile.bestScore"), n(best?.best ?? 0)], [t("game:profile.visitors"), n(codex?.quests.length ?? 0)], [t("game:profile.mysteries"), n(codex?.mysteryDays.length ?? 0)],
    ],
    emblems: emblemsOf(history, t),
    words: { title: t("game:idCard.title"), since: profile || first ? t("game:idCard.since", { date: day(profile?.createdAt ?? first!, lang) }) : t("game:idCard.new"), spectrum: t("game:idCard.spectrum") },
  };
}

/** The card as it is shown on the page: an image of its own, so it carries its fonts. */
export async function idCardPicture(facts: IdCardFacts): Promise<string> {
  const [{ idCardSvg }, { withFonts }] = await Promise.all([import("../cards/idCard"), import("../cards/render")]);
  return withFonts(idCardSvg(facts));
}
export async function saveIdCard(facts: IdCardFacts, share: string | null): Promise<boolean> {
  const [{ idCardSvg, ID_CARD_SIZE }, { savePng, sharePng }] = await Promise.all([import("../cards/idCard"), import("../cards/render")]);
  const name = `moleculeforge-${facts.handle.replace(/[^\p{L}\p{M}\p{N}_-]/gu, "-")}`;
  return share === null ? savePng(idCardSvg(facts), ID_CARD_SIZE, name) : sharePng(idCardSvg(facts), ID_CARD_SIZE, name, share);
}

export const verifyLink = (token: string): string => new URL(`/verify/${token}`, window.location.origin).href;

export async function saveCertificate(reward: EarnedReward, format: "pdf" | "svg", { t, lang, laureateMonths, other }: { t: TFunction; lang: string; laureateMonths: number; other: TFunction }): Promise<boolean> {
  const token = reward.certificateToken;
  const [{ certificateSvg, CERTIFICATE_SIZE, factsOf }, { savePdf, saveSvg }] = await Promise.all([import("../cards/certificate"), import("../cards/render")]);
  const facts = token ? factsOf(token) : null;
  if (!token || !facts) return false;
  const calculator = reward.metadata.for === "CALCULATOR";
  const otherLang = lang.startsWith("th") ? "en" : "th";
  const reason = (say: TFunction, l: string) => say(calculator ? "game:certificate.reasonCalculator" : "game:certificate.reason", { month: month(facts.seasonCode, l), rank: facts.finalRank });
  const svg = certificateSvg({
    facts, verifyUrl: verifyLink(token), medal: reward.medal, stars: laureateStars(laureateMonths), lang,
    words: {
      title: t("game:certificate.title"), subtitle: other("game:certificate.title"), given: t("game:certificate.given"), reason: reason(t, lang), reasonOther: reason(other, otherLang),
      rank: t("game:certificate.rank"), score: t("game:certificate.score"), accuracy: t("game:certificate.accuracy"), issued: t("game:certificate.issued", { date: day(facts.issuedAtIso, lang) }),
      scan: t("game:certificate.scan"), number: t("game:certificate.number", { id: facts.certId }),
    },
  });
  const name = `moleculeforge-certificate-${facts.seasonCode}`;
  return format === "svg" ? saveSvg(svg, name) : savePdf(svg, CERTIFICATE_SIZE, name, `${t("game:certificate.title")} ${facts.seasonCode}`);
}

export async function saveTranscript(format: "pdf" | "svg", { profile, codex, t, lang }: { profile: Profile | null; codex: CodexState | null; t: TFunction; lang: string }): Promise<boolean> {
  const [{ transcriptSvg, TRANSCRIPT_SIZE }, { savePdf, saveSvg }] = await Promise.all([import("../cards/transcript"), import("../cards/render")]);
  const cards = codex?.cards ?? [];
  const entries = builtEntries(codex);
  const n = (v: number) => formatNumber(v, lang, 0);
  const svg = transcriptSvg({
    handle: profile?.handle ?? t("game:guest.name"), school: profile?.school ?? null, scores: cards.map((c) => c.best), values: mastery(entries), groups: new Set(entries.flatMap((e) => Object.keys(e.groups))), lang,
    stats: [
      [t("game:profile.molecules"), n(cards.length)], [t("game:profile.bestScore"), n(Math.max(0, ...cards.map((c) => c.best)))], [t("game:profile.visitors"), n(codex?.quests.length ?? 0)], [t("game:profile.highestBand"), n(Math.max(0, ...entries.map((e) => e.band)))],
    ],
    words: {
      title: t("game:mastery.title"), note: t("game:mastery.printNote", { count: entries.length }), groups: t("game:mastery.groups"), issued: t("game:certificate.issued", { date: day(new Date().toISOString(), lang) }),
      axis: (m) => t(`game:mastery.axis.${m.axis}.name`), value: (m) => masteryText(m, t), group: (g) => t(`game:group.${g}`),
    },
  });
  return format === "svg" ? saveSvg(svg, "moleculeforge-transcript") : savePdf(svg, TRANSCRIPT_SIZE, "moleculeforge-transcript", t("game:mastery.title"));
}
export { month as monthName };
