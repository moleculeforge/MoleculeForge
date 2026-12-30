/** The Story Clinic's waiting room: twelve visitors, each with a molecule-shaped problem. */
import { Check } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Dialog } from "@/design-system/overlays";
import { cx } from "@/design-system/primitives";
import { QUESTS } from "@shared/quests.ts";
import { catalog, nameOf } from "../lib/chem";
import { attempt } from "../lib/say";
import { play, useGame } from "../state/game";
import { BandTag, Stardust } from "../ui/parts";
import { VisitorBadge } from "../ui/visitors";

export function ClinicPanel({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const codex = useGame((s) => s.codex);
  const done = new Set(codex?.quests ?? []);
  const built = new Set(codex?.storyMolecules ?? []);
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("game:clinic.title")} description={t("game:clinic.note", { done: done.size, total: QUESTS.length })} width="lg">
      <ol className="divide-y divide-line" data-testid="clinic">
        {QUESTS.map((quest) => {
          const target = quest.molecules.find((m) => !built.has(m)) ?? quest.molecules[0]!;
          return (
            <li key={quest.id}>
              <button
                type="button"
                onClick={() => {
                  onOpenChange(false);
                  attempt(() => play({ mode: "STORY_CLINIC", quest: quest.id, target }));
                }}
                className="flex w-full items-center gap-4 rounded px-2 py-3 text-start hover:bg-surface-2"
                data-testid={`quest-${quest.id}`}
              >
                <VisitorBadge id={quest.id} className={cx(done.has(quest.id) && "opacity-70")} />
                <span className="min-w-0 flex-1">
                  <span className="game-display block text-md text-ink">{t(`game:quest.${quest.id}.visitor`)}</span>
                  <span className="block text-sm leading-5 text-ink-2">{t(`game:quest.${quest.id}.wish`)}</span>
                  <span className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-ink-3">
                    {quest.molecules.map((m) => <span key={m} className="inline-flex items-center gap-1.5">{nameOf(m, i18n.language)}<BandTag band={catalog.get(m)!.band} /></span>)}
                  </span>
                </span>
                {done.has(quest.id) ? <span className="inline-flex items-center gap-1 text-sm text-success"><Check className="size-4" aria-hidden="true" />{t("game:clinic.helped")}</span> : <Stardust amount={quest.stardust} className="text-sm" />}
              </button>
            </li>
          );
        })}
      </ol>
    </Dialog>
  );
}
