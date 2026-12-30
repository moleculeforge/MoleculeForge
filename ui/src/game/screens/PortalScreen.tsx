/** Screen 01: one molecule to turn over in your hands, and one button that starts the game. */
import { ArrowRight } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/design-system/primitives";
import { formatNumber } from "@/lib/i18n";
import { nameOf, structureOf } from "../lib/chem";
import { attempt } from "../lib/say";
import { Medal } from "../medals/Medal";
import { MoleculeStage } from "../scene/MoleculeStage";
import { go, openAuth, play, useGame } from "../state/game";
import { calendarSeason, loadBoard, themeOf, useSeason } from "../state/season";
import { SettingsMenu, LanguageSwitch, ThemeSwitch } from "../ui/SettingsMenu";
import { WorkbenchButton } from "../ui/Shell";

/** First visit: straight to the bench, where Orbit shows how water is made. Afterwards: home to the lab. */
export async function enter(): Promise<void> {
  if (useGame.getState().introDone) go("hub");
  else await play({ mode: "STORY_CLINIC", quest: "seedling", target: "water" });
}

export default function PortalScreen() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const online = useGame((s) => s.service.online);
  const profile = useGame((s) => s.profile);
  const skin = useGame((s) => s.skin);
  const introDone = useGame((s) => s.introDone);
  const board = useSeason((s) => s.board);
  const [busy, setBusy] = useState(false);
  useEffect(() => void loadBoard(), []);
  const season = board?.season ?? calendarSeason();
  const featured = season.featuredKey ?? "caffeine";
  const snapshot = structureOf(featured)!;
  const champions = board?.museum.slice(0, 3) ?? [];

  return (
    <div className="relative h-full overflow-hidden" data-testid="portal">
      <MoleculeStage snapshot={snapshot} id={featured} skin={skin} label={t("game:portal.stage", { name: nameOf(featured, lang) })} className="!absolute inset-y-0 end-0 w-full max-md:bottom-[38%] md:start-[36%] md:w-auto xl:start-[26%] low:bottom-0 low:start-[48%] low:w-auto" />

      <header className="absolute inset-x-0 top-0 z-20 flex items-center gap-3 px-8 pt-6 max-md:px-4 max-md:pt-[calc(0.75rem+env(safe-area-inset-top))] low:pt-1 low:[padding-inline:max(1rem,env(safe-area-inset-left),env(safe-area-inset-right))]">
        <WorkbenchButton className="-ms-2.5" />
        <div className="ms-auto flex items-center gap-3">
          <ThemeSwitch className="max-md:hidden low:hidden" />
          <LanguageSwitch />
          <SettingsMenu />
        </div>
      </header>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex flex-col gap-8 px-8 pb-8 max-md:gap-5 max-md:px-4 max-md:pb-[calc(1rem+env(safe-area-inset-bottom))] low:gap-3 low:pb-[max(0.75rem,env(safe-area-inset-bottom))] low:[padding-inline:max(1rem,env(safe-area-inset-left),env(safe-area-inset-right))]">
        <div className="max-w-xl">
          <h1 className="game-display text-[clamp(2.75rem,6.4vw,5.25rem)] leading-[1.02] text-ink low:text-[2.5rem]">MoleculeForge</h1>
          <p className="mt-3 max-w-md text-md text-ink-2 low:mt-1.5 low:max-w-sm low:text-sm">{t("game:portal.lead")}</p>
          <div className="pointer-events-auto mt-6 flex flex-wrap items-center gap-3 low:mt-3 low:gap-2">
            <Button
              variant="primary"
              className="synthesize game-display !h-14 !rounded-xl !px-7 !text-lg low:!h-11 low:!px-5 low:!text-md"
              data-ready="true"
              loading={busy}
              icon={<ArrowRight className="size-5" />}
              onClick={() => {
                setBusy(true);
                attempt(() => enter().finally(() => setBusy(false)));
              }}
              data-testid="enter-lab"
            >
              {profile ? t("game:portal.continueAs", { handle: profile.handle }) : introDone ? t("game:portal.back") : t("game:portal.guest")}
            </Button>
            {online && !profile && (
              <>
                <Button className="!h-14 !rounded-xl !px-5 low:!h-11 low:!px-4" onClick={() => openAuth("signUp")} data-testid="portal-sign-up">{t("game:auth.signUp")}</Button>
                <Button variant="ghost" className="!h-14 !rounded-xl !px-5 low:!h-11 low:!px-4" onClick={() => openAuth("signIn")} data-testid="portal-sign-in">{t("game:auth.signIn")}</Button>
              </>
            )}
          </div>
          {!profile && <p className="mt-3 text-xs text-ink-3 low:mt-1.5">{t(online ? "game:portal.guestNoteOnline" : "game:portal.guestNoteOffline")}</p>}
        </div>

        <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-3">
          {online && (
            <section aria-label={t("game:portal.champions")} className="min-w-0" data-testid="champions">
              {champions.length > 0 ? (
                <ol className="flex flex-wrap items-center gap-x-7 gap-y-2">
                  {champions.map((c) => (
                    <li key={c.rank} className="flex items-center gap-2.5">
                      <Medal code={c.medal} width={34} />
                      <span className="text-sm leading-5 text-ink">{c.handle}<span className="block text-xs tabular-nums text-ink-3">{t("game:portal.points", { score: formatNumber(c.score, lang, 0) })}</span></span>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="max-w-sm text-sm text-ink-3">{t("game:portal.firstSeason", { date: new Date(season.endsAt).toLocaleDateString(lang, { day: "numeric", month: "long", timeZone: "Asia/Bangkok" }) })}</p>
              )}
            </section>
          )}
          <p className="text-sm text-ink-2 max-md:hidden low:hidden">{t("game:portal.featured", { name: nameOf(featured, lang), theme: themeOf(season, lang) })}</p>
        </div>
      </div>
    </div>
  );
}
