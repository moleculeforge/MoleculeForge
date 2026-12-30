/** Lightweight SVG charts tuned to the design tokens (no external charting runtime). */
import { useTranslation } from "react-i18next";
import { formatNumber } from "@/lib/i18n";
import { axisTicks, labelWidth, spreadLabels, tickLabels } from "@/lib/plot";

export interface Series {
  name: string;
  points: [number, number][];
  tone: "accent" | "info" | "success" | "warning";
}

const STROKE = { accent: "stroke-accent", info: "stroke-info", success: "stroke-success", warning: "stroke-warning" };
const FILL = { accent: "fill-accent", info: "fill-info", success: "fill-success", warning: "fill-warning" };

export interface LineChartProps {
  series: Series[];
  xLabel: string;
  yLabel: string;
  height?: number;
  /** Mark each point as well as the line through them (a few computed points, rather than a trace). */
  points?: boolean;
  /** The marked point drawn larger (an index into every series). */
  selected?: number;
  /** The horizontal axis counts something: mark whole numbers only. */
  wholeX?: boolean;
}

export function LineChart({ series, xLabel, yLabel, height = 200, points = false, selected, wholeX = false }: LineChartProps) {
  const { i18n } = useTranslation();
  const w = 560;
  const h = height;
  const all = series.flatMap((s) => s.points);
  if (all.length === 0) return null;
  const xs = all.map((p) => p[0]);
  const ys = all.map((p) => p[1]);
  const xmin = Math.min(...xs);
  const xmax = Math.max(...xs);
  const ymin = Math.min(...ys);
  const ymax = Math.max(...ys);
  const pad = (ymax - ymin || 1) * 0.08;
  const y0 = ymin - pad;
  const y1 = ymax + pad;
  const yAxis = axisTicks(y0, y1);
  const xAxis = axisTicks(xmin, xmax, 5, wholeX);
  const yLabels = tickLabels(yAxis, i18n.language);
  const xLabels = tickLabels(xAxis, i18n.language);
  // The marks' labels stand between the axis and its name, so a long one ("0.00015") moves the axis.
  const m = { l: Math.max(52, 26 + Math.max(...yLabels.map((label) => labelWidth(label, 10)))), r: 12, t: 10, b: 34 };
  const sx = (x: number) => m.l + (xmax > xmin ? (x - xmin) / (xmax - xmin) : 0.5) * (w - m.l - m.r);
  const sy = (y: number) => h - m.b - ((y - y0) / (y1 - y0 || 1)) * (h - m.t - m.b);
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full" role="img" aria-label={`${yLabel} / ${xLabel}`}>
      {yAxis.values.map((v, i) => (
        <g key={`y${v}`}>
          <line x1={m.l} x2={w - m.r} y1={sy(v)} y2={sy(v)} className="stroke-line" strokeWidth={1} />
          <text x={m.l - 6} y={sy(v)} dy="0.32em" textAnchor="end" fontSize={10} className="fill-ink-3 font-mono">
            {yLabels[i]}
          </text>
        </g>
      ))}
      {/* One point has one place on the axis, whatever round values lie near it. */}
      {(xmax > xmin ? xAxis.values : []).map((v, i) => (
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
      {series.map((s) => (
        <g key={s.name}>
          <path
            d={s.points.map((p, i) => `${i ? "L" : "M"}${sx(p[0]).toFixed(1)},${sy(p[1]).toFixed(1)}`).join(" ")}
            fill="none"
            className={STROKE[s.tone]}
            strokeWidth={1.6}
            strokeLinejoin="round"
          />
          {points && s.points.map((p, i) => <circle key={i} cx={sx(p[0])} cy={sy(p[1])} r={i === selected ? 4 : 2} className={FILL[s.tone]} />)}
        </g>
      ))}
    </svg>
  );
}

/** One spin's orbitals, or both spins' where they share theirs: energies in rising order. */
export interface LevelSet {
  energiesEv: number[];
  /** Electrons in each: up to 2 where the spins share orbitals, up to 1 where each has its own. */
  occupations: number[];
  /** The highest occupied level's index (null: none). */
  homo?: number | null;
}

/** Levels nearer than this (eV) are one degenerate set, drawn side by side. */
const SAME_LEVEL_EV = 0.01;

/** "HOMO", "HOMO−2, −3" for a degenerate pair, "HOMO · LUMO" where the electrons end in the middle of a set. */
function levelName(indices: number[], homo: number): string {
  const names = (name: string, sign: string, steps: number[]) => steps.map((k, i) => (i ? `${sign}${k}` : `${name}${k ? `${sign}${k}` : ""}`)).join(", ");
  const occupied = indices.filter((i) => i <= homo).map((i) => homo - i);
  const empty = indices.filter((i) => i > homo).map((i) => i - homo - 1);
  return [names("HOMO", "−", occupied.sort((a, b) => a - b)), names("LUMO", "+", empty.sort((a, b) => a - b))].filter(Boolean).join(" · ");
}

/**
 * Frontier-orbital level diagram (occupied below, empty above the gap). `beta` is given where each spin has its own
 * orbitals: a radical's lowest empty level is then often a β one, well below the α ones.
 */
export function OrbitalLevels({ levels, beta, method }: { levels: LevelSet; beta?: LevelSet; method: string }) {
  const { t, i18n } = useTranslation();
  const sets = (beta ? [levels, beta] : [levels]).map((set, k) => {
    const homo = set.homo === undefined ? set.occupations.reduce((acc, occ, i) => (occ >= 0.5 ? i : acc), -1) : (set.homo ?? -1);
    const groups: { energy: number; members: { index: number; electrons: number }[] }[] = [];
    set.energiesEv.forEach((energy, index) => {
      if (index < homo - 4 || index > homo + 5) return;
      const member = { index, electrons: set.occupations[index] ?? 0 };
      const last = groups[groups.length - 1];
      if (last && energy - last.energy < SAME_LEVEL_EV) last.members.push(member);
      else groups.push({ energy, members: [member] });
    });
    return { spin: beta ? (k === 0 ? "α" : "β") : "", homo, groups };
  });
  const energies = sets.flatMap((set) => set.groups.map((g) => g.energy));
  if (energies.length === 0) return null;
  const lo = Math.min(...energies);
  const hi = Math.max(...energies);
  const w = 480;
  const top = beta ? 34 : 16;
  const h = 224 + top;
  const sy = (e: number) => h - 16 - ((e - lo) / (hi - lo || 1)) * (h - 16 - top);
  // Whole electrons as arrows; the share an electron temperature spreads over near levels as a number.
  const electrons = (n: number, spin: string) =>
    Math.abs(n - Math.round(n)) > 0.05 ? formatNumber(n, i18n.language, 2, true) : (spin === "α" ? ["", "↑"] : spin === "β" ? ["", "↓"] : ["", "↑", "↑↓"])[Math.round(n)] ?? "";
  const energyText = (e: number) => `${formatNumber(e, i18n.language, 2, true)} eV`;
  const spoken = sets.map((set) => [set.spin, [...set.groups].reverse().map((g) => `${levelName(g.members.map((o) => o.index), set.homo)} ${energyText(g.energy)}`).join("; ")].filter(Boolean).join(": "));
  return (
    <figure>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full" role="img" aria-label={`${t("results.orbitals")}. ${spoken.join(". ")}`} data-testid="orbital-levels">
        {sets.map((set, k) => {
          const x0 = beta ? 82 + k * (w / 2) : 180;
          const x1 = x0 + (beta ? 76 : 120);
          const groups = [...set.groups].reverse(); // from the top of the picture down
          const labels = spreadLabels(groups.map((g) => sy(g.energy)), 12, h - 6);
          return (
            <g key={set.spin}>
              {set.spin && (
                <text x={(x0 + x1) / 2} y={12} textAnchor="middle" fontSize={11} className="fill-ink-2 font-semibold">
                  {set.spin}
                </text>
              )}
              {groups.map((g, i) => {
                const y = sy(g.energy);
                const at = labels[i]!;
                const step = (x1 - x0 + 6) / g.members.length;
                const frontier = g.members.some((o) => o.index === set.homo || o.index === set.homo + 1);
                return (
                  <g key={g.members[0]!.index}>
                    {g.members.map((o, j) => {
                      const from = x0 + j * step;
                      const to = from + step - 6;
                      const text = electrons(o.electrons, set.spin);
                      return (
                        <g key={o.index}>
                          <line x1={from} x2={to} y1={y} y2={y} className={o.index <= set.homo ? "stroke-accent" : "stroke-info"} strokeWidth={2} data-level={o.index} />
                          {text && (
                            <text x={(from + to) / 2} y={y - 3} textAnchor="middle" fontSize={9} className={o.index <= set.homo ? "fill-accent" : "fill-info"}>
                              {text}
                            </text>
                          )}
                        </g>
                      );
                    })}
                    {Math.abs(at - y) > 1 && (
                      <>
                        <line x1={x0 - 8} x2={x0} y1={at} y2={y} className="stroke-line-strong" strokeWidth={0.8} />
                        <line x1={x1} x2={x1 + 8} y1={y} y2={at} className="stroke-line-strong" strokeWidth={0.8} />
                      </>
                    )}
                    <text x={x0 - 10} y={at} dy="0.32em" textAnchor="end" fontSize={10} className={frontier ? "fill-ink font-semibold" : "fill-ink-3"}>
                      {levelName(g.members.map((o) => o.index), set.homo)}
                    </text>
                    <text x={x1 + 10} y={at} dy="0.32em" fontSize={10} className="fill-ink-2 font-mono">
                      {energyText(g.energy)}
                    </text>
                  </g>
                );
              })}
            </g>
          );
        })}
      </svg>
      <figcaption className="text-center text-2xs text-ink-3">{method}</figcaption>
    </figure>
  );
}
