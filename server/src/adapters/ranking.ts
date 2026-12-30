/**
 * Who is ahead of whom, in memory. The database is the source of truth; this index answers "top 100"
 * and "what is my rank" without sorting a season. Redis is used when REDIS_URL is set (needed when
 * several servers share one PostgreSQL), otherwise a counted B-tree inside the process.
 */
import type { Redis } from "ioredis";

export interface Standing {
  readonly userId: string;
  readonly total: number;
  readonly highest: number;
  readonly calcPct: number;
  readonly molecules: number;
  readonly reachedAt: string;
}
export interface RankingIndex {
  set(board: string, standing: Standing): Promise<void>;
  top(board: string, count: number): Promise<string[]>;
  /** 1 for first place, null for players who are not on the board. */
  rank(board: string, userId: string): Promise<number | null>;
  rebuild(board: string, standings: readonly Standing[]): Promise<void>;
  close(): Promise<void>;
}

const pad = (n: number, width: number) => String(Math.max(0, Math.round(n))).padStart(width, "0");
/** Smaller keys rank higher: score, best molecule, calculation accuracy, molecules, then who got there first. */
export const rankingKey = (s: Standing): string =>
  [pad(1e10 - s.total, 11), pad(1e4 - s.highest, 5), pad(1e5 - s.calcPct * 100, 6), pad(1e7 - s.molecules, 8), pad(Date.parse(s.reachedAt), 14), s.userId].join(":");
const userOf = (key: string) => key.slice(key.lastIndexOf(":") + 1);

/** A two-level counted B-tree of unique strings: finding, inserting and ranking touch one leaf. */
export class CountedTree {
  private leaves: string[][] = [[]];
  private static readonly LEAF = 256;

  static from(keys: readonly string[]): CountedTree {
    const tree = new CountedTree();
    const sorted = [...keys].sort();
    tree.leaves = [];
    for (let i = 0; i < sorted.length; i += CountedTree.LEAF) tree.leaves.push(sorted.slice(i, i + CountedTree.LEAF));
    if (tree.leaves.length === 0) tree.leaves.push([]);
    return tree;
  }
  private leafFor(key: string): number {
    let [lo, hi] = [0, this.leaves.length - 1];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.leaves[mid]![0]! <= key) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
  private static position(leaf: readonly string[], key: string): number {
    let [lo, hi] = [0, leaf.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (leaf[mid]! < key) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  add(key: string): void {
    const at = this.leafFor(key);
    const leaf = this.leaves[at]!;
    const i = CountedTree.position(leaf, key);
    if (leaf[i] === key) return;
    leaf.splice(i, 0, key);
    if (leaf.length > 2 * CountedTree.LEAF) this.leaves.splice(at + 1, 0, leaf.splice(CountedTree.LEAF));
  }
  remove(key: string): void {
    const at = this.leafFor(key);
    const leaf = this.leaves[at]!;
    const i = CountedTree.position(leaf, key);
    if (leaf[i] !== key) return;
    leaf.splice(i, 1);
    if (leaf.length === 0 && this.leaves.length > 1) this.leaves.splice(at, 1);
  }
  /** How many keys are smaller. */
  indexOf(key: string): number {
    const at = this.leafFor(key);
    let before = 0;
    for (let i = 0; i < at; i++) before += this.leaves[i]!.length;
    return before + CountedTree.position(this.leaves[at]!, key);
  }
  first(count: number): string[] {
    const out: string[] = [];
    for (const leaf of this.leaves) {
      out.push(...leaf.slice(0, count - out.length));
      if (out.length >= count) break;
    }
    return out;
  }
}

export class MemoryRanking implements RankingIndex {
  private readonly boards = new Map<string, { tree: CountedTree; keys: Map<string, string> }>();
  private board(name: string) {
    let b = this.boards.get(name);
    if (!b) this.boards.set(name, (b = { tree: new CountedTree(), keys: new Map() }));
    return b;
  }
  async set(board: string, standing: Standing): Promise<void> {
    const { tree, keys } = this.board(board);
    const old = keys.get(standing.userId);
    if (old !== undefined) tree.remove(old);
    const key = rankingKey(standing);
    tree.add(key);
    keys.set(standing.userId, key);
  }
  async top(board: string, count: number): Promise<string[]> {
    return this.board(board).tree.first(count).map(userOf);
  }
  async rank(board: string, userId: string): Promise<number | null> {
    const { tree, keys } = this.board(board);
    const key = keys.get(userId);
    return key === undefined ? null : tree.indexOf(key) + 1;
  }
  async rebuild(board: string, standings: readonly Standing[]): Promise<void> {
    const keys = new Map(standings.map((s) => [s.userId, rankingKey(s)]));
    this.boards.set(board, { tree: CountedTree.from([...keys.values()]), keys });
    // Only this month and the one before are ever asked for.
    for (const name of [...this.boards.keys()].slice(0, -8)) this.boards.delete(name);
  }
  async close(): Promise<void> {
    this.boards.clear();
  }
}

/** All scores are 0, so the sorted set orders members by their key; a hash remembers each player's member. */
const SET_SCRIPT = `
local old = redis.call('HGET', KEYS[2], ARGV[1])
if old then redis.call('ZREM', KEYS[1], old) end
redis.call('ZADD', KEYS[1], 0, ARGV[2])
redis.call('HSET', KEYS[2], ARGV[1], ARGV[2])
redis.call('EXPIRE', KEYS[1], 8640000)
redis.call('EXPIRE', KEYS[2], 8640000)
return 1`;

export class RedisRanking implements RankingIndex {
  private readonly redis: Redis;
  constructor(redis: Redis) {
    this.redis = redis;
  }
  private keys(board: string): [string, string] {
    return [`mf:rank:{${board}}:order`, `mf:rank:{${board}}:keys`];
  }
  async set(board: string, standing: Standing): Promise<void> {
    await this.redis.eval(SET_SCRIPT, 2, ...this.keys(board), standing.userId, rankingKey(standing));
  }
  async top(board: string, count: number): Promise<string[]> {
    return (await this.redis.zrange(this.keys(board)[0], 0, count - 1)).map(userOf);
  }
  async rank(board: string, userId: string): Promise<number | null> {
    const [order, keys] = this.keys(board);
    const member = await this.redis.hget(keys, userId);
    if (member === null) return null;
    const index = await this.redis.zrank(order, member);
    return index === null ? null : index + 1;
  }
  async rebuild(board: string, standings: readonly Standing[]): Promise<void> {
    const [order, keys] = this.keys(board);
    const pipeline = this.redis.multi().del(order, keys);
    for (let i = 0; i < standings.length; i += 500) {
      const part = standings.slice(i, i + 500);
      pipeline.zadd(order, ...part.flatMap((s) => [0, rankingKey(s)] as (string | number)[]));
      pipeline.hset(keys, new Map(part.map((s) => [s.userId, rankingKey(s)])));
    }
    if (standings.length > 0) pipeline.expire(order, 8_640_000).expire(keys, 8_640_000);
    await pipeline.exec();
  }
  async close(): Promise<void> {
    await this.redis.quit();
  }
}
