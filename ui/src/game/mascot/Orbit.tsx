/** Orbit, the lab's companion: a soap bubble for an electron cloud, with one electron on its way round. */
import { useId } from "react";
import { cx } from "@/design-system/primitives";
import type { CosmeticId } from "@shared/rewards.ts";

export type OrbitMood = "calm" | "think" | "cheer" | "spin";

/** An ellipse as a path the electron can follow. */
const RING = "M 8 66 a 52 17 -18 1 0 104 -8 a 52 17 -18 1 0 -104 8";

export function Orbit({ mood = "calm", outfit = null, size = 96, className }: { mood?: OrbitMood; outfit?: CosmeticId | null; size?: number; className?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const coat = outfit === "OUTFIT_DOCTOR_COAT" ? { cloth: "#f6fafd", edge: "#b9cbd9", trim: "#2f6f9f" } : outfit === "OUTFIT_GOLDEN_COAT" ? { cloth: "#f3c64a", edge: "#a8741a", trim: "#7a4b0c" } : null;
  const smile = mood === "cheer" || mood === "spin" ? "M 48 68 Q 60 82 72 68 Z" : mood === "think" ? "M 54 72 Q 60 70 67 72" : "M 51 69 Q 60 77 69 69";
  return (
    <svg viewBox="0 0 120 124" width={size} height={(size * 124) / 120} className={cx("orbit shrink-0 overflow-visible", className)} data-mood={mood} aria-hidden="true" data-testid="orbit">
      <defs>
        <radialGradient id={`${id}milk`} cx="0.4" cy="0.34" r="0.72">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="0.55" stopColor="#dcf1ff" />
          <stop offset="0.86" stopColor="#a9d8fb" />
          <stop offset="1" stopColor="#8cb8f0" />
        </radialGradient>
        <linearGradient id={`${id}film`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#6ee7b7" />
          <stop offset="0.28" stopColor="#7dd3fc" />
          <stop offset="0.5" stopColor="#c4b5fd" />
          <stop offset="0.72" stopColor="#f9a8d4" />
          <stop offset="1" stopColor="#fde68a" />
        </linearGradient>
        <clipPath id={`${id}clip`}>
          <circle cx="60" cy="62" r="41" />
        </clipPath>
      </defs>
      <g className="orbit-body">
        <path d={RING} fill="none" stroke={`url(#${id}film)`} strokeWidth="2" opacity="0.65" />
        <g className="orbit-film">
          <circle cx="60" cy="62" r="42" fill={`url(#${id}milk)`} />
          <circle cx="60" cy="62" r="40.5" fill="none" stroke={`url(#${id}film)`} strokeWidth="5" opacity="0.95" />
          <path d="M 28 50 Q 34 28 56 25" fill="none" stroke="#ffffff" strokeWidth="5" strokeLinecap="round" />
          <circle cx="86" cy="84" r="4" fill="#ffffff" opacity="0.7" />
        </g>
        {coat && (
          <g clipPath={`url(#${id}clip)`}>
            <path d="M 14 84 Q 40 78 60 92 Q 80 78 106 84 L 106 110 L 14 110 Z" fill={coat.cloth} stroke={coat.edge} strokeWidth="1.5" />
            <path d="M 60 92 L 60 108" stroke={coat.edge} strokeWidth="1.5" />
            <path d="M 42 81 L 60 100 L 78 81" fill="none" stroke={coat.trim} strokeWidth="2.5" strokeLinecap="round" />
          </g>
        )}
        {outfit === "OUTFIT_SCARF" && (
          <g>
            <path d="M 24 82 Q 60 101 96 82 L 93 91 Q 60 110 27 91 Z" fill="#e0564b" stroke="#a9342f" strokeWidth="1" />
            <path d="M 80 90 l 9 19 l -11 3 l -6 -19 Z" fill="#c9443d" stroke="#a9342f" strokeWidth="1" />
            <path d="M 34 88 l 2 6 M 46 93 l 1.5 6 M 60 95 l 0 6 M 74 93 l -1.5 6" stroke="#f7b7a8" strokeWidth="1.6" strokeLinecap="round" />
          </g>
        )}
        <g fill="#17233d">
          <g className="orbit-eyes">
            <ellipse cx="46" cy={mood === "think" ? 55 : 58} rx="4.4" ry="6" />
            <ellipse cx="74" cy={mood === "think" ? 55 : 58} rx="4.4" ry="6" />
            <circle cx="47.6" cy={mood === "think" ? 52.6 : 55.6} r="1.6" fill="#ffffff" />
            <circle cx="75.6" cy={mood === "think" ? 52.6 : 55.6} r="1.6" fill="#ffffff" />
          </g>
          <path d={smile} fill={mood === "cheer" || mood === "spin" ? "#17233d" : "none"} stroke="#17233d" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
        </g>
        <circle cx="37" cy="68" r="4.6" fill="#fb9bb5" opacity="0.55" />
        <circle cx="83" cy="68" r="4.6" fill="#fb9bb5" opacity="0.55" />
        <circle className="orbit-electron" r="5" fill="#38bdf8" stroke="#ffffff" strokeWidth="1.6" style={{ offsetPath: `path("${RING}")` }} />
      </g>
    </svg>
  );
}
