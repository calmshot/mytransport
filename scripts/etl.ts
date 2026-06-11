import "dotenv/config";
import AdmZip from "adm-zip";
import { parse } from "csv-parse/sync";
import { db, schema } from "../src/lib/db";
import { FEEDS, getFeed, type FeedDef } from "../src/lib/agencies";
import { eq } from "drizzle-orm";

/**
 * GTFS Static ETL.
 *
 * Usage:
 *   npm run etl            # load every feed
 *   npm run etl ktmb       # load only the given feed key(s)
 *
 * For each feed: download the ZIP, parse the relevant *.txt (CSV) files, then
 * replace that feed's rows in Postgres. Inserts are chunked to stay well within
 * free-tier memory/query limits.
 *
 * data.gov.my rate limit for GTFS Static is 4 req/min, so we pause between feed
 * downloads to avoid 429s.
 */

const CHUNK = 1000;
const STATIC_RATE_DELAY_MS = 16_000; // ~1 download / 16s => under 4/min

type Row = Record<string, string>;

function num(v: string | undefined): number | null {
  if (v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function str(v: string | undefined): string | null {
  return v === undefined || v === "" ? null : v;
}

function readCsv(zip: AdmZip, name: string): Row[] {
  const entry = zip.getEntry(name);
  if (!entry) return [];
  const text = entry.getData().toString("utf8");
  if (!text.trim()) return [];
  return parse(text, {
    columns: true,
    skip_empty_lines: true,
    relax_column_count: true,
    bom: true,
  }) as Row[];
}

async function chunkedInsert<T extends Record<string, unknown>>(
  table: Parameters<typeof db.insert>[0],
  rows: T[],
) {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    // onConflictDoNothing: we wipe the feed first, so conflicts only occur on
    // genuinely duplicate composite keys within the source file (skip them).
    await db.insert(table).values(slice).onConflictDoNothing();
  }
}

async function wipeFeed(feedKey: string) {
  await db.delete(schema.stopTimes).where(eq(schema.stopTimes.feedKey, feedKey));
  await db
    .delete(schema.frequencies)
    .where(eq(schema.frequencies.feedKey, feedKey));
  await db.delete(schema.trips).where(eq(schema.trips.feedKey, feedKey));
  await db.delete(schema.shapes).where(eq(schema.shapes.feedKey, feedKey));
  await db.delete(schema.routes).where(eq(schema.routes.feedKey, feedKey));
  await db.delete(schema.stops).where(eq(schema.stops.feedKey, feedKey));
  await db.delete(schema.calendar).where(eq(schema.calendar.feedKey, feedKey));
  await db
    .delete(schema.calendarDates)
    .where(eq(schema.calendarDates.feedKey, feedKey));
}

async function loadFeed(feed: FeedDef) {
  const { feedKey } = feed;
  console.log(`\n[${feedKey}] downloading ${feed.staticUrl}`);
  const res = await fetch(feed.staticUrl);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${feed.staticUrl}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const zip = new AdmZip(buf);

  const routes = readCsv(zip, "routes.txt").map((r) => ({
    feedKey,
    routeId: r.route_id,
    shortName: str(r.route_short_name),
    longName: str(r.route_long_name),
    type: num(r.route_type),
    color: str(r.route_color),
  }));

  const stops = readCsv(zip, "stops.txt").map((r) => ({
    feedKey,
    stopId: r.stop_id,
    name: str(r.stop_name),
    lat: num(r.stop_lat),
    lon: num(r.stop_lon),
  }));

  const trips = readCsv(zip, "trips.txt").map((r) => ({
    feedKey,
    tripId: r.trip_id,
    routeId: r.route_id,
    serviceId: str(r.service_id),
    shapeId: str(r.shape_id),
    headsign: str(r.trip_headsign),
  }));

  const stopTimes = readCsv(zip, "stop_times.txt").map((r) => ({
    feedKey,
    tripId: r.trip_id,
    stopId: r.stop_id,
    seq: num(r.stop_sequence) ?? 0,
    arrival: str(r.arrival_time),
    departure: str(r.departure_time),
  }));

  const shapes = readCsv(zip, "shapes.txt").map((r) => ({
    feedKey,
    shapeId: r.shape_id,
    seq: num(r.shape_pt_sequence) ?? 0,
    lat: num(r.shape_pt_lat),
    lon: num(r.shape_pt_lon),
  }));

  const calendar = readCsv(zip, "calendar.txt").map((r) => ({
    feedKey,
    serviceId: r.service_id,
    mon: num(r.monday),
    tue: num(r.tuesday),
    wed: num(r.wednesday),
    thu: num(r.thursday),
    fri: num(r.friday),
    sat: num(r.saturday),
    sun: num(r.sunday),
    startDate: str(r.start_date),
    endDate: str(r.end_date),
  }));

  // Per-date service exceptions (public holidays / special days).
  const seenCalDate = new Set<string>();
  const calendarDates = readCsv(zip, "calendar_dates.txt")
    .map((r) => ({
      feedKey,
      serviceId: r.service_id,
      date: r.date,
      exceptionType: num(r.exception_type),
    }))
    .filter((c) => {
      if (!c.serviceId || !c.date) return false;
      const k = `${c.serviceId}|${c.date}`;
      if (seenCalDate.has(k)) return false;
      seenCalDate.add(k);
      return true;
    });

  // Headway-based service (metro/LRT). De-dupe on (trip_id, start_time) since
  // that's our composite key.
  const seenFreq = new Set<string>();
  const frequencies = readCsv(zip, "frequencies.txt")
    .map((r) => ({
      feedKey,
      tripId: r.trip_id,
      startTime: r.start_time,
      endTime: str(r.end_time),
      headwaySecs: num(r.headway_secs),
    }))
    .filter((f) => {
      if (!f.tripId || !f.startTime) return false;
      const k = `${f.tripId}|${f.startTime}`;
      if (seenFreq.has(k)) return false;
      seenFreq.add(k);
      return true;
    });

  console.log(
    `[${feedKey}] parsed routes=${routes.length} stops=${stops.length} ` +
      `trips=${trips.length} stop_times=${stopTimes.length} shapes=${shapes.length} ` +
      `frequencies=${frequencies.length} calendar_dates=${calendarDates.length}`,
  );

  await wipeFeed(feedKey);
  await chunkedInsert(schema.routes, routes);
  await chunkedInsert(schema.stops, stops);
  await chunkedInsert(schema.trips, trips);
  await chunkedInsert(schema.stopTimes, stopTimes);
  await chunkedInsert(schema.shapes, shapes);
  await chunkedInsert(schema.calendar, calendar);
  await chunkedInsert(schema.calendarDates, calendarDates);
  await chunkedInsert(schema.frequencies, frequencies);
  console.log(`[${feedKey}] done.`);
}

async function main() {
  const args = process.argv.slice(2);
  const targets =
    args.length > 0
      ? args.map((k) => {
          const f = getFeed(k);
          if (!f) throw new Error(`Unknown feed key: ${k}`);
          return f;
        })
      : FEEDS;

  for (let i = 0; i < targets.length; i++) {
    const feed = targets[i];
    try {
      await loadFeed(feed);
    } catch (err) {
      console.error(`[${feed.feedKey}] FAILED:`, (err as Error).message);
    }
    if (i < targets.length - 1) {
      await new Promise((r) => setTimeout(r, STATIC_RATE_DELAY_MS));
    }
  }

  console.log("\nETL complete.");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
