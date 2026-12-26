/** A spectrum: a broadened curve with the stick lines under it (SVG, design-token colours). */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { axisTicks, labelWidth, tickLabels } from "@/lib/plot";
import type { Line } from "./spectra";

export interface SpectrumPlotProps {
  /** Curve points in the plotted x unit. */
  x: readonly number[];
  y: readonly number[];
  /** Stick lines, x in the plotted unit. The tallest is drawn as high as the curve, unless `sticksOnAxis`. */
  sticks?: readonly Line[];
  /** The sticks are in the unit of the vertical axis (the curve's): draw them to it. */
  sticksOnAxis?: boolean;
  xLabel: string;
  yLabel: string;
  /** Draw x decreasing to the right (wavenumbers, chemical shifts). */
  invertX?: boolean;
  selected?: number | null;
  onPick?: (index: number) => void;
  stickTitle?: (line: Line) => string;
  height?: number;
  testId?: string;
}

export function SpectrumPlot({ x, y, sticks = [], sticksOnAxis = false, xLabel, yLabel, invertX = false, selected = null, onPick, stickTitle, height = 220, testId }: SpectrumPlotProps) {
  const { i18n } = useTranslation();
  const w = 600;
  const h = height;
  const view = useMemo(() => {
    const xmin = Math.min(...x);
    const xmax = Math.max(...x);
    const ymax = Math.max(...y, 0) || 1;
    const stickMax = Math.max(...sticks.map((s) => Math.abs(s.y)), 0) || 1;
    return { xmin, xmax, ymax, stickMax };
  }, [x, y, sticks]);
  if (x.length < 2) return null;
  const { xmin, xmax, ymax, stickMax } = view;
  const yAxis = axisTicks(0, ymax * 1.06, 4);
  const xAxis = axisTicks(xmin, xmax, 7);
  const yLabels = tickLabels(yAxis, i18n.language);
  const xLabels = tickLabels(xAxis, i18n.language);
  // The marks' labels stand between the axis and its name, so a long one ("1.25E17", "0.00015") moves the axis.
  const m = { l: Math.max(56, 26 + Math.max(...yLabels.map((label) => labelWidth(label, 10)))), r: 14, t: 10, b: 36 };
  const sx = (v: number) => {
    const f = (v - xmin) / (xmax - xmin || 1);
    return m.l + (invertX ? 1 - f : f) * (w - m.l - m.r);
  };
  const sy = (v: number) => h - m.b - (v / (ymax * 1.06)) * (h - m.t - m.b);
  const path = x.map((xv, i) => `${i ? "L" : "M"}${sx(xv).toFixed(1)},${sy(y[i] ?? 0).toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full" role="img" aria-label={`${yLabel} / ${xLabel}`} data-testid={testId}>
      {yAxis.values.map((v, i) => (
        <g key={`y${v}`}>
          <line x1={m.l} x2={w - m.r} y1={sy(v)} y2={sy(v)} className="stroke-line" strokeWidth={1} />
          <text x={m.l - 6} y={sy(v)} dy="0.32em" textAnchor="end" fontSize={10} className="fill-ink-3 font-mono">
            {yLabels[i]}
          </text>
        </g>
      ))}
      {xAxis.values.map((v, i) => (
        <text key={`x${v}`} x={sx(v)} y={h - m.b + 14} textAnchor="middle" fontSize={10} className="fill-ink-3 font-mono">
          {xLabels[i]}
        </text>
      ))}
      <text x={(m.l + w - m.r) / 2} y={h - 4} textAnchor="middle" fontSize={10} className="fill-ink-2">
        {xLabel}
      </text>
      <text x={12} y={(m.t + h - m.b) / 2} textAnchor="middle" fontSize={10} className="fill-ink-2" transform={`rotate(-90 12 ${(m.t + h - m.b) / 2})`}>
        {yLabel}
      </text>
      {sticks
        .filter((s) => s.x >= Math.min(xmin, xmax) && s.x <= Math.max(xmin, xmax))
        .map((s) => (
          <line
            key={s.index}
            x1={sx(s.x)}
            x2={sx(s.x)}
            y1={sy(0)}
            y2={sy(sticksOnAxis ? Math.abs(s.y) : (Math.abs(s.y) / stickMax) * ymax)}
            className={selected === s.index ? "stroke-accent" : "stroke-ink-3"}
            strokeWidth={selected === s.index ? 2.4 : 1}
            onClick={onPick ? () => onPick(s.index) : undefined}
            style={{ cursor: onPick ? "pointer" : undefined }}
          >
            {stickTitle && <title>{stickTitle(s)}</title>}
          </line>
        ))}
      <path d={path} fill="none" className="stroke-accent" strokeWidth={1.6} strokeLinejoin="round" />
    </svg>
  );
}
