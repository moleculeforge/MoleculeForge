/** Monthly seasons in Bangkok time: opening one, and closing it with medals, certificates and rewards exactly once. */
import { randomUUID } from "node:crypto";
import type { Database, Row, Sql } from "../adapters/db.ts";
import type { RankingIndex, Standing } from "../adapters/ranking.ts";
import { catalog } from "../catalog.ts";
import { type Clock, iso } from "../clock.ts";
import { certificateToken } from "../rewards/certificates.ts";
import { CALCULATOR_MIN_MOLECULES, DIVISIONS, type Division, type RewardKey, STREAK_DAYS, frameFor, medalFor } from "../../../shared/src/rewards.ts";
import { QUESTS } from "../../../shared/src/quests.ts";
import { seasonBounds, seasonCodeAt, seasonTheme } from "../../../shared/src/seasons.ts";

export interface Season {
  readonly id: string;
  readonly code: string;
  readonly themeTh: string;
  readonly themeEn: string;
  readonly startsAt: number;
  readonly endsAt: number;
  readonly featuredHash: string | null;
  readonly featuredBy: string | null;
}
const toSeason = (r: Row): Season => ({
  id: String(r.id), code: String(r.season_code), themeTh: String(r.theme_title_th), themeEn: String(r.theme_title_en),
  startsAt: Date.parse(String(r.starts_at)), endsAt: Date.parse(String(r.ends_at)),
  featuredHash: r.featured_molecule_hash as string | null, featuredBy: r.featured_by_handle as string | null,
});

/** The one order of merit: score, best molecule, calculation accuracy, variety, then who got there first. */
export const RANKING_ORDER = "s.total_ranked_score DESC, s.highest_single_mol_score DESC, s.avg_first_try_calc_pct DESC, s.unique_molecules_count DESC, s.last_score_reached_at ASC, s.user_id ASC";
export const toStanding = (r: Row): Standing => ({
  userId: String(r.user_id), total: Number(r.total_ranked_score), highest: Number(r.highest_single_mol_score),
  calcPct: Number(r.avg_first_try_calc_pct), molecules: Number(r.unique_molecules_count), reachedAt: String(r.last_score_reached_at),
});
export const boardName = (seasonCode: string, division?: Division): string => `${seasonCode}:${division ?? "GLOBAL"}`;

/** Who leads each special ribbon. The same queries show the current leaders and award them at the end. */
export const RIBBONS = {
  calculator: "s.first_try_calc_correct >= $2 ORDER BY s.avg_first_try_calc_pct DESC, s.first_try_calc_correct DESC",
  pioneer: "s.rare_band6_plus_count >= $2 ORDER BY s.rare_band6_plus_count DESC",
  rookie: "s.is_first_month_rookie = TRUE AND s.total_ranked_score >= $2 ORDER BY s.total_ranked_score DESC",
  streak: "s.daily_mystery_streak >= $2 ORDER BY s.daily_mystery_streak DESC",
  helper: "s.story_quests_completed >= $2 ORDER BY s.story_quests_completed DESC",
} as const;
export const ribbonQuery = (ribbon: keyof typeof RIBBONS, limit = 1): string =>
  `SELECT s.*, u.chemist_handle FROM season_leaderboard_scores s JOIN users u ON u.id = s.user_id WHERE s.season_id = $1 AND ${RIBBONS[ribbon]}, ${RANKING_ORDER} LIMIT ${limit}`;

/** Locks taken with pg_advisory_xact_lock. */
const ROLLOVER_LOCK = 7302;
const RANK_STARDUST = (rank: number) => (11 - rank) * 50;
const RIBBON_STARDUST = 150;
const TIER_STARDUST = [0, 50, 150, 300];

export class Seasons {
  private readonly db: Database;
  private readonly ranking: RankingIndex;
  private readonly clock: Clock;
  private readonly certSecret: string;
  private active: Season | null = null;
  private changing: Promise<Season> | null = null;
  constructor(parts: { db: Database; ranking: RankingIndex; clock: Clock; certSecret: string }) {
    this.db = parts.db;
    this.ranking = parts.ranking;
    this.clock = parts.clock;
    this.certSecret = parts.certSecret;
  }

  /**
   * The season of this moment. The first caller after a month ends closes the old season and opens
   * the new one; everyone else waits for it. Called by a timer and by every request that depends on it.
   */
  async ensureActiveSeasonCurrent(now = this.clock()): Promise<Season> {
    if (this.active && now < this.active.endsAt) return this.active;
    this.changing ??= this.change(now).finally(() => (this.changing = null));
    const season = await this.changing;
    return now < season.endsAt ? season : this.ensureActiveSeasonCurrent(now);
  }

  private async change(now: number): Promise<Season> {
    this.active = await this.db.tx(async (sql) => {
      const code = seasonCodeAt(now);
      for (const old of await sql.all("SELECT * FROM monthly_seasons WHERE status <> 'CLOSED' AND ends_at <= $1 ORDER BY season_code FOR UPDATE", [iso(now)])) await this.close(sql, toSeason(old));
      let row = await sql.get("SELECT * FROM monthly_seasons WHERE season_code = $1", [code]);
      if (!row) {
        const { startsAt, endsAt } = seasonBounds(code);
        const theme = seasonTheme(code);
        await sql.run(
          "INSERT INTO monthly_seasons (id, season_code, theme_title_th, theme_title_en, featured_molecule_hash, starts_at, ends_at, status) VALUES ($1, $2, $3, $4, $5, $6, $7, 'ACTIVE')",
          [randomUUID(), code, theme.th, theme.en, defaultFeatured(code), iso(startsAt), iso(endsAt)],
        );
        row = await sql.get("SELECT * FROM monthly_seasons WHERE season_code = $1", [code]);
      }
      return toSeason(row!);
    }, { lock: ROLLOVER_LOCK });
    await this.reindex();
    return this.active;
  }
  /** Forget the cached season, after its featured molecule changed. */
  refresh(): void {
    this.active = null;
  }

  /** Fill the ranking index from the database. */
  async reindex(): Promise<void> {
    if (!this.active) return;
    const rows = await this.db.all(`SELECT * FROM season_leaderboard_scores s WHERE s.season_id = $1 AND s.total_ranked_score > 0`, [this.active.id]);
    await this.ranking.rebuild(boardName(this.active.code), rows.map(toStanding));
    for (const division of DIVISIONS) await this.ranking.rebuild(boardName(this.active.code, division), rows.filter((r) => r.skill_division === division).map(toStanding));
  }
  async updateStanding(season: Season, division: Division, standing: Standing): Promise<void> {
    await this.ranking.set(boardName(season.code), standing);
    await this.ranking.set(boardName(season.code, division), standing);
  }

  async latestClosed(sql: Sql = this.db): Promise<Season | null> {
    const row = await sql.get("SELECT * FROM monthly_seasons WHERE status = 'CLOSED' ORDER BY season_code DESC LIMIT 1");
    return row ? toSeason(row) : null;
  }

  private async close(sql: Sql, season: Season): Promise<void> {
    await sql.run("UPDATE monthly_seasons SET status = 'AUDITING' WHERE id = $1", [season.id]);
    const stardust = new Map<string, number>();
    const pay = (userId: string, amount: number) => stardust.set(userId, (stardust.get(userId) ?? 0) + amount);
    const award = async (userId: string, key: RewardKey, extra: { rank?: number; medal?: string; token?: string; metadata?: Record<string, unknown> } = {}) => {
      await sql.run(
        `INSERT INTO user_season_rewards (id, season_id, user_id, final_global_rank, reward_key, medal_code, certificate_verify_token, metadata_json, awarded_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (season_id, user_id, reward_key) DO NOTHING`,
        [randomUUID(), season.id, userId, extra.rank ?? null, key, extra.medal ?? null, extra.token ?? null, JSON.stringify(extra.metadata ?? {}), iso(season.endsAt)],
      );
    };
    const certificate = (row: Row, rank: number) => certificateToken(this.certSecret, {
      certId: randomUUID(), seasonCode: season.code, finalRank: rank, userId: String(row.user_id), chemistHandle: String(row.chemist_handle),
      totalScore: Number(row.total_ranked_score), calcAccuracyPct: Number(row.avg_first_try_calc_pct), issuedAtIso: iso(season.endsAt),
    });

    const top = await sql.all(
      `SELECT s.*, u.chemist_handle FROM season_leaderboard_scores s JOIN users u ON u.id = s.user_id WHERE s.season_id = $1 AND s.total_ranked_score > 0 ORDER BY ${RANKING_ORDER} LIMIT 10`, [season.id]);
    for (const [i, row] of top.entries()) {
      const [rank, userId] = [i + 1, String(row.user_id)];
      const best = await sql.all("SELECT canonical_hash, best_score FROM user_season_molecule_best WHERE season_id = $1 AND user_id = $2 ORDER BY best_score DESC, canonical_hash LIMIT 50", [season.id, userId]);
      const shown = best.map((b) => catalog.byAnyHash(String(b.canonical_hash))?.key).find((key) => key !== undefined) ?? null;
      const medal = medalFor(rank)!;
      await award(userId, "R01_QR_CERTIFICATE", { rank, medal, token: certificate(row, rank), metadata: { score: row.total_ranked_score } });
      await award(userId, "R03_LOBBY_MUSEUM_SPOT", { rank, medal, metadata: { molecule: shown, score: row.total_ranked_score } });
      await award(userId, "R04_ORBITAL_AVATAR_FRAME", { rank, metadata: { frame: frameFor(rank) } });
      await award(userId, "R05_EXOTIC_ATOM_SHADERS", { rank });
      await award(userId, "R06_LEGENDARY_LAB_DECOR", { rank });
      if (rank === 1) await award(userId, "R08_CHAMPION_CHALLENGE_PICK", { rank });
      if (rank <= 3) await award(userId, "R09_CODEX_PRO_TIP_NOTE", { rank });
      await sql.run("UPDATE users SET laureate_top10_count = laureate_top10_count + 1, equipped_frame = $1 WHERE id = $2", [frameFor(rank), userId]);
      pay(userId, RANK_STARDUST(rank));
    }
    // Last month's frames come off everyone who did not place again.
    const winners = top.map((r) => String(r.user_id));
    await sql.run(`UPDATE users SET equipped_frame = 'DEFAULT' WHERE equipped_frame <> 'DEFAULT'${winners.length > 0 ? ` AND id NOT IN (${winners.map((_w, i) => `$${i + 1}`).join(", ")})` : ""}`, winners);

    for (const division of DIVISIONS) {
      const rows = await sql.all(`SELECT s.user_id FROM season_leaderboard_scores s WHERE s.season_id = $1 AND s.skill_division = $2 AND s.total_ranked_score > 0 ORDER BY ${RANKING_ORDER} LIMIT 3`, [season.id, division]);
      for (const [i, row] of rows.entries()) {
        await award(String(row.user_id), "R10_SKILL_DIVISION_TROPHY", { metadata: { division, place: i + 1 } });
        pay(String(row.user_id), RIBBON_STARDUST);
      }
    }
    const [calculator] = await sql.all(ribbonQuery("calculator"), [season.id, CALCULATOR_MIN_MOLECULES]);
    if (calculator && Number(calculator.avg_first_try_calc_pct) >= 100) {
      const userId = String(calculator.user_id);
      await award(userId, "R11_RIBBON_CALCULATOR", { metadata: { correct: calculator.first_try_calc_correct } });
      pay(userId, RIBBON_STARDUST);
      if (!winners.includes(userId)) {
        const ahead = await sql.all(`SELECT s.user_id FROM season_leaderboard_scores s WHERE s.season_id = $1 AND s.total_ranked_score > 0 ORDER BY ${RANKING_ORDER}`, [season.id]);
        const rank = ahead.findIndex((r) => r.user_id === calculator.user_id) + 1;
        await award(userId, "R01_QR_CERTIFICATE", { rank, token: certificate(calculator, rank), metadata: { score: calculator.total_ranked_score, for: "CALCULATOR" } });
      }
    }
    for (const [ribbon, key] of [["pioneer", "R12_RIBBON_PIONEER"], ["rookie", "R13_RIBBON_RISING_ROOKIE"]] as const) {
      const [leader] = await sql.all(ribbonQuery(ribbon), [season.id, 1]);
      if (!leader) continue;
      await award(String(leader.user_id), key, { metadata: { value: ribbon === "pioneer" ? leader.rare_band6_plus_count : leader.total_ranked_score } });
      pay(String(leader.user_id), RIBBON_STARDUST);
    }
    const loyal = await sql.all(
      `SELECT s.user_id, s.daily_mystery_streak, s.story_quests_completed FROM season_leaderboard_scores s WHERE s.season_id = $1 AND (s.daily_mystery_streak >= $2 OR s.story_quests_completed >= $3)`,
      [season.id, STREAK_DAYS, QUESTS.length]);
    for (const row of loyal) {
      // Finishing the story is celebrated once; a month of mysteries every time.
      const before = await sql.all("SELECT metadata_json FROM user_season_rewards WHERE user_id = $1 AND reward_key = 'R14_RIBBON_STREAK_AND_STORY'", [row.user_id!]);
      const streak = Number(row.daily_mystery_streak) >= STREAK_DAYS;
      const helper = Number(row.story_quests_completed) >= QUESTS.length && !before.some((b) => (JSON.parse(String(b.metadata_json)) as { helper?: boolean }).helper);
      if (!streak && !helper) continue;
      await award(String(row.user_id), "R14_RIBBON_STREAK_AND_STORY", { metadata: { streak, helper, days: row.daily_mystery_streak } });
      pay(String(row.user_id), RIBBON_STARDUST);
    }
    for (const row of await sql.all("SELECT user_id, personal_pass_tier FROM season_leaderboard_scores WHERE season_id = $1 AND personal_pass_tier >= 1", [season.id])) {
      const tier = Number(row.personal_pass_tier);
      await award(String(row.user_id), "R15_PERSONAL_COZY_PASS", { metadata: { tier } });
      if (tier >= 2) await award(String(row.user_id), "R07_LOFI_MUSIC_PACKS", { metadata: { tier } });
      pay(String(row.user_id), TIER_STARDUST[tier] ?? 0);
    }
    for (const [userId, amount] of stardust) await sql.run("UPDATE users SET cozy_stardust = cozy_stardust + $1 WHERE id = $2", [amount, userId]);
    await sql.run("UPDATE monthly_seasons SET status = 'CLOSED' WHERE id = $1", [season.id]);
  }
}

/** Until the champion has chosen, the calendar picks a well-known molecule of middling difficulty. */
function defaultFeatured(code: string): string {
  const pool = catalog.entries.filter((e) => e.benchmark && e.band >= 3 && e.band <= 7);
  const [year, month] = code.split("-").map(Number) as [number, number];
  return pool[((year * 12 + month) * 7) % pool.length]!.hash;
}
