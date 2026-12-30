/** Six-sided mastery chart with its numbers beside it; pointing at one lights up the other. */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { cx } from "@/design-system/primitives";
import type { Mastery } from "@shared/mastery.ts";
import { corner, dots, RINGS, ring } from "../cards/radar";
import { masteryText } from "./download";

export function Radar({ values, className }: { values: readonly Mastery[]; className?: string }) {
  const { t } = useTranslation();
  const [lit, setLit] = useState<number | null>(null);
  const n = values.length;
  const at = dots(values, 100);
  return (
    <div className={cx("flex items-center gap-6 max-md:flex-col", className)} data-testid="radar">
      <svg viewBox="-118 -118 236 236" className="w-60 shrink-0" role="img" aria-label={t("game:mastery.title")}>
        {RINGS.map((k) => <polygon key={k} points={ring(n, 100 * k)} fill="none" className="stroke-line" strokeWidth="1" />)}
        {values.map((m, i) => {
          const [x, y] = corner(i, n, 100);
          return <line key={m.axis} x2={x} y2={y} className={i === lit ? "stroke-ink-3" : "stroke-line"} strokeWidth="1" />;
        })}
        <polygon points={at.map((p) => p.join(",")).join(" ")} className="fill-accent/10 stroke-accent" strokeWidth="2" strokeLinejoin="round" />
        {at.map(([x, y], i) => (
          <g key={values[i]!.axis} onPointerEnter={() => setLit(i)} onPointerLeave={() => setLit(null)}>
            <circle cx={x} cy={y} r="13" fill="transparent" />
            <circle cx={x} cy={y} r={i === lit ? 7 : 5} className="fill-accent stroke-surface-1" strokeWidth="2" />
          </g>
        ))}
        {values.map((m, i) => {
          const [x, y] = corner(i, n, 111);
          return <text key={m.axis} x={x} y={y + 4} textAnchor="middle" className={cx("text-[11px]", i === lit ? "fill-ink" : "fill-ink-3")}>{i + 1}</text>;
        })}
      </svg>
      <ol className="w-full min-w-0 flex-1 text-sm">
        {values.map((m, i) => (
          <li key={m.axis} onPointerEnter={() => setLit(i)} onPointerLeave={() => setLit(null)} className={cx("flex items-baseline gap-3 rounded-sm px-2 py-1.5", i === lit && "bg-surface-2")} data-axis={m.axis} data-found={m.found}>
            <span className="w-3 text-end tabular-nums text-ink-3">{i + 1}</span>
            <span className="min-w-0 flex-1"><span className="block text-ink">{t(`game:mastery.axis.${m.axis}.name`)}</span><span className="block text-xs leading-4 text-ink-3">{t(`game:mastery.axis.${m.axis}.note`)}</span></span>
            <span className="whitespace-nowrap tabular-nums text-ink">{masteryText(m, t)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
