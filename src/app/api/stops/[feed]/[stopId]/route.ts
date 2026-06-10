import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { stops, stopTimes, trips, routes, calendar } from "@/lib/db/schema";
import { getFeed } from "@/lib/agencies";
import { and, eq, inArray, asc } from "drizzle-orm";
import { activeServiceIds, malaysiaNow } from "@/lib/gtfs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/stops/[feed]/[stopId]
 * Returns stop metadata, the routes serving it, and the next scheduled
 * departures. Departures are filtered to services running TODAY (Malaysia time)
 * using the GTFS calendar (weekday flags + start/end date range). Feeds without
 * any calendar rows are not filtered.
 *
 * Note: GTFS calendar_dates exceptions (holidays/special days) are not yet
 * loaded, so public-holiday adjustments aren't reflected.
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

  const now = malaysiaNow();
  const nowStr = now.nowStr;

  // Determine which services run today from the calendar.
  const cal = await db
    .select()
    .from(calendar)
    .where(eq(calendar.feedKey, feedKey));

  const services = activeServiceIds(cal, now);

  // Only filter when we have calendar info AND something runs today; otherwise
  // fall back to showing all scheduled departures.
  const serviceFiltered = cal.length > 0 && services.length > 0;

  const conditions = [
    eq(stopTimes.feedKey, feedKey),
    eq(stopTimes.stopId, stopId),
  ];
  if (serviceFiltered) {
    conditions.push(inArray(trips.serviceId, services));
  }

  const departures = await db
    .select({
      tripId: stopTimes.tripId,
      arrival: stopTimes.arrival,
      departure: stopTimes.departure,
      routeId: trips.routeId,
      headsign: trips.headsign,
    })
    .from(stopTimes)
    .innerJoin(
      trips,
      and(eq(trips.feedKey, stopTimes.feedKey), eq(trips.tripId, stopTimes.tripId)),
    )
    .where(and(...conditions))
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

  return NextResponse.json({
    feedKey,
    feedName: getFeed(feedKey)?.name,
    stop,
    now: nowStr,
    serviceFiltered,
    routes: routeRows,
    departures: departures.map((d) => ({
      ...d,
      route: routeById.get(d.routeId) ?? null,
    })),
  });
}
