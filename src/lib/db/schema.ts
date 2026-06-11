import {
  pgTable,
  text,
  integer,
  doublePrecision,
  primaryKey,
  index,
} from "drizzle-orm/pg-core";

/**
 * GTFS static data for ALL feeds in one set of tables.
 * Every row is namespaced by `feedKey` (see src/lib/agencies.ts) so feeds never
 * collide. Composite primary keys are (feedKey, <gtfs id>).
 */

export const routes = pgTable(
  "routes",
  {
    feedKey: text("feed_key").notNull(),
    routeId: text("route_id").notNull(),
    shortName: text("short_name"),
    longName: text("long_name"),
    /** GTFS route_type (0=tram,1=metro,2=rail,3=bus,...). */
    type: integer("type"),
    color: text("color"),
  },
  (t) => [
    primaryKey({ columns: [t.feedKey, t.routeId] }),
    index("routes_search_idx").on(t.shortName, t.longName),
  ],
);

export const stops = pgTable(
  "stops",
  {
    feedKey: text("feed_key").notNull(),
    stopId: text("stop_id").notNull(),
    name: text("name"),
    lat: doublePrecision("lat"),
    lon: doublePrecision("lon"),
  },
  (t) => [
    primaryKey({ columns: [t.feedKey, t.stopId] }),
    index("stops_name_idx").on(t.name),
    index("stops_geo_idx").on(t.lat, t.lon),
  ],
);

export const trips = pgTable(
  "trips",
  {
    feedKey: text("feed_key").notNull(),
    tripId: text("trip_id").notNull(),
    routeId: text("route_id").notNull(),
    serviceId: text("service_id"),
    shapeId: text("shape_id"),
    headsign: text("headsign"),
  },
  (t) => [
    primaryKey({ columns: [t.feedKey, t.tripId] }),
    index("trips_route_idx").on(t.feedKey, t.routeId),
  ],
);

export const stopTimes = pgTable(
  "stop_times",
  {
    feedKey: text("feed_key").notNull(),
    tripId: text("trip_id").notNull(),
    stopId: text("stop_id").notNull(),
    seq: integer("seq").notNull(),
    arrival: text("arrival"),
    departure: text("departure"),
  },
  (t) => [
    primaryKey({ columns: [t.feedKey, t.tripId, t.seq] }),
    index("stop_times_trip_idx").on(t.feedKey, t.tripId),
    index("stop_times_stop_idx").on(t.feedKey, t.stopId),
  ],
);

export const shapes = pgTable(
  "shapes",
  {
    feedKey: text("feed_key").notNull(),
    shapeId: text("shape_id").notNull(),
    seq: integer("seq").notNull(),
    lat: doublePrecision("lat"),
    lon: doublePrecision("lon"),
  },
  (t) => [
    primaryKey({ columns: [t.feedKey, t.shapeId, t.seq] }),
    index("shapes_shape_idx").on(t.feedKey, t.shapeId),
  ],
);

export const calendar = pgTable(
  "calendar",
  {
    feedKey: text("feed_key").notNull(),
    serviceId: text("service_id").notNull(),
    mon: integer("mon"),
    tue: integer("tue"),
    wed: integer("wed"),
    thu: integer("thu"),
    fri: integer("fri"),
    sat: integer("sat"),
    sun: integer("sun"),
    startDate: text("start_date"),
    endDate: text("end_date"),
  },
  (t) => [primaryKey({ columns: [t.feedKey, t.serviceId] })],
);

/**
 * GTFS calendar_dates.txt: per-date service exceptions (public holidays /
 * special days). `exceptionType` 1 = service added on that date, 2 = removed.
 * Applied on top of calendar.txt when resolving which services run today.
 */
export const calendarDates = pgTable(
  "calendar_dates",
  {
    feedKey: text("feed_key").notNull(),
    serviceId: text("service_id").notNull(),
    date: text("date").notNull(), // YYYYMMDD
    exceptionType: integer("exception_type"),
  },
  (t) => [
    primaryKey({ columns: [t.feedKey, t.serviceId, t.date] }),
    index("calendar_dates_idx").on(t.feedKey, t.date),
  ],
);

/**
 * GTFS frequencies.txt: headway-based service. Each row says a template trip
 * repeats every `headwaySecs` between `startTime` and `endTime`. Metro/LRT feeds
 * (e.g. Rapid Rail KL) use this instead of enumerating every trip in stop_times,
 * so we expand it at query time to produce concrete stop departures.
 */
export const frequencies = pgTable(
  "frequencies",
  {
    feedKey: text("feed_key").notNull(),
    tripId: text("trip_id").notNull(),
    startTime: text("start_time").notNull(),
    endTime: text("end_time"),
    headwaySecs: integer("headway_secs"),
  },
  (t) => [
    primaryKey({ columns: [t.feedKey, t.tripId, t.startTime] }),
    index("frequencies_trip_idx").on(t.feedKey, t.tripId),
  ],
);
