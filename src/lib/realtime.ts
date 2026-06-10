import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { getFeed } from "./agencies";
import { acquireRealtimeSlot, cacheGet, cacheSet } from "./cache";

/**
 * Realtime vehicle-position proxy.
 *
 * data.gov.my serves vehicle positions as GTFS-Realtime protobuf, updated every
 * ~30s, with a hard 4 req/min rate limit and no CORS. So this module:
 *   1. serves a short-lived cache (so many users collapse to one upstream call),
 *   2. gates upstream fetches behind a GLOBAL token bucket,
 *   3. decodes protobuf -> plain JSON for the browser.
 */

// MUST stay STRICTLY BELOW the client poll interval (POLL_MS = 15s) so the
// cached snapshot reliably expires before each poll — otherwise a snapshot
// written just after a poll is still valid at the NEXT poll, so every other
// poll serves a stale copy and the feed only appears to refresh every ~30s.
// At 14s the cache expires each 15s poll, triggering at most one upstream fetch
// per poll = ~4/min, exactly the upstream rate limit. The global rate limiter
// + stale fallback below still protect us when several feeds are viewed at once.
const CACHE_TTL = 14; // seconds; < client poll (15s), so ≤ ~4 upstream fetches/min
const STALE_TTL = 300; // keep a fallback copy up to 5 min for back-off cases

export interface Vehicle {
  id: string;
  lat: number;
  lon: number;
  bearing?: number;
  speed?: number;
  tripId?: string;
  routeId?: string;
  /** Raw vehicle label/plate if provided. */
  label?: string;
  /** POSIX seconds of the position fix. */
  timestamp?: number;
}

export interface VehiclesResult {
  feedKey: string;
  vehicles: Vehicle[];
  /** When this snapshot was produced (ms epoch). */
  fetchedAt: number;
  /** True if served from cache past TTL because we were rate-limited. */
  stale: boolean;
}

function decode(buffer: Buffer): Vehicle[] {
  const feed =
    GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buffer);
  const out: Vehicle[] = [];
  for (const entity of feed.entity) {
    const v = entity.vehicle;
    const pos = v?.position;
    if (!v || !pos || pos.latitude == null || pos.longitude == null) continue;
    out.push({
      id: v.vehicle?.id ?? entity.id,
      lat: pos.latitude,
      lon: pos.longitude,
      bearing: pos.bearing ?? undefined,
      speed: pos.speed ?? undefined,
      tripId: v.trip?.tripId ?? undefined,
      routeId: v.trip?.routeId ?? undefined,
      label: v.vehicle?.label ?? undefined,
      timestamp:
        v.timestamp != null ? Number(v.timestamp) : undefined,
    });
  }
  return out;
}

export async function getVehicles(feedKey: string): Promise<VehiclesResult> {
  const feed = getFeed(feedKey);
  if (!feed) throw new Error(`Unknown feed: ${feedKey}`);
  if (!feed.realtimeUrl) {
    return { feedKey, vehicles: [], fetchedAt: Date.now(), stale: false };
  }

  const freshKey = `rt:data:${feedKey}`;
  const staleKey = `rt:stale:${feedKey}`;

  const fresh = await cacheGet<VehiclesResult>(freshKey);
  if (fresh) return fresh;

  // Cache miss: only hit upstream if a global rate-limit slot is free.
  const allowed = await acquireRealtimeSlot();
  if (!allowed) {
    const stale = await cacheGet<VehiclesResult>(staleKey);
    if (stale) return { ...stale, stale: true };
    return { feedKey, vehicles: [], fetchedAt: Date.now(), stale: true };
  }

  try {
    const res = await fetch(feed.realtimeUrl, {
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`upstream HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const vehicles = decode(buf);
    const result: VehiclesResult = {
      feedKey,
      vehicles,
      fetchedAt: Date.now(),
      stale: false,
    };
    await cacheSet(freshKey, result, CACHE_TTL);
    await cacheSet(staleKey, result, STALE_TTL);
    return result;
  } catch (err) {
    const stale = await cacheGet<VehiclesResult>(staleKey);
    if (stale) return { ...stale, stale: true };
    throw err;
  }
}
