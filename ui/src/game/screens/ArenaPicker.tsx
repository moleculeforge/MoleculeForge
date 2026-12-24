/** What to build for the monthly table: a few molecules within reach, or anything the player has in mind. */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "@/design-system/overlays";
import { Button } from "@/design-system/primitives";
import { catalog, nameOf, structureOf } from "../lib/chem";
import { attempt } from "../lib/say";
import { FlatMolecule } from "../scene/MoleculeStage";
import { play, useGame } from "../state/game";
import { calendarSeason, useSeason } from "../state/season";
import { bandColor, BandTag } from "../ui/parts";

/** Undiscovered molecules just above what the player has managed so far, easy to hard. */
export function challengesFor(best: ReadonlyMap<string, number>, count = 5): string[] {
  const reach = Math.max(120, ...[...best.keys()].map((k) => catalog.get(k)?.score ?? 0));
  const open = catalog.entries.filter((e) => e.benchmark && !best.has(e.key) && e.score > 25).sort((a, b) => a.score - b.score);
  const from = Math.max(0, open.findIndex((e) => e.score >= reach * 0.7));
  const near = open.slice(from, from + count);
  return (near.length < count ? open.slice(-count) : near).map((e) => e.key);
}

export function ArenaPicker({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const codex = useGame((s) => s.codex);
  const board = useSeason((s) => s.board);
  const season = board?.season ?? calendarSeason();
  const picks = useMemo(() => challengesFor(new Map(codex?.cards.flatMap((c) => (c.key ? [[c.key, c.best] as const] : [])) ?? [])), [codex]);
  const start = (target: string | null) => {
    onOpenChange(false);
    attempt(() => play({ mode: "RANKED_ARENA", target }));
  };
  const keys = season.featuredKey && board ? [season.featuredKey, ...picks.filter((k) => k !== season.featuredKey)].slice(0, 5) : picks;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("game:arena.pickTitle")} description={t("game:arena.pickNote")} width="lg" footer={<Button variant="primary" onClick={() => start(null)} data-testid="arena-free">{t("game:arena.pickFree")}</Button>}>
      <ul className="grid grid-cols-5 gap-2 max-md:grid-cols-2" data-testid="arena-picks">
        {keys.map((key) => {
          const entry = catalog.get(key)!;
          return (
            <li key={key}>
              <button type="button" onClick={() => start(key)} className="flex h-full w-full flex-col rounded-lg bg-surface-2 p-2.5 text-start hover:bg-surface-3" style={{ borderTop: `4px solid ${bandColor(entry.band)}` }} data-testid={`arena-pick-${key}`}>
                <FlatMolecule snapshot={structureOf(key)!} className="h-24 w-full" />
                <span className="mt-1 text-sm leading-5 text-ink">{nameOf(key, i18n.language)}</span>
                <span className="mt-auto flex items-center justify-between pt-1"><BandTag band={entry.band} /><span className="game-display text-md tabular-nums text-ink">{entry.score}</span></span>
                {board && key === season.featuredKey && <span className="mt-1 text-2xs text-gold">{t("game:arena.featured")}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}
