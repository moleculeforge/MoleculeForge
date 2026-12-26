/** Study flashcards, the first gift of the monthly pass: one's own molecules, face up, name hidden. */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Formula } from "@/design-system/formula";
import { Dialog } from "@/design-system/overlays";
import { Button } from "@/design-system/primitives";
import { displayFormula } from "@shared/canonical.ts";
import { catalog, factOf, nameOf, structureOf } from "../lib/chem";
import { FlatMolecule } from "../scene/MoleculeStage";
import { audio } from "../state/audio";
import { useGame } from "../state/game";
import { CardFrame } from "./MoleculeCard";

const ROUND = 10;
/** Up to ten molecules in random order. */
function deal(molecules: readonly string[]): string[] {
  const deck = [...molecules];
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  return deck.slice(0, ROUND);
}

/** The bookshelf comes with the same tier, and is kept for good. */
export const useFlashcardsOpen = (): boolean => useGame((s) => s.codex?.owned.includes("DECOR_STUDY_SHELF") ?? false);

/** One round: a card that was not known goes back under the pile. */
function Round({ molecules, onAgain }: { molecules: readonly string[]; onAgain: () => void }) {
  const { t, i18n } = useTranslation();
  const [deck, setDeck] = useState(() => deal(molecules));
  const [turned, setTurned] = useState(false);
  const [seen, setSeen] = useState(0);
  const [size] = useState(deck.length);
  const entry = deck[0] ? catalog.get(deck[0]) : undefined;
  if (!entry) {
    return (
      <div className="py-8 text-center">
        <p className="text-md text-ink" role="status">{size > 0 ? t("game:flash.done", { known: size, seen }) : t("game:flash.empty")}</p>
        {size > 0 && <Button variant="primary" className="mt-4" onClick={onAgain} data-testid="flash-again">{t("game:flash.again")}</Button>}
      </div>
    );
  }
  const answer = (knew: boolean) => {
    setDeck((d) => (knew ? d.slice(1) : [...d.slice(1), d[0]!]));
    setSeen(seen + 1);
    setTurned(false);
  };
  return (
    <>
      <div className="flip mx-auto h-80 w-60" data-face={turned ? "back" : "front"} data-testid="flashcard" data-molecule={entry.key}>
        <div className="flip-inner">
          <div className="flip-face" aria-hidden={turned}><CardFrame band={entry.band}><FlatMolecule snapshot={structureOf(entry.key)!} className="size-full p-4" /></CardFrame></div>
          <div className="flip-face" data-side="back" aria-hidden={!turned}>
            <CardFrame band={entry.band}>
              {turned && (
                <div className="flex h-full flex-col justify-center overflow-auto p-5" role="status">
                  <p className="game-display text-xl leading-7 text-ink">{nameOf(entry.key, i18n.language)}</p>
                  <Formula value={displayFormula(entry.formula)} className="mt-1 font-mono text-sm text-ink-2" />
                  <p className="mt-3 text-sm leading-5 text-ink-2">{factOf(entry, i18n.language)}</p>
                </div>
              )}
            </CardFrame>
          </div>
        </div>
      </div>
      <div className="mt-5 flex justify-center gap-2">
        {turned ? (
          <>
            <Button onClick={() => answer(false)} data-testid="flash-repeat">{t("game:flash.repeat")}</Button>
            <Button variant="primary" onClick={() => answer(true)} data-testid="flash-knew">{t("game:flash.knew")}</Button>
          </>
        ) : (
          <Button
            variant="primary"
            onClick={() => {
              setTurned(true);
              audio.play({ kind: "flip" });
            }}
            data-testid="flash-flip"
          >
            {t("game:flash.flip")}
          </Button>
        )}
      </div>
      <p className="mt-3 text-center text-xs tabular-nums text-ink-3">{t("game:flash.left", { count: deck.length })}</p>
    </>
  );
}

export function Flashcards({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation();
  const codex = useGame((s) => s.codex);
  const [round, setRound] = useState(0);
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("game:flash.title")} description={t("game:flash.note")} width="sm">
      <Round key={round} molecules={codex?.cards.flatMap((c) => c.key ?? []) ?? []} onAgain={() => setRound(round + 1)} />
    </Dialog>
  );
}
