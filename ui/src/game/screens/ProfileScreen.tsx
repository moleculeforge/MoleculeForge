/** Screen 08: medals to turn in the light, things to wear and hear, and papers to take home. */
import * as Tabs from "@radix-ui/react-tabs";
import { Check, Download, ExternalLink, Lock, LogOut, Share2 } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, cx, Field, inputClass } from "@/design-system/primitives";
import { formatNumber } from "@/lib/i18n";
import type { EarnedReward } from "@shared/api.ts";
import { MAX_SCHOOL } from "@shared/identity.ts";
import { mastery } from "@shared/mastery.ts";
import { ATOM_SKINS, type AtomSkin, COSMETIC_IDS, COSMETICS, type CosmeticId, laureateStars, MEDAL_CODES, type MedalCode, PASS_TIERS, passTier, TRANSCRIPT_MOLECULES } from "@shared/rewards.ts";
import { isInUse, putToUse, sourceOf } from "../lab/cosmetics";
import { attempt, cheer } from "../lib/say";
import { svgUrl } from "../lib/svg";
import { Orbit } from "../mascot/Orbit";
import { Medal } from "../medals/Medal";
import { MedalStage } from "../medals/MedalStage";
import { Ribbon } from "../medals/Ribbon";
import type { RibbonId } from "../medals/ribbons";
import { audio } from "../state/audio";
import { go, openAuth, remote, saveLab, setSkin, signOut, useGame } from "../state/game";
import { loadBoard, loadCeremony, openCeremony, useSeason } from "../state/season";
import { builtEntries, idCardFacts, idCardPicture, monthName, saveCertificate, saveIdCard, saveTranscript, verifyLink } from "../ui/download";
import { Flashcards, useFlashcardsOpen } from "../ui/Flashcards";
import { Avatar, Section, Stardust } from "../ui/parts";
import { Radar } from "../ui/Radar";
import { SettingsPanel } from "../ui/SettingsMenu";
import { Shell } from "../ui/Shell";

/** The ribbon a reward stands for; the streak and the helper share one reward. */
function ribbonsOf(r: EarnedReward): RibbonId[] {
  if (r.key === "R11_RIBBON_CALCULATOR") return ["calculator"];
  if (r.key === "R12_RIBBON_PIONEER") return ["pioneer"];
  if (r.key === "R13_RIBBON_RISING_ROOKIE") return ["rookie"];
  if (r.key === "R14_RIBBON_STREAK_AND_STORY") return [...(r.metadata.streak === true ? (["streak"] as const) : []), ...(r.metadata.helper === true ? (["helper"] as const) : [])];
  return [];
}

function Trophies({ history }: { history: readonly EarnedReward[] }) {
  const { t, i18n } = useTranslation();
  const profile = useGame((s) => s.profile);
  const online = useGame((s) => s.service.online);
  const ceremony = useSeason((s) => s.ceremony);
  const medals = history.flatMap((r) => (r.key === "R01_QR_CERTIFICATE" && r.medal ? [{ code: r.medal, season: r.season, rank: r.rank ?? 0 }] : []));
  const [chosen, setChosen] = useState(0);
  const shown = medals[Math.min(chosen, medals.length - 1)];
  const stars = laureateStars(profile?.laureateMonths ?? 0);
  const ribbons = history.flatMap((r) => ribbonsOf(r).map((id) => ({ id, season: r.season })));
  const cups = history.filter((r) => r.key === "R10_SKILL_DIVISION_TROPHY");
  return (
    <div className="space-y-9">
      {shown ? (
        <div className="flex gap-8 max-md:flex-col low:flex-row">
          <MedalStage code={shown.code} stars={stars} className="h-80 min-w-0 flex-1 low:h-56" />
          <div className="w-72 max-md:w-full low:w-72">
            <h3 className="game-display text-xl text-ink">{t(`game:medal.${shown.code}.name`)}</h3>
            <p className="mt-1 text-sm text-ink-2">{t("game:profile.medalFor", { rank: shown.rank, month: monthName(shown.season, i18n.language) })}</p>
            {stars > 0 && <p className="mt-1 text-sm text-gold">{t("game:profile.stars", { months: profile?.laureateMonths ?? 0 })}</p>}
            <ul className="mt-4 flex flex-wrap gap-2" aria-label={t("game:profile.medals")}>
              {medals.map((m, i) => (
                <li key={m.season}><button type="button" onClick={() => setChosen(i)} aria-pressed={i === chosen} aria-label={t("game:profile.medalFor", { rank: m.rank, month: monthName(m.season, i18n.language) })} className="rounded p-1.5 hover:bg-surface-2 aria-pressed:bg-accent-soft" data-testid={`medal-${m.season}`}><Medal code={m.code} width={38} /></button></li>
              ))}
            </ul>
            {ceremony?.season && <Button className="mt-4" onClick={openCeremony} data-testid="replay-ceremony">{t("game:profile.replayCeremony")}</Button>}
          </div>
        </div>
      ) : (
        <div>
          <p className="max-w-prose text-md leading-6 text-ink-2">{t(online ? "game:profile.noMedals" : "game:profile.noMedalsOffline")}</p>
          <ul className="mt-5 grid grid-cols-5 gap-3 text-center max-md:grid-cols-3">
            {MEDAL_CODES.map((code: MedalCode) => <li key={code}><Medal code={code} width={72} className="mx-auto opacity-80" /><span className="mt-1.5 block text-sm leading-[1.15rem] text-ink">{t(`game:medal.${code}.name`)}</span><span className="block text-xs text-ink-3">{t(`game:medal.${code}.rank`)}</span></li>)}
          </ul>
        </div>
      )}
      {(ribbons.length > 0 || cups.length > 0) && (
        <Section title={t("game:profile.honours")}>
          <ul className="flex flex-wrap gap-x-7 gap-y-4">
            {ribbons.map((r) => <li key={r.id + r.season} className="flex items-center gap-2.5 text-sm"><Ribbon id={r.id} width={40} /><span className="text-ink">{t(`game:ribbon.${r.id}.name`)}<span className="block text-xs text-ink-3">{monthName(r.season, i18n.language)}</span></span></li>)}
            {cups.map((r) => <li key={`cup-${r.season}`} className="flex items-center gap-2.5 text-sm"><span className="game-display grid size-10 place-items-center rounded-full border-2 border-gold text-lg text-gold">{Number(r.metadata.place)}</span><span className="text-ink">{t(`game:division.${String(r.metadata.division)}`)}<span className="block text-xs text-ink-3">{monthName(r.season, i18n.language)}</span></span></li>)}
          </ul>
        </Section>
      )}
      <Pass />
    </div>
  );
}

/** The free monthly pass: three steps of personal points, each at the end of its own stretch of the way. */
function Pass() {
  const { t, i18n } = useTranslation();
  const service = useGame((s) => s.service);
  const board = useSeason((s) => s.board);
  useGame((s) => s.codex);
  const points = service.online ? (board?.me?.score ?? 0) : Object.values(service.progress().season.best).reduce((a, b) => a + b, 0);
  const tier = passTier(points);
  const unlocked = useFlashcardsOpen();
  const [cards, setCards] = useState(false);
  const top = PASS_TIERS[2];
  const n = (v: number) => formatNumber(v, i18n.language, 0);
  return (
    <Section title={t("game:pass.title")} note={t("game:pass.note", { points: n(points) })} actions={unlocked ? <Button onClick={() => setCards(true)} data-testid="open-flashcards">{t("game:flash.title")}</Button> : undefined}>
      <div className="mt-4 grid grid-cols-3 gap-1.5" role="progressbar" aria-label={t("game:pass.title")} aria-valuemin={0} aria-valuemax={top} aria-valuenow={Math.min(points, top)} data-testid="pass" data-tier={tier}>
        {PASS_TIERS.map((goal, i) => {
          const from = i === 0 ? 0 : PASS_TIERS[i - 1]!;
          return <span key={goal} className="h-2 overflow-hidden rounded-full bg-surface-3"><span className="block h-full rounded-full bg-gold" style={{ width: `${100 * Math.max(0, Math.min(1, (points - from) / (goal - from)))}%` }} /></span>;
        })}
      </div>
      <ol className="mt-3 grid gap-x-1.5 gap-y-3 text-sm leading-5 md:grid-cols-3">
        {PASS_TIERS.map((goal, i) => (
          <li key={goal} className="flex gap-2.5">
            <span className={cx("grid size-6 shrink-0 place-items-center rounded-full border-2 text-2xs tabular-nums", tier > i ? "border-gold bg-gold text-surface-1" : "border-line-strong text-ink-2")}>{i + 1}</span>
            <span className={tier > i ? "text-ink" : "text-ink-3"}><span className="game-display block text-md tabular-nums">{t("game:portal.points", { score: n(goal) })}</span>{t(`game:pass.tier.${i + 1}`)}</span>
          </li>
        ))}
      </ol>
      <Flashcards open={cards} onOpenChange={setCards} />
    </Section>
  );
}

/** A small ball that shows how the atoms look. */
const BALL: Readonly<Record<AtomSkin, string>> = {
  DEFAULT_CPK: "radial-gradient(circle at 34% 30%, #ff9a94, #e5342b 48%, #8d130e)",
  LIQUID_GLASS: "radial-gradient(circle at 34% 28%, #ffffff 0 9%, rgb(186 230 253 / .85) 24%, rgb(56 189 248 / .45) 62%, rgb(255 255 255 / .75) 95%)",
  AURORA_GEM: "conic-gradient(from 40deg at 50% 50%, #6ee7b7, #7dd3fc, #c4b5fd, #f9a8d4, #fde68a, #6ee7b7)",
  COZY_WOODEN: "repeating-radial-gradient(ellipse at 30% 40%, #d9a66b 0 6%, #c48a4d 8% 12%, #dcae78 15%)",
};

function Choice({ on, locked, onClick, label, note, children, testId }: { on: boolean; locked: boolean; onClick: () => void; label: string; note: string; children: ReactNode; testId: string }) {
  return (
    <button type="button" aria-pressed={on} disabled={locked} onClick={onClick} className={cx("flex w-full items-center gap-3 rounded-lg p-2.5 text-start transition-colors duration-1", on ? "bg-accent-soft" : locked ? "" : "hover:bg-surface-2")} data-testid={testId}>
      <span className={cx("grid size-14 shrink-0 place-items-center", locked && "opacity-45 grayscale")}>{children}</span>
      <span className="min-w-0 flex-1 text-sm leading-5"><span className={cx("block", locked ? "text-ink-2" : "text-ink")}>{label}</span><span className="block text-xs leading-4 text-ink-3">{note}</span></span>
      {on ? <Check className="size-4 text-accent" aria-hidden="true" /> : locked ? <Lock className="size-3.5 text-ink-3" aria-hidden="true" /> : null}
    </button>
  );
}

function Wardrobe() {
  const { t } = useTranslation();
  const [skin, lab, ambient, codex] = [useGame((s) => s.skin), useGame((s) => s.lab), useGame((s) => s.ambient), useGame((s) => s.codex)];
  const owned = new Set<CosmeticId>(codex?.owned ?? []);
  const of = (kind: "outfit" | "music") => COSMETIC_IDS.filter((id) => COSMETICS[id].kind === kind);
  const note = (id: CosmeticId) => (owned.has(id) ? "" : sourceOf(id, t));
  const wear = (outfit: CosmeticId | null) => attempt(() => saveLab({ ...lab, outfit }));
  const grid = "grid grid-cols-2 gap-1 max-lg:grid-cols-1";
  return (
    <div className="space-y-8">
      <Section title={t("game:wardrobe.atoms")} note={t("game:wardrobe.atomsNote")}>
        <ul className={grid}>
          {ATOM_SKINS.map((id) => {
            const cosmetic = id === "DEFAULT_CPK" ? null : (`SKIN_${id}` as CosmeticId);
            const locked = cosmetic !== null && !owned.has(cosmetic);
            return <li key={id}><Choice on={skin === id} locked={locked} onClick={() => setSkin(id)} label={t(cosmetic ? `game:cosmetic.${cosmetic}` : "game:wardrobe.plain")} note={cosmetic ? note(cosmetic) : ""} testId={`skin-${id}`}><span className="size-11 rounded-full shadow-1" style={{ background: BALL[id] }} /></Choice></li>;
          })}
        </ul>
      </Section>
      <Section title={t("game:wardrobe.orbit")}>
        <ul className={grid}>
          <li><Choice on={lab.outfit === null} locked={false} onClick={() => wear(null)} label={t("game:wardrobe.nothing")} note="" testId="outfit-NONE"><Orbit size={56} /></Choice></li>
          {of("outfit").map((id) => <li key={id}><Choice on={lab.outfit === id} locked={!owned.has(id)} onClick={() => wear(id)} label={t(`game:cosmetic.${id}`)} note={note(id)} testId={`outfit-${id}`}><Orbit size={56} outfit={id} /></Choice></li>)}
        </ul>
      </Section>
      <Section title={t("game:wardrobe.music")}>
        <ul className={grid}>
          {of("music").map((id) => <li key={id}><Choice on={isInUse(id, { skin, lab, ambient, molecules: [] })} locked={!owned.has(id)} onClick={() => attempt(() => putToUse(id, []))} label={t(`game:cosmetic.${id}`)} note={note(id)} testId={`music-${id}`}><svg viewBox="0 0 48 48" className="size-11" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="#141b2e" /><circle cx="24" cy="24" r="16" fill="none" stroke="#3b4768" /><circle cx="24" cy="24" r="11" fill="none" stroke="#3b4768" /><circle cx="24" cy="24" r="7" fill={id === "MUSIC_COSMIC_SYNTHWAVE" ? "#e36bd2" : "#7da6f0"} /><circle cx="24" cy="24" r="1.6" fill="#141b2e" /></svg></Choice></li>)}
        </ul>
      </Section>
      <Section title={t("game:wardrobe.furniture")} note={t("game:wardrobe.furnitureNote")}><Button onClick={() => go("decorate")} data-testid="to-decorate">{t("game:decorate.title")}</Button></Section>
    </div>
  );
}

function Papers({ history }: { history: readonly EarnedReward[] }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [profile, codex, theme, online] = [useGame((s) => s.profile), useGame((s) => s.codex), useGame((s) => s.theme), useGame((s) => s.service.online)];
  const [busy, setBusy] = useState<string | null>(null);
  const [picture, setPicture] = useState<string | null>(null);
  const facts = useMemo(() => idCardFacts({ profile, codex, history, theme, t, lang }), [profile, codex, history, theme, t, lang]);
  useEffect(() => {
    let here = true;
    void idCardPicture(facts).then((svg) => here && setPicture(svgUrl(svg)));
    return () => {
      here = false;
    };
  }, [facts]);
  const entries = useMemo(() => builtEntries(codex), [codex]);
  const certificates = history.filter((r) => r.certificateToken !== null);
  const work = (id: string, job: () => Promise<boolean>) => {
    setBusy(id);
    attempt(async () => {
      try {
        if (await job()) cheer(t("game:profile.saved"));
      } finally {
        setBusy(null);
      }
    });
  };
  const certificate = (r: EarnedReward, format: "pdf" | "svg") => work(`${r.season}-${format}`, () => saveCertificate(r, format, { t, lang, laureateMonths: profile?.laureateMonths ?? 0, other: i18n.getFixedT(lang.startsWith("th") ? "en" : "th") }));
  const ready = entries.length >= TRANSCRIPT_MOLECULES;
  return (
    <div className="space-y-9">
      <Section
        title={t("game:idCard.title")}
        actions={
          <span className="flex gap-1.5">
            <Button icon={<Share2 className="size-4" />} onClick={() => work("share", () => saveIdCard(facts, t("game:idCard.share")))} loading={busy === "share"} data-testid="id-share">{t("game:victory.share")}</Button>
            <Button variant="primary" icon={<Download className="size-4" />} onClick={() => work("id", () => saveIdCard(facts, null))} loading={busy === "id"} data-testid="id-download">{t("game:idCard.download")}</Button>
          </span>
        }
      >
        {picture && <img src={picture} alt={t("game:idCard.alt", { handle: facts.handle })} className="w-full max-w-2xl rounded-lg shadow-2" data-testid="id-card" />}
      </Section>
      <Section title={t("game:certificate.titlePlural")} note={certificates.length === 0 ? t(online ? "game:certificate.none" : "game:certificate.offline") : undefined}>
        <ul className="divide-y divide-line">
          {certificates.map((r) => (
            <li key={r.season} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3" data-testid={`certificate-${r.season}`}>
              {r.medal ? <Medal code={r.medal} width={34} /> : <Ribbon id="calculator" width={34} />}
              <span className="min-w-0 flex-1 text-sm text-ink">{monthName(r.season, lang)}<span className="block text-xs text-ink-3">{t("game:certificate.line", { rank: r.rank ?? 0 })}</span></span>
              <span className="flex flex-wrap gap-1.5">
                <Button size="sm" onClick={() => certificate(r, "pdf")} loading={busy === `${r.season}-pdf`} data-testid={`pdf-${r.season}`}>PDF</Button>
                <Button size="sm" onClick={() => certificate(r, "svg")} loading={busy === `${r.season}-svg`} data-testid={`svg-${r.season}`}>SVG</Button>
                <a href={verifyLink(r.certificateToken!)} target="_blank" rel="noreferrer" className="inline-flex h-7 items-center gap-1.5 rounded-sm px-2.5 text-xs font-medium text-ink-2 hover:bg-surface-3 hover:text-ink" data-testid={`verify-${r.season}`}>{t("game:certificate.verify")}<ExternalLink className="size-3.5" aria-hidden="true" /></a>
              </span>
            </li>
          ))}
        </ul>
      </Section>
      <Section
        title={t("game:mastery.title")}
        note={ready ? t("game:mastery.note") : t("game:mastery.locked", { count: entries.length, goal: TRANSCRIPT_MOLECULES })}
        actions={ready ? <span className="flex gap-1.5"><Button onClick={() => work("t-svg", () => saveTranscript("svg", { profile, codex, t, lang }))} loading={busy === "t-svg"} data-testid="transcript-svg">SVG</Button><Button variant="primary" icon={<Download className="size-4" />} onClick={() => work("t-pdf", () => saveTranscript("pdf", { profile, codex, t, lang }))} loading={busy === "t-pdf"} data-testid="transcript-pdf">PDF</Button></span> : undefined}
      >
        <Radar values={mastery(entries)} />
      </Section>
    </div>
  );
}

function Account() {
  const { t } = useTranslation();
  const profile = useGame((s) => s.profile);
  const online = useGame((s) => s.service.online);
  const [handle, setHandle] = useState(profile?.handle ?? "");
  const [school, setSchool] = useState(profile?.school ?? "");
  const [busy, setBusy] = useState(false);
  const save = () => {
    setBusy(true);
    attempt(async () => {
      try {
        const next = await remote()!.updateProfile({ ...(profile?.handleTemporary && handle.trim() !== profile.handle ? { handle } : {}), school: school.trim() || null });
        useGame.setState({ profile: next });
        cheer(t("game:profile.savedChanges"));
      } finally {
        setBusy(false);
      }
    });
  };
  return (
    <div className="grid max-w-md gap-8">
      {profile && (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          {profile.handleTemporary && <Field label={t("game:auth.handle")} hint={t("game:profile.handleOnce")} htmlFor="own-handle"><input id="own-handle" value={handle} onChange={(e) => setHandle(e.target.value)} className={cx(inputClass, "w-full")} autoComplete="username" data-testid="own-handle" /></Field>}
          <Field label={t("game:auth.school")} hint={t("game:auth.schoolHint")} htmlFor="own-school"><input id="own-school" value={school} onChange={(e) => setSchool(e.target.value)} maxLength={MAX_SCHOOL} className={cx(inputClass, "w-full")} autoComplete="organization" data-testid="own-school" /></Field>
          <Button type="submit" variant="primary" loading={busy} data-testid="save-profile">{t("game:profile.save")}</Button>
        </form>
      )}
      {!profile && online && (
        <div>
          <p className="text-md leading-6 text-ink-2">{t("game:profile.guestNote")}</p>
          <div className="mt-3 flex gap-2"><Button variant="primary" onClick={() => openAuth("signUp")} data-testid="profile-sign-up">{t("game:auth.signUp")}</Button><Button onClick={() => openAuth("signIn")}>{t("game:auth.signIn")}</Button></div>
        </div>
      )}
      {!online && <p className="text-md leading-6 text-ink-2">{t("game:profile.offlineNote")}</p>}
      <Section title={t("game:settings.title")}><SettingsPanel /></Section>
      {profile && <Button icon={<LogOut className="size-4" />} onClick={() => attempt(signOut)} className="justify-self-start" data-testid="sign-out">{t("game:auth.signOut")}</Button>}
    </div>
  );
}

const TABS = ["trophies", "wardrobe", "papers", "account"] as const;

export default function ProfileScreen() {
  const { t, i18n } = useTranslation();
  const [profile, codex, theme] = [useGame((s) => s.profile), useGame((s) => s.codex), useGame((s) => s.theme)];
  const ceremony = useSeason((s) => s.ceremony);
  const [tab, setTab] = useState<(typeof TABS)[number]>("trophies");
  useEffect(() => {
    void loadBoard();
    attempt(loadCeremony);
  }, [profile?.handle]);
  const history = profile ? (ceremony?.history ?? []) : [];
  const n = (v: number) => formatNumber(v, i18n.language, 0);
  const cards = codex?.cards ?? [];
  const name = profile?.handle ?? t("game:guest.name");
  const facts = [["molecules", n(cards.length)], ["bestScore", n(Math.max(0, ...cards.map((c) => c.best)))], ["visitors", n(codex?.quests.length ?? 0)], ["mysteries", n(codex?.mysteryDays.length ?? 0)]] as const;
  return (
    <Shell title={t("game:nav.profile")}>
      <div className="mx-auto grid max-w-6xl gap-10 lg:grid-cols-[16rem_minmax(0,1fr)]" data-testid="profile">
        <aside className="lg:sticky lg:top-0 lg:self-start">
          <Avatar key={theme} handle={name} frame={profile?.frame ?? "DEFAULT"} size={128} />
          <h2 className="game-display mt-3 break-words text-2xl leading-8 text-ink" data-testid="profile-name">{name}</h2>
          {profile?.school && <p className="text-sm text-ink-2">{profile.school}</p>}
          <Stardust amount={codex?.stardust ?? 0} className="mt-1 text-md" />
          <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-3 max-lg:grid-cols-4">
            {facts.map(([key, value]) => <div key={key}><dd className="game-display text-xl text-ink">{value}</dd><dt className="text-xs leading-4 text-ink-3">{t(`game:profile.${key}`)}</dt></div>)}
          </dl>
        </aside>
        <Tabs.Root value={tab} onValueChange={(v) => setTab(v as typeof tab)} className="min-w-0">
          <Tabs.List className="mb-6 flex gap-6 overflow-x-auto" aria-label={t("game:nav.profile")}>
            {TABS.map((id) => <Tabs.Trigger key={id} value={id} className="game-display shrink-0 border-b-2 border-transparent px-1 pb-2 text-lg text-ink-3 hover:text-ink data-[state=active]:border-accent data-[state=active]:text-ink" data-testid={`tab-${id}`} onClick={() => audio.play({ kind: "open" })}>{t(`game:profile.tab.${id}`)}</Tabs.Trigger>)}
          </Tabs.List>
          <Tabs.Content value="trophies" className="outline-none"><Trophies history={history} /></Tabs.Content>
          <Tabs.Content value="wardrobe" className="outline-none"><Wardrobe /></Tabs.Content>
          <Tabs.Content value="papers" className="outline-none"><Papers history={history} /></Tabs.Content>
          <Tabs.Content value="account" className="outline-none"><Account key={profile?.handle ?? "guest"} /></Tabs.Content>
        </Tabs.Root>
      </div>
    </Shell>
  );
}
