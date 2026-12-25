/** Screen 05: the card turns over, the score is taken apart, and the reaction can be played again. */
import { Check, Images, Repeat, Share2, Sprout } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/design-system/primitives";
import { formatNumber } from "@/lib/i18n";
import { useApp } from "@/state/app";
import type { SynthesisScored } from "@shared/api.ts";
import { ALBUMS } from "@shared/albums.ts";
import { displayFormula } from "@shared/canonical.ts";
import { PASS_TIERS } from "@shared/rewards.ts";
import { isRankedMode } from "@shared/submission.ts";
import { withTerrarium } from "../lab/arrange";
import { catalog, factOf, nameOf } from "../lib/chem";
import { cheer, report } from "../lib/say";
import { audio } from "../state/audio";
import { type Challenge, saveLab, useGame } from "../state/game";
import { CardCover, CardFront } from "../ui/MoleculeCard";
import { Stardust } from "../ui/parts";
import type { Built } from "./flow";

function Line({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-start gap-2.5 text-sm text-ink-2">
      <span className="mt-0.5 grid size-4 shrink-0 place-items-center text-success" aria-hidden="true">{icon ?? <Check className="size-4" />}</span>
      <span>{children}</span>
    </li>
  );
}

export function VictoryPanel({ built, result, challenge, onReplay, primary, onKeep }: {
  built: Built; result: SynthesisScored; challenge: Challenge; onReplay: () => void; primary: { label: string; run: () => void }; onKeep: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const codex = useGame((s) => s.codex);
  const lab = useGame((s) => s.lab);
  const profile = useGame((s) => s.profile);
  const online = useGame((s) => s.service.online);
  const theme = useGame((s) => s.theme);
  const [shown, setShown] = useState(false);
  const [saving, setSaving] = useState<"lab" | "share" | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setShown(true);
      audio.play({ kind: "flip" });
    }, 420);
    return () => window.clearTimeout(timer);
  }, []);

  const entry = result.key ? (catalog.get(result.key) ?? null) : null;
  const name = entry ? nameOf(entry.key, lang) : t("game:victory.unnamed", { formula: displayFormula(result.formula) });
  const { score } = result;
  const inLab = result.key !== null && lab.items.some((i) => i.item === "TERRARIUM" && i.molecule === result.key);
  const discovered = codex?.cards.flatMap((c) => c.key ?? []) ?? [];
  const tier = PASS_TIERS.find((p) => result.seasonScore >= p && result.seasonScore - result.rankedDelta < p);

  const showInLab = async () => {
    if (!result.key) return;
    setSaving("lab");
    try {
      const next = withTerrarium(useGame.getState().lab, discovered, result.key);
      if (!next) useApp.getState().pushToast({ tone: "info", title: t("game:victory.labFull") });
      else {
        await saveLab(next);
        audio.play({ kind: "sticker" });
        cheer(t("game:victory.inLabTitle"), t("game:victory.inLabBody", { name }));
      }
    } catch (error) {
      report(error);
    } finally {
      setSaving(null);
    }
  };
  const share = async () => {
    setSaving("share");
    try {
      const [{ sharePng }, { shareCardSvg, CARD_SIZE }] = await Promise.all([import("../cards/render"), import("../cards/shareCard")]);
      const svg = shareCardSvg({
        snapshot: built.snapshot, name, formula: result.formula, score: score.final, base: score.base, theme, lang,
        words: { points: t("game:victory.points"), band: t("game:gauge.band", { band: score.band }), line: t("game:share.line") },
      });
      if (await sharePng(svg, CARD_SIZE, `moleculeforge-${result.key ?? result.formula}`, t("game:share.text", { name, score: score.final }))) cheer(t("game:share.done"));
    } catch (error) {
      report(error);
    } finally {
      setSaving(null);
    }
  };

  const factor = (value: number) => formatNumber(value, lang, 2, true);
  const terms = [["base", String(score.base)], ["precision", factor(score.precision)], ["calculation", factor(score.calculation)], ["autonomy", factor(score.autonomy)]] as const;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="victory-panel" data-score={score.final}>
      <div className="min-h-0 flex-1 overflow-auto p-5 low:px-3 low:py-2">
        <div className="mb-5 flex gap-4 max-md:flex-col max-md:items-center low:mb-3 low:flex-row low:items-start">
          <div className="flip h-60 w-44 shrink-0 low:h-48 low:w-36" data-face={shown ? "front" : "back"} data-testid="victory-card">
            <div className="flip-inner">
              <div className="flip-face" aria-hidden={!shown}><CardFront name={name} formula={result.formula} band={score.band} snapshot={built.snapshot} /></div>
              <div className="flip-face" data-side="back" aria-hidden={shown}><CardCover band={score.band} /></div>
            </div>
          </div>
          <div className="min-w-0">
            <h2 className="game-display text-xl text-ink" tabIndex={-1}>{t(result.firstDiscovery ? "game:victory.titleNew" : "game:victory.title", { name })}</h2>
            <p className="game-display mt-1 text-3xl tabular-nums text-gold" data-testid="victory-score">{score.final}<span className="ms-2 text-sm text-ink-3">{t("game:victory.points")}</span></p>
            {entry && <p className="mt-2 text-sm leading-5 text-ink-2">{factOf(entry, lang)}</p>}
            {!entry && <p className="mt-2 text-sm leading-5 text-ink-2">{t(result.nearKey ? "game:victory.near" : "game:victory.uncharted", { name: result.nearKey ? nameOf(result.nearKey, lang) : "" })}</p>}
          </div>
        </div>

        <div className="mb-5 grid grid-cols-[repeat(4,1fr)] gap-x-4 rounded-lg bg-surface-2 p-3" aria-label={t("game:victory.breakdown")} data-testid="score-breakdown">
          {terms.map(([key, value], i) => (
            <div key={key} className="relative min-w-0 text-center">
              {i > 0 && <span className="absolute -start-2.5 top-0.5 text-sm text-ink-3" aria-hidden="true">×</span>}
              <p className="font-mono text-md tabular-nums text-ink">{value}</p>
              <p className="mt-0.5 text-2xs text-ink-3">{t(`game:victory.term.${key}`)}</p>
            </div>
          ))}
          <p className="col-span-4 mt-2 border-t border-line pt-2 text-xs text-ink-3">
            {[
              challenge.invalid > 0 && t("game:victory.why.retries", { count: challenge.invalid }),
              challenge.hints > 0 && t("game:victory.why.hints", { count: challenge.hints }),
              t(`game:victory.why.${result.calcMode === "SKIPPED" ? "skipped" : result.firstTryPro ? "firstTry" : result.calcMode === "PRO_FORMULA" ? "laterTry" : "puzzle"}`),
            ].filter(Boolean).join(" ")}
          </p>
        </div>

        <ul className="space-y-2">
          {result.firstDiscovery && <Line>{t("game:victory.discovery", { count: codex?.cards.length ?? 1 })}</Line>}
          {!isRankedMode(challenge.mode) && <Line>{t("game:victory.zen")}</Line>}
          {isRankedMode(challenge.mode) && (profile || !online) && (
            <Line>{result.rankedDelta > 0 ? t("game:victory.month", { points: result.rankedDelta, total: result.seasonScore }) : t("game:victory.noGain", { best: result.previousBest })}</Line>
          )}
          {isRankedMode(challenge.mode) && online && !profile && <Line>{t("game:victory.guest")}</Line>}
          {result.rank !== null && result.rank > 0 && <Line>{t("game:victory.rank", { rank: result.rank })}</Line>}
          <Line icon={<Stardust amount={result.stardust} className="[&>span:not(.sr-only)]:hidden" />}>{t("game:victory.stardust", { count: result.stardust })}</Line>
          {result.featured && <Line>{t("game:victory.featured")}</Line>}
          {result.questsCompleted.map((q) => <Line key={q}>{t("game:victory.quest", { visitor: t(`game:quest.${q}.visitor`) })}</Line>)}
          {result.albumsCompleted.map((code) => <Line key={code} icon={<Images className="size-4" />}>{t("game:victory.album", { album: t(`game:album.${code}`), reward: t(`game:cosmetic.${ALBUMS.find((a) => a.code === code)!.reward}`) })}</Line>)}
          {tier !== undefined && <Line>{t("game:victory.tier", { tier: PASS_TIERS.indexOf(tier) + 1 })}</Line>}
        </ul>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 border-t border-line p-4 low:flex-nowrap low:gap-0 low:px-1.5 low:py-1">
        <Button variant="ghost" icon={<Repeat className="size-4" />} onClick={onReplay} data-testid="replay"><span className="low:sr-only">{t("game:victory.replay")}</span></Button>
        {result.key && <Button variant="ghost" icon={<Sprout className="size-4" />} onClick={() => void showInLab()} loading={saving === "lab"} disabled={inLab} data-testid="to-lab"><span className="low:sr-only">{t(inLab ? "game:victory.alreadyInLab" : "game:victory.toLab")}</span></Button>}
        <Button variant="ghost" icon={<Share2 className="size-4" />} onClick={() => void share()} loading={saving === "share"} data-testid="share"><span className="low:sr-only">{t("game:victory.share")}</span></Button>
        <span className="ms-auto flex gap-1.5">
          <Button variant="ghost" onClick={onKeep} data-testid="keep-drawing">{t("game:victory.keep")}</Button>
          <Button variant="primary" onClick={primary.run} data-testid="victory-next">{primary.label}</Button>
        </span>
      </div>
    </div>
  );
}
