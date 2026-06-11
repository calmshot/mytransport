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
  __memHash?: Map<string, { fields: Record<string, number>; expiresAt: number }>;
};
const memCache = (g.__memCache ??= new Map());
const memHits = (g.__memHits ??= []);
const memHash = (g.__memHash ??= new Map());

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
 * Atomically increment a counter field within a hash and (re)set the hash's TTL.
 * Used for community vote tallies. Returns the new field value. Falls back to an
 * in-memory hash when Redis isn't configured (single-process dev only).
 */
export async function incrField(
  key: string,
  field: string,
  ttlSeconds: number,
): Promise<number> {
  if (redis) {
    const n = await redis.hincrby(key, field, 1);
    await redis.expire(key, ttlSeconds);
    return n;
  }
  const now = Date.now();
  let e = memHash.get(key);
  if (!e || now > e.expiresAt) e = { fields: {}, expiresAt: 0 };
  e.fields[field] = (e.fields[field] ?? 0) + 1;
  e.expiresAt = now + ttlSeconds * 1000;
  memHash.set(key, e);
  return e.fields[field];
}

/** Read all numeric fields of a hash (empty object if missing/expired). */
export async function readFields(key: string): Promise<Record<string, number>> {
  if (redis) {
    const h = await redis.hgetall<Record<string, number | string>>(key);
    if (!h) return {};
    const out: Record<string, number> = {};
    for (const k of Object.keys(h)) out[k] = Number(h[k]) || 0;
    return out;
  }
  const e = memHash.get(key);
  if (!e || Date.now() > e.expiresAt) {
    memHash.delete(key);
    return {};
  }
  return { ...e.fields };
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
