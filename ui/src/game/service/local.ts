/**
 * The game without a server (desktop, Lite, Android, or no connection): the same evaluation,
 * scoring and rules as the server's, run on this device. There is nobody to compete with here, so
 * there are no accounts, ranks, medals or certificates, and nothing pretends otherwise.
 */
import { ALBUMS } from "@shared/albums.ts";
import type { CodexState, MysteryState, NonceGrant, SubmissionRequest, SynthesisResult } from "@shared/api.ts";
import { CLUE_TIMES, clueCount, cluesFor, mysteryTarget } from "@shared/mystery.ts";
import { QUESTS, questsDone } from "@shared/quests.ts";
import { ownedCosmetics, passTier } from "@shared/rewards.ts";
import { rankedDelta, stardustFor } from "@shared/scoring.ts";
import { dayCodeAt, nextDayAt, seasonCodeAt } from "@shared/seasons.ts";
import { evaluateSubmission, type GameMode, isRankedMode, parseSubmission } from "@shared/submission.ts";
import { catalog } from "../lib/chem";
import { emptySeason, loadProgress, type Progress, saveProgress } from "./progress";
import { type PlayService, ServiceError } from "./types";

const DAY = 24 * 3_600_000;
const MAX_HINTS = 3;
const ALBUM_STARDUST = 100;
const HISTORY = 24;

interface Challenge {
  readonly mode: GameMode;
  readonly startedAt: number;
  readonly day: string;
  hints: number;
  invalid: number;
  calcAttempts: number;
  used: boolean;
}

/** FNV-1a: turns the date into the day's number. It need not be secret, only different every day. */
function dayNumber(day: string): number {
  let h = 0x811c9dc5;
  for (const c of `mystery|${day}`) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h;
}
export const localMystery = (day: string) => mysteryTarget(catalog, dayNumber(day));

export class LocalGameService implements PlayService {
  readonly online = false;
  private readonly clock: () => number;
  private readonly challenges = new Map<string, Challenge>();

  constructor(clock: () => number = Date.now) {
    this.clock = clock;
  }

  /** Progress as of now: when a month has ended its totals move to the history. */
  progress(): Progress {
    const progress = loadProgress();
    const code = seasonCodeAt(this.clock());
    if (progress.season.code === code) return progress;
    const { best } = progress.season;
    const molecules = Object.keys(best).length;
    const closed = molecules === 0 ? progress.closed : [{ code: progress.season.code, score: total(best), molecules }, ...progress.closed].slice(0, HISTORY);
    const next = { ...progress, closed, season: emptySeason(code) };
    saveProgress(next);
    return next;
  }

  begin(mode: GameMode): Promise<NonceGrant> {
    const now = this.clock();
    const challengeNonce = `loc_${crypto.randomUUID?.() ?? `${now.toString(36)}-${Math.random().toString(36).slice(2, 12)}`}`;
    this.challenges.set(challengeNonce, { mode, startedAt: now, day: dayCodeAt(now), hints: 0, invalid: 0, calcAttempts: 0, used: false });
    return Promise.resolve({ challengeNonce, expiresAt: new Date(now + DAY).toISOString() });
  }
  private open(nonce: string): Challenge {
    const challenge = this.challenges.get(nonce);
    if (!challenge) throw new ServiceError("NONCE_UNKNOWN", 400);
    if (challenge.used) throw new ServiceError("NONCE_USED", 409);
    if (this.clock() - challenge.startedAt >= DAY) throw new ServiceError("NONCE_EXPIRED", 410);
    return challenge;
  }

  async synthesize(request: SubmissionRequest): Promise<SynthesisResult> {
    const parsed = parseSubmission(request);
    if (!parsed.ok) throw new ServiceError("GRAPH", 400, { reason: parsed.error });
    const submission = parsed.value;
    const challenge = this.open(submission.challengeNonce);
    const now = this.clock();
    const context = { catalog, invalidRetries: challenge.invalid, hintsUsed: challenge.hints, calcAttempts: challenge.calcAttempts };
    let result = evaluateSubmission(submission, context);
    if (result.status === "INVALID") {
      challenge.invalid = Math.max(challenge.invalid, submission.invalidRetries) + 1;
      return { status: "INVALID", issues: result.issues, invalidRetries: challenge.invalid };
    }
    const { molecule } = result;
    const hash = molecule.entry?.hash ?? molecule.hash.full;
    const key = molecule.entry?.key ?? null;
    const progress = this.progress();
    const mystery = challenge.mode === "DAILY_MYSTERY";
    if (mystery) {
      if (key !== localMystery(challenge.day).key) return { status: "MYSTERY_MISS" };
      if (progress.mysteryDays.includes(challenge.day)) throw new ServiceError("MYSTERY_SOLVED", 409);
    }
    if (result.status === "CALC_RETRY") {
      if (result.mode === "PRO_FORMULA") {
        challenge.calcAttempts++;
        const recent = Object.fromEntries(Object.entries(progress.failed).filter(([, at]) => now - at < DAY));
        saveProgress({ ...progress, failed: { ...recent, [hash]: now } });
      }
      return { status: "CALC_RETRY", mode: result.mode, mistakes: result.mistakes };
    }
    if (result.firstTryPro && now - (progress.failed[hash] ?? -Infinity) < DAY) {
      const again = evaluateSubmission(submission, { ...context, calcAttempts: 1 });
      if (again.status === "SCORED") result = again;
    }
    const { score, calcMode, calcPassed, firstTryPro } = result;
    challenge.used = true;

    const known = progress.cards[hash];
    const cards = { ...progress.cards, [hash]: { formula: molecule.formula, best: Math.max(known?.best ?? 0, score.final), times: (known?.times ?? 0) + 1, at: known?.at ?? new Date(now).toISOString() } };
    const albumsCompleted = completeAlbums(cards).filter((a) => !completeAlbums(progress.cards).includes(a));
    const story = challenge.mode === "STORY_CLINIC" && key ? [...new Set([...progress.story, key])] : progress.story;
    const questsCompleted = questsDone(new Set(story)).filter((q) => !questsDone(new Set(progress.story)).includes(q));
    const stardust = stardustFor(score.final, !known) + albumsCompleted.length * ALBUM_STARDUST + QUESTS.filter((q) => questsCompleted.includes(q.id)).reduce((sum, q) => sum + q.stardust, 0);

    let { season } = progress;
    let [delta, previousBest] = [0, known?.best ?? 0];
    if (isRankedMode(challenge.mode)) {
      const fresh = season.best[hash] === undefined;
      previousBest = season.best[hash] ?? 0;
      delta = rankedDelta(score.final, previousBest);
      season = {
        code: season.code, best: { ...season.best, [hash]: Math.max(previousBest, score.final) }, highest: Math.max(season.highest, score.final),
        attempts: season.attempts + (fresh && (calcMode === "PRO_FORMULA" || challenge.calcAttempts > 0) ? 1 : 0), correct: season.correct + (fresh && firstTryPro ? 1 : 0),
      };
    }
    const seasonScore = total(season.best);
    const tier = passTier(seasonScore);
    saveProgress({
      ...progress, cards, story, season, stardust: progress.stardust + stardust, bestTier: Math.max(progress.bestTier, tier),
      mysteryDays: mystery ? [...progress.mysteryDays, challenge.day].slice(-400) : progress.mysteryDays,
    });
    return {
      status: "SCORED", hash, formula: molecule.formula, key, nearKey: molecule.near?.key ?? null, score, calcMode, calcPassed, firstTryPro,
      firstDiscovery: !known, previousBest, rankedDelta: delta, seasonScore, rank: null, stardust, albumsCompleted, questsCompleted, featured: false, passTier: tier,
    };
  }

  async hint(nonce: string): Promise<number> {
    const challenge = this.open(nonce);
    if (challenge.hints >= (challenge.mode === "DAILY_MYSTERY" ? CLUE_TIMES.length - 1 : MAX_HINTS)) throw new ServiceError("HINTS_USED_UP", 409);
    return ++challenge.hints;
  }

  async mystery(nonce: string | null): Promise<MysteryState> {
    const now = this.clock();
    const challenge = nonce ? this.open(nonce) : null;
    if (challenge && challenge.mode !== "DAILY_MYSTERY") throw new ServiceError("NONCE_MODE", 400);
    const day = challenge?.day ?? dayCodeAt(now);
    const elapsed = challenge ? now - challenge.startedAt : 0;
    const count = challenge ? Math.min(CLUE_TIMES.length, clueCount(elapsed) + challenge.hints) : 1;
    const next = CLUE_TIMES.find((t) => t * 1000 > elapsed);
    return {
      day, nextAt: new Date(nextDayAt(now)).toISOString(), clues: cluesFor(localMystery(day)).slice(0, count), totalClues: CLUE_TIMES.length,
      nextClueIn: challenge && count < CLUE_TIMES.length && next !== undefined ? Math.ceil(next - elapsed / 1000) : null,
      solved: this.progress().mysteryDays.includes(day),
    };
  }

  async codex(): Promise<CodexState> {
    const progress = this.progress();
    const cards = Object.entries(progress.cards).map(([hash, c]) => ({ key: catalog.byAnyHash(hash)?.key ?? null, hash, formula: c.formula, best: c.best, timesBuilt: c.times, discoveredAt: c.at }));
    const keys = new Set(cards.flatMap((c) => c.key ?? []));
    return {
      cards, albums: ALBUMS.map((a) => ({ code: a.code, found: a.molecules.filter((m) => keys.has(m)).length, total: a.molecules.length })),
      quests: questsDone(new Set(progress.story)), storyMolecules: progress.story, tips: {}, owned: [...ownedCosmetics(new Set(completeAlbums(progress.cards)), progress.bestTier)],
      stardust: progress.stardust, mysteryDays: progress.mysteryDays,
    };
  }
}

export const total = (best: Readonly<Record<string, number>>): number => Object.values(best).reduce((sum, v) => sum + v, 0);
function completeAlbums(cards: Progress["cards"]): string[] {
  const keys = new Set(Object.keys(cards).flatMap((h) => catalog.byAnyHash(h)?.key ?? []));
  return ALBUMS.filter((a) => a.molecules.every((m) => keys.has(m))).map((a) => a.code);
}
