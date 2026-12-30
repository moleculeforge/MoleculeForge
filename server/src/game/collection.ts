/** The Codex with its albums and tips, what a player owns, and the visitable Cozy Lab. */
import type { Database } from "../adapters/db.ts";
import { ApiError } from "../api/errors.ts";
import { catalog } from "../catalog.ts";
import type { Board } from "../leaderboard/board.ts";
import type { Seasons } from "../leaderboard/seasons.ts";
import type { Caller, Play } from "./play.ts";
import { storyMolecules } from "./credit.ts";
import { type ChemistTip, type CodexCard, type CodexState, LAB_EXTENT, LAB_LIMIT, type LabItem, type LabLayout, type LabVisit } from "../../../shared/src/api.ts";
import { ALBUMS } from "../../../shared/src/albums.ts";
import { MAX_TIP, checkHandle, cleanText } from "../../../shared/src/identity.ts";
import { questsDone } from "../../../shared/src/quests.ts";
import { type AvatarFrame, COSMETICS, type CosmeticId, ownedCosmetics } from "../../../shared/src/rewards.ts";

/** Tips belong on the harder molecules. */
const TIP_BAND = 6;
const EMPTY_LAB: LabLayout = { items: [], outfit: null };

export class Collection {
  private readonly db: Database;
  private readonly play: Play;
  private readonly seasons: Seasons;
  private readonly board: Board;
  constructor(parts: { db: Database; play: Play; seasons: Seasons; board: Board }) {
    this.db = parts.db;
    this.play = parts.play;
    this.seasons = parts.seasons;
    this.board = parts.board;
  }

  private async unlocked(userId: string): Promise<Set<string>> {
    const rows = await this.db.all("SELECT canonical_hash FROM user_codex_unlocks WHERE user_id = $1", [userId]);
    return new Set(rows.flatMap((r) => catalog.byAnyHash(String(r.canonical_hash))?.key ?? []));
  }
  async owned(userId: string, unlocked?: ReadonlySet<string>): Promise<Set<CosmeticId>> {
    const keys = unlocked ?? (await this.unlocked(userId));
    const tier = await this.db.get("SELECT MAX(personal_pass_tier) AS tier FROM season_leaderboard_scores WHERE user_id = $1", [userId]);
    const top10 = await this.db.get("SELECT laureate_top10_count FROM users WHERE id = $1", [userId]);
    const pioneer = await this.owns(userId, "title", "R12_RIBBON_PIONEER");
    return ownedCosmetics(new Set(ALBUMS.filter((a) => a.molecules.every((m) => keys.has(m))).map((a) => a.code)), Number(tier?.tier ?? 0), Number(top10?.laureate_top10_count ?? 0) > 0, pioneer);
  }
  async owns(userId: string, kind: "skin" | "title", id: string): Promise<boolean> {
    if (kind === "title") return (await this.db.get("SELECT id FROM user_season_rewards WHERE user_id = $1 AND reward_key = $2 LIMIT 1", [userId, id])) !== undefined;
    return (await this.owned(userId)).has(`SKIN_${id}` as CosmeticId);
  }

  /** Someone who has not built anything yet is nobody in particular: null. */
  async codex(caller: Caller | null): Promise<CodexState> {
    let cards: CodexCard[];
    let story: Set<string>;
    let stardust: number;
    let mysteryDays: string[];
    if (caller?.kind === "user") {
      const rows = await this.db.all("SELECT * FROM user_codex_unlocks WHERE user_id = $1 ORDER BY first_discovered_at", [caller.id]);
      cards = rows.map((r) => ({
        key: catalog.byAnyHash(String(r.canonical_hash))?.key ?? null, hash: String(r.canonical_hash), formula: String(r.molecular_formula),
        best: Number(r.all_time_best_score), timesBuilt: Number(r.total_times_built), discoveredAt: String(r.first_discovered_at),
      }));
      story = await storyMolecules(this.db, caller.id);
      stardust = Number((await this.db.get("SELECT cozy_stardust FROM users WHERE id = $1", [caller.id]))?.cozy_stardust ?? 0);
      mysteryDays = await this.play.mysteryDays(caller.id);
    } else {
      const results = caller ? await this.play.guestResults(caller.id) : [];
      const byHash = new Map<string, CodexCard>();
      for (const r of results) {
        const c = byHash.get(r.hash);
        byHash.set(r.hash, { key: r.key, hash: r.hash, formula: r.formula, best: Math.max(r.final, c?.best ?? 0), timesBuilt: (c?.timesBuilt ?? 0) + 1, discoveredAt: c?.discoveredAt ?? new Date(r.at).toISOString() });
      }
      cards = [...byHash.values()];
      story = new Set(results.flatMap((r) => (r.mode === "STORY_CLINIC" && r.key ? [r.key] : [])));
      stardust = results.reduce((sum, r) => sum + r.stardust, 0);
      mysteryDays = results.flatMap((r) => (r.mode === "DAILY_MYSTERY" && r.day ? [r.day] : []));
    }
    const keys = new Set(cards.flatMap((c) => c.key ?? []));
    const albums = ALBUMS.map((a) => ({ code: a.code, found: a.molecules.filter((m) => keys.has(m)).length, total: a.molecules.length }));
    const owned = caller?.kind === "user" ? await this.owned(caller.id, keys) : ownedCosmetics(new Set(albums.filter((a) => a.found === a.total).map((a) => a.code)), 0);
    return { cards, albums, quests: questsDone(story), storyMolecules: [...story], tips: await this.tips(), owned: [...owned], stardust, mysteryDays };
  }

  private async tips(): Promise<Record<string, ChemistTip[]>> {
    const rows = await this.db.all("SELECT canonical_hash, top_chemist_tip_json FROM molecules_catalog WHERE top_chemist_tip_json IS NOT NULL");
    return Object.fromEntries(rows.flatMap((r) => {
      const key = catalog.byAnyHash(String(r.canonical_hash))?.key;
      return key ? [[key, JSON.parse(String(r.top_chemist_tip_json)) as ChemistTip[]]] : [];
    }));
  }

  /** The three best chemists of the closed month may each leave one short note on a hard molecule they have built. */
  async writeTip(userId: string, hash: string, body: Record<string, unknown>): Promise<{ tips: readonly ChemistTip[] }> {
    const rank = await this.board.lastRank(userId);
    if (rank === null || rank > 3) throw new ApiError(403, "NOT_TOP_THREE");
    const entry = catalog.byAnyHash(hash) ?? catalog.get(hash);
    if (!entry) throw new ApiError(404, "NOT_FOUND");
    if (entry.band < TIP_BAND) throw new ApiError(400, "TIP_BAND", { band: TIP_BAND });
    if (!(await this.unlocked(userId)).has(entry.key)) throw new ApiError(403, "NOT_UNLOCKED");
    const text = cleanText(body.text, MAX_TIP);
    if (!text || /https?:|www\.|\b[\w-]+\.(com|net|org|io|co|me|ly|gg|xyz|info|shop|th)\b/i.test(text)) throw new ApiError(400, "TIP_INVALID");
    const season = (await this.seasons.latestClosed())!;
    const tips = await this.db.tx(async (sql) => {
      const user = await sql.get("SELECT chemist_handle FROM users WHERE id = $1", [userId]);
      const row = await sql.get("SELECT top_chemist_tip_json FROM molecules_catalog WHERE canonical_hash = $1 FOR UPDATE", [entry.hash]);
      const others = (row?.top_chemist_tip_json ? (JSON.parse(String(row.top_chemist_tip_json)) as ChemistTip[]) : []).filter((t) => t.rank !== rank);
      const next = [...others, { rank, handle: String(user!.chemist_handle), season: season.code, text }].sort((a, b) => a.rank - b.rank);
      await sql.run("UPDATE molecules_catalog SET top_chemist_tip_json = $1 WHERE canonical_hash = $2", [JSON.stringify(next), entry.hash]);
      return next;
    });
    return { tips };
  }

  // ---- the Cozy Lab ----------------------------------------------------------------------------

  private async owner(rawHandle: string) {
    const handle = checkHandle(rawHandle);
    const user = handle.ok ? await this.db.get("SELECT * FROM users WHERE handle_skeleton = $1 AND email_verified = TRUE", [handle.skeleton]) : undefined;
    // Microsoft accounts have no confirmed address, but their owner signed in.
    const found = user ?? (handle.ok ? await this.db.get("SELECT * FROM users WHERE handle_skeleton = $1 AND oauth_subject IS NOT NULL", [handle.skeleton]) : undefined);
    if (!found) throw new ApiError(404, "NOT_FOUND");
    return found;
  }
  async visit(rawHandle: string): Promise<LabVisit> {
    const user = await this.owner(rawHandle);
    const count = await this.db.get("SELECT COUNT(*) AS n FROM user_codex_unlocks WHERE user_id = $1", [user.id!]);
    return {
      handle: String(user.chemist_handle), school: user.school_tag as string | null, frame: String(user.equipped_frame) as AvatarFrame, laureateMonths: Number(user.laureate_top10_count),
      molecules: Number(count!.n), layout: { ...EMPTY_LAB, ...(JSON.parse(String(user.lab_layout_json)) as Partial<LabLayout>) },
    };
  }
  async furnish(userId: string, rawHandle: string, body: Record<string, unknown>): Promise<LabLayout> {
    const user = await this.owner(rawHandle);
    if (user.id !== userId) throw new ApiError(403, "FORBIDDEN");
    const unlocked = await this.unlocked(userId);
    const layout = parseLayout(body, await this.owned(userId, unlocked), unlocked);
    await this.db.run("UPDATE users SET lab_layout_json = $1 WHERE id = $2", [JSON.stringify(layout), userId]);
    return layout;
  }
}

/** Only known, earned furniture and discovered molecules, inside the room. */
export function parseLayout(body: Record<string, unknown>, owned: ReadonlySet<CosmeticId>, unlocked: ReadonlySet<string>): LabLayout {
  if (!Array.isArray(body.items) || body.items.length > LAB_LIMIT) throw new ApiError(400, "LAYOUT_INVALID");
  const items = (body.items as unknown[]).map((raw): LabItem => {
    const item = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    const [x, z, turn] = [item.x, item.z, item.turn].map((v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : Number.NaN)) as [number, number, number];
    if (Number.isNaN(x + z + turn) || Math.abs(x) > LAB_EXTENT || Math.abs(z) > LAB_EXTENT || Math.abs(turn) > 360) throw new ApiError(400, "LAYOUT_INVALID");
    if (item.item === "TERRARIUM") {
      if (typeof item.molecule !== "string" || !catalog.get(item.molecule)) throw new ApiError(400, "LAYOUT_INVALID");
      if (!unlocked.has(item.molecule)) throw new ApiError(403, "NOT_UNLOCKED");
      return { item: "TERRARIUM", molecule: item.molecule, x, z, turn };
    }
    if (typeof item.item !== "string" || !Object.hasOwn(COSMETICS, item.item) || COSMETICS[item.item as CosmeticId].kind !== "decor") throw new ApiError(400, "LAYOUT_INVALID");
    if (!owned.has(item.item as CosmeticId)) throw new ApiError(403, "NOT_OWNED");
    return { item: item.item as CosmeticId, x, z, turn };
  });
  const outfit = body.outfit ?? null;
  if (outfit !== null) {
    if (typeof outfit !== "string" || !Object.hasOwn(COSMETICS, outfit) || COSMETICS[outfit as CosmeticId].kind !== "outfit") throw new ApiError(400, "LAYOUT_INVALID");
    if (!owned.has(outfit as CosmeticId)) throw new ApiError(403, "NOT_OWNED");
  }
  return { items, outfit: outfit as CosmeticId | null };
}
