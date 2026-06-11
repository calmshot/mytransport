import { Redis } from "@upstash/redis";

/**
 * Cache + rate-limit primitives.
 *
 * In production (Vercel) serverless functions don't share memory across
 * invocations, so we use Upstash Redis (free tier) when configured. For local
 * development without Redis we fall back to a process-global in-memory store,
 * which is fine for a single `next dev` process.
 *
 * Configure with:
 *   UPSTASH_REDIS_REST_URL
 *   UPSTASH_REDIS_REST_TOKEN
 */

const hasRedis =
  !!process.env.UPSTASH_REDIS_REST_URL &&
  !!process.env.UPSTASH_REDIS_REST_TOKEN;

const redis = hasRedis ? Redis.fromEnv() : null;

// ---- In-memory fallback ----
const g = globalThis as unknown as {
  __memCache?: Map<string, { value: unknown; expiresAt: number }>;
  __memHits?: number[];
  __memZ?: Map<string, { score: number; member: string }[]>;
};
const memCache = (g.__memCache ??= new Map());
const memHits = (g.__memHits ??= []);
const memZ = (g.__memZ ??= new Map<
  string,
  { score: number; member: string }[]
>());

export async function cacheGet<T>(key: string): Promise<T | null> {
  if (redis) return (await redis.get<T>(key)) ?? null;
  const e = memCache.get(key);
  if (!e) return null;
  if (Date.now() > e.expiresAt) {
    memCache.delete(key);
    return null;
  }
  return e.value as T;
}

export async function cacheSet<T>(
  key: string,
  value: T,
  ttlSeconds: number,
): Promise<void> {
  if (redis) {
    await redis.set(key, value, { ex: ttlSeconds });
    return;
  }
  memCache.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
}

/**
 * Append a timestamped entry to a sorted set (score = time in ms) and refresh
 * its TTL. Used for time-windowed community votes so old reports decay out.
 */
export async function recordTimedVote(
  key: string,
  member: string,
  scoreMs: number,
  ttlSeconds: number,
): Promise<void> {
  if (redis) {
    await redis.zadd(key, { score: scoreMs, member });
    await redis.expire(key, ttlSeconds);
    return;
  }
  const arr = memZ.get(key) ?? [];
  arr.push({ score: scoreMs, member });
  memZ.set(key, arr);
}

/** Return members added at/after `sinceMs`, pruning anything older first. */
export async function readTimedVotes(
  key: string,
  sinceMs: number,
): Promise<string[]> {
  if (redis) {
    await redis.zremrangebyscore(key, 0, sinceMs - 1);
    return (await redis.zrange<string[]>(key, 0, -1)) ?? [];
  }
  const arr = (memZ.get(key) ?? []).filter((e) => e.score >= sinceMs);
  memZ.set(key, arr);
  return arr.map((e) => e.member);
}

/** Remove a specific member from a sorted set (used to undo a single vote). */
export async function removeTimedVote(
  key: string,
  member: string,
): Promise<void> {
  if (redis) {
    await redis.zrem(key, member);
    return;
  }
  const arr = (memZ.get(key) ?? []).filter((e) => e.member !== member);
  memZ.set(key, arr);
}

/**
 * Global token-bucket rate limiter for the data.gov.my GTFS Realtime API.
 * The published limit is 4 requests/minute per API category, shared across all
 * our users — so this gate is GLOBAL, not per-user.
 *
 * Returns true if a request slot was acquired, false if we should back off.
 */
const RT_LIMIT = 4;
const RT_WINDOW_MS = 60_000;

export async function acquireRealtimeSlot(): Promise<boolean> {
  const now = Date.now();

  if (redis) {
    // Fixed-window counter keyed to the current minute bucket.
    const bucket = Math.floor(now / RT_WINDOW_MS);
    const key = `rt:rl:${bucket}`;
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, 70);
    return count <= RT_LIMIT;
  }

  // In-memory sliding window.
  while (memHits.length && now - memHits[0] > RT_WINDOW_MS) memHits.shift();
  if (memHits.length >= RT_LIMIT) return false;
  memHits.push(now);
  return true;
}
