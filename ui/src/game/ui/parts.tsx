/** Small pieces shared by the game's screens. */
import { type ButtonHTMLAttributes, type CSSProperties, type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { cx } from "@/design-system/primitives";
import { formatNumber } from "@/lib/i18n";
import type { AvatarFrame, CosmeticId } from "@shared/rewards.ts";
import { bandOf } from "@shared/scoring.ts";
import { swatch } from "../lib/colors";
import { monogram } from "../lib/svg";
import { Orbit, type OrbitMood } from "../mascot/Orbit";

const BANDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;
export const bandColor = (band: number): string => `var(--band-${band})`;

/** The current time, updated every `every` milliseconds. */
export function useNow(every = 1000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), every);
    return () => window.clearInterval(timer);
  }, [every]);
  return now;
}

/** Difficulty as a spectrum: ten bands from red to violet, and one bright emission line at the molecule's own score. */
export function BandGauge({ score, className }: { score: number | null; className?: string }) {
  const { t } = useTranslation();
  const band = score === null ? null : bandOf(score);
  const text = band === null ? t("game:gauge.none") : t("game:gauge.value", { band, score: score! });
  return (
    <div className={cx("flex items-center gap-2.5", className)} role="img" aria-label={`${t("game:gauge.label")}: ${text}`} data-testid="band-gauge" data-band={band ?? 0}>
      <div className="relative h-3 min-w-24 flex-1">
        <div className="flex h-full gap-px overflow-hidden rounded-sm">
          {BANDS.map((b) => (
            <span key={b} className="flex-1 transition-opacity duration-3" style={{ background: bandColor(b), opacity: band === null ? 0.28 : b === band ? 1 : 0.42 }} />
          ))}
        </div>
        {score !== null && (
          <span
            className="absolute -inset-y-1 w-[3px] -translate-x-1/2 rounded-full bg-ink shadow-1 transition-[left] duration-4"
            style={{ left: `${Math.max(0.6, Math.min(99.4, score / 10))}%`, boxShadow: `0 0 10px 2px ${bandColor(band!)}` }}
          />
        )}
      </div>
      <span className="game-display min-w-16 text-xs tabular-nums text-ink-2">{band === null ? t("game:gauge.none") : t("game:gauge.band", { band })}</span>
    </div>
  );
}

/** A band's colour always travels with its number. */
export function BandTag({ band, className }: { band: number; className?: string }) {
  const { t } = useTranslation();
  return (
    <span className={cx("inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-ink-2", className)}>
      <span className="h-3.5 w-1 rounded-full" style={{ background: bandColor(band) }} aria-hidden="true" />
      {t("game:gauge.band", { band })}
    </span>
  );
}

export function Stardust({ amount, className }: { amount: number; className?: string }) {
  const { t, i18n } = useTranslation();
  return (
    <span className={cx("inline-flex items-center gap-1 whitespace-nowrap tabular-nums text-gold", className)} title={t("game:stardust.name")}>
      <svg viewBox="0 0 16 16" className="size-[1.1em]" aria-hidden="true">
        <path d="M8 0.8 L9.7 6.3 L15.2 8 L9.7 9.7 L8 15.2 L6.3 9.7 L0.8 8 L6.3 6.3 Z" fill="currentColor" />
      </svg>
      <span>{formatNumber(amount, i18n.language, 0)}</span>
      <span className="sr-only">{t("game:stardust.name")}</span>
    </span>
  );
}

/** A glass vial whose liquid has the element's colour; its symbol is always written on the label. */
export function Vial({ element, hotkey, name, active, className, ...rest }: { element: string; hotkey?: string; name: string; active: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const { color, ink } = swatch(element);
  return (
    <button type="button" className={cx("vial", className)} style={{ "--vial": color, "--vial-ink": ink } as CSSProperties} aria-pressed={active} aria-label={name} title={hotkey ? `${name} (${hotkey})` : name} {...rest}>
      <span className="vial-label">{element}</span>
      {hotkey && <span className="vial-key" aria-hidden="true">{hotkey}</span>}
    </button>
  );
}

const FRAME_COLORS: Record<Exclude<AvatarFrame, "DEFAULT">, [string, string]> = { ORBITAL_GOLD: ["#f7c948", "#fff1b8"], ORBITAL_CYAN: ["#22c7e6", "#c9f6ff"], ORBITAL_CRYSTAL: ["#b9a7f5", "#f1ebff"] };

/** Initial of a handle, with electrons circling it for players of the top ten. */
export function Avatar({ handle, frame = "DEFAULT", size = 40, className }: { handle: string; frame?: AvatarFrame; size?: number; className?: string }) {
  const { t } = useTranslation();
  const colors = frame === "DEFAULT" ? null : FRAME_COLORS[frame];
  return (
    <span className={cx("relative inline-grid shrink-0 place-items-center", className)} style={{ width: size, height: size }} title={colors ? t(`game:frame.${frame}`) : undefined} data-frame={frame}>
      <span className="game-display grid place-items-center rounded-full bg-accent-soft text-accent" style={{ width: size * 0.72, height: size * 0.72, fontSize: size * 0.34 }} aria-hidden="true">
        {monogram(handle)}
      </span>
      {colors && (
        <svg viewBox="-50 -50 100 100" className="absolute inset-0 overflow-visible" aria-hidden="true">
          {[0, 1].map((k) => (
            <g key={k} className="avatar-orbital">
              <ellipse rx="48" ry="19" fill="none" stroke={colors[0]} strokeWidth="2.4" transform={`rotate(${k ? 58 : -32})`} />
              <circle r="4.6" cx={k ? 25.4 : 40.7} cy={k ? 40.7 : -25.4} fill={colors[1]} stroke={colors[0]} strokeWidth="1.5" />
            </g>
          ))}
        </svg>
      )}
    </span>
  );
}

/** Days, hours and minutes left; seconds in the last hour. */
export function useTimeLeft(until: string | number): string {
  const { t } = useTranslation();
  const now = useNow(1000);
  const seconds = Math.max(0, Math.floor((new Date(until).getTime() - now) / 1000));
  const [d, h, m, s] = [Math.floor(seconds / 86_400), Math.floor((seconds % 86_400) / 3600), Math.floor((seconds % 3600) / 60), seconds % 60];
  return d > 0 ? t("game:time.days", { d, h }) : h > 0 ? t("game:time.hours", { h, m }) : t("game:time.minutes", { m, s: String(s).padStart(2, "0") });
}

/** Orbit with a soap bubble of words. `children` are actions that follow from what it says; `strip` puts them beside the words, as long as both have room. */
export function OrbitSays({ text, mood = "calm", outfit = null, size = 72, children, side = "right", strip = false, live = true, className }: {
  text: ReactNode; mood?: OrbitMood; outfit?: CosmeticId | null; size?: number; children?: ReactNode; side?: "right" | "top"; strip?: boolean; live?: boolean; className?: string;
}) {
  return (
    <div className={cx("flex gap-2", side === "top" ? "flex-col-reverse items-start" : "items-end", className)} data-testid="orbit-says">
      <Orbit mood={mood} outfit={outfit} size={size} />
      <div className={cx("soap-bubble glass rounded-xl rounded-es-sm text-sm leading-5 text-ink shadow-2", strip ? "flex min-w-0 max-w-[34rem] flex-1 flex-wrap items-center gap-x-2 py-0.5 pe-1 ps-3" : "max-w-xs px-3.5 py-2.5")} {...(live ? { role: "status", "aria-live": "polite" as const } : {})}>
        <div className={cx(strip && "min-w-0 flex-[1_1_9rem] py-1")}>{text}</div>
        {children && <div className={cx("flex flex-wrap gap-2", !strip && "mt-2")}>{children}</div>}
      </div>
    </div>
  );
}

/** While a screen's code, or what it is about to show, is on its way. */
export function Waiting() {
  const { t } = useTranslation();
  return <div className="grid h-full place-items-center" role="status"><Orbit mood="think" size={96} /><span className="sr-only">{t("game:loading")}</span></div>;
}

/** A titled part of a page. The title is a real heading. */
export function Section({ title, note, actions, children, className }: { title: ReactNode; note?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={className}>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div>
          <h2 className="game-display text-lg text-ink">{title}</h2>
          {note && <p className="mt-0.5 max-w-prose text-sm text-ink-3">{note}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}
