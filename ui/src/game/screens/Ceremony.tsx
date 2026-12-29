/** The Monthly Grand Ceremony: the podium lights up, medals are handed over, and a new month begins. */
import * as RadixDialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, cx, inputClass } from "@/design-system/primitives";
import { formatNumber } from "@/lib/i18n";
import { keepOpenWhileComposing } from "@/lib/keys";
import type { Ceremony as Month, EarnedReward } from "@shared/api.ts";
import { laureateStars, medalFor } from "@shared/rewards.ts";
import { catalog, nameOf } from "../lib/chem";
import { attempt, cheer } from "../lib/say";
import { search } from "../lib/search";
import { Orbit } from "../mascot/Orbit";
import { MedalStage } from "../medals/MedalStage";
import { Podium } from "../scene/Podium";
import { audio } from "../state/audio";
import { go, remote, useGame } from "../state/game";
import { calendarSeason, closeCeremony, loadBoard, loadCeremony, themeOf, useSeason } from "../state/season";
import { monthName } from "../ui/download";
import { LazyMolecule } from "../ui/LazyMolecule";
import { BandTag } from "../ui/parts";

/** Rewards that say something by themselves; the medal is shown on its own. */
function lines(rewards: readonly EarnedReward[]): EarnedReward[] {
  return rewards.filter((r) => r.key !== "R05_EXOTIC_ATOM_SHADERS" && r.key !== "R06_LEGENDARY_LAB_DECOR");
}

function Opening({ month }: { month: Month }) {
  const { t, i18n } = useTranslation();
  const three = [month.podium[1], month.podium[0], month.podium[2]];
  return (
    <>
      <Podium filled={[0, 1, 2].map((i) => month.podium[i] !== undefined)} label={t("game:arena.podium")} className="max-w-[36rem]" />
      <ol className="mx-auto grid w-full max-w-[36rem] grid-cols-3 text-center">
        {three.map((p, i) => <li key={p?.rank ?? `free-${i}`} className="min-w-0 px-1.5">{p && <><span className="game-display block truncate text-xl text-ink">{p.handle}</span><span className="block text-sm tabular-nums text-gold">{formatNumber(p.score, i18n.language, 0)}</span>{p.molecule && <span className="block text-sm text-ink-3">{nameOf(p.molecule, i18n.language)}</span>}</>}</li>)}
      </ol>
    </>
  );
}

function Mine({ month }: { month: Month }) {
  const { t } = useTranslation();
  const profile = useGame((s) => s.profile);
  const placed = month.rewards.find((r) => r.key === "R01_QR_CERTIFICATE" && r.medal);
  const rank = placed?.rank ?? null;
  const medal = rank ? medalFor(rank) : null;
  const list = lines(month.rewards);
  return (
    <div className="flex w-full max-w-4xl items-center gap-10 max-md:flex-col low:flex-row low:items-start low:gap-6">
      {medal ? <MedalStage code={medal} stars={laureateStars(profile?.laureateMonths ?? 0)} className="h-96 w-full max-w-sm shrink-0 max-md:h-64 low:h-56 low:w-56" /> : <Orbit mood="cheer" size={180} className="mx-auto shrink-0" />}
      <div className="min-w-0 text-start">
        <p className="game-display text-2xl leading-8 text-ink">{rank ? t("game:ceremony.placed", { rank, medal: t(`game:medal.${medal!}.name`) }) : t(list.length > 0 ? "game:ceremony.earned" : "game:ceremony.taken")}</p>
        <ul className="mt-4 space-y-2.5">
          {list.map((r) => <li key={r.key} className="border-s-2 border-gold ps-3 text-sm leading-5 text-ink" data-testid={`earned-${r.key}`}>{t(`game:rewardName.${r.key}`)}<span className="block text-ink-3">{t(`game:rewardNote.${r.key}`, { tier: Number(r.metadata.tier ?? 0), place: Number(r.metadata.place ?? 0), division: r.metadata.division ? t(`game:division.${String(r.metadata.division)}`) : "" })}</span></li>)}
        </ul>
        {rank && <Button className="mt-5" onClick={() => (closeCeremony(), go("profile"))}>{t("game:ceremony.papers")}</Button>}
      </div>
    </div>
  );
}

/** Rank #1 chooses the molecule whose builders get extra stardust all month. */
function Pick({ onDone }: { onDone: () => void }) {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const found = search(catalog.entries, query).slice(0, 24);
  return (
    <div className="flex min-h-0 w-full max-w-3xl flex-1 flex-col">
      <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("game:codex.search")} aria-label={t("game:codex.search")} className={cx(inputClass, "!h-10")} data-testid="pick-search" />
      <ul className="mt-3 grid min-h-0 flex-1 auto-rows-min grid-cols-6 gap-1.5 overflow-y-auto max-md:grid-cols-3 low:grid-cols-6">
        {found.map((e) => (
          <li key={e.key}>
            <button type="button" aria-pressed={chosen === e.key} onClick={() => setChosen(e.key)} className="w-full rounded-lg p-2 text-center hover:bg-surface-2 aria-pressed:bg-accent-soft" data-testid={`pick-${e.key}`}>
              <LazyMolecule molecule={e.key} className="h-16 w-full" />
              <span className="line-clamp-2 pt-1 text-xs leading-4 text-ink">{nameOf(e.key, i18n.language)}</span>
              <BandTag band={e.band} />
            </button>
          </li>
        ))}
      </ul>
      <Button
        variant="primary"
        className="mx-auto mt-4"
        disabled={!chosen}
        loading={busy}
        onClick={() => {
          setBusy(true);
          attempt(async () => {
            try {
              await remote()!.pickChallenge(chosen!);
              await Promise.all([loadBoard(), loadCeremony()]);
              cheer(t("game:ceremony.picked", { name: nameOf(chosen!, i18n.language) }));
              onDone();
            } finally {
              setBusy(false);
            }
          });
        }}
        data-testid="pick-confirm"
      >
        {t("game:ceremony.choose")}
      </Button>
    </div>
  );
}

export function Ceremony() {
  const { t, i18n } = useTranslation();
  const { ceremony, celebrating, board } = useSeason();
  const [step, setStep] = useState(0);
  const onward = useRef<HTMLButtonElement>(null);
  // Which steps there are is settled when the curtain opens; choosing a molecule must not make its own step vanish.
  const [mayPick, setMayPick] = useState(false);
  useEffect(() => {
    if (!celebrating) return;
    setStep(0);
    setMayPick(useSeason.getState().ceremony?.championCanPick ?? false);
    audio.play({ kind: "ceremony" });
  }, [celebrating]);
  // Every step starts at its title, however far down the button of the last one was. In braces, because recent browsers
  // return a promise from `scrollTo`, and React would take it for the effect's clean-up.
  useEffect(() => {
    onward.current?.parentElement?.scrollTo({ top: 0 });
  }, [step]);
  const month = ceremony?.season;
  if (!ceremony || !month) return null;
  const name = monthName(month.code, i18n.language);
  const now = board?.season ?? calendarSeason();
  const next = () => setStep(step + 1);
  /** `scrolls`: a list that takes the room there is. Everything else is as tall as it is, and the page scrolls. */
  const steps: { title: string; note: string; body: ReactNode; action?: string; scrolls?: true }[] = [
    { title: t("game:ceremony.title", { month: name }), note: t("game:ceremony.note", { theme: themeOf(month, i18n.language) }), body: <Opening month={ceremony} /> },
    { title: t("game:ceremony.yours"), note: "", body: <Mine month={ceremony} /> },
    ...(mayPick ? [{ title: t("game:ceremony.pick"), note: t("game:ceremony.pickNote"), body: <Pick onDone={next} />, action: t("game:ceremony.later"), scrolls: true as const }] : []),
    {
      title: t("game:ceremony.next", { theme: themeOf(now, i18n.language) }), note: t("game:ceremony.nextNote"), action: t("game:ceremony.start"),
      body: now.featuredKey ? <div className="text-center"><LazyMolecule molecule={now.featuredKey} className="mx-auto h-60 w-60" /><p className="mt-3 text-md text-ink">{t(now.featuredBy ? "game:ceremony.featuredBy" : "game:ceremony.featured", { name: nameOf(now.featuredKey, i18n.language), handle: now.featuredBy ?? "" })}</p></div> : null,
    },
  ];
  const at = steps[Math.min(step, steps.length - 1)]!;
  const last = step >= steps.length - 1;
  return (
    <RadixDialog.Root open={celebrating} onOpenChange={(open) => !open && closeCeremony()}>
      <RadixDialog.Portal>
        <RadixDialog.Content onEscapeKeyDown={keepOpenWhileComposing} onOpenAutoFocus={(e) => (e.preventDefault(), onward.current?.focus({ preventScroll: true }))} className="game-sheet fixed inset-0 z-40 flex flex-col items-center overflow-y-auto px-6 py-8 outline-none max-md:px-4 low:py-2" style={{ background: "radial-gradient(circle at 50% 18%, color-mix(in srgb, var(--accent-prestige-gold) 26%, transparent), transparent 52%), var(--bg-stage-radial), var(--bg-stage-primary)" }} data-testid="ceremony" data-step={step}>
          <RadixDialog.Close asChild><Button variant="ghost" className="absolute end-4 top-4" icon={<X className="size-4" />}>{t("action.close")}</Button></RadixDialog.Close>
          <RadixDialog.Title className="game-display mt-6 max-w-3xl text-center text-3xl text-ink max-md:mt-10 max-md:text-2xl low:mt-2 low:px-24 low:text-xl">{at.title}</RadixDialog.Title>
          <RadixDialog.Description className="mt-2 max-w-prose text-center text-md text-ink-2">{at.note}</RadixDialog.Description>
          <div className={cx("flex w-full flex-1 flex-col items-center justify-center py-6 low:py-3", at.scrolls && "min-h-72")}>{at.body}</div>
          <Button ref={onward} variant={at.action && !last ? "ghost" : "primary"} size="lg" onClick={last ? closeCeremony : next} data-testid="ceremony-next">{at.action ?? t("game:ceremony.continue")}</Button>
          <ol className="mt-5 flex gap-2 low:my-2" aria-hidden="true">{steps.map((s, i) => <li key={s.title} className={cx("size-2 rounded-full", i === step ? "bg-gold" : "bg-line-strong")} />)}</ol>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
