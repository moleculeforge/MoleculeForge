/** Screen 04: the calculation between a finished drawing and its score, as a puzzle or as a formula. */
import { useTranslation } from "react-i18next";
import { Button, Segmented, cx, inputClass } from "@/design-system/primitives";
import { formatNumber } from "@/lib/i18n";
import { type CalcFacts, enthalpyLabel, type ProField, proFields } from "@shared/calculations.ts";
import { elementBySymbol } from "@shared/chemistryConstants.ts";
import { answered, type Draft } from "./answers";
import { Atom, PUZZLES, YesNo } from "./puzzles";

const UNIT: Readonly<Partial<Record<ProField, string>>> = { molarMassAnswer: "g/mol", enthalpyAnswer: "kJ/mol" };

/** Reference values for exactly the atoms and bonds of this molecule. */
function Reference({ facts }: { facts: CalcFacts }) {
  const { t, i18n } = useTranslation();
  const n = (v: number, digits: number, fixed = false) => formatNumber(v, i18n.language, digits, fixed);
  return (
    <details className="mb-4 rounded-lg bg-surface-2 px-3 py-2 text-sm" open>
      <summary className="cursor-pointer text-ink-2">{t("game:calc.reference")}</summary>
      <table className="mt-2 w-full tabular-nums">
        <thead><tr className="text-2xs text-ink-3"><th className="text-start font-medium">{t("game:drawer.element")}</th><th className="text-end font-medium">g/mol</th><th className="text-end font-medium">χ</th></tr></thead>
        <tbody>
          {Object.keys(facts.composition).map((s) => (
            <tr key={s} className="border-t border-line"><td className="py-1"><Atom symbol={s} size={20} className="me-2 align-middle" />{t(`elements:element.${s}`)}</td><td className="text-end">{n(elementBySymbol(s)!.weight, 3)}</td><td className="text-end">{elementBySymbol(s)!.en === null ? "–" : n(elementBySymbol(s)!.en!, 2, true)}</td></tr>
          ))}
        </tbody>
      </table>
      {facts.topic === "ENTHALPY" && facts.census && (
        <p className="mt-2 border-t border-line pt-2 text-xs text-ink-2">{facts.census.map((b) => <span key={b.key} className="me-3 whitespace-nowrap"><span className="font-mono">{enthalpyLabel(b.key)}</span> {b.kj}</span>)}</p>
      )}
      {facts.topic === "UNSATURATION" && <p className="mt-2 border-t border-line pt-2 font-mono text-xs text-ink-2">(2C + 2 + N − H − X) / 2</p>}
      {facts.topic === "FORMAL_CHARGE" && <p className="mt-2 border-t border-line pt-2 text-xs text-ink-2"><span className="font-mono">FC = V − (2·LP + B)</span>. {t("game:calc.charge.known", { element: facts.charge.element, valence: facts.charge.valence, pairs: facts.charge.lonePairs, bonds: facts.charge.bonds })}</p>}
    </details>
  );
}

export function CalcPanel({ facts, band, pro, onPro, draft, onDraft, mistakes, puzzleMissed, firstTryGone, busy, onCheck, onSkip, onBack }: {
  facts: CalcFacts; band: number; pro: boolean; onPro: (pro: boolean) => void; draft: Draft; onDraft: (patch: Partial<Draft>) => void;
  mistakes: readonly ProField[]; puzzleMissed: boolean; firstTryGone: boolean; busy: boolean; onCheck: () => void; onSkip: () => void; onBack: () => void;
}) {
  const { t, i18n } = useTranslation();
  const Puzzle = PUZZLES[facts.topic];
  const factor = (value: number) => formatNumber(value, i18n.language, 2, true);
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        if (answered(facts, draft, pro, i18n.language) && !busy) onCheck();
      }}
      data-testid="calc-panel"
      data-topic={facts.topic}
    >
      <div className="min-h-0 flex-1 overflow-auto p-5 low:px-3 low:py-2">
        <h2 className="game-display text-xl text-ink low:text-lg">{t(`game:calc.title.${facts.topic}`)}</h2>
        <p className="mb-4 mt-1 text-sm text-ink-2 low:mb-2">{t(pro ? "game:calc.proIntro" : `game:calc.intro.${facts.topic}`)}</p>
        <div className="mb-4 low:mb-2">
          <Segmented value={pro ? "PRO" : "VISUAL"} onChange={(v) => onPro(v === "PRO")} label={t("game:calc.mode")} options={[{ value: "VISUAL", label: t("game:calc.puzzle", { factor: factor(1) }) }, { value: "PRO", label: t("game:calc.formula", { factor: factor(firstTryGone ? 0.94 : band >= 7 ? 1.12 : 1.08) }) }]} />
        </div>
        {pro ? (
          <>
            <Reference facts={facts} />
            <div className="space-y-4">
              {proFields(facts).map((field) => {
                const wrong = mistakes.includes(field);
                return (
                  <div key={field} data-testid={`field-${field}`} data-wrong={wrong}>
                    <label htmlFor={`calc-${field}`} className="mb-1.5 flex items-baseline justify-between gap-2 text-sm text-ink-2">
                      <span>{t(`game:calc.field.${field}`, field === "formalChargeAnswer" ? { element: facts.charge.element } : {})}</span>
                      {wrong && <span className="text-xs text-warning">{t("game:calc.again")}</span>}
                    </label>
                    {field === "isPolarAnswer" ? (
                      <YesNo value={draft.polar} onChange={(polar) => onDraft({ polar })} yes={t("game:calc.pull.polar")} no={t("game:calc.pull.nonpolar")} label={t("game:calc.field.isPolarAnswer")} wrong={wrong} />
                    ) : (
                      <span className="relative block">
                        <input
                          id={`calc-${field}`}
                          value={draft.fields[field] ?? ""}
                          onChange={(e) => onDraft({ fields: { ...draft.fields, [field]: e.target.value } })}
                          inputMode={field === "formalChargeAnswer" ? "text" : "decimal"}
                          autoComplete="off"
                          className={cx(inputClass, "w-full pe-16 font-mono", wrong && "outline outline-2 outline-warning")}
                        />
                        {UNIT[field] && <span className="pointer-events-none absolute inset-y-0 end-3 grid place-items-center text-xs text-ink-3">{UNIT[field]}</span>}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <Puzzle facts={facts} draft={draft} onDraft={onDraft} />
        )}
        {(mistakes.length > 0 && pro) || (puzzleMissed && !pro) ? (
          <p className="mt-4 rounded-lg bg-warning-soft px-3 py-2 text-sm text-ink" role="status" data-testid="calc-hint">{t(pro ? "game:calc.proMissed" : `game:calc.missed.${facts.topic}`)}</p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-line p-4 low:gap-1 low:px-2 low:py-1">
        <Button type="button" variant="ghost" onClick={onBack} data-testid="calc-back">{t("game:calc.back")}</Button>
        <Button type="button" variant="ghost" onClick={onSkip} disabled={busy} data-testid="calc-skip">{t("game:calc.skip", { factor: factor(0.94) })}</Button>
        <Button type="submit" variant="primary" className="ms-auto" loading={busy} disabled={!answered(facts, draft, pro, i18n.language)} data-testid="calc-check">{t("game:calc.check")}</Button>
      </div>
    </form>
  );
}
