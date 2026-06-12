import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { routes, trips, shapes, stopTimes, stops } from "@/lib/db/schema";
import { getFeed } from "@/lib/agencies";
import { getVehicles } from "@/lib/realtime";
import { and, eq, inArray, asc, or, ilike } from "drizzle-orm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const normRoute = (s: string) =>
  s.replace(/\s*(in|out)bound\s*$/i, "").trim().toLowerCase();

/**
 * Approximate "live flow" for a route from the speeds of its live vehicles.
 * Not a traffic provider — just a rough sense of how freely the vehicles on
 * this route are currently moving. Speeds are treated as km/h (the data.gov.my
 * feeds report km/h despite GTFS-RT nominally using m/s).
 */
async function liveFlow(
  feedKey: string,
  keys: Set<string>,
): Promise<{
  level: "smooth" | "moderate" | "heavy" | "unknown";
  avgKmh: number | null;
  sample: number;
}> {
  let vehicles: Awaited<ReturnType<typeof getVehicles>>["vehicles"] = [];
  try {
    ({ vehicles } = await getVehicles(feedKey));
  } catch {
    return { level: "unknown", avgKmh: null, sample: 0 };
  }
  const onRoute = vehicles.filter(
    (v) => v.routeId && keys.has(normRoute(v.routeId)),
  );
  // Use vehicles that are actually moving; stopped-at-stop zeros aren't traffic.
  const speeds = onRoute
    .map((v) => v.speed)
    .filter((s): s is number => s != null && s > 1);
  if (!speeds.length) {
    return { level: "unknown", avgKmh: null, sample: onRoute.length };
  }
  const avg = speeds.reduce((a, b) => a + b, 0) / speeds.length;
  const level = avg >= 30 ? "smooth" : avg >= 15 ? "moderate" : "heavy";
  return { level, avgKmh: Math.round(avg), sample: onRoute.length };
}

/**
 * GET /api/routes/[feed]/[routeId]
 * Returns route metadata, its shape polyline(s), and the ordered list of stops
 * (derived from a representative trip).
 *
 * The `routeId` is matched against the static GTFS `route_id` first. Some feeds
 * (notably Rapid Bus MRT Feeder) report a realtime `route_id` that actually
 * corresponds to the static `route_short_name`/`route_long_name` (e.g. "T802",
 * "T155 Inbound"), so we fall back to matching those, stripping any trailing
 * "Inbound"/"Outbound" direction word.
 *
 * An optional `?shape=<shapeId>` selects a specific direction's shape (and that
 * direction's ordered stops); otherwise a representative trip is used.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ feed: string; routeId: string }> },
) {
  const { feed: feedKey, routeId: rawRouteId } = await params;
  const routeId = decodeURIComponent(rawRouteId);
  const wantShape = req.nextUrl.searchParams.get("shape");
  const wantTrip = req.nextUrl.searchParams.get("trip");
  if (!getFeed(feedKey)) {
    return NextResponse.json({ error: "unknown feed" }, { status: 404 });
  }

  let [route] = await db
    .select()
    .from(routes)
    .where(and(eq(routes.feedKey, feedKey), eq(routes.routeId, routeId)))
    .limit(1);

  if (!route) {
    // Fallback: match by short/long name (case-insensitive), ignoring a
    // trailing direction word. ilike with no wildcards = exact, case-insensitive.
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

  if (!route) {
    return NextResponse.json({ error: "route not found" }, { status: 404 });
  }

  // Use the resolved static route_id for all subsequent lookups.
  const resolvedRouteId = route.routeId;

  const routeTrips = await db
    .select()
    .from(trips)
    .where(and(eq(trips.feedKey, feedKey), eq(trips.routeId, resolvedRouteId)));

  // Per-trip stop count + first/last stop, so we can pick a representative trip
  // and enumerate destination variants (short-turns). One pass over the route's
  // stop_times.
  const tripIds = routeTrips.map((t) => t.tripId);
  const tripAgg = new Map<
    string,
    { count: number; firstSeq: number; firstStop: string; lastSeq: number; lastStop: string }
  >();
  if (tripIds.length) {
    const stRows = await db
      .select({ tripId: stopTimes.tripId, seq: stopTimes.seq, stopId: stopTimes.stopId })
      .from(stopTimes)
      .where(
        and(eq(stopTimes.feedKey, feedKey), inArray(stopTimes.tripId, tripIds)),
      );
    for (const r of stRows) {
      const a = tripAgg.get(r.tripId);
      if (!a) {
        tripAgg.set(r.tripId, {
          count: 1,
          firstSeq: r.seq,
          firstStop: r.stopId,
          lastSeq: r.seq,
          lastStop: r.stopId,
        });
      } else {
        a.count += 1;
        if (r.seq < a.firstSeq) {
          a.firstSeq = r.seq;
          a.firstStop = r.stopId;
        }
        if (r.seq > a.lastSeq) {
          a.lastSeq = r.seq;
          a.lastStop = r.stopId;
        }
      }
    }
  }
  const stopCountOf = (t: (typeof routeTrips)[number]) =>
    tripAgg.get(t.tripId)?.count ?? 0;

  // Pick the representative trip to DRAW: an explicit ?trip wins, else restrict
  // to ?shape if given, else the longest overall (preferring shaped trips so a
  // line still draws on feeds that have shapes).
  let repTrip: (typeof routeTrips)[number] | null = null;
  if (wantTrip) repTrip = routeTrips.find((t) => t.tripId === wantTrip) ?? null;
  if (!repTrip) {
    let candidates = routeTrips;
    if (wantShape) {
      const onShape = routeTrips.filter((t) => t.shapeId === wantShape);
      if (onShape.length) candidates = onShape;
    }
    const shaped = candidates.filter((t) => t.shapeId);
    const pool = shaped.length ? shaped : candidates;
    repTrip =
      pool.length > 0
        ? pool.reduce((best, t) => (stopCountOf(t) > stopCountOf(best) ? t : best))
        : null;
  }

  // Shape polyline.
  let shape: { lat: number; lon: number }[] = [];
  if (repTrip?.shapeId) {
    const pts = await db
      .select({ lat: shapes.lat, lon: shapes.lon })
      .from(shapes)
      .where(
        and(eq(shapes.feedKey, feedKey), eq(shapes.shapeId, repTrip.shapeId)),
      )
      .orderBy(asc(shapes.seq));
    shape = pts
      .filter((p) => p.lat != null && p.lon != null)
      .map((p) => ({ lat: p.lat as number, lon: p.lon as number }));
  }

  // Ordered stops for the representative trip.
  let orderedStops: {
    stopId: string;
    name: string | null;
    lat: number | null;
    lon: number | null;
    seq: number;
  }[] = [];
  if (repTrip) {
    const st = await db
      .select({ stopId: stopTimes.stopId, seq: stopTimes.seq })
      .from(stopTimes)
      .where(
        and(
          eq(stopTimes.feedKey, feedKey),
          eq(stopTimes.tripId, repTrip.tripId),
        ),
      )
      .orderBy(asc(stopTimes.seq));

    const ids = [...new Set(st.map((s) => s.stopId))];
    const stopRows = ids.length
      ? await db
          .select()
          .from(stops)
          .where(and(eq(stops.feedKey, feedKey), inArray(stops.stopId, ids)))
      : [];
    const byId = new Map(stopRows.map((s) => [s.stopId, s]));
    orderedStops = st.map((s) => {
      const row = byId.get(s.stopId);
      return {
        stopId: s.stopId,
        name: row?.name ?? null,
        lat: row?.lat ?? null,
        lon: row?.lon ?? null,
        seq: s.seq,
      };
    });
  }

  const flowKeys = new Set(
    [route.routeId, route.shortName, route.longName]
      .filter((s): s is string => !!s)
      .map(normRoute),
  );
  const flow = await liveFlow(feedKey, flowKeys);

  // Destination variants (short-turns): one representative trip per
  // (origin, terminus) pattern — origin+terminus also distinguishes direction —
  // so the UI can offer a picker to draw e.g. a train that terminates early
  // instead of running the whole line. Labels come from first/last stop names.
  const variantByKey = new Map<string, { tripId: string; count: number }>();
  for (const t of routeTrips) {
    const a = tripAgg.get(t.tripId);
    if (!a) continue;
    const key = `${a.firstStop}|${a.lastStop}`;
    const cur = variantByKey.get(key);
    if (!cur || a.count > cur.count) variantByKey.set(key, { tripId: t.tripId, count: a.count });
  }
  const variantTripIds = [...variantByKey.values()].map((v) => v.tripId);
  const endpointStopIds = [
    ...new Set(
      variantTripIds.flatMap((tid) => {
        const a = tripAgg.get(tid);
        return a ? [a.firstStop, a.lastStop] : [];
      }),
    ),
  ];
  const endpointNames = new Map<string, string | null>();
  if (endpointStopIds.length) {
    const rows = await db
      .select({ stopId: stops.stopId, name: stops.name })
      .from(stops)
      .where(and(eq(stops.feedKey, feedKey), inArray(stops.stopId, endpointStopIds)));
    for (const r of rows) endpointNames.set(r.stopId, r.name);
  }
  const variants = variantTripIds
    .map((tid) => {
      const a = tripAgg.get(tid)!;
      return {
        tripId: tid,
        origin: endpointNames.get(a.firstStop) ?? a.firstStop,
        destination: endpointNames.get(a.lastStop) ?? a.lastStop,
        stops: a.count,
      };
    })
    .sort((x, y) => y.stops - x.stops);

  return NextResponse.json({
    feedKey,
    feedName: getFeed(feedKey)?.name,
    route,
    tripCount: routeTrips.length,
    shape,
    stops: orderedStops,
    flow,
    variants,
    selectedTripId: repTrip?.tripId ?? null,
  });
}
