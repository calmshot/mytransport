import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { stops, stopTimes, trips, routes, calendar } from "@/lib/db/schema";
import { getFeed } from "@/lib/agencies";
import { and, eq, inArray, asc } from "drizzle-orm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TZ = "Asia/Kuala_Lumpur";

/** Current time in Malaysia as { nowStr: "HH:MM:SS", yyyymmdd, dow (0=Sun) }. */
function malaysiaNow() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const dowMap: Record<string, number> = {
    Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
  };
  let hh = get("hour");
  if (hh === "24") hh = "00"; // some locales render midnight as 24
  return {
    nowStr: `${hh}:${get("minute")}:${get("second")}`,
    yyyymmdd: `${get("year")}${get("month")}${get("day")}`,
    dow: dowMap[get("weekday")] ?? new Date().getDay(),
  };
}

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

  const { nowStr, yyyymmdd, dow } = malaysiaNow();

  // Determine which services run today from the calendar.
  const cal = await db
    .select()
    .from(calendar)
    .where(eq(calendar.feedKey, feedKey));

  const activeServiceIds = cal
    .filter((c) => {
      const runsToday =
        (dow === 0 && c.sun === 1) ||
        (dow === 1 && c.mon === 1) ||
        (dow === 2 && c.tue === 1) ||
        (dow === 3 && c.wed === 1) ||
        (dow === 4 && c.thu === 1) ||
        (dow === 5 && c.fri === 1) ||
        (dow === 6 && c.sat === 1);
      if (!runsToday) return false;
      // Date range check (start_date / end_date are YYYYMMDD strings).
      if (c.startDate && yyyymmdd < c.startDate) return false;
      if (c.endDate && yyyymmdd > c.endDate) return false;
      return true;
    })
    .map((c) => c.serviceId);

  // Only filter when we have calendar info AND something runs today; otherwise
  // fall back to showing all scheduled departures.
  const serviceFiltered = cal.length > 0 && activeServiceIds.length > 0;

  const conditions = [
    eq(stopTimes.feedKey, feedKey),
    eq(stopTimes.stopId, stopId),
  ];
  if (serviceFiltered) {
    conditions.push(inArray(trips.serviceId, activeServiceIds));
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
