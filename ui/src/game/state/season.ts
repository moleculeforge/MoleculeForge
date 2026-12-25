/** The running season: from the server when there is one, otherwise from the calendar and this device's own records. */
import { create } from "zustand";
import type { Ceremony, Leaderboard, SeasonInfo } from "@shared/api.ts";
import { calendarFeatured, seasonBounds, seasonCodeAt, seasonTheme } from "@shared/seasons.ts";
import { readPreference, writePreference } from "@/lib/preferences";
import { catalog } from "../lib/chem";
import { remote, useGame } from "./game";

interface SeasonState {
  readonly board: Leaderboard | null;
  readonly ceremony: Ceremony | null;
  /** The month-end ceremony is on screen. */
  readonly celebrating: boolean;
  readonly failed: boolean;
}
export const useSeason = create<SeasonState>(() => ({ board: null, ceremony: null, celebrating: false, failed: false }));

/** The season the calendar gives, for playing without a server. */
export function calendarSeason(now = Date.now()): SeasonInfo {
  const code = seasonCodeAt(now);
  const { startsAt, endsAt } = seasonBounds(code);
  const { th, en } = seasonTheme(code);
  return { code, themeTh: th, themeEn: en, startsAt: new Date(startsAt).toISOString(), endsAt: new Date(endsAt).toISOString(), featuredKey: calendarFeatured(catalog, code).key, featuredBy: null };
}

let loading: Promise<void> | null = null;
export function loadBoard(): Promise<void> {
  const server = remote();
  if (!server) return Promise.resolve();
  // The arena asks every 30 seconds, and a screen asks when it opens: one request answers them all.
  loading ??= (async () => {
    try {
      useSeason.setState({ board: await server.leaderboard(), failed: false });
    } catch {
      // The page says that the standings are unavailable and offers to try again.
      useSeason.setState({ failed: true });
    } finally {
      loading = null;
    }
  })();
  return loading;
}

// Signing in or out changes whose rank the table shows, so fetch it again, whichever screen is open.
let whose: string | null = null;
useGame.subscribe((state) => {
  const handle = state.profile?.handle ?? null;
  if (handle === whose) return;
  whose = handle;
  void loadBoard();
});

const SEEN = "game.ceremony";
/** Fetch the last closed month; its ceremony opens by itself once for everyone who has not seen it. */
export async function loadCeremony(): Promise<void> {
  const server = remote();
  if (!server || !useGame.getState().profile) return;
  const ceremony = await server.ceremony();
  useSeason.setState({ ceremony, ...(ceremony.season && ceremony.podium.length > 0 && readPreference(SEEN) !== ceremony.season.code ? { celebrating: true } : {}) });
}
export const openCeremony = (): void => useSeason.setState({ celebrating: true });
export function closeCeremony(): void {
  const code = useSeason.getState().ceremony?.season?.code;
  if (code) writePreference(SEEN, code);
  useSeason.setState({ celebrating: false });
}

/** Name of a season's theme in the player's language. */
export const themeOf = (season: SeasonInfo, lang: string): string => (lang.startsWith("th") ? season.themeTh : season.themeEn);
