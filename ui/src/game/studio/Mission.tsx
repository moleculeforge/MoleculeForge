/** What is being built and for whom: a visitor's request, the clues of the day, or a molecule from the arena. */
import { useTranslation } from "react-i18next";
import { cx } from "@/design-system/primitives";
import { displayFormula } from "@shared/canonical.ts";
import type { Clue } from "@shared/mystery.ts";
import { MYSTERY_SECONDS } from "@shared/mystery.ts";
import type { MysteryState } from "@shared/api.ts";
import { QUESTS } from "@shared/quests.ts";
import { Formula } from "@/design-system/formula";
import { catalog, nameOf } from "../lib/chem";
import { useGame } from "../state/game";
import { BandTag, useNow } from "../ui/parts";
import { VisitorBadge } from "../ui/visitors";

export function ClueText({ clue }: { clue: Clue }) {
  const { t, i18n } = useTranslation();
  if (clue.kind === "fact") return <>{i18n.language.startsWith("th") ? clue.textTh : clue.textEn}</>;
  if (clue.kind === "groups") {
    const list = String(clue.params.groups);
    return <>{list === "NONE" ? t("game:mystery.clue.noGroups") : t("game:mystery.clue.groups", { list: list.split(",").map((g) => t(`game:group.${g}`)).join(", ") })}</>;
  }
  if (clue.kind === "formula") return <>{t("game:mystery.clue.formula")} <Formula value={displayFormula(String(clue.params.formula))} className="font-mono" /></>;
  return <>{t(`game:mystery.clue.${clue.kind}`, clue.params)}</>;
}

/** Three minutes as a ring that empties. Nothing happens at zero except that every clue is out. */
export function MysteryTimer({ startedAt }: { startedAt: number }) {
  const { t } = useTranslation();
  const left = Math.max(0, MYSTERY_SECONDS - (useNow(500) - startedAt) / 1000);
  const text = `${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, "0")}`;
  return (
    <span className="inline-flex items-center gap-2" role="timer" aria-label={t("game:mystery.timer")} data-testid="mystery-timer">
      <svg viewBox="0 0 36 36" className="size-7 -rotate-90" aria-hidden="true">
        <circle cx="18" cy="18" r="15" fill="none" className="stroke-surface-3" strokeWidth="4" />
        <circle cx="18" cy="18" r="15" fill="none" className="stroke-accent" strokeWidth="4" strokeDasharray={94.25} strokeDashoffset={94.25 * (1 - left / MYSTERY_SECONDS)} strokeLinecap="round" />
      </svg>
      <span className="font-mono text-sm tabular-nums text-ink">{text}</span>
    </span>
  );
}

export function Mission({ mystery, className }: { mystery: MysteryState | null; className?: string }) {
  const { t, i18n } = useTranslation();
  const challenge = useGame((s) => s.challenge);
  const codex = useGame((s) => s.codex);
  if (!challenge) return null;
  const quest = challenge.quest ? QUESTS.find((q) => q.id === challenge.quest) : undefined;
  const target = challenge.target ? catalog.get(challenge.target) : undefined;
  if (challenge.mode === "DAILY_MYSTERY") {
    return (
      <section className={cx("p-4", className)} aria-label={t("game:mystery.title")} data-testid="mission-mystery">
        <h2 className="game-display text-lg text-ink">{t("game:mystery.title")}</h2>
        <ol className="mt-2 space-y-1.5" aria-live="polite">
          {mystery?.clues.map((clue, i) => <li key={clue.kind} className="flex gap-2 text-sm leading-5 text-ink-2" data-testid={`clue-${clue.kind}`}><span className="font-mono text-ink-3" aria-hidden="true">{i + 1}</span><span><ClueText clue={clue} /></span></li>)}
        </ol>
        <p className="mt-2 text-xs text-ink-3">{mystery && (mystery.clues.length < mystery.totalClues ? t("game:mystery.more", { count: mystery.totalClues - mystery.clues.length }) : t("game:mystery.allOut"))}</p>
      </section>
    );
  }
  if (quest) {
    const done = new Set(codex?.storyMolecules ?? []);
    return (
      <section className={cx("flex gap-3 p-4", className)} data-testid="mission-quest">
        <VisitorBadge id={quest.id} />
        <div className="min-w-0">
          <h2 className="game-display text-lg text-ink">{t(`game:quest.${quest.id}.visitor`)}</h2>
          <p className="mt-0.5 text-sm leading-5 text-ink-2">{t(`game:quest.${quest.id}.story`)}</p>
          <p className="mt-2 flex flex-wrap gap-1.5 text-xs">
            {quest.molecules.map((m) => (
              <span key={m} className={cx("rounded-full px-2.5 py-1", m === challenge.target ? "bg-accent text-accent-on" : "bg-surface-3 text-ink-2")}>{nameOf(m, i18n.language)}{done.has(m) ? " ✓" : ""}</span>
            ))}
          </p>
        </div>
      </section>
    );
  }
  if (target) {
    return (
      <section className={cx("flex items-start justify-between gap-3 p-4", className)} data-testid="mission-target">
        <div>
          <p className="text-xs text-ink-3">{t("game:studio.build")}</p>
          <h2 className="game-display text-lg text-ink">{nameOf(target.key, i18n.language)}</h2>
        </div>
        <BandTag band={target.band} />
      </section>
    );
  }
  return (
    <section className={cx("p-4", className)} data-testid="mission-free">
      <h2 className="game-display text-lg text-ink">{t(`game:mode.${challenge.mode}.title`)}</h2>
      <p className="mt-0.5 text-sm leading-5 text-ink-2">{t(`game:mode.${challenge.mode}.brief`)}</p>
    </section>
  );
}
