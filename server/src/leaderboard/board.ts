/** The public leaderboard, the ceremony, the champion's pick and certificates. */
import type { Database, Row } from "../adapters/db.ts";
import type { RankingIndex } from "../adapters/ranking.ts";
import { ApiError } from "../api/errors.ts";
import { catalog } from "../catalog.ts";
import { type Clock, iso } from "../clock.ts";
import type { BoardRow, Ceremony, EarnedReward, Leaderboard, MuseumPiece, RibbonLeader, SeasonInfo } from "../../../shared/src/api.ts";
import { type AvatarFrame, DIVISIONS, type Division, type MedalCode, type RewardKey } from "../../../shared/src/rewards.ts";
import { RIBBONS, type Season, type Seasons, boardName, ribbonQuery } from "./seasons.ts";

const TOP = 100;
const DIVISION_TOP = 20;
const CACHE_MS = 2000;

const seasonInfo = (s: Season): SeasonInfo => ({
  code: s.code, themeTh: s.themeTh, themeEn: s.themeEn, startsAt: iso(s.startsAt), endsAt: iso(s.endsAt),
  featuredKey: s.featuredHash ? (catalog.byAnyHash(s.featuredHash)?.key ?? null) : null, featuredBy: s.featuredBy,
});
const reward = (r: Row): EarnedReward => ({
  key: String(r.reward_key) as RewardKey, season: String(r.season_code), rank: r.final_global_rank === null ? null : Number(r.final_global_rank),
  medal: r.medal_code as MedalCode | null, certificateToken: r.certificate_verify_token as string | null, metadata: JSON.parse(String(r.metadata_json)) as Record<string, unknown>,
});

export class Board {
  private readonly db: Database;
  private readonly clock: Clock;
  private readonly seasons: Seasons;
  private readonly ranking: RankingIndex;
  private cache: { at: number; seasonId: string; value: Omit<Leaderboard, "me" | "now"> } | null = null;
  constructor(parts: { db: Database; clock: Clock; seasons: Seasons; ranking: RankingIndex }) {
    this.db = parts.db;
    this.clock = parts.clock;
    this.seasons = parts.seasons;
    this.ranking = parts.ranking;
  }

  private async rows(season: Season, userIds: readonly string[], firstRank = 1): Promise<BoardRow[]> {
    if (userIds.length === 0) return [];
    const rows = await this.db.all(
      `SELECT s.*, u.chemist_handle, u.school_tag, u.equipped_frame, u.laureate_top10_count FROM season_leaderboard_scores s JOIN users u ON u.id = s.user_id
       WHERE s.season_id = $1 AND s.user_id IN (${userIds.map((_u, i) => `$${i + 2}`).join(", ")})`, [season.id, ...userIds]);
    const byId = new Map(rows.map((r) => [String(r.user_id), r]));
    return userIds.flatMap((id, i) => {
      const r = byId.get(id);
      return r ? [{
        rank: firstRank + i, handle: String(r.chemist_handle), school: r.school_tag as string | null, score: Number(r.total_ranked_score), highest: Number(r.highest_single_mol_score),
        calcPct: Number(r.avg_first_try_calc_pct), molecules: Number(r.unique_molecules_count), division: String(r.skill_division) as Division,
        frame: String(r.equipped_frame) as AvatarFrame, laureateMonths: Number(r.laureate_top10_count),
      }] : [];
    });
  }

  async current(userId: string | null): Promise<Leaderboard> {
    const season = await this.seasons.ensureActiveSeasonCurrent();
    const now = this.clock();
    if (!this.cache || this.cache.seasonId !== season.id || now - this.cache.at >= CACHE_MS || now < this.cache.at) this.cache = { at: now, seasonId: season.id, value: await this.shared(season) };
    const rank = userId ? await this.ranking.rank(boardName(season.code), userId) : null;
    const [me] = userId && rank !== null ? await this.rows(season, [userId], rank) : [];
    return { ...this.cache.value, now: iso(now), me: me ?? null };
  }
  forget(): void {
    this.cache = null;
  }

  private async shared(season: Season): Promise<Omit<Leaderboard, "me" | "now">> {
    const top = await this.rows(season, await this.ranking.top(boardName(season.code), TOP));
    const divisions = {} as Record<Division, BoardRow[]>;
    for (const d of DIVISIONS) divisions[d] = await this.rows(season, await this.ranking.top(boardName(season.code, d), DIVISION_TOP));
    const ribbons = {} as Record<keyof typeof RIBBONS, RibbonLeader | null>;
    const value: Record<keyof typeof RIBBONS, string> = {
      calculator: "first_try_calc_correct", pioneer: "rare_band6_plus_count", rookie: "total_ranked_score", streak: "daily_mystery_streak", helper: "story_quests_completed",
    };
    for (const ribbon of Object.keys(RIBBONS) as (keyof typeof RIBBONS)[]) {
      const [leader] = await this.db.all(ribbonQuery(ribbon), [season.id, 1]);
      ribbons[ribbon] = leader ? { handle: String(leader.chemist_handle), value: Number(leader[value[ribbon]]) } : null;
    }
    const schools = await this.db.all("SELECT school_tag, total_school_score, active_students_count FROM school_monthly_honour_scores WHERE season_id = $1 AND total_school_score > 0 ORDER BY total_school_score DESC, school_tag LIMIT 20", [season.id]);
    const closed = await this.seasons.latestClosed();
    return {
      season: seasonInfo(season), top, divisions, ribbons,
      schools: schools.map((r, i) => ({ rank: i + 1, school: String(r.school_tag), score: Number(r.total_school_score), students: Number(r.active_students_count) })),
      museum: closed ? await this.podium(closed) : [],
    };
  }

  private async podium(season: Season): Promise<MuseumPiece[]> {
    const rows = await this.db.all(
      "SELECT r.final_global_rank, r.medal_code, r.metadata_json, u.chemist_handle FROM user_season_rewards r JOIN users u ON u.id = r.user_id WHERE r.season_id = $1 AND r.reward_key = 'R03_LOBBY_MUSEUM_SPOT' ORDER BY r.final_global_rank", [season.id]);
    return rows.map((r) => {
      const { molecule, score } = JSON.parse(String(r.metadata_json)) as { molecule: string | null; score: number };
      return { rank: Number(r.final_global_rank), handle: String(r.chemist_handle), medal: String(r.medal_code) as MedalCode, molecule, score };
    });
  }

  async ceremony(userId: string): Promise<Ceremony> {
    const current = await this.seasons.ensureActiveSeasonCurrent();
    const closed = await this.seasons.latestClosed();
    const history = (await this.db.all(
      "SELECT r.*, m.season_code FROM user_season_rewards r JOIN monthly_seasons m ON m.id = r.season_id WHERE r.user_id = $1 ORDER BY m.season_code DESC, r.reward_key LIMIT 400", [userId])).map(reward);
    return {
      season: closed ? seasonInfo(closed) : null, podium: closed ? await this.podium(closed) : [],
      rewards: history.filter((r) => r.season === closed?.code), history,
      championCanPick: current.featuredBy === null && (await this.lastRank(userId)) === 1,
    };
  }
  /** The place a player took in the latest closed season, when among the first ten. */
  async lastRank(userId: string): Promise<number | null> {
    const closed = await this.seasons.latestClosed();
    if (!closed) return null;
    const row = await this.db.get("SELECT final_global_rank FROM user_season_rewards WHERE season_id = $1 AND user_id = $2 AND reward_key = 'R03_LOBBY_MUSEUM_SPOT'", [closed.id, userId]);
    return row ? Number(row.final_global_rank) : null;
  }

  /** The champion of the closed month chooses the bonus molecule of the month that follows it, once. */
  async championPick(userId: string, body: Record<string, unknown>): Promise<{ season: SeasonInfo }> {
    const season = await this.seasons.ensureActiveSeasonCurrent();
    if ((await this.lastRank(userId)) !== 1) throw new ApiError(403, "NOT_CHAMPION");
    const entry = typeof body.molecule === "string" ? catalog.get(body.molecule) : undefined;
    if (!entry) throw new ApiError(400, "BAD_REQUEST");
    const user = await this.db.get("SELECT chemist_handle FROM users WHERE id = $1", [userId]);
    const changed = await this.db.run("UPDATE monthly_seasons SET featured_molecule_hash = $1, featured_by_handle = $2 WHERE id = $3 AND featured_by_handle IS NULL", [entry.hash, user!.chemist_handle!, season.id]);
    if (changed !== 1) throw new ApiError(409, "PICK_TAKEN");
    this.seasons.refresh();
    this.forget();
    return { season: seasonInfo(await this.seasons.ensureActiveSeasonCurrent()) };
  }
}
