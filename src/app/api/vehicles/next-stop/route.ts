import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { routes, trips, shapes, stopTimes, stops } from "@/lib/db/schema";
import { getFeed } from "@/lib/agencies";
import { and, eq, inArray, asc, or, ilike, gte, lte } from "drizzle-orm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/vehicles/next-stop?feed=&routeId=&lat=&lon=&bearing=&spd=&tripId=
 *
 * Best-effort "next stop" for a live vehicle. The data.gov.my realtime feeds
 * carry only positions (no stop predictions), so this projects the vehicle and
 * the route's stops onto the route GEOMETRY and returns the first stop AHEAD of
 * the vehicle along that shape:
 *   - resolve the route (by route_id, or short/long name fallback),
 *   - prefer the vehicle's own trip shape when a tripId is given, else try every
 *     shape the route uses and keep the best-fitting one (closest to the vehicle),
 *   - snap the vehicle + each stop onto the shape, take the nearest stop whose
 *     along-distance is greater than the vehicle's,
 *   - estimate ETA = remaining along-route distance / speed (floored).
 */

const MIN_SPEED_MS = 4.0; // ~14 km/h floor so stopped/slow vehicles still estimate
const VEH_MAX_PERP_M = 300; // vehicle must be near the shape to count for it
const STOP_MAX_PERP_M = 200; // stop must lie on the shape
const PAST_TOLERANCE_M = 30; // ignore the stop the vehicle is sitting at/just past
const OPPOSITE_DEG = 90; // shape direction must agree with the vehicle's heading

const toRad = (d: number) => (d * Math.PI) / 180;
const EARTH = 6_371_000;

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

function cumulative(pts: Pt[]): number[] {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    cum[i] =
      cum[i - 1] +
      haversine(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon);
  }
  return cum;
}

/** Snap a point to a polyline; returns perpendicular distance, distance ALONG
 *  the line to the nearest point, and the segment index it landed on. */
function snap(pts: Pt[], cum: number[], lat: number, lon: number) {
  let best = { perp: Infinity, along: 0, seg: 0 };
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
      best = { perp, along: cum[i] + t * Math.sqrt(len2), seg: i };
    }
  }
  return best;
}

type OrderedStop = {
  stopId: string;
  name: string | null;
  lat: number | null;
  lon: number | null;
};

/** Ordered stops (by sequence) for a single trip, with coordinates. */
async function orderedStopsForTrip(
  feedKey: string,
  tripId: string,
): Promise<OrderedStop[]> {
  const st = await db
    .select({ stopId: stopTimes.stopId, seq: stopTimes.seq })
    .from(stopTimes)
    .where(and(eq(stopTimes.feedKey, feedKey), eq(stopTimes.tripId, tripId)))
    .orderBy(asc(stopTimes.seq));
  const ids = [...new Set(st.map((s) => s.stopId))];
  if (!ids.length) return [];
  const rows = await db
    .select()
    .from(stops)
    .where(and(eq(stops.feedKey, feedKey), inArray(stops.stopId, ids)));
  const byId = new Map(rows.map((r) => [r.stopId, r]));
  return st.map((s) => {
    const r = byId.get(s.stopId);
    return {
      stopId: s.stopId,
      name: r?.name ?? null,
      lat: r?.lat ?? null,
      lon: r?.lon ?? null,
    };
  });
}

async function shapePoints(feedKey: string, shapeId: string): Promise<Pt[]> {
  const rows = await db
    .select({ lat: shapes.lat, lon: shapes.lon })
    .from(shapes)
    .where(and(eq(shapes.feedKey, feedKey), eq(shapes.shapeId, shapeId)))
    .orderBy(asc(shapes.seq));
  return rows
    .filter((r) => r.lat != null && r.lon != null)
    .map((r) => ({ lat: r.lat as number, lon: r.lon as number }));
}

type RouteRow = {
  routeId: string;
  shortName: string | null;
  longName: string | null;
};

/** Coarse KTMB service classification from the route's name (Komuter/ETS/…). */
function serviceKind(
  shortName: string | null,
  longName: string | null,
): string | null {
  const ln = (longName ?? "").toLowerCase();
  const sn = (shortName ?? "").toLowerCase();
  if (ln.includes("electric train service") || sn === "ets") return "ETS";
  if (ln.includes("intercity shuttle") || ln.includes("shuttle"))
    return "Intercity Shuttle";
  if (ln.startsWith("ktm ") || /\bline$/.test(sn)) return "Komuter";
  return null;
}

type Candidate = {
  shapeId: string;
  pts: Pt[];
  stops: OrderedStop[];
  routeId: string;
  routeLabel: string;
  routeKind: string | null;
  inferred: boolean;
  /** True when pts come from the stop list (no shape), so allow a looser fit. */
  coarse: boolean;
};

/** One candidate per distinct shape (or, when a route has no shape geometry,
 *  per direction using its ordered stops as the polyline). */
async function candidatesForRoute(
  feedKey: string,
  route: RouteRow,
  inferred: boolean,
): Promise<Candidate[]> {
  const routeTrips = await db
    .select({ tripId: trips.tripId, shapeId: trips.shapeId, headsign: trips.headsign })
    .from(trips)
    .where(and(eq(trips.feedKey, feedKey), eq(trips.routeId, route.routeId)));
  // Prefer one representative trip per shape; if the route has no shapes, fall
  // back to one per direction (headsign) using the stops as the line.
  const reps = new Map<string, { tripId: string; shapeId: string | null }>();
  for (const t of routeTrips) {
    const key = t.shapeId ?? `h:${t.headsign ?? ""}`;
    if (!reps.has(key)) reps.set(key, { tripId: t.tripId, shapeId: t.shapeId ?? null });
  }
  const label = route.shortName ?? route.longName ?? route.routeId;
  const kind = serviceKind(route.shortName, route.longName);
  const built = await Promise.all(
    [...reps.values()].map(async ({ tripId, shapeId }) => {
      const sList = await orderedStopsForTrip(feedKey, tripId);
      let pts: Pt[] = shapeId ? await shapePoints(feedKey, shapeId) : [];
      let coarse = false;
      if (pts.length < 2) {
        // No shape geometry — use the ordered stop coordinates as the polyline.
        pts = sList
          .filter((s) => s.lat != null && s.lon != null)
          .map((s) => ({ lat: s.lat as number, lon: s.lon as number }));
        coarse = true;
      }
      return {
        shapeId: shapeId ?? `trip:${tripId}`,
        pts,
        stops: sList,
        routeId: route.routeId,
        routeLabel: label,
        routeKind: kind,
        inferred,
        coarse,
      };
    }),
  );
  return built.filter((c) => c.pts.length >= 2 && c.stops.length > 0);
}

/** Routes whose static stops lie near the given point (for feeds whose realtime
 *  data carries no usable route_id/trip_id, e.g. KTMB). */
async function nearbyRoutes(
  feedKey: string,
  lat: number,
  lon: number,
): Promise<RouteRow[]> {
  const dLat = 3000 / 111_320;
  const dLon = 3000 / (111_320 * Math.cos(toRad(lat)));
  const near = await db
    .select({ stopId: stops.stopId })
    .from(stops)
    .where(
      and(
        eq(stops.feedKey, feedKey),
        gte(stops.lat, lat - dLat),
        lte(stops.lat, lat + dLat),
        gte(stops.lon, lon - dLon),
        lte(stops.lon, lon + dLon),
      ),
    )
    .limit(120);
  const stopIds = [...new Set(near.map((s) => s.stopId))];
  if (!stopIds.length) return [];
  const serving = await db
    .selectDistinct({ routeId: trips.routeId })
    .from(stopTimes)
    .innerJoin(
      trips,
      and(eq(trips.feedKey, stopTimes.feedKey), eq(trips.tripId, stopTimes.tripId)),
    )
    .where(and(eq(stopTimes.feedKey, feedKey), inArray(stopTimes.stopId, stopIds)));
  const rIds = [...new Set(serving.map((r) => r.routeId))].slice(0, 12);
  if (!rIds.length) return [];
  return db
    .select({
      routeId: routes.routeId,
      shortName: routes.shortName,
      longName: routes.longName,
    })
    .from(routes)
    .where(and(eq(routes.feedKey, feedKey), inArray(routes.routeId, rIds)));
}

/** First stop ahead of the vehicle along one shape, or null. */
function nextStopAlongShape(
  pts: Pt[],
  stopsList: OrderedStop[],
  vlat: number,
  vlon: number,
  vbearing: number | null,
  vehMaxPerp: number = VEH_MAX_PERP_M,
) {
  if (pts.length < 2) return null;
  const cum = cumulative(pts);
  const vs = snap(pts, cum, vlat, vlon);
  if (vs.perp > vehMaxPerp) return null;

  // Direction check: the shape's heading where the vehicle sits should roughly
  // agree with the vehicle's reported bearing (filters the opposite direction
  // when inbound/outbound share the same geometry reversed).
  if (vbearing != null && vs.seg < pts.length - 1) {
    const segDir = bearingTo(
      pts[vs.seg].lat,
      pts[vs.seg].lon,
      pts[vs.seg + 1].lat,
      pts[vs.seg + 1].lon,
    );
    if (Math.abs(angleDiff(segDir, vbearing)) > OPPOSITE_DEG) return null;
  }

  let best: { stop: OrderedStop; along: number } | null = null;
  for (const s of stopsList) {
    if (s.lat == null || s.lon == null) continue;
    const ss = snap(pts, cum, s.lat, s.lon);
    if (ss.perp > STOP_MAX_PERP_M) continue;
    if (ss.along <= vs.along + PAST_TOLERANCE_M) continue; // at/behind the vehicle
    if (!best || ss.along < best.along) best = { stop: s, along: ss.along };
  }
  if (!best) return null;
  return {
    stop: best.stop,
    vehPerp: vs.perp,
    remaining: Math.max(0, best.along - vs.along),
  };
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const feedKey = sp.get("feed") ?? "";
  const routeId = sp.get("routeId") ?? "";
  const tripId = sp.get("tripId") || null;
  const lat = Number(sp.get("lat"));
  const lon = Number(sp.get("lon"));
  const bearing = sp.get("bearing") != null ? Number(sp.get("bearing")) : null;
  const spd = sp.get("spd") != null ? Number(sp.get("spd")) : null;

  if (!getFeed(feedKey)) {
    return NextResponse.json({ error: "unknown feed" }, { status: 404 });
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return NextResponse.json({ error: "lat/lon required" }, { status: 400 });
  }

  // Candidate "directions": each is a shape polyline + its ordered stops, plus
  // the owning route (for labelling).
  const candidates: Candidate[] = [];

  // Most accurate: the vehicle's own trip, when the feed reports one that
  // matches the static schedule.
  if (tripId) {
    const [trip] = await db
      .select()
      .from(trips)
      .where(and(eq(trips.feedKey, feedKey), eq(trips.tripId, tripId)))
      .limit(1);
    if (trip?.shapeId) {
      const [pts, tripStops, routeRow] = await Promise.all([
        shapePoints(feedKey, trip.shapeId),
        orderedStopsForTrip(feedKey, trip.tripId),
        db
          .select({
            routeId: routes.routeId,
            shortName: routes.shortName,
            longName: routes.longName,
          })
          .from(routes)
          .where(
            and(eq(routes.feedKey, feedKey), eq(routes.routeId, trip.routeId)),
          )
          .limit(1),
      ]);
      if (pts.length >= 2 && tripStops.length) {
        const r = routeRow[0];
        candidates.push({
          shapeId: trip.shapeId,
          pts,
          stops: tripStops,
          routeId: trip.routeId,
          routeLabel:
            r?.shortName ?? r?.longName ?? r?.routeId ?? trip.routeId,
          routeKind: serviceKind(r?.shortName ?? null, r?.longName ?? null),
          inferred: false,
          coarse: false,
        });
      }
    }
  }

  // Resolve the route (by id or short/long name) and try every shape it uses.
  if (candidates.length === 0 && routeId) {
    let [route] = await db
      .select()
      .from(routes)
      .where(and(eq(routes.feedKey, feedKey), eq(routes.routeId, routeId)))
      .limit(1);
    if (!route) {
      const norm = routeId.replace(/\s*(in|out)bound\s*$/i, "").trim();
      [route] = await db
        .select()
        .from(routes)
        .where(
          and(
            eq(routes.feedKey, feedKey),
            or(
              ilike(routes.routeId, norm),
              ilike(routes.shortName, norm),
              ilike(routes.longName, norm),
            ),
          ),
        )
        .limit(1);
    }
    if (route) candidates.push(...(await candidatesForRoute(feedKey, route, false)));
  }

  // Last resort (e.g. KTMB, whose realtime feed has no usable route_id/trip_id):
  // infer the route from the shapes of routes serving nearby stops.
  if (candidates.length === 0) {
    const near = await nearbyRoutes(feedKey, lat, lon);
    const built = await Promise.all(
      near.map((r) => candidatesForRoute(feedKey, r, true)),
    );
    for (const arr of built) candidates.push(...arr);
  }

  // Pick the best-fitting direction (vehicle closest to that shape).
  let best: { stop: OrderedStop; vehPerp: number; remaining: number } | null =
    null;
  let bestCand: Candidate | null = null;
  for (const c of candidates) {
    const r = nextStopAlongShape(
      c.pts,
      c.stops,
      lat,
      lon,
      bearing,
      c.coarse ? 2000 : VEH_MAX_PERP_M,
    );
    if (r && (!best || r.vehPerp < best.vehPerp)) {
      best = r;
      bestCand = c;
    }
  }

  if (!best || !bestCand) {
    return NextResponse.json({ feedKey, routeId, nextStop: null, route: null });
  }

  const speed = Math.max(spd ?? 0, MIN_SPEED_MS);
  return NextResponse.json({
    feedKey,
    routeId,
    route: {
      routeId: bestCand.routeId,
      label: bestCand.routeLabel,
      kind: bestCand.routeKind,
      inferred: bestCand.inferred,
    },
    nextStop: {
      stopId: best.stop.stopId,
      name: best.stop.name,
      lat: best.stop.lat,
      lon: best.stop.lon,
      distM: Math.round(best.remaining),
      etaMin: Math.max(1, Math.round(best.remaining / speed / 60)),
    },
  });
}
