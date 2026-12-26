/** Screen 02: the player's own lab, with everything there is to do on one shelf. */
import { Images, Medal as MedalIcon, Moon, Puzzle, Stethoscope } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "@/design-system/overlays";
import { Button, cx } from "@/design-system/primitives";
import { formatNumber } from "@/lib/i18n";
import type { MysteryState } from "@shared/api.ts";
import { ALBUMS } from "@shared/albums.ts";
import { QUESTS } from "@shared/quests.ts";
import type { GameMode } from "@shared/submission.ts";
import { LabStage } from "../lab/LabStage";
import { shownLayout } from "../lab/room";
import { nameOf } from "../lib/chem";
import { attempt } from "../lib/say";
import { useShape } from "../lib/shape";
import { Medal } from "../medals/Medal";
import { go, play, useGame } from "../state/game";
import { loadBoard, useSeason } from "../state/season";
import { ClueText } from "../studio/Mission";
import { OrbitSays, useTimeLeft } from "../ui/parts";
import { SeasonBanner } from "../ui/SeasonBanner";
import { Shell } from "../ui/Shell";
import { openAlbums } from "./CodexScreen";
import { ArenaPicker } from "./ArenaPicker";
import { ClinicPanel } from "./ClinicPanel";

const ICON: Readonly<Record<GameMode, ReactNode>> = {
  STORY_CLINIC: <Stethoscope className="size-6" />, DAILY_MYSTERY: <Puzzle className="size-6" />, RANKED_ARENA: <MedalIcon className="size-6" />, STICKER_ALBUMS: <Images className="size-6" />, ZEN_SANDBOX: <Moon className="size-6" />,
};
const SHELF = ["STORY_CLINIC", "DAILY_MYSTERY", "RANKED_ARENA", "STICKER_ALBUMS", "ZEN_SANDBOX"] as const;

function MysteryNote({ mystery }: { mystery: MysteryState }) {
  const { t } = useTranslation();
  const left = useTimeLeft(mystery.nextAt);
  return <>{mystery.solved ? t("game:mystery.solved", { left }) : t("game:mystery.open")}</>;
}

/** Last month's ten champions. */
function Museum({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const board = useSeason((s) => s.board);
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("game:museum.title")} description={t("game:museum.note")} width="md">
      {!board?.museum.length ? <p className="text-sm text-ink-2">{t("game:museum.empty")}</p> : (
        <ol className="divide-y divide-line" data-testid="museum">
          {board.museum.map((piece) => (
            <li key={piece.rank} className="flex items-center gap-3 py-2">
              <span className="w-7 text-end font-mono text-sm tabular-nums text-ink-3">{piece.rank}</span>
              <Medal code={piece.medal} width={30} />
              <span className="min-w-0 flex-1 text-sm"><span className="block truncate text-ink">{piece.handle}</span><span className="block truncate text-xs text-ink-3">{piece.molecule ? nameOf(piece.molecule, i18n.language) : t("game:museum.uncharted")}</span></span>
              <span className="text-sm tabular-nums text-ink-2">{formatNumber(piece.score, i18n.language, 0)}</span>
              <Button size="sm" variant="ghost" onClick={() => go("decorate", piece.handle)}>{t("game:arena.visit")}</Button>
            </li>
          ))}
        </ol>
      )}
    </Dialog>
  );
}

export default function HubScreen() {
  const { t, i18n } = useTranslation();
  const shape = useShape();
  const phone = shape !== "wide";
  const profile = useGame((s) => s.profile);
  const online = useGame((s) => s.service.online);
  const service = useGame((s) => s.service);
  const codex = useGame((s) => s.codex);
  const lab = useGame((s) => s.lab);
  const theme = useGame((s) => s.theme);
  const skin = useGame((s) => s.skin);
  const board = useSeason((s) => s.board);
  const [panel, setPanel] = useState<"clinic" | "arena" | "museum" | null>(null);
  const [mystery, setMystery] = useState<MysteryState | null>(null);
  useEffect(() => {
    void loadBoard();
    let here = true;
    service.mystery(null).then((m) => here && setMystery(m), () => undefined); // the shelf still opens the mystery, which then says what is wrong
    return () => {
      here = false;
    };
  }, [service]);

  const built = useMemo(() => codex?.cards.flatMap((c) => c.key ?? []) ?? [], [codex]);
  const exhibits = useMemo(() => board?.museum.slice(0, 3).map(({ rank, molecule }) => ({ rank, molecule })) ?? [], [board]);
  const helped = codex?.quests.length ?? 0;
  const stickers = codex?.albums.reduce((s, a) => s + a.found, 0) ?? 0;
  const allStickers = ALBUMS.reduce((s, a) => s + a.molecules.length, 0);
  const n = (v: number) => formatNumber(v, i18n.language, 0);

  const start: Readonly<Record<GameMode, () => void>> = {
    STORY_CLINIC: () => setPanel("clinic"), RANKED_ARENA: () => setPanel("arena"), STICKER_ALBUMS: openAlbums,
    DAILY_MYSTERY: () => attempt(() => play({ mode: "DAILY_MYSTERY" })), ZEN_SANDBOX: () => attempt(() => play({ mode: "ZEN_SANDBOX" })),
  };
  const state: Readonly<Record<GameMode, ReactNode>> = {
    STORY_CLINIC: t("game:hub.helped", { done: helped, total: QUESTS.length }),
    DAILY_MYSTERY: mystery ? <MysteryNote mystery={mystery} /> : null,
    RANKED_ARENA: board?.me ? t("game:hub.rank", { rank: n(board.me.rank) }) : t(online ? "game:hub.rankNone" : "game:hub.rankOffline"),
    STICKER_ALBUMS: t("game:hub.stickers", { found: stickers, total: allStickers }),
    ZEN_SANDBOX: t("game:hub.zen"),
  };
  const greeting = codex && codex.cards.length === 0 ? t("game:hub.greetNew") : mystery && !mystery.solved && mystery.clues[0] ? <><span className="text-ink-3">{t("game:hub.greetMystery")} </span><ClueText clue={mystery.clues[0]} /></> : t("game:hub.greet", { count: codex?.cards.length ?? 0 });

  return (
    <Shell
      title={profile ? t("game:hub.titleOf", { handle: profile.handle }) : t("game:hub.title")}
      scroll={phone}
      backdrop={<LabStage layout={shownLayout(lab, built)} theme={theme} skin={skin} exhibits={exhibits} label={t("game:hub.scene")} className={cx("!absolute", shape === "low" ? "inset-y-0 start-0 w-[46%] [mask-image:linear-gradient(90deg,#000_84%,transparent)] rtl:[mask-image:linear-gradient(270deg,#000_84%,transparent)]" : "inset-0", shape === "tall" && "bottom-[45%] [mask-image:linear-gradient(#000_72%,transparent)]")} />}
    >
      <div className={cx("pointer-events-none flex flex-col gap-4", shape === "wide" ? "h-full justify-between px-6 pb-20 pt-4" : shape === "tall" ? "pt-[34vh]" : "gap-3 ps-[44%]")} data-testid="hub">
        <div className="flex items-start justify-between gap-4 max-md:contents low:contents">
          <SeasonBanner className="pointer-events-auto w-72 max-md:order-2 max-md:w-full low:order-2 low:w-full" />
          {online && (
            <button type="button" onClick={() => setPanel("museum")} className="glass pointer-events-auto rounded-xl px-5 py-4 text-start hover:bg-surface-2 max-md:order-4 low:order-4" data-testid="open-museum">
              <span className="game-display block text-md text-ink">{t("game:museum.title")}</span>
              <span className="mt-1.5 flex items-center gap-1">{board?.museum.length ? board.museum.slice(0, 5).map((p) => <Medal key={p.rank} code={p.medal} width={24} />) : <span className="max-w-52 text-sm text-ink-3">{t("game:museum.soon")}</span>}</span>
            </button>
          )}
        </div>
        <div className="max-md:order-3 low:order-3">
          <OrbitSays text={greeting} outfit={lab.outfit} size={phone ? 56 : 84} live={false} className="pointer-events-auto mb-3 w-fit" />
          <ul className="glass pointer-events-auto grid grid-cols-5 divide-x divide-line overflow-hidden rounded-xl max-md:grid-cols-1 max-md:divide-x-0 max-md:divide-y rtl:divide-x-reverse low:grid-cols-1 low:divide-x-0 low:divide-y">
            {SHELF.map((mode) => (
              <li key={mode}>
                <button type="button" onClick={start[mode]} className="group flex h-full w-full items-start gap-3 p-4 text-start transition-colors duration-1 hover:bg-surface-2" data-testid={`mode-${mode}`}>
                  <span className="mt-0.5 text-accent transition-transform duration-3 group-hover:-translate-y-0.5" aria-hidden="true">{ICON[mode]}</span>
                  <span className="min-w-0">
                    <span className="game-display block text-md text-ink">{t(`game:mode.${mode}.title`)}</span>
                    <span className="mt-0.5 block text-xs leading-4 text-ink-2">{t(`game:mode.${mode}.line`)}</span>
                    <span className="mt-2 block text-xs tabular-nums text-ink-3">{state[mode]}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <ClinicPanel open={panel === "clinic"} onOpenChange={(open) => setPanel(open ? "clinic" : null)} />
      <ArenaPicker open={panel === "arena"} onOpenChange={(open) => setPanel(open ? "arena" : null)} />
      <Museum open={panel === "museum"} onOpenChange={(open) => setPanel(open ? "museum" : null)} />
    </Shell>
  );
}
