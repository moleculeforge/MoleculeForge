/** Screen 07: the month's championship. Without a server it keeps the player's own records. */
import * as Tabs from "@radix-ui/react-tabs";
import { DoorOpen } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, cx, IconButton } from "@/design-system/primitives";
import { formatNumber } from "@/lib/i18n";
import type { BoardRow, Leaderboard } from "@shared/api.ts";
import { DIVISIONS, laureateStars, medalFor } from "@shared/rewards.ts";
import { catalog, nameOf, structureOf } from "../lib/chem";
import { Medal } from "../medals/Medal";
import { Ribbon } from "../medals/Ribbon";
import { RIBBON_IDS } from "../medals/ribbons";
import { FlatMolecule } from "../scene/MoleculeStage";
import { Podium } from "../scene/Podium";
import type { LocalGameService } from "../service/local";
import { go, openAuth, useGame } from "../state/game";
import { loadBoard, themeOf, useSeason } from "../state/season";
import { nextGoal } from "../state/standing";
import { Avatar, Section, useTimeLeft } from "../ui/parts";
import { SeasonBanner } from "../ui/SeasonBanner";
import { Shell } from "../ui/Shell";
import { ArenaPicker } from "./ArenaPicker";

function Visit({ handle }: { handle: string }) {
  const { t } = useTranslation();
  return <IconButton size="sm" label={t("game:arena.visitOf", { handle })} onClick={() => go("decorate", handle)}><DoorOpen className="size-4" /></IconButton>;
}

function Champions({ board }: { board: Leaderboard }) {
  const { t, i18n } = useTranslation();
  const three = [board.top[1], board.top[0], board.top[2]];
  return (
    <div data-testid="champions-podium">
      <Podium filled={[0, 1, 2].map((i) => board.top[i] !== undefined)} label={t("game:arena.podium")} className="max-w-[30rem]" />
      <ol className="mx-auto grid max-w-[30rem] grid-cols-3 text-center">
        {three.map((row, i) => (
          <li key={row?.rank ?? `empty-${i}`} className="min-w-0" style={{ order: i }}>
            {row ? (
              <button type="button" onClick={() => go("decorate", row.handle)} className="w-full rounded px-1 py-1 hover:bg-surface-2" aria-label={t("game:arena.visitOf", { name: row.handle })}>
                <span className="game-display block truncate text-md text-ink">{row.handle}</span>
                <span className="block truncate text-xs text-ink-3">{row.school ?? t(`game:division.${row.division}`)}</span>
                <span className="block text-sm tabular-nums text-gold">{formatNumber(row.score, i18n.language, 0)}</span>
              </button>
            ) : <span className="block py-2 text-sm text-ink-3">{t("game:arena.stepFree")}</span>}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Table({ rows, me, medals }: { rows: readonly BoardRow[]; me: string | null; medals: boolean }) {
  const { t, i18n } = useTranslation();
  if (rows.length === 0) return <p className="py-6 text-md text-ink-2">{t("game:arena.empty")}</p>;
  const n = (v: number) => formatNumber(v, i18n.language, 0);
  return (
    <table className="w-full border-separate border-spacing-y-1 text-sm">
      <thead className="text-start text-xs text-ink-3">
        <tr>
          <th scope="col" className="px-3 py-1 text-start font-normal max-md:px-2">{t("game:arena.rank")}</th>
          <th scope="col" className="px-3 py-1 text-start font-normal max-md:px-2">{t("game:arena.chemist")}</th>
          <th scope="col" className="whitespace-nowrap px-3 py-1 text-end font-normal max-md:hidden">{t("game:arena.molecules")}</th>
          <th scope="col" className="whitespace-nowrap px-3 py-1 text-end font-normal max-md:hidden">{t("game:arena.calc")}</th>
          <th scope="col" className="px-3 py-1 text-end font-normal max-md:px-2">{t("game:arena.score")}</th>
          <th scope="col" className="w-10"><span className="sr-only">{t("game:arena.visit")}</span></th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => {
          const place = medals ? row.rank : i + 1;
          const medal = medals ? medalFor(row.rank) : null;
          const cell = cx("border-y px-3 py-2 max-md:px-2", medal ? "border-gold/50" : "border-transparent", row.handle === me ? "bg-accent-soft" : medal && "bg-surface-1");
          return (
            <tr key={row.handle} aria-current={row.handle === me ? "true" : undefined} data-testid={`row-${row.handle}`} data-rank={place}>
              <td className={cx(cell, "rounded-s border-s")}><span className="flex items-center gap-2"><span className="w-6 text-end font-mono tabular-nums text-ink-2">{place}</span>{medal && <Medal code={medal} width={22} stars={laureateStars(row.laureateMonths)} />}</span></td>
              <td className={cx(cell, "w-full max-w-0")}><span className="flex min-w-0 items-center gap-2.5"><Avatar handle={row.handle} frame={row.frame} size={34} /><span className="min-w-0"><span className="block truncate text-ink">{row.handle}</span>{row.school && <span className="block truncate text-xs text-ink-3">{row.school}</span>}</span></span></td>
              <td className={cx(cell, "text-end tabular-nums text-ink-2 max-md:hidden")}>{n(row.molecules)}</td>
              <td className={cx(cell, "text-end tabular-nums text-ink-2 max-md:hidden")}>{t("game:arena.percent", { value: n(row.calcPct) })}</td>
              <td className={cx(cell, "game-display text-end text-md tabular-nums text-ink")}>{n(row.score)}</td>
              <td className={cx(cell, "rounded-e border-e text-end")}><Visit handle={row.handle} /></td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Schools({ board }: { board: Leaderboard }) {
  const { t, i18n } = useTranslation();
  if (board.schools.length === 0) return <p className="py-6 text-md text-ink-2">{t("game:arena.noSchools")}</p>;
  return (
    <>
      <p className="mb-2 max-w-prose text-sm text-ink-3">{t("game:arena.schoolsNote")}</p>
      <ol className="divide-y divide-line">
        {board.schools.map((s) => (
          <li key={s.school} className="flex items-baseline gap-4 py-2.5 text-sm">
            <span className="w-6 text-end font-mono tabular-nums text-ink-3">{s.rank}</span>
            <span className="min-w-0 flex-1 text-ink">{s.school}<span className="block text-xs text-ink-3">{t("game:arena.students", { count: s.students })}</span></span>
            <span className="game-display text-md tabular-nums text-ink">{formatNumber(s.score, i18n.language, 0)}</span>
          </li>
        ))}
      </ol>
    </>
  );
}

function Ribbons({ board }: { board: Leaderboard }) {
  const { t, i18n } = useTranslation();
  return (
    <Section title={t("game:arena.ribbons")} note={t("game:arena.ribbonsNote")}>
      <ul className="space-y-3.5" data-testid="ribbons">
        {RIBBON_IDS.map((id) => {
          const leader = board.ribbons[id];
          return (
            <li key={id} className="flex items-start gap-3">
              <Ribbon id={id} width={38} className={cx("shrink-0", !leader && "opacity-60 grayscale")} />
              <span className="min-w-0 text-sm leading-5">
                <span className="block text-ink">{t(`game:ribbon.${id}.name`)}</span>
                <span className="block text-ink-2">{leader ? t(`game:ribbon.${id}.leader`, { handle: leader.handle, value: formatNumber(leader.value, i18n.language, 0) }) : t("game:arena.ribbonOpen")}</span>
                <span className="block text-xs leading-4 text-ink-3">{t(`game:ribbon.${id}.rule`)}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

/** Always in sight: where the player stands and what is within reach. */
function Footer({ board }: { board: Leaderboard }) {
  const { t, i18n } = useTranslation();
  const profile = useGame((s) => s.profile);
  const goal = nextGoal(board);
  const n = (v: number) => formatNumber(v, i18n.language, 0);
  const text = !profile ? t("game:goal.guest") : t(`game:goal.${goal.kind}`, { ...("points" in goal ? { points: n(goal.points) } : {}), ...("handle" in goal ? { handle: goal.handle, rank: goal.rank } : {}) });
  return (
    <aside className="glass z-20 shrink-0 px-4 py-3 max-md:border-x-0 md:absolute md:bottom-20 md:start-1/2 md:w-[min(34rem,calc(100%-3rem))] md:-translate-x-1/2 md:rounded-xl md:shadow-3 xl:bottom-4 xl:end-[max(1.5rem,calc((100%-80rem)/2))] xl:start-auto xl:w-80 xl:translate-x-0 rtl:md:translate-x-1/2 rtl:xl:translate-x-0 low:static low:w-full low:!translate-x-0 low:rounded-none low:border-x-0 low:py-1 low:shadow-none" aria-label={t("game:season.label")} data-testid="rank-footer" data-goal={goal.kind}>
      {board.me && <p className="flex items-baseline gap-3 text-sm text-ink-2"><span className="game-display text-xl tabular-nums text-ink">#{n(board.me.rank)}</span><span className="tabular-nums">{t("game:portal.points", { score: n(board.me.score) })}</span></p>}
      <p className="text-sm leading-5 text-ink">{text}</p>
      {"share" in goal && (
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-label={text} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(goal.share * 100)}><div className="h-full rounded-full bg-gold" style={{ width: `${goal.share * 100}%` }} /></div>
      )}
      {!profile && <Button size="sm" variant="primary" className="mt-2" onClick={() => openAuth("signUp")} data-testid="arena-sign-up">{t("game:auth.signUp")}</Button>}
    </aside>
  );
}

function Online({ board }: { board: Leaderboard }) {
  const { t, i18n } = useTranslation();
  const handle = useGame((s) => s.profile?.handle ?? null);
  const left = useTimeLeft(board.season.endsAt);
  const tab = "shrink-0 border-b-2 border-transparent px-1 pb-2 text-md text-ink-3 hover:text-ink data-[state=active]:border-accent data-[state=active]:text-ink";
  const rest = board.top.filter((r) => r.rank > 3);
  return (
    <div className="mx-auto max-w-7xl gap-10 md:pb-28 low:pb-0 xl:grid xl:grid-cols-[minmax(0,1fr)_20rem] xl:pb-0" data-testid="arena">
      <div className="min-w-0">
        <p className="text-center text-md text-ink-2"><span className="game-display text-ink">{themeOf(board.season, i18n.language)}</span> <span className="tabular-nums">{t("game:season.endsIn", { left })}</span></p>
        <Champions board={board} />
        <Tabs.Root defaultValue="ALL" className="mt-8">
          <Tabs.List className="mb-2 flex gap-5 overflow-x-auto" aria-label={t("game:arena.tables")}>
            <Tabs.Trigger value="ALL" className={tab} data-testid="tab-ALL">{t("game:arena.everyone")}</Tabs.Trigger>
            {DIVISIONS.map((d) => <Tabs.Trigger key={d} value={d} className={tab} data-testid={`tab-${d}`}>{t(`game:division.${d}`)}</Tabs.Trigger>)}
            <Tabs.Trigger value="SCHOOLS" className={tab} data-testid="tab-SCHOOLS">{t("game:arena.schools")}</Tabs.Trigger>
          </Tabs.List>
          <Tabs.Content value="ALL" className="outline-none">{board.top.length > 0 && rest.length === 0 ? <p className="py-6 text-md text-ink-2">{t("game:arena.seatsFree")}</p> : <Table rows={rest} me={handle} medals />}</Tabs.Content>
          {DIVISIONS.map((d) => (
            <Tabs.Content key={d} value={d} className="outline-none">
              <p className="mb-1 max-w-prose text-sm text-ink-3">{t(`game:divisionNote.${d}`)}</p>
              <Table rows={board.divisions[d]} me={handle} medals={false} />
            </Tabs.Content>
          ))}
          <Tabs.Content value="SCHOOLS" className="outline-none"><Schools board={board} /></Tabs.Content>
        </Tabs.Root>
      </div>
      <div className="max-xl:mt-10"><Ribbons board={board} /></div>
    </div>
  );
}

function Fact({ value, label }: { value: ReactNode; label: string }) {
  return <div><dd className="game-display text-3xl text-ink">{value}</dd><dt className="mt-0.5 text-sm text-ink-3">{label}</dt></div>;
}

/** Offline there is nobody to rank against, only one's own months. */
function Offline({ service }: { service: LocalGameService }) {
  const { t, i18n } = useTranslation();
  const [picking, setPicking] = useState(false);
  useGame((s) => s.codex);
  const { season, closed } = service.progress();
  const best = Object.entries(season.best).sort((a, b) => b[1] - a[1]);
  const n = (v: number) => formatNumber(v, i18n.language, 0);
  return (
    <div className="mx-auto max-w-4xl space-y-9" data-testid="arena-offline">
      <div className="flex flex-wrap items-start justify-between gap-6">
        <SeasonBanner className="w-72" />
        <dl className="flex flex-wrap gap-x-10 gap-y-4">
          <Fact value={n(best.reduce((s, [, v]) => s + v, 0))} label={t("game:arena.ownPoints")} />
          <Fact value={n(best.length)} label={t("game:arena.ownMolecules")} />
          <Fact value={season.attempts > 0 ? t("game:arena.percent", { value: n((100 * season.correct) / season.attempts) }) : "–"} label={t("game:arena.calc")} />
        </dl>
      </div>
      <Section title={t("game:arena.ownBest")} actions={<Button variant="primary" onClick={() => setPicking(true)} data-testid="arena-pick">{t("game:arena.pickTitle")}</Button>}>
        {best.length === 0 ? <p className="max-w-prose text-md text-ink-2">{t("game:arena.ownNone")}</p> : (
          <ol className="grid grid-cols-5 gap-4 max-md:grid-cols-2">
            {best.slice(0, 5).map(([hash, score]) => {
              const entry = catalog.byAnyHash(hash);
              return (
                <li key={hash} className="text-center">
                  {entry ? <FlatMolecule snapshot={structureOf(entry.key)!} className="h-24 w-full" /> : <span className="block h-24" />}
                  <span className="mt-1 block text-sm text-ink">{entry ? nameOf(entry.key, i18n.language) : t("game:museum.uncharted")}</span>
                  <span className="game-display block text-md tabular-nums text-gold">{n(score)}</span>
                </li>
              );
            })}
          </ol>
        )}
      </Section>
      {closed.length > 0 && (
        <Section title={t("game:arena.months")}>
          <ul className="divide-y divide-line">
            {closed.map((c) => <li key={c.code} className="flex justify-between py-2 text-sm"><span className="text-ink">{new Date(`${c.code}-15`).toLocaleDateString(i18n.language, { month: "long", year: "numeric" })}</span><span className="tabular-nums text-ink-2">{t("game:arena.month", { score: n(c.score), count: c.molecules })}</span></li>)}
          </ul>
        </Section>
      )}
      <p className="max-w-prose text-sm leading-6 text-ink-3">{t("game:arena.offline")}</p>
      <ArenaPicker open={picking} onOpenChange={setPicking} />
    </div>
  );
}

export default function ArenaScreen() {
  const { t } = useTranslation();
  const service = useGame((s) => s.service);
  const board = useSeason((s) => s.board);
  const failed = useSeason((s) => s.failed);
  const profile = useGame((s) => s.profile);
  useEffect(() => {
    void loadBoard();
    const timer = window.setInterval(() => void loadBoard(), 30_000);
    return () => window.clearInterval(timer);
  }, [profile]);
  return (
    <Shell title={t("game:nav.arena")} footer={board ? <Footer board={board} /> : undefined}>
      {!service.online ? <Offline service={service} /> : board ? <Online board={board} /> : (
        <div className="grid h-full place-items-center text-md text-ink-2" role="status">
          {failed ? <div className="text-center"><p>{t("game:arena.failed")}</p><Button className="mt-3" onClick={() => void loadBoard()}>{t("game:arena.retry")}</Button></div> : t("game:arena.loading")}
        </div>
      )}
    </Shell>
  );
}
