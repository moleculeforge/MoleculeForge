/** The five visual puzzles. Each shows the idea behind a number before the number itself. */
import { Minus, Plus } from "lucide-react";
import { type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";
import { cx } from "@/design-system/primitives";
import { formatNumber } from "@/lib/i18n";
import { type CalcFacts, enthalpyLabel } from "@shared/calculations.ts";
import { elementBySymbol, elementByZ } from "@shared/chemistryConstants.ts";
import { atomColor, inkOn } from "../lib/colors";
import type { Draft } from "./answers";

export interface PuzzleProps {
  readonly facts: CalcFacts;
  readonly draft: Draft;
  readonly onDraft: (patch: Partial<Draft>) => void;
}

/** A number with a button on either side; large counts can be typed. */
export function Stepper({ value, onChange, label, max = 999, testId }: { value: number; onChange: (value: number) => void; label: string; max?: number; testId?: string }) {
  const { t } = useTranslation();
  const set = (v: number) => onChange(Math.max(0, Math.min(max, v)));
  const button = "grid size-9 shrink-0 place-items-center rounded bg-surface-2 text-ink-2 hairline hover:bg-surface-3 hover:text-ink disabled:opacity-40";
  return (
    <span className="inline-flex items-center gap-1" role="group" aria-label={label} data-testid={testId}>
      <button type="button" className={button} onClick={() => set(value - 1)} disabled={value === 0} aria-label={t("game:calc.less", { name: label })} data-testid={testId && `${testId}-less`}><Minus className="size-4" aria-hidden="true" /></button>
      <input
        type="text"
        inputMode="numeric"
        value={value}
        onChange={(e) => set(Number.parseInt(e.target.value.replace(/\D/g, ""), 10) || 0)}
        onFocus={(e) => e.target.select()}
        aria-label={label}
        className="h-9 w-12 rounded bg-surface-1 text-center font-mono text-md tabular-nums text-ink hairline"
        data-testid={testId && `${testId}-value`}
      />
      <button type="button" className={button} onClick={() => set(value + 1)} aria-label={t("game:calc.more", { name: label })} data-testid={testId && `${testId}-more`}><Plus className="size-4" aria-hidden="true" /></button>
    </span>
  );
}

export function Atom({ symbol, size = 34, className }: { symbol: string; size?: number; className?: string }) {
  const color = atomColor(symbol);
  return <span className={cx("inline-grid shrink-0 place-items-center rounded-full font-mono font-semibold shadow-1", className)} style={{ width: size, height: size, fontSize: size * 0.4, background: color, color: inkOn(color) }}>{symbol}</span>;
}

/** Molar mass: put the right atoms in the other pan and the beam comes level. */
function MassBalance({ facts, draft, onDraft }: PuzzleProps) {
  const { t, i18n } = useTranslation();
  const symbols = Object.keys(facts.composition);
  const weigh = (s: string) => (draft.counts[s] ?? 0) * elementBySymbol(s)!.weight;
  const mass = symbols.reduce((sum, s) => sum + weigh(s), 0);
  const level = symbols.every((s) => (draft.counts[s] ?? 0) === facts.composition[s]);
  const lean = level ? 0 : Math.max(-13, Math.min(13, ((mass - facts.molarMass) / facts.molarMass) * 26)) || (mass < facts.molarMass ? -2 : 2);
  const rad = (lean * Math.PI) / 180;
  const pan = (side: 1 | -1) => ({ x: 160 + side * 104 * Math.cos(rad), y: 46 + side * 104 * Math.sin(rad) });
  const [left, right] = [pan(-1), pan(1)];
  let stack = 0;
  return (
    <>
      <svg viewBox="0 0 320 178" className="w-full" role="img" aria-label={t(level ? "game:calc.mass.level" : mass < facts.molarMass ? "game:calc.mass.light" : "game:calc.mass.heavy")} data-testid="mass-balance" data-level={level}>
        <path d="M160 46V160M126 166Q160 152 194 166Z" className="fill-surface-3 stroke-ink-3" strokeWidth="4" strokeLinejoin="round" strokeLinecap="round" />
        <g style={{ transition: "transform 420ms var(--spring-bounce)" }}>
          <line x1={left.x} y1={left.y} x2={right.x} y2={right.y} className="stroke-ink-2" strokeWidth="5" strokeLinecap="round" />
        </g>
        <circle cx="160" cy="46" r="8" className={level ? "fill-success" : "fill-ink-2"} />
        {[left, right].map((p, i) => (
          <g key={i} transform={`translate(${p.x} ${p.y})`}>
            <path d="M0 0L-38 74M0 0L38 74" className="stroke-ink-3" strokeWidth="1.5" />
            <path d="M-44 74H44Q34 90 0 90Q-34 90 -44 74Z" className="fill-surface-3 stroke-ink-3" strokeWidth="1.5" />
          </g>
        ))}
        <g transform={`translate(${left.x} ${left.y + 73})`}>
          <path d="M-27 0L-18 -34H18L27 0Z" className="fill-accent" />
          <circle cy="-39" r="6" fill="none" className="stroke-accent" strokeWidth="4" />
          <text textAnchor="middle" y="-10" className="game-display" fontSize="13" fill="hsl(var(--on-accent))">1 mol</text>
        </g>
        <g transform={`translate(${right.x} ${right.y + 73})`}>
          {symbols.map((s) => {
            // Each element is a slab as thick as its share of the real mass.
            const h = Math.min(66, (weigh(s) / facts.molarMass) * 58);
            stack += h;
            return h > 0 && <rect key={s} x="-24" y={-stack} width="48" height={h} rx={Math.min(2.5, h / 2)} fill={atomColor(s)} stroke="hsl(var(--ink) / 0.35)" strokeWidth="0.8" />;
          })}
        </g>
      </svg>
      <p className="mb-3 text-center font-mono text-sm tabular-nums text-ink-2">{formatNumber(mass, i18n.language, 3, true)} g/mol</p>
      <ul className="space-y-2">
        {symbols.map((s) => (
          <li key={s} className="flex items-center gap-3">
            <Atom symbol={s} />
            <span className="min-w-0 flex-1 text-sm text-ink-2">{t(`elements:element.${s}`)}<span className="ms-2 text-xs tabular-nums text-ink-3">{formatNumber(elementBySymbol(s)!.weight, i18n.language, 3)}</span></span>
            <Stepper value={draft.counts[s] ?? 0} onChange={(n) => onDraft({ counts: { ...draft.counts, [s]: n } })} label={t("game:calc.atomsOf", { name: t(`elements:element.${s}`) })} testId={`count-${s}`} />
          </li>
        ))}
      </ul>
    </>
  );
}

/** Formal charge: compare the electrons an atom arrives with to those it keeps. */
function ChargeTuner({ facts, draft, onDraft }: PuzzleProps) {
  const { t } = useTranslation();
  const { element, valence, lonePairs, bonds } = facts.charge;
  const row = (n: number, key: string, from = 0) => Array.from({ length: n }, (_v, i) => <span key={`${key}${i + from}`} className="size-3.5 rounded-full bg-info shadow-1" />);
  return (
    <>
      <div className="mb-4 space-y-3 rounded-lg bg-surface-2 p-4">
        <div className="flex items-center gap-3">
          <Atom symbol={element} />
          <div className="min-w-0 flex-1">
            <p className="text-xs text-ink-3">{t("game:calc.charge.alone", { element, count: valence })}</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5" aria-hidden="true">{row(valence, "v")}</div>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <Atom symbol={element} />
          <div className="min-w-0 flex-1">
            <p className="text-xs text-ink-3">{t("game:calc.charge.here", { pairs: lonePairs, bonds })}</p>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5" aria-hidden="true">
              {Array.from({ length: lonePairs }, (_v, i) => <span key={i} className="inline-flex gap-0.5 rounded-full bg-surface-3 p-0.5">{row(2, "p", i * 2)}</span>)}
              {Array.from({ length: bonds }, (_v, i) => <span key={i} className="inline-flex items-center">{row(1, "b", i)}<span className="h-1 w-4 rounded-e-full bg-ink-3" /></span>)}
            </div>
          </div>
        </div>
      </div>
      <p className="mb-2 text-sm text-ink-2">{t("game:calc.charge.pick")}</p>
      <div className="flex gap-1" role="radiogroup" aria-label={t("game:calc.charge.pick")}>
        {[-3, -2, -1, 0, 1, 2, 3].map((c) => (
          <button key={c} type="button" role="radio" aria-checked={draft.charge === c} onClick={() => onDraft({ charge: c })} className="h-11 min-w-0 flex-1 rounded bg-surface-2 font-mono text-md text-ink hairline hover:bg-surface-3 aria-checked:bg-accent aria-checked:text-accent-on" data-testid={`charge-${c}`}>
            {c > 0 ? `+${c}` : c < 0 ? `−${-c}` : "0"}
          </button>
        ))}
      </div>
    </>
  );
}

/** Degrees of unsaturation: every ring and every extra bond costs the molecule two hydrogens. */
function RingCounter({ draft, onDraft }: PuzzleProps) {
  const { t } = useTranslation();
  const total = draft.rings + draft.extra;
  const token = (key: string, path: ReactNode) => <svg key={key} viewBox="0 0 24 24" className="size-6 text-accent" aria-hidden="true">{path}</svg>;
  return (
    <>
      <div className="mb-4 flex min-h-24 flex-wrap content-center items-center justify-center gap-1.5 rounded-lg bg-surface-2 p-4" aria-hidden="true">
        {total === 0 && <span className="text-sm text-ink-3">{t("game:calc.rings.empty")}</span>}
        {Array.from({ length: Math.min(40, draft.rings) }, (_v, i) => token(`r${i}`, <path d="M12 3L20 7.5V16.5L12 21L4 16.5V7.5Z" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" />))}
        {Array.from({ length: Math.min(40, draft.extra) }, (_v, i) => token(`x${i}`, <path d="M4 9H20M4 15H20" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />))}
      </div>
      <ul className="space-y-3">
        {(["rings", "extra"] as const).map((kind) => (
          <li key={kind} className="flex items-center justify-between gap-3">
            <span>
              <span className="block text-sm text-ink">{t(`game:calc.rings.${kind}`)}</span>
              <span className="block text-xs text-ink-3">{t(`game:calc.rings.${kind}Note`)}</span>
            </span>
            <Stepper value={draft[kind]} onChange={(n) => onDraft({ [kind]: n })} label={t(`game:calc.rings.${kind}`)} max={60} testId={`unsaturation-${kind}`} />
          </li>
        ))}
      </ul>
      <p className="mt-3 border-t border-line pt-3 text-sm text-ink-2" data-testid="unsaturation-total">{t("game:calc.rings.total", { total })}</p>
    </>
  );
}

export function YesNo({ value, onChange, yes, no, label, wrong }: { value: boolean | null; onChange: (value: boolean) => void; yes: string; no: string; label: string; wrong?: boolean }) {
  return (
    <div className={cx("grid grid-cols-2 gap-1.5 rounded", wrong && "outline outline-2 outline-offset-4 outline-warning")} role="radiogroup" aria-label={label}>
      {([true, false] as const).map((v) => (
        <button key={String(v)} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)} className="min-h-10 rounded bg-surface-2 px-3 py-2 text-sm text-ink hairline hover:bg-surface-3 aria-checked:bg-accent aria-checked:text-accent-on" data-testid={v ? "polar-yes" : "polar-no"}>{v ? yes : no}</button>
      ))}
    </div>
  );
}

/** Electronegativity: who wins the shared electrons, and whether the pulls of the whole molecule cancel. */
function TugOfWar({ facts, draft, onDraft }: PuzzleProps) {
  const { t } = useTranslation();
  const only = Object.keys(facts.composition)[0]!;
  // Alphabetical order, so that the winner's side gives nothing away.
  const [a, b] = facts.pull ? [facts.pull.from, facts.pull.to].sort() as [string, string] : [only, only];
  const shift = draft.pull === null || draft.pull === "=" ? 0 : draft.pull === a ? -1 : 1;
  const rope = 160 + shift * 34;
  const id = useId();
  return (
    <>
      <svg viewBox="0 0 320 112" className="mb-3 w-full" aria-hidden="true">
        <defs>
          <linearGradient id={id} x1="0" x2="1">
            <stop offset="0" stopColor={shift < 0 ? "#f472b6" : "#38bdf8"} stopOpacity={shift === 0 ? 0.45 : 0.85} />
            <stop offset="0.5" stopColor="#a78bfa" stopOpacity="0.6" />
            <stop offset="1" stopColor={shift > 0 ? "#f472b6" : "#38bdf8"} stopOpacity={shift === 0 ? 0.45 : 0.85} />
          </linearGradient>
        </defs>
        <ellipse cx={rope} cy="54" rx="112" ry={shift === 0 ? 36 : 40} fill={`url(#${id})`} style={{ transition: "all 420ms var(--spring-bounce)" }} />
        <line x1="70" x2="250" y1="54" y2="54" className="stroke-ink" strokeWidth="5" strokeLinecap="round" strokeDasharray="9 7" />
        {[[a, 62], [b, 258]].map(([symbol, x], i) => (
          <g key={i} transform={`translate(${x} 54)`}>
            <circle r="27" fill={atomColor(String(symbol))} stroke="hsl(var(--ink) / 0.4)" />
            <text textAnchor="middle" dy="0.35em" fontSize="19" fontWeight="600" fontFamily="var(--font-mono)" fill={inkOn(atomColor(String(symbol)))}>{symbol}</text>
            {shift !== 0 && <text textAnchor="middle" y="50" fontSize="14" className="fill-ink-2">{(i === 0) === (shift < 0) ? "δ−" : "δ+"}</text>}
          </g>
        ))}
        <circle cx={rope - 6} cy="54" r="6" className="fill-info" stroke="#fff" />
        <circle cx={rope + 9} cy="54" r="6" className="fill-info" stroke="#fff" />
      </svg>
      <p className="mb-2 text-sm text-ink-2">{t("game:calc.pull.who")}</p>
      <div className="mb-5 grid grid-cols-3 gap-1.5" role="radiogroup" aria-label={t("game:calc.pull.who")}>
        {[a, "=", b].map((s, i) => (
          <button key={i} type="button" role="radio" aria-checked={draft.pull === s} onClick={() => onDraft({ pull: s })} className="min-h-10 rounded bg-surface-2 px-2 py-2 text-sm text-ink hairline hover:bg-surface-3 aria-checked:bg-accent aria-checked:text-accent-on" data-testid={s === "=" ? "pull-even" : `pull-${s}`}>
            {s === "=" ? t("game:calc.pull.even") : t(`elements:element.${s}`)}
          </button>
        ))}
      </div>
      <p className="mb-2 text-sm text-ink-2">{t("game:calc.pull.whole")}</p>
      <YesNo value={draft.polar} onChange={(polar) => onDraft({ polar })} yes={t("game:calc.pull.polar")} no={t("game:calc.pull.nonpolar")} label={t("game:calc.pull.whole")} />
    </>
  );
}

/** Bond enthalpy: one brick per bond, as wide as the energy it takes to break it. */
function EnergyBricks({ facts, draft, onDraft }: PuzzleProps) {
  const { t, i18n } = useTranslation();
  const census = facts.census ?? [];
  const sum = census.reduce((s, b) => s + b.kj * (draft.counts[b.key] ?? 0), 0);
  const colors = (key: string) => key.split("-").slice(0, 2).map((z) => atomColor(elementByZ(Number(z))!.symbol));
  return (
    <>
      <div className="mb-3 flex min-h-28 flex-wrap content-end items-end gap-1 rounded-lg bg-surface-2 p-3" aria-hidden="true">
        {sum === 0 && <span className="m-auto text-sm text-ink-3">{t("game:calc.bricks.empty")}</span>}
        {census.flatMap((b) => Array.from({ length: Math.min(60, draft.counts[b.key] ?? 0) }, (_v, i) => {
          const [from, to] = colors(b.key);
          return <span key={`${b.key}${i}`} className="grid h-7 place-items-center rounded-sm text-2xs font-semibold shadow-1" style={{ width: Math.max(26, b.kj / 11), background: `linear-gradient(90deg, ${from} 50%, ${to} 50%)` }}><span className="rounded-sm bg-surface-1 px-1 font-mono text-ink">{b.kj}</span></span>;
        }))}
      </div>
      <p className="mb-3 text-center font-mono text-sm tabular-nums text-ink-2">{formatNumber(sum, i18n.language, 0)} kJ/mol</p>
      <ul className="space-y-2">
        {census.map((b) => (
          <li key={b.key} className="flex items-center justify-between gap-3">
            <span className="text-sm text-ink"><span className="font-mono text-md">{enthalpyLabel(b.key)}</span><span className="ms-2 text-xs tabular-nums text-ink-3">{b.kj} kJ/mol</span></span>
            <Stepper value={draft.counts[b.key] ?? 0} onChange={(n) => onDraft({ counts: { ...draft.counts, [b.key]: n } })} label={t("game:calc.bondsOf", { bond: enthalpyLabel(b.key) })} testId={`bricks-${b.key}`} />
          </li>
        ))}
      </ul>
    </>
  );
}

export const PUZZLES: Readonly<Record<CalcFacts["topic"], (props: PuzzleProps) => ReactNode>> = {
  MOLAR_MASS: MassBalance, FORMAL_CHARGE: ChargeTuner, UNSATURATION: RingCounter, POLARITY: TugOfWar, ENTHALPY: EnergyBricks,
};
