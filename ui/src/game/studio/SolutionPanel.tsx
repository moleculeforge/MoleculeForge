/** The worked solution: the same sums the referee did, step by step, with this molecule's numbers. */
import { useTranslation } from "react-i18next";
import { Button } from "@/design-system/primitives";
import { decimalMark } from "@/lib/i18n";
import { type CalcFacts, workedSolution } from "@shared/calculations.ts";

export function SolutionPanel({ facts, name, onNext }: { facts: CalcFacts; name: string; onNext: () => void }) {
  const { t, i18n } = useTranslation();
  // Sums are written with decimal points; the reader's language may write commas.
  const mark = decimalMark(i18n.language);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="solution-panel">
      <div className="min-h-0 flex-1 overflow-auto p-5 low:px-3 low:py-2">
        <h2 className="game-display text-xl text-ink low:text-lg">{t("game:solution.title")}</h2>
        <p className="mb-5 mt-1 text-sm text-ink-2 low:mb-3">{t("game:solution.note", { name })}</p>
        <ol className="space-y-4">
          {workedSolution(facts).map((step, i) => (
            <li key={step.key} className="flex gap-3">
              <span className="game-display grid size-7 shrink-0 place-items-center rounded-full bg-accent-soft text-sm text-accent" aria-hidden="true">{i + 1}</span>
              <div className="min-w-0 flex-1">
                <p className="text-sm text-ink">{t(`game:solution.${step.key}`, step.params)}</p>
                <p className="mt-1.5 overflow-x-auto rounded bg-surface-2 px-3 py-2 font-mono text-sm leading-6 text-ink-2">{step.math.replace(/(\d)\.(?=\d)/g, `$1${mark}`)}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>
      <div className="flex justify-end border-t border-line p-4 low:px-2 low:py-1">
        <Button variant="primary" onClick={onNext} autoFocus data-testid="solution-next">{t("game:solution.next")}</Button>
      </div>
    </div>
  );
}
