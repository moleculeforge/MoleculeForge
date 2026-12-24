/** Writing a scored molecule into an account: audit log, Codex, season best, ranking, school and Stardust. */
import { randomUUID } from "node:crypto";
import type { Row, Sql } from "../adapters/db.ts";
import type { Standing } from "../adapters/ranking.ts";
import { catalog } from "../catalog.ts";
import { iso } from "../clock.ts";
import { type Season, toStanding } from "../leaderboard/seasons.ts";
import { ALBUMS } from "../../../shared/src/albums.ts";
import type { CalcMode } from "../../../shared/src/calculations.ts";
import { QUESTS, questsDone } from "../../../shared/src/quests.ts";
import { type Division, TRANSCRIPT_MOLECULES, divisionFor, passTier } from "../../../shared/src/rewards.ts";
import { bandOf, rankedDelta, stardustFor } from "../../../shared/src/scoring.ts";
import { type GameMode, isRankedMode } from "../../../shared/src/submission.ts";

export const FEATURED_STARDUST = 50;
export const ALBUM_STARDUST = 100;

export interface Synthesis {
  readonly nonce: string;
  readonly mode: GameMode;
  /** Main hash of the catalogue molecule, or the molecule's own hash. */
  readonly hash: string;
  readonly key: string | null;
  readonly formula: string;
  readonly base: number;
  readonly final: number;
  readonly calcMode: CalcMode;
  readonly firstTryPro: boolean;
  /** A Pro answer was given at least once, right or wrong. */
  readonly triedPro: boolean;
  readonly hintsUsed: number;
  readonly elapsedMs: number;
  readonly at: number;
}
export interface Credited {
  readonly firstDiscovery: boolean;
  readonly previousBest: number;
  readonly rankedDelta: number;
  readonly seasonScore: number;
  readonly stardust: number;
  readonly albumsCompleted: readonly string[];
  readonly questsCompleted: readonly string[];
  readonly featured: boolean;
  readonly passTier: number;
  readonly standing: Standing | null;
  readonly division: Division | null;
}

/** The month ended between reading the season and writing to it; the caller starts over with the new one. */
export class SeasonOver extends Error {}

const keyOf = (hash: unknown) => catalog.byAnyHash(String(hash))?.key;

export const storyMolecules = async (sql: Sql, userId: string): Promise<Set<string>> => {
  const rows = await sql.all("SELECT DISTINCT canonical_hash FROM user_syntheses_audit_log WHERE user_id = $1 AND game_mode = 'STORY_CLINIC'", [userId]);
  return new Set(rows.flatMap((r) => keyOf(r.canonical_hash) ?? []));
};

/** Must run inside a transaction. The user's row is locked, so parallel requests of one player queue up. */
export async function creditSynthesis(sql: Sql, userId: string, season: Season, s: Synthesis): Promise<Credited> {
  // Closing a season locks this row too, so no score can slip in while medals are being decided.
  const state = await sql.get("SELECT status FROM monthly_seasons WHERE id = $1 FOR SHARE", [season.id]);
  if (state?.status !== "ACTIVE") throw new SeasonOver();
  const user = await sql.get("SELECT id, school_tag FROM users WHERE id = $1 FOR UPDATE", [userId]);
  if (!user) throw new Error("unknown user");
  const ranked = isRankedMode(s.mode) && s.at >= season.startsAt && s.at < season.endsAt;
  const now = iso(s.at);

  const known = await sql.get("SELECT all_time_best_score FROM user_codex_unlocks WHERE user_id = $1 AND canonical_hash = $2", [userId, s.hash]);
  const lifetime = Number((await sql.get("SELECT COUNT(*) AS n FROM user_codex_unlocks WHERE user_id = $1", [userId]))!.n);
  if (known) await sql.run("UPDATE user_codex_unlocks SET total_times_built = total_times_built + 1, all_time_best_score = $3 WHERE user_id = $1 AND canonical_hash = $2", [userId, s.hash, Math.max(s.final, Number(known.all_time_best_score))]);
  else await sql.run("INSERT INTO user_codex_unlocks (user_id, canonical_hash, molecular_formula, all_time_best_score, total_times_built, first_discovered_at) VALUES ($1, $2, $3, $4, 1, $5)", [userId, s.hash, s.formula, s.final, now]);

  const entry = s.key ? catalog.get(s.key) : undefined;
  const albumsCompleted: string[] = [];
  if (!known && entry?.album) {
    const album = ALBUMS.find((a) => a.code === entry.album)!;
    const hashes = album.molecules.map((m) => catalog.get(m)!.hash);
    const found = await sql.get(`SELECT COUNT(*) AS n FROM user_codex_unlocks WHERE user_id = $1 AND canonical_hash IN (${hashes.map((_h, i) => `$${i + 2}`).join(", ")})`, [userId, ...hashes]);
    if (Number(found!.n) === hashes.length) albumsCompleted.push(album.code);
  }

  const story = s.mode === "STORY_CLINIC" ? await storyMolecules(sql, userId) : new Set<string>();
  const questsBefore = questsDone(story);
  if (s.key) story.add(s.key);
  const quests = s.mode === "STORY_CLINIC" ? questsDone(story) : [];
  const questsCompleted = quests.filter((q) => !questsBefore.includes(q));

  let [delta, previousBest, seasonScore, tier, featured] = [0, Number(known?.all_time_best_score ?? 0), 0, 0, false];
  let row: Row | undefined;
  if (ranked) {
    row = await sql.get("SELECT * FROM season_leaderboard_scores WHERE season_id = $1 AND user_id = $2 FOR UPDATE", [season.id, userId]);
    if (!row) {
      const rookie = !(await sql.get("SELECT season_id FROM season_leaderboard_scores WHERE user_id = $1 LIMIT 1", [userId]));
      await sql.run("INSERT INTO season_leaderboard_scores (season_id, user_id, skill_division, is_first_month_rookie, last_score_reached_at) VALUES ($1, $2, $3, $4, $5)", [season.id, userId, divisionFor(lifetime), rookie, now]);
    }
    const best = await sql.get("SELECT best_score FROM user_season_molecule_best WHERE season_id = $1 AND user_id = $2 AND canonical_hash = $3", [season.id, userId, s.hash]);
    previousBest = Number(best?.best_score ?? 0);
    delta = rankedDelta(s.final, previousBest);
    if (best) await sql.run("UPDATE user_season_molecule_best SET best_score = $4, synthesis_count = synthesis_count + 1, updated_at = $5 WHERE season_id = $1 AND user_id = $2 AND canonical_hash = $3", [season.id, userId, s.hash, Math.max(previousBest, s.final), now]);
    else await sql.run("INSERT INTO user_season_molecule_best (season_id, user_id, canonical_hash, best_score, synthesis_count, updated_at) VALUES ($1, $2, $3, $4, 1, $5)", [season.id, userId, s.hash, s.final, now]);
    featured = !best && season.featuredHash === s.hash;
  }
  await sql.run(
    `INSERT INTO user_syntheses_audit_log (id, user_id, season_id, canonical_hash, game_mode, calc_mode, earned_score, ranked_delta_added, first_try_calc_passed, hints_used, server_measured_elapsed_ms, challenge_nonce, synthesized_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [randomUUID(), userId, season.id, s.hash, s.mode, s.calcMode, s.final, delta, s.firstTryPro, s.hintsUsed, Math.min(s.elapsedMs, 2_147_483_647), s.nonce, now],
  );
  let standing: Standing | null = null;
  if (ranked) {
    row = (await sql.get("SELECT * FROM season_leaderboard_scores WHERE season_id = $1 AND user_id = $2", [season.id, userId]))!;
    const fresh = previousBest === 0;
    // Each molecule counts once a month towards calculation accuracy, so easy ones cannot be repeated to raise it.
    const attempts = Number(row.total_calc_attempts) + (fresh && s.triedPro ? 1 : 0);
    const correct = Number(row.first_try_calc_correct) + (fresh && s.firstTryPro ? 1 : 0);
    seasonScore = Number(row.total_ranked_score) + delta;
    tier = passTier(seasonScore);
    const mysteries = await sql.get("SELECT COUNT(*) AS n FROM user_syntheses_audit_log WHERE user_id = $1 AND game_mode = 'DAILY_MYSTERY' AND season_id = $2", [userId, season.id]);
    const update = {
      total_ranked_score: seasonScore, highest_single_mol_score: Math.max(Number(row.highest_single_mol_score), s.final),
      first_try_calc_correct: correct, total_calc_attempts: attempts, avg_first_try_calc_pct: attempts === 0 ? 0 : Math.round((10_000 * correct) / attempts) / 100,
      unique_molecules_count: Number(row.unique_molecules_count) + (fresh ? 1 : 0),
      rare_band6_plus_count: Number(row.rare_band6_plus_count) + (fresh && bandOf(s.base) >= 6 ? 1 : 0),
      story_quests_completed: Math.max(Number(row.story_quests_completed), quests.length), daily_mystery_streak: Number(mysteries!.n), personal_pass_tier: tier,
      last_score_reached_at: delta > 0 ? now : String(row.last_score_reached_at),
    };
    const names = Object.keys(update) as (keyof typeof update)[];
    await sql.run(`UPDATE season_leaderboard_scores SET ${names.map((n, i) => `${n} = $${i + 3}`).join(", ")} WHERE season_id = $1 AND user_id = $2`, [season.id, userId, ...names.map((n) => update[n])]);
    standing = toStanding({ user_id: userId, ...update });
    if (user.school_tag !== null) {
      const students = await sql.get("SELECT COUNT(*) AS n FROM season_leaderboard_scores s JOIN users u ON u.id = s.user_id WHERE s.season_id = $1 AND u.school_tag = $2", [season.id, user.school_tag!]);
      await sql.run(
        `INSERT INTO school_monthly_honour_scores (season_id, school_tag, active_students_count, total_school_score, updated_at) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (season_id, school_tag) DO UPDATE SET active_students_count = EXCLUDED.active_students_count,
           total_school_score = school_monthly_honour_scores.total_school_score + EXCLUDED.total_school_score, updated_at = EXCLUDED.updated_at`,
        [season.id, user.school_tag!, Number(students!.n), delta, now]);
    }
  }
  if (!known && lifetime + 1 === TRANSCRIPT_MOLECULES) {
    await sql.run(
      `INSERT INTO user_season_rewards (id, season_id, user_id, reward_key, metadata_json, awarded_at) VALUES ($1, $2, $3, 'R02_MASTERY_TRANSCRIPT', $4, $5) ON CONFLICT (season_id, user_id, reward_key) DO NOTHING`,
      [randomUUID(), season.id, userId, JSON.stringify({ molecules: TRANSCRIPT_MOLECULES }), now]);
  }
  const stardust = stardustFor(s.final, !known) + (featured ? FEATURED_STARDUST : 0) + albumsCompleted.length * ALBUM_STARDUST
    + QUESTS.filter((q) => questsCompleted.includes(q.id)).reduce((sum, q) => sum + q.stardust, 0);
  await sql.run("UPDATE users SET cozy_stardust = cozy_stardust + $1 WHERE id = $2", [stardust, userId]);
  return { firstDiscovery: !known, previousBest, rankedDelta: delta, seasonScore, stardust, albumsCompleted, questsCompleted, featured, passTier: tier, standing, division: row ? (row.skill_division as Division) : null };
}
