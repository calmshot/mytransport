import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { stops, stopTimes, trips, routes } from "@/lib/db/schema";
import { getFeed } from "@/lib/agencies";
import { getVehicles } from "@/lib/realtime";
import { and, eq, inArray } from "drizzle-orm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/stops/[feed]/[stopId]/eta
 *
 * APPROXIMATE live ETAs for a stop. data.gov.my exposes only vehicle positions
 * (no trip-update/ETA predictions), so this is a heuristic:
 *   - find static routes that serve the stop,
 *   - match live vehicles to those routes (incl. short/long-name fallback),
 *   - keep vehicles heading roughly toward the stop and within range,
 *   - estimate ETA = straight-line distance / speed (with a floor speed).
 *
 * This ignores road network and stop sequence, so treat it as a rough guide.
 */

const EARTH = 6_371_000;
const MAX_DIST_M = 15_000; // ignore vehicles farther than this
const MIN_SPEED_MS = 4.0; // ~14 km/h floor so stopped/slow buses still estimate
const APPROACH_DEG = 90; // heading must be within this of the bearing-to-stop

const toRad = (d: number) => (d * Math.PI) / 180;

function haversine(lat1: number, lon1: number, lat2: number, lon2: number) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH * Math.asin(Math.sqrt(a));
}

function bearingTo(lat1: number, lon1: number, lat2: number, lon2: number) {
  const dLon = toRad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLon);
  return (Math.atan2(y, x) * (180 / Math.PI) + 360) % 360;
}

function angleDiff(a: number, b: number) {
  return ((a - b + 540) % 360) - 180;
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ feed: string; stopId: string }> },
) {
  const { feed: feedKey, stopId: rawStopId } = await params;
  const stopId = decodeURIComponent(rawStopId);
  if (!getFeed(feedKey)) {
    return NextResponse.json({ error: "unknown feed" }, { status: 404 });
  }

  const [stop] = await db
    .select()
    .from(stops)
    .where(and(eq(stops.feedKey, feedKey), eq(stops.stopId, stopId)))
    .limit(1);
  if (!stop || stop.lat == null || stop.lon == null) {
    return NextResponse.json({ feedKey, stopId, etas: [] });
  }

  // Routes that serve this stop (distinct).
  const serving = await db
    .selectDistinct({ routeId: trips.routeId })
    .from(stopTimes)
    .innerJoin(
      trips,
      and(eq(trips.feedKey, stopTimes.feedKey), eq(trips.tripId, stopTimes.tripId)),
    )
    .where(and(eq(stopTimes.feedKey, feedKey), eq(stopTimes.stopId, stopId)));

  const servingIds = serving.map((s) => s.routeId);
  if (servingIds.length === 0) {
    return NextResponse.json({ feedKey, stopId, etas: [] });
  }

  const routeRows = await db
    .select()
    .from(routes)
    .where(and(eq(routes.feedKey, feedKey), inArray(routes.routeId, servingIds)));

  // Map every identifier a realtime feed might use -> the static route row.
  const keyToRoute = new Map<string, (typeof routeRows)[number]>();
  for (const r of routeRows) {
    for (const k of [r.routeId, r.shortName, r.longName]) {
      if (k) keyToRoute.set(k.toLowerCase(), r);
    }
  }

  const { vehicles, fetchedAt, stale } = await getVehicles(feedKey);

  type Eta = {
    routeId: string;
    label: string;
    vehicleId: string;
    distM: number;
    etaMin: number;
  };
  const all: Eta[] = [];
  for (const v of vehicles) {
    if (!v.routeId) continue;
    const norm = v.routeId
      .replace(/\s*(in|out)bound\s*$/i, "")
      .trim()
      .toLowerCase();
    const r = keyToRoute.get(norm) ?? keyToRoute.get(v.routeId.toLowerCase());
    if (!r) continue;

    const dist = haversine(v.lat, v.lon, stop.lat, stop.lon);
    if (dist > MAX_DIST_M) continue;

    if (v.bearing != null) {
      const toStop = bearingTo(v.lat, v.lon, stop.lat, stop.lon);
      if (Math.abs(angleDiff(toStop, v.bearing)) > APPROACH_DEG) continue; // moving away
    }

    const speed = Math.max(v.speed ?? 0, MIN_SPEED_MS);
    all.push({
      routeId: r.routeId,
      label: r.shortName ?? r.longName ?? r.routeId,
      vehicleId: v.id,
      distM: Math.round(dist),
      etaMin: Math.max(1, Math.round(dist / speed / 60)),
    });
  }

  // Keep the soonest vehicle per route.
  const byRoute = new Map<string, Eta>();
  for (const e of all.sort((a, b) => a.etaMin - b.etaMin)) {
    if (!byRoute.has(e.routeId)) byRoute.set(e.routeId, e);
  }
  const etas = [...byRoute.values()]
    .sort((a, b) => a.etaMin - b.etaMin)
    .slice(0, 8);

  return NextResponse.json({ feedKey, stopId, fetchedAt, stale, etas });
}
