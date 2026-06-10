import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { stops, stopTimes, trips, routes, shapes } from "@/lib/db/schema";
import { getFeed } from "@/lib/agencies";
import { getVehicles } from "@/lib/realtime";
import { and, eq, inArray } from "drizzle-orm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/stops/[feed]/[stopId]/eta
 *
 * APPROXIMATE live ETAs for a stop. data.gov.my exposes only vehicle positions
 * (no trip-update/ETA predictions), so this is a heuristic that follows the
 * ROUTE GEOMETRY (ignoring traffic):
 *   - find static routes that serve the stop and their shape polylines,
 *   - match live vehicles to those routes (incl. short/long-name fallback),
 *   - snap the vehicle and the stop onto the route shape, take the remaining
 *     distance ALONG the route (vehicle must be before the stop),
 *   - estimate ETA = along-route distance / speed (with a floor speed).
 *
 * Falls back to straight-line distance for routes that have no shape data.
 */

const EARTH = 6_371_000;
const MAX_ALONG_M = 20_000; // ignore vehicles farther than this along the route
const MIN_SPEED_MS = 4.0; // ~14 km/h floor so stopped/slow buses still estimate
const VEH_MAX_PERP_M = 250; // vehicle must be near the shape to count for it
const STOP_MAX_PERP_M = 150; // stop must lie on the shape
const PAST_TOLERANCE_M = 60; // allow being slightly past (GPS noise)
const APPROACH_DEG = 90; // straight-line fallback: heading toward the stop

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

const angleDiff = (a: number, b: number) => ((a - b + 540) % 360) - 180;

type Pt = { lat: number; lon: number };

/** Cumulative distance (m) to each shape point. */
function cumulative(pts: Pt[]): number[] {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    cum[i] =
      cum[i - 1] +
      haversine(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon);
  }
  return cum;
}

/** Snap a point to a polyline; returns nearest perpendicular distance + the
 *  distance ALONG the line to that nearest point (metres). */
function snap(pts: Pt[], cum: number[], lat: number, lon: number) {
  let best = { perp: Infinity, along: 0 };
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const mLat = 111_320;
    const mLon = 111_320 * Math.cos(toRad(a.lat));
    const bx = (b.lon - a.lon) * mLon;
    const by = (b.lat - a.lat) * mLat;
    const px = (lon - a.lon) * mLon;
    const py = (lat - a.lat) * mLat;
    const len2 = bx * bx + by * by;
    let t = len2 > 0 ? (px * bx + py * by) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const perp = Math.hypot(px - t * bx, py - t * by);
    if (perp < best.perp) {
      best = { perp, along: cum[i] + t * Math.sqrt(len2) };
    }
  }
  return best;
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
  const stopLat = stop.lat;
  const stopLon = stop.lon;

  // Routes serving this stop + which shapes those routes use.
  const servingRows = await db
    .selectDistinct({ routeId: trips.routeId, shapeId: trips.shapeId })
    .from(stopTimes)
    .innerJoin(
      trips,
      and(eq(trips.feedKey, stopTimes.feedKey), eq(trips.tripId, stopTimes.tripId)),
    )
    .where(and(eq(stopTimes.feedKey, feedKey), eq(stopTimes.stopId, stopId)));

  const servingIds = [...new Set(servingRows.map((r) => r.routeId))];
  if (servingIds.length === 0) {
    return NextResponse.json({ feedKey, stopId, etas: [] });
  }

  const shapesByRoute = new Map<string, string[]>();
  for (const r of servingRows) {
    if (!r.shapeId) continue;
    const arr = shapesByRoute.get(r.routeId) ?? [];
    if (!arr.includes(r.shapeId)) arr.push(r.shapeId);
    shapesByRoute.set(r.routeId, arr);
  }

  const routeRows = await db
    .select()
    .from(routes)
    .where(and(eq(routes.feedKey, feedKey), inArray(routes.routeId, servingIds)));
  const keyToRoute = new Map<string, (typeof routeRows)[number]>();
  for (const r of routeRows) {
    for (const k of [r.routeId, r.shortName, r.longName]) {
      if (k) keyToRoute.set(k.toLowerCase(), r);
    }
  }

  // Load all needed shape polylines once.
  const allShapeIds = [...new Set(servingRows.flatMap((r) => (r.shapeId ? [r.shapeId] : [])))];
  const shapePts = new Map<string, Pt[]>();
  if (allShapeIds.length) {
    const rows = await db
      .select({ shapeId: shapes.shapeId, seq: shapes.seq, lat: shapes.lat, lon: shapes.lon })
      .from(shapes)
      .where(and(eq(shapes.feedKey, feedKey), inArray(shapes.shapeId, allShapeIds)));
    rows.sort((a, b) => (a.shapeId === b.shapeId ? a.seq - b.seq : a.shapeId < b.shapeId ? -1 : 1));
    for (const r of rows) {
      if (r.lat == null || r.lon == null) continue;
      const arr = shapePts.get(r.shapeId) ?? [];
      arr.push({ lat: r.lat, lon: r.lon });
      shapePts.set(r.shapeId, arr);
    }
  }

  // Precompute (cumulative, stop-snap) per shape.
  const shapeMeta = new Map<
    string,
    { pts: Pt[]; cum: number[]; stopAlong: number; stopPerp: number }
  >();
  for (const [sid, pts] of shapePts) {
    if (pts.length < 2) continue;
    const cum = cumulative(pts);
    const s = snap(pts, cum, stopLat, stopLon);
    shapeMeta.set(sid, { pts, cum, stopAlong: s.along, stopPerp: s.perp });
  }

  const { vehicles, fetchedAt, stale } = await getVehicles(feedKey);

  type Eta = {
    routeId: string;
    label: string;
    vehicleId: string;
    distM: number;
    etaMin: number;
    method: "route" | "line";
  };
  const all: Eta[] = [];

  for (const v of vehicles) {
    if (!v.routeId) continue;
    const norm = v.routeId.replace(/\s*(in|out)bound\s*$/i, "").trim().toLowerCase();
    const r = keyToRoute.get(norm) ?? keyToRoute.get(v.routeId.toLowerCase());
    if (!r) continue;

    const speed = Math.max(v.speed ?? 0, MIN_SPEED_MS);
    const candidateShapes = shapesByRoute.get(r.routeId) ?? [];

    // Along-route estimate using the best-fitting shape.
    let bestAlong: { remaining: number; perp: number } | null = null;
    for (const sid of candidateShapes) {
      const meta = shapeMeta.get(sid);
      if (!meta || meta.stopPerp > STOP_MAX_PERP_M) continue;
      const vs = snap(meta.pts, meta.cum, v.lat, v.lon);
      if (vs.perp > VEH_MAX_PERP_M) continue;
      if (vs.along > meta.stopAlong + PAST_TOLERANCE_M) continue; // already passed
      const remaining = Math.max(0, meta.stopAlong - vs.along);
      if (remaining > MAX_ALONG_M) continue;
      if (!bestAlong || vs.perp < bestAlong.perp) {
        bestAlong = { remaining, perp: vs.perp };
      }
    }

    if (bestAlong) {
      all.push({
        routeId: r.routeId,
        label: r.shortName ?? r.longName ?? r.routeId,
        vehicleId: v.id,
        distM: Math.round(bestAlong.remaining),
        etaMin: Math.max(1, Math.round(bestAlong.remaining / speed / 60)),
        method: "route",
      });
      continue;
    }

    // Fallback: no usable shape -> straight-line + heading check.
    if (candidateShapes.length === 0) {
      const dist = haversine(v.lat, v.lon, stopLat, stopLon);
      if (dist > MAX_ALONG_M) continue;
      if (v.bearing != null) {
        const toStop = bearingTo(v.lat, v.lon, stopLat, stopLon);
        if (Math.abs(angleDiff(toStop, v.bearing)) > APPROACH_DEG) continue;
      }
      all.push({
        routeId: r.routeId,
        label: r.shortName ?? r.longName ?? r.routeId,
        vehicleId: v.id,
        distM: Math.round(dist),
        etaMin: Math.max(1, Math.round(dist / speed / 60)),
        method: "line",
      });
    }
  }

  const byRoute = new Map<string, Eta>();
  for (const e of all.sort((a, b) => a.etaMin - b.etaMin)) {
    if (!byRoute.has(e.routeId)) byRoute.set(e.routeId, e);
  }
  const etas = [...byRoute.values()].sort((a, b) => a.etaMin - b.etaMin).slice(0, 8);

  return NextResponse.json({ feedKey, stopId, fetchedAt, stale, etas });
}
