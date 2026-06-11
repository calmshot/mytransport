import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { stops, stopTimes, trips, routes, calendar, calendarDates } from "@/lib/db/schema";
import { getFeed } from "@/lib/agencies";
import { and, asc, eq, inArray, lt } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { activeServiceIds, malaysiaNow, secOfDay } from "@/lib/gtfs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/journey?feed=&from=<stopId>&to=<stopId>
 *
 * A direct ("one-seat ride") trip finder: trips that call at the origin stop
 * and later at the destination stop on the same vehicle, with today's service
 * applied. No transfers — this deliberately answers "can I get there without
 * changing?" rather than full multi-leg routing (out of scope for the data we
 * have). Returns upcoming connections sorted by departure, with travel time.
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const feedKey = sp.get("feed");
  const from = sp.get("from");
  const to = sp.get("to");

  if (!feedKey || !getFeed(feedKey)) {
    return NextResponse.json({ error: "unknown feed" }, { status: 404 });
  }
  if (!from || !to) {
    return NextResponse.json(
      { error: "from and to are required" },
      { status: 400 },
    );
  }
  if (from === to) {
    return NextResponse.json(
      { error: "origin and destination must differ" },
      { status: 400 },
    );
  }

  const [fromStop, toStop] = await Promise.all([
    db
      .select()
      .from(stops)
      .where(and(eq(stops.feedKey, feedKey), eq(stops.stopId, from)))
      .limit(1),
    db
      .select()
      .from(stops)
      .where(and(eq(stops.feedKey, feedKey), eq(stops.stopId, to)))
      .limit(1),
  ]);
  if (!fromStop.length || !toStop.length) {
    return NextResponse.json({ error: "stop not found" }, { status: 404 });
  }

  const now = malaysiaNow();
  const [cal, calDates] = await Promise.all([
    db.select().from(calendar).where(eq(calendar.feedKey, feedKey)),
    db
      .select()
      .from(calendarDates)
      .where(
        and(
          eq(calendarDates.feedKey, feedKey),
          eq(calendarDates.date, now.yyyymmdd),
        ),
      ),
  ]);
  const services = activeServiceIds(cal, now, calDates);
  const serviceFiltered =
    (cal.length > 0 || calDates.length > 0) && services.length > 0;

  // Self-join stop_times: the same trip must call at `from` (sa) and then, at a
  // later sequence, at `to` (sb).
  const sa = alias(stopTimes, "sa");
  const sb = alias(stopTimes, "sb");
  const conditions = [
    eq(sa.feedKey, feedKey),
    eq(sa.stopId, from),
    eq(sb.stopId, to),
  ];
  if (serviceFiltered) conditions.push(inArray(trips.serviceId, services));

  const rows = await db
    .select({
      tripId: sa.tripId,
      depA: sa.departure,
      arrB: sb.arrival,
      routeId: trips.routeId,
      headsign: trips.headsign,
    })
    .from(sa)
    .innerJoin(
      sb,
      and(
        eq(sb.feedKey, sa.feedKey),
        eq(sb.tripId, sa.tripId),
        lt(sa.seq, sb.seq),
      ),
    )
    .innerJoin(
      trips,
      and(eq(trips.feedKey, sa.feedKey), eq(trips.tripId, sa.tripId)),
    )
    .where(and(...conditions))
    .orderBy(asc(sa.departure))
    .limit(400);

  // Build connections with a travel time; dedupe identical schedules.
  const seen = new Set<string>();
  const all = rows
    .map((r) => {
      const dep = secOfDay(r.depA);
      const arr = secOfDay(r.arrB);
      let durationMin: number | null = null;
      if (dep != null && arr != null) {
        const d = arr - dep;
        durationMin = d >= 0 ? Math.round(d / 60) : null;
      }
      return { ...r, durationMin };
    })
    .filter((c) => {
      const key = `${c.routeId}|${c.headsign ?? ""}|${c.depA ?? ""}|${c.arrB ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  // Prefer upcoming departures; fall back to the full list if none remain.
  const upcoming = all.filter((c) => c.depA && c.depA >= now.nowStr);
  const chosen = (upcoming.length ? upcoming : all).slice(0, 8);

  const routeIds = [...new Set(chosen.map((c) => c.routeId))];
  const routeRows = routeIds.length
    ? await db
        .select()
        .from(routes)
        .where(and(eq(routes.feedKey, feedKey), inArray(routes.routeId, routeIds)))
    : [];
  const routeById = new Map(routeRows.map((r) => [r.routeId, r]));

  return NextResponse.json({
    feedKey,
    feedName: getFeed(feedKey)?.name ?? feedKey,
    now: now.nowStr,
    serviceFiltered,
    from: fromStop[0],
    to: toStop[0],
    connections: chosen.map((c) => ({
      tripId: c.tripId,
      routeId: c.routeId,
      headsign: c.headsign,
      depA: c.depA,
      arrB: c.arrB,
      durationMin: c.durationMin,
      route: routeById.get(c.routeId)
        ? {
            shortName: routeById.get(c.routeId)!.shortName,
            longName: routeById.get(c.routeId)!.longName,
          }
        : null,
    })),
  });
}
