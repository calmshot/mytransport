/**
 * Registry of every GTFS feed exposed by data.gov.my.
 *
 * Each `feedKey` is our internal, globally-unique namespace for the feed. We use
 * it as part of the composite primary key in Postgres so all feeds coexist in
 * one set of tables.
 *
 * Docs:
 *  - Static:   https://developer.data.gov.my/realtime-api/gtfs-static
 *  - Realtime: https://developer.data.gov.my/realtime-api/gtfs-realtime
 *
 * Notes baked into this registry:
 *  - Prasarana feeds are selected via a `?category=` query param.
 *  - `prasarana-rapid-rail-kl` has STATIC data but NO stable realtime feed yet,
 *    so its `realtimeUrl` is null (UI must hide the live layer for it).
 *  - BAS.MY Seremban has two operators (a/b); query both for full coverage.
 */

const BASE = "https://api.data.gov.my";

export type VehicleType = "rail" | "bus";

export interface FeedDef {
  /** Globally-unique internal key (also the DB namespace). */
  feedKey: string;
  /** Human-friendly display name. */
  name: string;
  /** Operator grouping for UI filters. */
  operator: "KTMB" | "Prasarana" | "BAS.MY";
  /** Region / city label for UI. */
  region: string;
  /** Predominant vehicle type for iconography. */
  type: VehicleType;
  /** Static GTFS ZIP endpoint. */
  staticUrl: string;
  /** Realtime vehicle-position protobuf endpoint, or null if unavailable. */
  realtimeUrl: string | null;
  /** Set when the published GTFS is known to be a partial timetable, so the UI
   *  can warn that the schedule may be incomplete. */
  partialSchedule?: boolean;
}

export const FEEDS: FeedDef[] = [
  {
    feedKey: "ktmb",
    name: "KTMB (Rail)",
    operator: "KTMB",
    region: "Nationwide",
    type: "rail",
    staticUrl: `${BASE}/gtfs-static/ktmb`,
    realtimeUrl: `${BASE}/gtfs-realtime/vehicle-position/ktmb`,
    // KTMB's open-data GTFS publishes only a subset of Komuter trips, so a
    // stop's scheduled list is often far shorter than the real timetable.
    partialSchedule: true,
  },

  // ---- Prasarana (category-based) ----
  {
    feedKey: "prasarana-rapid-rail-kl",
    name: "Rapid Rail KL (LRT/MRT/Monorail)",
    operator: "Prasarana",
    region: "Klang Valley",
    type: "rail",
    staticUrl: `${BASE}/gtfs-static/prasarana?category=rapid-rail-kl`,
    realtimeUrl: null, // no stable realtime feed yet
  },
  {
    feedKey: "prasarana-rapid-bus-kl",
    name: "Rapid Bus KL",
    operator: "Prasarana",
    region: "Klang Valley",
    type: "bus",
    staticUrl: `${BASE}/gtfs-static/prasarana?category=rapid-bus-kl`,
    realtimeUrl: `${BASE}/gtfs-realtime/vehicle-position/prasarana?category=rapid-bus-kl`,
  },
  {
    feedKey: "prasarana-rapid-bus-mrtfeeder",
    name: "Rapid Bus MRT Feeder",
    operator: "Prasarana",
    region: "Klang Valley",
    type: "bus",
    staticUrl: `${BASE}/gtfs-static/prasarana?category=rapid-bus-mrtfeeder`,
    realtimeUrl: `${BASE}/gtfs-realtime/vehicle-position/prasarana?category=rapid-bus-mrtfeeder`,
  },
  {
    feedKey: "prasarana-rapid-bus-penang",
    name: "Rapid Bus Penang",
    operator: "Prasarana",
    region: "Penang",
    type: "bus",
    staticUrl: `${BASE}/gtfs-static/prasarana?category=rapid-bus-penang`,
    realtimeUrl: `${BASE}/gtfs-realtime/vehicle-position/prasarana?category=rapid-bus-penang`,
  },
  {
    feedKey: "prasarana-rapid-bus-kuantan",
    name: "Rapid Bus Kuantan",
    operator: "Prasarana",
    region: "Kuantan",
    type: "bus",
    staticUrl: `${BASE}/gtfs-static/prasarana?category=rapid-bus-kuantan`,
    realtimeUrl: `${BASE}/gtfs-realtime/vehicle-position/prasarana?category=rapid-bus-kuantan`,
  },

  // ---- BAS.MY (stage bus, per-city) ----
  ...(
    [
      ["mybas-kangar", "BAS.MY Kangar", "Kangar"],
      ["mybas-alor-setar", "BAS.MY Alor Setar", "Alor Setar"],
      ["mybas-kota-bharu", "BAS.MY Kota Bharu", "Kota Bharu"],
      ["mybas-kuala-terengganu", "BAS.MY Kuala Terengganu", "Kuala Terengganu"],
      ["mybas-ipoh", "BAS.MY Ipoh", "Ipoh"],
      ["mybas-seremban-a", "BAS.MY Seremban (A)", "Seremban"],
      ["mybas-seremban-b", "BAS.MY Seremban (B)", "Seremban"],
      ["mybas-melaka", "BAS.MY Melaka", "Melaka"],
      ["mybas-johor", "BAS.MY Johor Bahru", "Johor Bahru"],
      ["mybas-kuching", "BAS.MY Kuching", "Kuching"],
    ] as const
  ).map(
    ([slug, name, region]): FeedDef => ({
      feedKey: slug,
      name,
      operator: "BAS.MY",
      region,
      type: "bus",
      staticUrl: `${BASE}/gtfs-static/${slug}`,
      realtimeUrl: `${BASE}/gtfs-realtime/vehicle-position/${slug}`,
    }),
  ),
];

export const FEEDS_BY_KEY: Record<string, FeedDef> = Object.fromEntries(
  FEEDS.map((f) => [f.feedKey, f]),
);

export function getFeed(feedKey: string): FeedDef | undefined {
  return FEEDS_BY_KEY[feedKey];
}

/** Feeds that have a live vehicle-position endpoint. */
export const REALTIME_FEEDS = FEEDS.filter((f) => f.realtimeUrl);
