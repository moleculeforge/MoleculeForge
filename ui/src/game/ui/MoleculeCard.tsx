/** A collectible card. The rarer the band, the richer its edge; bands 9 and 10 shimmer like Orbit. */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Formula } from "@/design-system/formula";
import { cx } from "@/design-system/primitives";
import { displayFormula } from "@shared/canonical.ts";
import type { Snapshot } from "@shared/graph.ts";
import { FlatMolecule } from "../scene/MoleculeStage";
import { bandColor, BandTag } from "./parts";

const EDGE = (band: number): string =>
  band >= 9
    ? "linear-gradient(135deg, #6ee7b7, #7dd3fc 28%, #c4b5fd 50%, #f9a8d4 72%, #fde68a)"
    : band >= 7
      ? `linear-gradient(135deg, ${bandColor(band)}, hsl(var(--surface-1)) 45%, ${bandColor(band)} 60%, hsl(var(--surface-3)))`
      : band >= 4
        ? bandColor(band)
        : "hsl(var(--line-strong))";

export function CardFrame({ band, children, className }: { band: number; children: ReactNode; className?: string }) {
  return (
    <div className={cx("h-full rounded-xl p-[3px] shadow-2", className)} style={{ background: EDGE(band) }}>
      <div className="flex h-full flex-col overflow-hidden rounded-lg bg-surface-1">{children}</div>
    </div>
  );
}

export function CardFront({ name, formula, band, score, snapshot, children }: { name: string; formula: string; band: number; score?: number; snapshot: Snapshot | undefined; children?: ReactNode }) {
  return (
    <CardFrame band={band}>
      <div className="h-1.5 shrink-0" style={{ background: bandColor(band) }} />
      <div className="min-h-0 flex-1 p-3 text-ink-2" style={{ background: `radial-gradient(circle at 50% 45%, color-mix(in srgb, ${bandColor(band)} 16%, transparent), transparent 72%)` }}>
        {snapshot ? <FlatMolecule snapshot={snapshot} className="size-full" /> : children}
      </div>
      <div className="shrink-0 border-t border-line px-3 py-2.5">
        <p className="game-display -mt-1 line-clamp-2 pt-1 text-md leading-5 text-ink">{name}</p>
        <div className="mt-1 flex items-baseline justify-between gap-2">
          <Formula value={displayFormula(formula)} className="truncate font-mono text-xs text-ink-2" />
          <BandTag band={band} />
        </div>
        {score !== undefined && <p className="game-display mt-1 text-2xl tabular-nums text-ink">{score}</p>}
      </div>
    </CardFrame>
  );
}

/** The back every card shares while it is face down: a honeycomb around one orbital. */
export function CardCover({ band }: { band: number }) {
  const { t } = useTranslation();
  return (
    <CardFrame band={band}>
      <div className="grid h-full place-items-center bg-surface-2" role="img" aria-label={t("game:card.cover")}>
        <svg viewBox="0 0 140 196" className="size-full text-accent" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
          <defs>
            <pattern id="card-comb" width="24" height="41.57" patternUnits="userSpaceOnUse">
              <path d="M12 0V13.86M12 13.86L0 20.78M12 13.86L24 20.78M0 20.78V34.64M24 20.78V34.64M0 34.64L12 41.57M24 34.64L12 41.57" stroke="currentColor" strokeOpacity="0.2" fill="none" />
            </pattern>
          </defs>
          <rect width="140" height="196" fill="url(#card-comb)" />
          <g transform="translate(70 98)" fill="none" stroke="currentColor" strokeWidth="2">
            <circle r="17" className="fill-surface-1" />
            {[0, 60, 120].map((a) => <ellipse key={a} rx="44" ry="15" transform={`rotate(${a})`} strokeOpacity="0.8" />)}
            <circle r="6" fill="currentColor" stroke="none" />
          </g>
        </svg>
      </div>
    </CardFrame>
  );
}
