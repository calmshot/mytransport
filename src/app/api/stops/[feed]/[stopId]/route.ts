import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { stops, stopTimes, trips, routes } from "@/lib/db/schema";
import { getFeed } from "@/lib/agencies";
import { and, eq, inArray, asc } from "drizzle-orm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/stops/[feed]/[stopId]
 * Returns stop metadata, the routes serving it, and the next scheduled
 * departures (by clock time, ignoring calendar for simplicity in the MVP).
 */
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
  if (!stop) {
    return NextResponse.json({ error: "stop not found" }, { status: 404 });
  }

  // Departures from this stop (limited), joined up to trip -> route.
  const departures = await db
    .select({
      tripId: stopTimes.tripId,
      departure: stopTimes.departure,
      routeId: trips.routeId,
      headsign: trips.headsign,
    })
    .from(stopTimes)
    .innerJoin(
      trips,
      and(eq(trips.feedKey, stopTimes.feedKey), eq(trips.tripId, stopTimes.tripId)),
    )
    .where(and(eq(stopTimes.feedKey, feedKey), eq(stopTimes.stopId, stopId)))
    .orderBy(asc(stopTimes.departure))
    .limit(200);

  const routeIds = [...new Set(departures.map((d) => d.routeId))];
  const routeRows = routeIds.length
    ? await db
        .select()
        .from(routes)
        .where(and(eq(routes.feedKey, feedKey), inArray(routes.routeId, routeIds)))
    : [];
  const routeById = new Map(routeRows.map((r) => [r.routeId, r]));

  // Current time HH:MM:SS for "next departures" filtering on the client.
  const now = new Date();
  const nowStr = now.toTimeString().slice(0, 8);

  return NextResponse.json({
    feedKey,
    feedName: getFeed(feedKey)?.name,
    stop,
    now: nowStr,
    routes: routeRows,
    departures: departures.map((d) => ({
      ...d,
      route: routeById.get(d.routeId) ?? null,
    })),
  });
}
