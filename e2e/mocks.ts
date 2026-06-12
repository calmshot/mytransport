import type { Page, Route } from "@playwright/test";

/**
 * Deterministic fixtures + network mocking for the transit UI E2E tests.
 *
 * We intercept:
 *  - the MapLibre style (so the map loads offline, with no external tiles), and
 *  - every `/api/*` endpoint the frontend calls.
 *
 * This isolates the UI from the database and the rate-limited data.gov.my API.
 */

// A minimal but valid MapLibre style: loads instantly, fetches nothing external,
// and still fires the map "load" event so route layers/sources can be added.
const MINIMAL_STYLE = {
  version: 8,
  name: "test",
  sources: {},
  layers: [
    {
      id: "bg",
      type: "background",
      paint: { "background-color": "#e5e7eb" },
    },
  ],
};

export const FEEDS = [
  {
    feedKey: "ktmb",
    name: "KTMB (Rail)",
    operator: "KTMB",
    region: "Nationwide",
    type: "rail",
    hasRealtime: true,
    partialSchedule: true,
  },
  {
    feedKey: "prasarana-rapid-rail-kl",
    name: "Rapid Rail KL (LRT/MRT/Monorail)",
    operator: "Prasarana",
    region: "Klang Valley",
    type: "rail",
    hasRealtime: false, // schedule only
  },
  {
    feedKey: "prasarana-rapid-bus-kl",
    name: "Rapid Bus KL",
    operator: "Prasarana",
    region: "Klang Valley",
    type: "bus",
    hasRealtime: true,
  },
  {
    feedKey: "mybas-johor",
    name: "BAS.MY Johor Bahru",
    operator: "BAS.MY",
    region: "Johor Bahru",
    type: "bus",
    hasRealtime: true,
  },
];

const KTMB_VEHICLES = [
  { id: "T001", lat: 3.14, lon: 101.69, bearing: 90, speed: 12, routeId: "KTM1", label: "Train 1" },
  // Far from Train 1 (Penang) so markers don't overlap at the nationwide zoom.
  { id: "T002", lat: 5.41, lon: 100.33, bearing: 180, speed: 0, routeId: "KTM2", label: "Train 2" },
];

const RAPID_BUS_KL_VEHICLES = [
  { id: "B001", lat: 3.15, lon: 101.70, bearing: 45, speed: 8, routeId: "T851", label: "JXK001" },
  { id: "B002", lat: 3.13, lon: 101.68, bearing: 120, speed: 20, routeId: "T851", label: "JXK002" },
  { id: "B003", lat: 3.12, lon: 101.69, bearing: 0, speed: 5, routeId: "U6418", label: "JXK003" },
];

export const VEHICLES_BY_FEED: Record<string, typeof KTMB_VEHICLES> = {
  ktmb: KTMB_VEHICLES,
  "prasarana-rapid-bus-kl": RAPID_BUS_KL_VEHICLES,
  "mybas-johor": [
    { id: "J001", lat: 1.49, lon: 103.74, bearing: 30, speed: 10, routeId: "P101", label: "JHR1" },
  ],
};

export const SEARCH_RESULT = {
  routes: [
    {
      feedKey: "ktmb",
      routeId: "KTM1",
      shortName: "KTM1",
      longName: "Seremban Line",
      type: 2,
      feedName: "KTMB (Rail)",
    },
    {
      feedKey: "prasarana-rapid-bus-kl",
      routeId: "T8510",
      shortName: "T851",
      longName: "KL Sentral ~ Parlimen",
      type: 3,
      feedName: "Rapid Bus KL",
    },
  ],
  stops: [
    {
      feedKey: "ktmb",
      stopId: "19100",
      name: "KL SENTRAL",
      lat: 3.134167,
      lon: 101.686111,
      feedName: "KTMB (Rail)",
    },
    {
      feedKey: "prasarana-rapid-bus-kl",
      stopId: "1001511",
      name: "KL SENTRAL",
      lat: 3.133649,
      lon: 101.685557,
      feedName: "Rapid Bus KL",
    },
    {
      feedKey: "ktmb",
      stopId: "19101",
      name: "BANK NEGARA",
      lat: 3.155,
      lon: 101.693,
      feedName: "KTMB (Rail)",
    },
  ],
};

const ROUTE_DETAIL = {
  feedKey: "prasarana-rapid-bus-kl",
  feedName: "Rapid Bus KL",
  route: {
    feedKey: "prasarana-rapid-bus-kl",
    routeId: "T8510",
    shortName: "T851",
    longName: "KL Sentral ~ Parlimen",
    type: 3,
    color: null,
  },
  tripCount: 12,
  shape: [
    { lat: 3.1336, lon: 101.6855 },
    { lat: 3.1402, lon: 101.6901 },
    { lat: 3.1455, lon: 101.6952 },
  ],
  stops: [
    { stopId: "1001511", name: "KL SENTRAL", lat: 3.1336, lon: 101.6855, seq: 1 },
    { stopId: "1001512", name: "MUZIUM NEGARA", lat: 3.1402, lon: 101.6901, seq: 2 },
    { stopId: "1001513", name: "PARLIMEN", lat: 3.1455, lon: 101.6952, seq: 3 },
  ],
  flow: { level: "moderate", avgKmh: 22, sample: 3 },
};

const STOP_DETAIL = {
  feedKey: "ktmb",
  feedName: "KTMB (Rail)",
  stop: { feedKey: "ktmb", stopId: "19100", name: "KL SENTRAL", lat: 3.134167, lon: 101.686111 },
  now: "12:00:00",
  serviceFiltered: true,
  routes: [
    { feedKey: "ktmb", routeId: "KTM1", shortName: "KTM1", longName: "Seremban Line", type: 2, color: null },
  ],
  departures: [
    // Before "now" — should be filtered out of the upcoming list.
    { tripId: "t0", arrival: "11:30:00", departure: "11:30:00", routeId: "KTM1", headsign: "Pulau Sebang", route: { shortName: "KTM1", longName: "Seremban Line" } },
    { tripId: "t1", arrival: "12:15:00", departure: "12:15:00", routeId: "KTM1", headsign: "Pulau Sebang", route: { shortName: "KTM1", longName: "Seremban Line" } },
    { tripId: "t2", arrival: "12:45:00", departure: "12:45:00", routeId: "KTM1", headsign: "Batu Caves", route: { shortName: "KTM1", longName: "Seremban Line" } },
  ],
};

export const NEARBY_RESULT = {
  stops: [
    {
      feedKey: "ktmb",
      stopId: "19100",
      name: "KL SENTRAL",
      lat: 3.134167,
      lon: 101.686111,
      feedName: "KTMB (Rail)",
      distM: 120,
    },
    {
      feedKey: "ktmb",
      stopId: "19101",
      name: "BANK NEGARA",
      lat: 3.155,
      lon: 101.693,
      feedName: "KTMB (Rail)",
      distM: 300,
    },
    {
      feedKey: "prasarana-rapid-bus-kl",
      stopId: "1001512",
      name: "MUZIUM NEGARA",
      lat: 3.1402,
      lon: 101.6901,
      feedName: "Rapid Bus KL",
      distM: 850,
    },
  ],
};

const JOURNEY_RESULT = {
  feedKey: "ktmb",
  feedName: "KTMB (Rail)",
  now: "12:00:00",
  serviceFiltered: true,
  from: { feedKey: "ktmb", stopId: "19100", name: "KL SENTRAL", lat: 3.134167, lon: 101.686111 },
  to: { feedKey: "ktmb", stopId: "19101", name: "BANK NEGARA", lat: 3.155, lon: 101.693 },
  connections: [
    {
      tripId: "t1",
      routeId: "KTM1",
      headsign: "Batu Caves",
      depA: "12:15:00",
      arrB: "12:23:00",
      durationMin: 8,
      route: { shortName: "KTM1", longName: "Seremban Line" },
    },
    {
      tripId: "t2",
      routeId: "KTM1",
      headsign: "Batu Caves",
      depA: "12:45:00",
      arrB: "12:53:00",
      durationMin: 8,
      route: { shortName: "KTM1", longName: "Seremban Line" },
    },
  ],
};

function json(route: Route, body: unknown) {
  return route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

export interface MockOptions {
  /** Override the /api/vehicles response (e.g. to test the stale/cached badge). */
  vehiclesOverride?: (feedKey: string) => unknown;
  /** Make /api/routes/* return 404 (e.g. a realtime route_id not in static GTFS). */
  routeNotFound?: boolean;
  /**
   * Pre-set the "first-run guide already seen" flag so its modal doesn't overlay
   * the UI (default true). Set false in the guide spec to test first-run behaviour.
   */
  markGuideSeen?: boolean;
  /** Override the live ETA rows for the open stop (e.g. multiple routes). */
  etasOverride?: unknown[];
}

/**
 * Install all network mocks on a page. Call BEFORE page.goto().
 */
export async function setupMocks(page: Page, opts: MockOptions = {}) {
  // Mark the first-run user guide as already seen so its modal doesn't overlay
  // the UI during tests. The dedicated guide spec opts out to test it.
  if (opts.markGuideSeen ?? true) {
    await page.addInitScript(() => {
      try {
        localStorage.setItem("mytransit.guideSeen.v1", "1");
      } catch {
        /* ignore */
      }
    });
  }

  // MapLibre style.
  await page.route(/tiles\.openfreemap\.org\/.*/, (route) => json(route, MINIMAL_STYLE));

  // Agencies / feed list.
  await page.route("**/api/agencies", (route) => json(route, { feeds: FEEDS }));

  // Realtime vehicles.
  await page.route("**/api/vehicles**", (route) => {
    const url = new URL(route.request().url());
    const feedKey = url.searchParams.get("feed") ?? "";
    if (opts.vehiclesOverride) {
      return json(route, opts.vehiclesOverride(feedKey));
    }
    return json(route, {
      feedKey,
      vehicles: VEHICLES_BY_FEED[feedKey] ?? [],
      fetchedAt: Date.now(),
      serverNow: Date.now(),
      stale: false,
    });
  });

  // Next stop for a clicked vehicle. Registered AFTER the vehicles glob so it
  // takes precedence (Playwright matches the most recently added route first).
  await page.route("**/api/vehicles/next-stop**", (route) => {
    const url = new URL(route.request().url());
    const routeId = url.searchParams.get("routeId") ?? "";
    return json(route, {
      feedKey: url.searchParams.get("feed") ?? "",
      routeId,
      nextStop: {
        stopId: "19101",
        name: "BANK NEGARA",
        lat: 3.155,
        lon: 101.693,
        distM: 1200,
        etaMin: 4,
      },
    });
  });

  // Search.
  await page.route("**/api/search**", (route) => {
    const url = new URL(route.request().url());
    const q = (url.searchParams.get("q") ?? "").trim();
    if (q.length < 2) return json(route, { routes: [], stops: [] });
    // Honour an optional feed scope (used by the journey planner's pickers).
    const feed = url.searchParams.get("feed");
    if (!feed) return json(route, SEARCH_RESULT);
    return json(route, {
      routes: SEARCH_RESULT.routes.filter((r) => r.feedKey === feed),
      stops: SEARCH_RESULT.stops.filter((s) => s.feedKey === feed),
    });
  });

  // Journey planner (direct trips).
  await page.route("**/api/journey**", (route) => json(route, JOURNEY_RESULT));

  // Community vehicle status — stateful per page so votes accumulate.
  const communityVotes = new Map<string, Record<string, number>>();
  const tallies = (m: Record<string, number>) =>
    Object.entries(m)
      .map(([status, votes]) => ({ status, votes }))
      .sort((a, b) => b.votes - a.votes);
  await page.route("**/api/community**", async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      const body = JSON.parse(req.postData() || "{}");
      const k = `${body.feed}:${body.vehicle}`;
      const m = communityVotes.get(k) ?? {};
      if (body.undo) {
        m[body.status] = Math.max(0, (m[body.status] ?? 0) - 1);
        if (m[body.status] === 0) delete m[body.status];
      } else {
        m[body.status] = (m[body.status] ?? 0) + 1;
      }
      communityVotes.set(k, m);
      return json(route, { statuses: tallies(m) });
    }
    const url = new URL(req.url());
    const k = `${url.searchParams.get("feed")}:${url.searchParams.get("vehicle")}`;
    return json(route, { statuses: tallies(communityVotes.get(k) ?? {}) });
  });

  // Route + stop details.
  await page.route("**/api/routes/**", (route) => {
    if (opts.routeNotFound) {
      return route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ error: "route not found" }),
      });
    }
    return json(route, ROUTE_DETAIL);
  });
  await page.route("**/api/stops/**", (route) => json(route, STOP_DETAIL));
  // Nearby stops — registered after the broad stops glob so it takes precedence.
  // Honour an optional feed scope (the sidebar passes the active feed).
  await page.route("**/api/stops/nearby**", (route) => {
    const feed = new URL(route.request().url()).searchParams.get("feed");
    if (!feed) return json(route, NEARBY_RESULT);
    return json(route, {
      stops: NEARBY_RESULT.stops.filter((s) => s.feedKey === feed),
    });
  });
  // ETA route registered last so it takes precedence over the broader stops glob.
  await page.route("**/api/stops/*/*/eta", (route) =>
    json(route, {
      feedKey: "ktmb",
      stopId: "19100",
      etas: opts.etasOverride ?? [
        { routeId: "KTM1", label: "KTM1", headsign: "Pulau Sebang", vehicleId: "T001", distM: 800, etaMin: 3, shapeId: "shp_KTM1_0" },
      ],
    }),
  );
}
