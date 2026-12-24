/** Challenge nonces, synthesis, hints and the daily mystery. The server's clock and counters decide. */
import type { Database, Row, Sql } from "../adapters/db.ts";
import { ApiError } from "../api/errors.ts";
import { hmac, randomToken } from "../auth/crypto.ts";
import { catalog } from "../catalog.ts";
import { type Clock, iso } from "../clock.ts";
import { type Season, type Seasons, boardName } from "../leaderboard/seasons.ts";
import type { RankingIndex } from "../adapters/ranking.ts";
import type { MergeResult, MysteryState, NonceGrant, SynthesisResult } from "../../../shared/src/api.ts";
import type { Catalog, CatalogEntry } from "../../../shared/src/catalog.ts";
import type { CalcMode } from "../../../shared/src/calculations.ts";
import { ALBUMS } from "../../../shared/src/albums.ts";
import { CLUE_TIMES, clueCount, cluesFor, mysteryTarget } from "../../../shared/src/mystery.ts";
import { QUESTS, questsDone } from "../../../shared/src/quests.ts";
import { type CalcOutcome, finalScore, minimumBuildMs, stardustFor } from "../../../shared/src/scoring.ts";
import { dayCodeAt, nextDayAt, seasonBounds } from "../../../shared/src/seasons.ts";
import { type GameMode, type Identified, encodeGraph, evaluateSubmission, identify, isGameMode, parseGraph, parseSubmission } from "../../../shared/src/submission.ts";
import { validateMolecule } from "../../../shared/src/precision.ts";
import { ALBUM_STARDUST, type Credited, SeasonOver, creditSynthesis } from "./credit.ts";

export interface Caller {
  readonly kind: "user" | "guest";
  readonly id: string;
}

const NONCE_HOURS = 24;
const MAX_HINTS = 3;
/** Guests keep at most this many results until they sign up. */
export const GUEST_RESULTS = 300;

/** What a guest's scored challenge remembers, so an account can take it over later. */
interface GuestResult {
  readonly hash: string;
  readonly key: string | null;
  readonly formula: string;
  readonly base: number;
  readonly final: number;
  readonly calcMode: CalcMode;
  readonly outcome: CalcOutcome;
  readonly triedPro: boolean;
  readonly retries: number;
  readonly hints: number;
  readonly elapsedMs: number;
  readonly at: number;
  readonly stardust: number;
  readonly day?: string;
  readonly graph: { atoms: object[]; bonds: object[] };
}
interface NoncePayload {
  readonly day?: string;
  readonly failed?: readonly string[];
  readonly result?: GuestResult;
}
const payloadOf = (row: Row) => JSON.parse(String(row.payload_json)) as NoncePayload;

export class Play {
  private readonly db: Database;
  private readonly clock: Clock;
  private readonly seasons: Seasons;
  private readonly ranking: RankingIndex;
  private readonly secret: string;
  private readonly catalog: Catalog = catalog;
  constructor(parts: { db: Database; clock: Clock; seasons: Seasons; ranking: RankingIndex; gameSecret: string }) {
    this.db = parts.db;
    this.clock = parts.clock;
    this.seasons = parts.seasons;
    this.ranking = parts.ranking;
    this.secret = parts.gameSecret;
  }

  async issueNonce(caller: Caller, mode: unknown): Promise<NonceGrant> {
    if (!isGameMode(mode)) throw new ApiError(400, "BAD_REQUEST");
    const now = this.clock();
    const challengeNonce = `nce_${randomToken(24)}`;
    const expiresAt = iso(now + NONCE_HOURS * 3_600_000);
    await this.db.run(
      "INSERT INTO workspace_challenge_nonces (nonce_token, user_or_guest_id, game_mode, server_issued_at, expires_at, payload_json) VALUES ($1, $2, $3, $4, $5, $6)",
      [challengeNonce, caller.id, mode, iso(now), expiresAt, JSON.stringify(mode === "DAILY_MYSTERY" ? { day: dayCodeAt(now) } : {})],
    );
    return { challengeNonce, expiresAt };
  }
  private async openNonce(caller: Caller, token: unknown): Promise<Row> {
    if (typeof token !== "string" || token.length > 96) throw new ApiError(400, "NONCE_UNKNOWN");
    const row = await this.db.get("SELECT * FROM workspace_challenge_nonces WHERE nonce_token = $1", [token]);
    if (!row || !isGameMode(row.game_mode)) throw new ApiError(400, "NONCE_UNKNOWN");
    if (row.user_or_guest_id !== caller.id) throw new ApiError(403, "FORBIDDEN");
    if (row.consumed_at !== null) throw new ApiError(409, "NONCE_USED");
    if (Date.parse(String(row.expires_at)) <= this.clock()) throw new ApiError(410, "NONCE_EXPIRED");
    return row;
  }

  private target(day: string): CatalogEntry {
    return mysteryTarget(this.catalog, hmac(this.secret, `mystery|${day}`).readUInt32BE(0));
  }

  async synthesize(caller: Caller, body: unknown): Promise<SynthesisResult> {
    const parsed = parseSubmission(body);
    if (!parsed.ok) throw new ApiError(400, "GRAPH", { reason: parsed.error });
    const submission = parsed.value;
    const row = await this.openNonce(caller, submission.challengeNonce);
    if (row.game_mode !== submission.gameMode) throw new ApiError(400, "NONCE_MODE");
    const now = this.clock();
    const elapsedMs = now - Date.parse(String(row.server_issued_at));
    const fastest = minimumBuildMs(submission.snapshot.atoms.filter((a) => a.z > 1).length);
    if (elapsedMs < fastest) throw new ApiError(422, "TOO_FAST", { waitMs: fastest - elapsedMs });

    const payload = payloadOf(row);
    const retries = Math.max(Number(row.invalid_retries), submission.invalidRetries);
    const hintsUsed = Math.max(Number(row.hints_used), submission.hintsUsed);
    const context = { catalog: this.catalog, invalidRetries: retries, hintsUsed, calcAttempts: Number(row.calc_attempts) };
    let result = evaluateSubmission(submission, context);
    if (result.status === "INVALID") {
      await this.db.run("UPDATE workspace_challenge_nonces SET invalid_retries = invalid_retries + 1 WHERE nonce_token = $1", [submission.challengeNonce]);
      return { status: "INVALID", issues: result.issues, invalidRetries: retries + 1 };
    }
    const { molecule } = result;
    const hash = molecule.entry?.hash ?? molecule.hash.full;
    if (submission.gameMode === "DAILY_MYSTERY") {
      if (molecule.entry?.key !== this.target(payload.day!).key) return { status: "MYSTERY_MISS" };
      if (await this.mysterySolved(caller, payload.day!)) throw new ApiError(409, "MYSTERY_SOLVED");
    }
    if (result.status === "CALC_RETRY") {
      if (result.mode === "PRO_FORMULA") {
        const failed = [...new Set([...(payload.failed ?? []), hash])].slice(-20);
        await this.db.run("UPDATE workspace_challenge_nonces SET calc_attempts = calc_attempts + 1, payload_json = $2 WHERE nonce_token = $1", [submission.challengeNonce, JSON.stringify({ ...payload, failed })]);
      }
      return { status: "CALC_RETRY", mode: result.mode, mistakes: result.mistakes };
    }
    // A fresh challenge does not make a second attempt at the same molecule a first one.
    if (result.firstTryPro && (await this.failedBefore(caller, hash, now))) {
      const again = evaluateSubmission(submission, { ...context, calcAttempts: 1 });
      if (again.status === "SCORED") result = again;
    }
    const { score, calcMode, calcPassed, firstTryPro } = result;
    const triedPro = calcMode === "PRO_FORMULA" || context.calcAttempts > 0;
    const common = {
      status: "SCORED" as const, hash, formula: molecule.formula, key: molecule.entry?.key ?? null, nearKey: molecule.near?.key ?? null, score, calcMode, calcPassed, firstTryPro,
    };
    if (caller.kind === "guest") {
      const outcome: CalcOutcome = calcMode === "COZY_VISUAL" ? "VISUAL_PASSED" : firstTryPro ? "PRO_FIRST_TRY" : "OTHER";
      return { ...common, ...(await this.keepForGuest(caller, submission.challengeNonce, payload, submission.gameMode, {
        hash, key: common.key, formula: molecule.formula, base: score.base, final: score.final, calcMode, outcome, triedPro, retries, hints: hintsUsed, elapsedMs, at: now, day: payload.day, stardust: 0, graph: encodeGraph(submission.snapshot),
      })) };
    }
    const { season, value } = await this.inSeason((current) => this.db.tx(async (sql) => {
      const at = this.clock();
      await this.consume(sql, submission.challengeNonce, at);
      if (submission.gameMode === "DAILY_MYSTERY") {
        await sql.get("SELECT id FROM users WHERE id = $1 FOR UPDATE", [caller.id]);
        if (await this.mysterySolved(caller, payload.day!, sql)) throw new ApiError(409, "MYSTERY_SOLVED");
      }
      return creditSynthesis(sql, caller.id, current, {
        nonce: submission.challengeNonce, mode: submission.gameMode, hash, key: common.key, formula: molecule.formula, base: score.base, final: score.final,
        calcMode, firstTryPro, triedPro, hintsUsed, elapsedMs, at,
      });
    }));
    return { ...common, ...(await this.rankOf(caller.id, season.code, value)) };
  }

  /** Run something that writes to the current season; if the month ends just then, run it again in the next. */
  async inSeason<T>(work: (season: Season) => Promise<T>): Promise<{ season: Season; value: T }> {
    for (let attempt = 0; ; attempt++) {
      const season = await this.seasons.ensureActiveSeasonCurrent();
      try {
        return { season, value: await work(season) };
      } catch (error) {
        if (!(error instanceof SeasonOver) || attempt === 2) throw error;
        this.seasons.refresh();
      }
    }
  }
  private async consume(sql: Sql, nonce: string, now: number): Promise<void> {
    if ((await sql.run("UPDATE workspace_challenge_nonces SET consumed_at = $2 WHERE nonce_token = $1 AND consumed_at IS NULL", [nonce, iso(now)])) !== 1) throw new ApiError(409, "NONCE_USED");
  }
  private async rankOf(userId: string, seasonCode: string, credited: Credited) {
    const { standing, division, ...shown } = credited;
    const season = await this.seasons.ensureActiveSeasonCurrent();
    if (standing && division && standing.total > 0 && season.code === seasonCode) await this.seasons.updateStanding(season, division, standing);
    return { ...shown, rank: await this.ranking.rank(boardName(seasonCode), userId) };
  }
  private async failedBefore(caller: Caller, hash: string, now: number): Promise<boolean> {
    const rows = await this.db.all(
      "SELECT payload_json FROM workspace_challenge_nonces WHERE user_or_guest_id = $1 AND calc_attempts > 0 AND server_issued_at > $2", [caller.id, iso(now - NONCE_HOURS * 3_600_000)]);
    return rows.some((r) => payloadOf(r).failed?.includes(hash));
  }

  // ---- guests ----------------------------------------------------------------------------------

  async guestResults(guestId: string, sql: Sql = this.db): Promise<(GuestResult & { nonce: string; mode: GameMode })[]> {
    const rows = await sql.all(
      `SELECT nonce_token, game_mode, payload_json FROM workspace_challenge_nonces WHERE user_or_guest_id = $1 AND consumed_at IS NOT NULL AND game_mode <> 'GUEST_SESSION' ORDER BY consumed_at, nonce_token LIMIT ${GUEST_RESULTS}`, [guestId]);
    return rows.flatMap((r) => {
      const { result } = payloadOf(r);
      return result ? [{ ...result, nonce: String(r.nonce_token), mode: r.game_mode as GameMode }] : [];
    });
  }

  private async keepForGuest(caller: Caller, nonce: string, payload: NoncePayload, mode: GameMode, result: GuestResult) {
    return this.db.tx(async (sql) => {
      const earlier = await this.guestResults(caller.id, sql);
      const same = earlier.filter((r) => r.hash === result.hash);
      const firstDiscovery = same.length === 0;
      const before = new Set(earlier.flatMap((r) => r.key ?? []));
      const after = new Set([...before, ...(result.key ? [result.key] : [])]);
      const complete = (keys: Set<string>) => ALBUMS.filter((a) => a.molecules.every((m) => keys.has(m))).map((a) => a.code);
      const albumsCompleted = complete(after).filter((a) => !complete(before).includes(a));
      const storyBefore = new Set(earlier.flatMap((r) => (r.mode === "STORY_CLINIC" && r.key ? [r.key] : [])));
      const questsCompleted = mode === "STORY_CLINIC" && result.key ? questsDone(new Set([...storyBefore, result.key])).filter((q) => !questsDone(storyBefore).includes(q)) : [];
      const stardust = stardustFor(result.final, firstDiscovery) + albumsCompleted.length * ALBUM_STARDUST + QUESTS.filter((q) => questsCompleted.includes(q.id)).reduce((sum, q) => sum + q.stardust, 0);
      await this.consume(sql, nonce, result.at);
      if (earlier.length < GUEST_RESULTS) await sql.run("UPDATE workspace_challenge_nonces SET payload_json = $2, expires_at = $3 WHERE nonce_token = $1", [nonce, JSON.stringify({ ...payload, result: { ...result, stardust } }), iso(result.at + 60 * 24 * 3_600_000)]);
      return {
        firstDiscovery, previousBest: Math.max(0, ...same.map((r) => r.final)), rankedDelta: 0, seasonScore: 0, rank: null, stardust,
        albumsCompleted, questsCompleted, featured: false, passTier: 0,
      };
    });
  }

  /** Remember a new guest; its row is what a merge uses up. */
  async startGuest(guestId: string): Promise<void> {
    const now = this.clock();
    await this.db.run(
      "INSERT INTO workspace_challenge_nonces (nonce_token, user_or_guest_id, game_mode, server_issued_at, expires_at) VALUES ($1, $2, 'GUEST_SESSION', $3, $4)",
      [`gst_${guestId}`, guestId, iso(now), iso(now + 180 * 24 * 3_600_000)]);
  }
  /** A guest whose progress has moved to an account cannot collect more under the same name. */
  async guestIsOpen(guestId: string): Promise<boolean> {
    return (await this.db.get("SELECT nonce_token FROM workspace_challenge_nonces WHERE nonce_token = $1 AND consumed_at IS NULL", [`gst_${guestId}`])) !== undefined;
  }

  /**
   * Move a guest's results into an account, once. The guest's session is used up in the same
   * transaction, and every result also needs its own nonce in the audit log, where it is unique.
   */
  async mergeGuest(sql: Sql, userId: string, guestId: string, season: Season): Promise<{ result: MergeResult; last: Credited | null }> {
    const opened = await sql.run("UPDATE workspace_challenge_nonces SET consumed_at = $2 WHERE nonce_token = $1 AND consumed_at IS NULL", [`gst_${guestId}`, iso(this.clock())]);
    const total = { merged: 0, newMolecules: 0, rankedPoints: 0, stardust: 0 };
    if (opened !== 1) return { result: { ...total, alreadyMerged: true }, last: null };
    let last: Credited | null = null;
    for (const r of await this.guestResults(guestId, sql)) {
      const molecule = revalidate(r);
      if (!molecule) continue;
      if (r.mode === "DAILY_MYSTERY" && (await this.mysterySolved({ kind: "user", id: userId }, r.day ?? "", sql))) continue;
      const score = finalScore({ base: molecule.base, calc: r.outcome, invalidRetries: r.retries, hintsUsed: r.hints });
      const credited = await creditSynthesis(sql, userId, season, {
        nonce: r.nonce, mode: r.mode, hash: molecule.entry?.hash ?? molecule.hash.full, key: molecule.entry?.key ?? null, formula: molecule.formula, base: score.base, final: score.final,
        calcMode: r.calcMode, firstTryPro: r.outcome === "PRO_FIRST_TRY", triedPro: r.triedPro, hintsUsed: r.hints, elapsedMs: r.elapsedMs, at: r.at,
      });
      total.merged++;
      total.newMolecules += credited.firstDiscovery ? 1 : 0;
      total.rankedPoints += credited.rankedDelta;
      total.stardust += credited.stardust;
      if (credited.standing) last = credited;
    }
    return { result: { ...total, alreadyMerged: false }, last };
  }
  async publishMerge(userId: string, seasonCode: string, last: Credited | null): Promise<void> {
    if (last) await this.rankOf(userId, seasonCode, last);
  }

  // ---- hints and the daily mystery -------------------------------------------------------------

  async hint(caller: Caller, body: Record<string, unknown>): Promise<{ hintsUsed: number }> {
    const row = await this.openNonce(caller, body.challengeNonce);
    const limit = row.game_mode === "DAILY_MYSTERY" ? CLUE_TIMES.length - 1 : MAX_HINTS;
    const changed = await this.db.run("UPDATE workspace_challenge_nonces SET hints_used = hints_used + 1 WHERE nonce_token = $1 AND hints_used < $2", [String(body.challengeNonce), limit]);
    if (changed !== 1) throw new ApiError(409, "HINTS_USED_UP");
    return { hintsUsed: Number(row.hints_used) + 1 };
  }

  private async mysterySolved(caller: Caller, day: string, sql: Sql = this.db): Promise<boolean> {
    if (caller.kind === "guest") return (await this.guestResults(caller.id, sql)).some((r) => r.mode === "DAILY_MYSTERY" && r.day === day);
    return (await this.mysteryDays(caller.id, sql)).includes(day);
  }
  /** Days whose mystery an account has solved, by the day the challenge was opened. */
  async mysteryDays(userId: string, sql: Sql = this.db): Promise<string[]> {
    const { startsAt } = seasonBounds(dayCodeAt(this.clock()).slice(0, 7));
    const rows = await sql.all(
      `SELECT n.payload_json FROM user_syntheses_audit_log a JOIN workspace_challenge_nonces n ON n.nonce_token = a.challenge_nonce
       WHERE a.user_id = $1 AND a.game_mode = 'DAILY_MYSTERY' AND a.synthesized_at >= $2 ORDER BY a.synthesized_at`, [userId, iso(startsAt - 24 * 3_600_000)]);
    return rows.flatMap((r) => payloadOf(r).day ?? []);
  }

  /** Clues only. The molecule's name, key and hash never appear here, whatever is asked. */
  async mystery(caller: Caller | null, nonce: string | null): Promise<MysteryState> {
    const now = this.clock();
    let day = dayCodeAt(now);
    let [count, nextClueIn] = [1, null as number | null];
    if (caller && nonce) {
      const row = await this.openNonce(caller, nonce);
      if (row.game_mode !== "DAILY_MYSTERY") throw new ApiError(400, "NONCE_MODE");
      day = payloadOf(row).day!;
      const elapsed = now - Date.parse(String(row.server_issued_at));
      count = Math.min(CLUE_TIMES.length, clueCount(elapsed) + Number(row.hints_used));
      const next = CLUE_TIMES.find((t) => t * 1000 > elapsed);
      nextClueIn = count < CLUE_TIMES.length && next !== undefined ? Math.ceil(next - elapsed / 1000) : null;
    }
    return {
      day, nextAt: iso(nextDayAt(now)), clues: cluesFor(this.target(day)).slice(0, count), totalClues: CLUE_TIMES.length, nextClueIn,
      solved: caller ? await this.mysterySolved(caller, day) : false,
    };
  }
}

/** Run a stored guest molecule through the full chemistry again before an account is credited with it. */
function revalidate(r: GuestResult): Identified | null {
  const parsed = parseGraph(r.graph.atoms, r.graph.bonds);
  if ("error" in parsed || !validateMolecule(parsed.snapshot).ok) return null;
  const molecule = identify(parsed.snapshot, catalog);
  return (molecule.entry?.hash ?? molecule.hash.full) === r.hash ? molecule : null;
}
