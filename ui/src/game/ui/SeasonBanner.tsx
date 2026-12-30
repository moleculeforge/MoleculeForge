/** This month's theme, the time it has left and where the player stands. */
import { useTranslation } from "react-i18next";
import { cx } from "@/design-system/primitives";
import { formatNumber } from "@/lib/i18n";
import { useGame } from "../state/game";
import { calendarSeason, themeOf, useSeason } from "../state/season";
import { useTimeLeft } from "./parts";

export function SeasonBanner({ className }: { className?: string }) {
  const { t, i18n } = useTranslation();
  const board = useSeason((s) => s.board);
  const service = useGame((s) => s.service);
  const profile = useGame((s) => s.profile);
  useGame((s) => s.codex); // a new score changes this device's own total
  const season = board?.season ?? calendarSeason();
  const left = useTimeLeft(season.endsAt);
  const own = service.online ? null : Object.values(service.progress().season.best).reduce((a, b) => a + b, 0);
  const n = (v: number) => formatNumber(v, i18n.language, 0);
  return (
    <section className={cx("glass rounded-xl px-5 py-4", className)} aria-label={t("game:season.label")} data-testid="season-banner">
      <h2 className="game-display text-lg text-ink">{themeOf(season, i18n.language)}</h2>
      <p className="text-sm text-ink-2" title={t("game:season.zone")}>{t("game:season.endsIn", { left })}</p>
      <p className="mt-2 text-sm text-ink-3" data-testid="standing">
        {board?.me ? t("game:season.me", { rank: n(board.me.rank), score: n(board.me.score) }) : own !== null ? t("game:season.own", { score: n(own) }) : t(profile ? "game:season.notYet" : "game:season.guest")}
      </p>
    </section>
  );
}
