/** Counts events in fixed windows: request limits and failed sign-ins. Shared through Redis when it is configured. */
import type { Redis } from "ioredis";
import type { Clock } from "../clock.ts";

export interface Counters {
  /** Count one more event and return the total in the current window. */
  hit(key: string, windowMs: number): Promise<number>;
  peek(key: string): Promise<number>;
  clear(key: string): Promise<void>;
}

export class MemoryCounters implements Counters {
  private readonly clock: Clock;
  private readonly windows = new Map<string, { count: number; until: number }>();
  constructor(clock: Clock) {
    this.clock = clock;
  }
  async hit(key: string, windowMs: number): Promise<number> {
    const now = this.clock();
    const w = this.windows.get(key);
    if (w && w.until > now) return ++w.count;
    if (this.windows.size > 50_000) this.sweep(now);
    this.windows.set(key, { count: 1, until: now + windowMs });
    return 1;
  }
  async peek(key: string): Promise<number> {
    const w = this.windows.get(key);
    return w && w.until > this.clock() ? w.count : 0;
  }
  async clear(key: string): Promise<void> {
    this.windows.delete(key);
  }
  private sweep(now: number): void {
    for (const [key, w] of this.windows) if (w.until <= now) this.windows.delete(key);
  }
}

export class RedisCounters implements Counters {
  private readonly redis: Redis;
  constructor(redis: Redis) {
    this.redis = redis;
  }
  async hit(key: string, windowMs: number): Promise<number> {
    const script = "local n = redis.call('INCR', KEYS[1]) if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end return n";
    return Number(await this.redis.eval(script, 1, `mf:count:${key}`, windowMs));
  }
  async peek(key: string): Promise<number> {
    return Number((await this.redis.get(`mf:count:${key}`)) ?? 0);
  }
  async clear(key: string): Promise<void> {
    await this.redis.del(`mf:count:${key}`);
  }
}
