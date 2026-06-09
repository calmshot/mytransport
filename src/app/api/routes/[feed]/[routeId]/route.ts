import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { routes, trips, shapes, stopTimes, stops } from "@/lib/db/schema";
import { getFeed } from "@/lib/agencies";
import { and, eq, inArray, asc } from "drizzle-orm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/routes/[feed]/[routeId]
 * Returns route metadata, its shape polyline(s), and the ordered list of stops
 * (derived from a representative trip).
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ feed: string; routeId: string }> },
) {
  const { feed: feedKey, routeId: rawRouteId } = await params;
  const routeId = decodeURIComponent(rawRouteId);
  if (!getFeed(feedKey)) {
    return NextResponse.json({ error: "unknown feed" }, { status: 404 });
  }

  const [route] = await db
    .select()
    .from(routes)
    .where(and(eq(routes.feedKey, feedKey), eq(routes.routeId, routeId)))
    .limit(1);

  if (!route) {
    return NextResponse.json({ error: "route not found" }, { status: 404 });
  }

  const routeTrips = await db
    .select()
    .from(trips)
    .where(and(eq(trips.feedKey, feedKey), eq(trips.routeId, routeId)));

  // Pick a representative trip (longest by stop count is ideal; cheaply use the
  // first that has a shape, else just the first).
  const repTrip =
    routeTrips.find((t) => t.shapeId) ?? routeTrips[0] ?? null;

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
