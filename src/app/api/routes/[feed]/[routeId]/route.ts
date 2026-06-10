import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { routes, trips, shapes, stopTimes, stops } from "@/lib/db/schema";
import { getFeed } from "@/lib/agencies";
import { and, eq, inArray, asc, or, ilike } from "drizzle-orm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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

  // Pick a representative trip. When a specific shape is requested (a direction
  // from the live-vehicle list), prefer a trip on that shape; otherwise the
  // longest by stop count is ideal, cheaply use the first that has a shape.
  const repTrip =
    (wantShape && routeTrips.find((t) => t.shapeId === wantShape)) ||
    routeTrips.find((t) => t.shapeId) ||
    routeTrips[0] ||
    null;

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

  return NextResponse.json({
    feedKey,
    feedName: getFeed(feedKey)?.name,
    route,
    tripCount: routeTrips.length,
    shape,
    stops: orderedStops,
  });
}
