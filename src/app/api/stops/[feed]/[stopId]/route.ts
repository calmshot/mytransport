import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  stops,
  stopTimes,
  trips,
  routes,
  calendar,
  calendarDates,
  frequencies,
} from "@/lib/db/schema";
import { getFeed } from "@/lib/agencies";
import { and, eq, inArray, asc } from "drizzle-orm";
import {
  activeServiceIds,
  malaysiaNow,
  secOfDay,
  hmsOfSec,
  expandFrequencyTimes,
  type FrequencyWindow,
} from "@/lib/gtfs";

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

  // Determine which services run today from the calendar, applying any
  // calendar_dates exceptions for today (public holidays / special days).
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

  // Only filter when we have calendar info AND something runs today; otherwise
  // fall back to showing all scheduled departures.
  const serviceFiltered =
    (cal.length > 0 || calDates.length > 0) && services.length > 0;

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

  // Headway-based feeds (metro/LRT, e.g. Rapid Rail KL) only ship template
  // trips in stop_times plus a frequencies.txt. Expand those templates into
  // concrete upcoming departures so the stop shows real "next train" timings.
  let resolved = departures;
  let headwayBased = false;
  const tripIds = [...new Set(departures.map((d) => d.tripId))];
  if (tripIds.length) {
    const freqRows = await db
      .select()
      .from(frequencies)
      .where(
        and(
          eq(frequencies.feedKey, feedKey),
          inArray(frequencies.tripId, tripIds),
        ),
      );
    if (freqRows.length) {
      headwayBased = true;
      const winByTrip = new Map<string, FrequencyWindow[]>();
      for (const f of freqRows) {
        const startSec = secOfDay(f.startTime);
        const endSec = secOfDay(f.endTime);
        if (startSec == null || endSec == null || !f.headwaySecs) continue;
        const arr = winByTrip.get(f.tripId) ?? [];
        arr.push({ startSec, endSec, headwaySec: f.headwaySecs });
        winByTrip.set(f.tripId, arr);
      }

      // First-stop departure per frequency trip (to phase the offsets).
      const freqTripIds = [...winByTrip.keys()];
      const firstSecByTrip = new Map<string, number>();
      if (freqTripIds.length) {
        const allStops = await db
          .select({
            tripId: stopTimes.tripId,
            seq: stopTimes.seq,
            arrival: stopTimes.arrival,
            departure: stopTimes.departure,
          })
          .from(stopTimes)
          .where(
            and(
              eq(stopTimes.feedKey, feedKey),
              inArray(stopTimes.tripId, freqTripIds),
            ),
          );
        const firstSeqByTrip = new Map<string, number>();
        for (const r of allStops) {
          const sec = secOfDay(r.departure ?? r.arrival);
          if (sec == null) continue;
          const seq = firstSeqByTrip.get(r.tripId);
          if (seq == null || r.seq < seq) {
            firstSeqByTrip.set(r.tripId, r.seq);
            firstSecByTrip.set(r.tripId, sec);
          }
        }
      }

      const nowSec = secOfDay(nowStr) ?? 0;
      const fromSec = nowSec - 60; // include a just-departed/"due" train
      // Look across the rest of the service day so late-night / pre-service
      // queries still surface the next trains (e.g. the 06:00 first departures)
      // instead of nothing. Capped per trip to keep the payload small.
      const toSec = nowSec + 20 * 3600;
      const expanded: typeof departures = [];
      for (const d of departures) {
        const wins = winByTrip.get(d.tripId);
        const first = firstSecByTrip.get(d.tripId);
        const stopSec = secOfDay(d.departure ?? d.arrival);
        if (!wins || first == null || stopSec == null) {
          expanded.push(d); // not headway-based — keep the literal time
          continue;
        }
        const offset = stopSec - first;
        for (const sec of expandFrequencyTimes(offset, wins, fromSec, toSec, 12)) {
          const hms = hmsOfSec(sec);
          expanded.push({ ...d, arrival: hms, departure: hms });
        }
      }
      expanded.sort(
        (a, b) => (secOfDay(a.departure) ?? 0) - (secOfDay(b.departure) ?? 0),
      );
      resolved = expanded;
    }
  }

  // Fill in a destination for departures whose trip carries no trip_headsign
  // (e.g. KTMB), derived from that trip's LAST stop. This surfaces short-turn
  // services — trains on the same line that terminate early (e.g. at Sungai
  // Gadut instead of Pulau Sebang) — which the schedule encodes only via each
  // trip's final stop.
  const needDest = [...new Set(resolved.filter((d) => !d.headsign).map((d) => d.tripId))];
  if (needDest.length) {
    const stRows = await db
      .select({ tripId: stopTimes.tripId, seq: stopTimes.seq, stopId: stopTimes.stopId })
      .from(stopTimes)
      .where(
        and(eq(stopTimes.feedKey, feedKey), inArray(stopTimes.tripId, needDest)),
      );
    const lastByTrip = new Map<string, { seq: number; stopId: string }>();
    for (const r of stRows) {
      const cur = lastByTrip.get(r.tripId);
      if (!cur || r.seq > cur.seq) lastByTrip.set(r.tripId, { seq: r.seq, stopId: r.stopId });
    }
    const destStopIds = [...new Set([...lastByTrip.values()].map((x) => x.stopId))];
    const destName = new Map<string, string | null>();
    if (destStopIds.length) {
      const nameRows = await db
        .select({ stopId: stops.stopId, name: stops.name })
        .from(stops)
        .where(and(eq(stops.feedKey, feedKey), inArray(stops.stopId, destStopIds)));
      for (const n of nameRows) destName.set(n.stopId, n.name);
    }
    const destByTrip = new Map<string, string | null>();
    for (const [tripId, last] of lastByTrip) {
      destByTrip.set(tripId, destName.get(last.stopId) ?? last.stopId);
    }
    resolved = resolved.map((d) =>
      d.headsign ? d : { ...d, headsign: destByTrip.get(d.tripId) ?? null },
    );
  }

  const routeIds = [...new Set(resolved.map((d) => d.routeId))];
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
    headwayBased,
    routes: routeRows,
    departures: resolved.map((d) => ({
      ...d,
      route: routeById.get(d.routeId) ?? null,
    })),
  });
}
