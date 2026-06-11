# MY Transport Live

**Live: https://mytransport-live.vercel.app**

Search Malaysia's public transport (KTMB rail, Prasarana LRT/MRT/Monorail/Bus,
BAS.MY stage buses) and track buses and trains in **real time** on a map — tap a
vehicle to see its type, speed, route and next stop, and watch it glide along
its route line — plus an **AR camera view** that overlays nearby vehicles by
compass bearing and distance.

Powered entirely by the free [data.gov.my Open API](https://developer.data.gov.my/)
GTFS (static schedules) and GTFS-Realtime (live vehicle positions) feeds.
Designed to deploy on **free tiers** (Vercel + Neon/Supabase + Upstash).

## Features

- **Search** routes and stops; tap a result to draw the route or open a stop.
- **Live map** — one marker per vehicle, polled every 15s, **smoothly animated**
  between fixes (and *along the route polyline* when a route is previewed).
- **Vehicle popup** — label, **train type** (Komuter/ETS for KTMB, or unit code),
  **speed**, **route**, and **next stop** with an approximate ETA.
- **Stop panel** — scheduled departures (deduplicated, today's service) with a
  live countdown, plus a **"Live · approaching"** list of vehicles heading to the
  stop. Tap any of those to **preview that vehicle's route** on the map.
- **Traffic status** — an approximate Smooth/Moderate/Heavy "flow" chip on a
  previewed route, derived from the live speeds of its vehicles.
- **AR view** — camera overlay of nearby vehicles by bearing/distance.
- **Home shortcuts** — **Recent** items, **Favourites** (star any route/stop),
  and **Stops near me** (geolocated) fill the empty search view for one-tap return.
- **Shareable deep links** — the open view is mirrored to the URL
  (`?feed=&stop=` or `?feed=&route=`) and restored on load; a **Share** button
  copies the link. URL syncing uses the History API (no navigation).
- **Installable PWA** — web app manifest + icons + a hand-rolled service worker
  (`public/sw.js`) for offline-lite: static assets are cached
  stale-while-revalidate and navigations fall back to an `/offline`
  page (API/realtime is never cached). SW registers in production only.
- **Journey planner** — a direct ("one-seat ride") trip finder: pick an origin
  and destination and see trips that serve both stops in order, with departure/
  arrival times and travel duration (today's service applied). No transfers.
- **Community conditions** — tap a vehicle to report how it is (Crowded, Some
  seats, Not crowded, Traffic jam, Delayed, On time); each tap is a vote and
  everyone sees the conditions ranked by vote count (and on the vehicle's map
  popup). Tap a condition you've reported again to undo it (handy for mistaps).
  Votes are **time-windowed (~20 min)** so a condition that's no longer true
  fades on its own; stored in a Redis sorted set, one vote per device per
  condition per window.
- **First-run guide** — an onboarding walkthrough (reopen via the "?" button).

## How it works (and why)

The data.gov.my transport APIs have two properties that shape the whole design:

1. **Rate limit: 4 requests/minute** per API category (returns `429` if exceeded),
   shared across all your users.
2. **Realtime is protobuf, updated ~30s, with no CORS** — the browser can't call
   it directly.

So the browser never touches data.gov.my. Instead:

```
Browser ──► Next.js API routes ──► (cache + global rate limiter) ──► data.gov.my
            │                        Upstash Redis / in-memory
            └─► Postgres (GTFS static, loaded daily by a cron/ETL job)
```

- **`/api/vehicles?feed=…`** fetches the protobuf, decodes it to JSON, and caches
  it ~14s (just under the 15s client poll). A global token bucket guarantees we
  never exceed 4 req/min upstream; if we're throttled we serve a slightly stale
  snapshot. On-demand polling means we only ever fetch the feed the user is
  currently viewing.
- **GTFS static** (a ZIP of CSVs, large for RapidKL) is pre-loaded into Postgres
  once a day by an ETL job. Search, route shapes, stops, schedules, and the
  vehicle route/next-stop logic are all served from Postgres.

## Tech stack

- Next.js (App Router, TypeScript) — frontend + API routes in one deploy
- MapLibre GL JS + OpenFreeMap tiles (no API key)
- Drizzle ORM + Postgres (Neon or Supabase free tier)
- `gtfs-realtime-bindings` for protobuf decoding
- Upstash Redis (free) for cross-invocation cache + global rate limiting

## Local setup

```bash
npm install
cp .env.example .env          # fill in DATABASE_URL (Upstash optional locally)
npm run db:push               # create tables in Postgres
npm run etl                   # load all GTFS feeds (slow; rate-limited to 4/min)
# or load a subset first:
npm run etl ktmb prasarana-rapid-bus-kl
npm run dev                   # http://localhost:3000
```

> Without Upstash configured, caching/rate-limiting fall back to in-process
> memory — fine for a single `next dev`, not for serverless production.

## Environment variables

| Var | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | Postgres (use the **pooled** connection URL) |
| `UPSTASH_REDIS_REST_URL` / `_TOKEN` | prod | Shared realtime cache + rate limiter |
| `CRON_SECRET` | optional | Protects `/api/cron/etl` |

## Project layout

```
src/
  app/
    page.tsx                  # renders <TransitExplorer/>
    api/
      agencies/               # GET feed list
      search/                 # GET route + stop search
      routes/[feed]/[routeId]/  # route detail (shape, stops, live flow)
      stops/[feed]/[stopId]/    # stop detail (scheduled departures)
      stops/[feed]/[stopId]/eta/  # approximate live ETAs (route-projected)
      vehicles/               # cached realtime positions
      vehicles/next-stop/     # next stop + (possibly inferred) route for one vehicle
      cron/etl/               # light ETL trigger / health hook
  components/
    TransitExplorer.tsx       # main client UI (search, panels, state)
    TransitMap.tsx            # MapLibre map, markers, animation, popups
    ARView.tsx                # camera AR overlay
    UserGuide.tsx             # first-run onboarding
  lib/
    agencies.ts               # the feed registry (source of truth)
    realtime.ts               # protobuf fetch/decode + cache
    cache.ts                  # Redis / in-memory cache + global rate limiter
    db/                       # Drizzle schema + client
scripts/etl.ts                # GTFS static loader
e2e/                          # Playwright specs + network mocks
```

## Feeds

All data.gov.my feeds are registered in [`src/lib/agencies.ts`](src/lib/agencies.ts):
KTMB, Prasarana (rapid-rail-kl, rapid-bus-kl, rapid-bus-mrtfeeder,
rapid-bus-penang, rapid-bus-kuantan) and BAS.MY (Kangar, Alor Setar, Kota Bharu,
Kuala Terengganu, Ipoh, Seremban A/B, Melaka, Johor Bahru, Kuching).

Per-feed data quirks worth knowing (all handled as best-effort):

- **`prasarana-rapid-rail-kl`** has schedules but **no stable realtime feed** — the
  UI shows it as "schedule only".
- **Rapid Bus / MRT Feeder**: realtime `route_id` is the short code (e.g. `T567`)
  which matches the static **`route_long_name`**, not `route_id`; `route_short_name`
  is often null. Route resolution falls back through short/long name.
- **KTMB**: realtime has **no `route_id`**, trip IDs **don't match** the static
  GTFS, **no shape geometry** (only ordered stops), and **bearing is `0`**
  (unknown). Route + next stop are therefore **inferred from position** (see
  below), and the train **type** (Komuter/ETS/Shuttle) is classified from the
  resolved route name.
- **Penang/Kuantan** may have prefixed or unmatched trip/route IDs.

## Key behaviours & gotchas for developers

- **Speed units**: the feeds report **km/h** (despite GTFS-RT nominally using
  m/s). The popup and traffic classifier treat speed as km/h.
- **Polling vs cache (the "stale snapshot" trap)**: the server cache TTL (**14s**)
  must stay **strictly below** the client poll interval (15s) so the cached
  snapshot expires before each poll and a fresh one is fetched (~4/min, the
  upstream limit). If TTL ≥ poll, a snapshot written just after a poll is still
  valid at the next poll, so every other poll serves a stale copy and the feed
  only appears to refresh every ~30s. `/api/vehicles` also avoids
  `stale-while-revalidate` for the same reason (swr would let the browser/CDN
  show an already-expired snapshot).
- **Skew-free "updated Xs ago"**: `/api/vehicles` returns `serverNow` so the
  client computes snapshot age from server timestamps only (immune to device
  clock skew), then advances it from the client receipt time.
- **Marker animation & "live" position**: the feeds serve positions that are
  already **~40–120s old** and only refresh ~every 30s. When a route is drawn,
  the map **snaps each on-route vehicle onto the route line** and dead-reckons it
  forward (`speed × age`, under-projected so it trails and corrects forwards, and
  forward-only so it never visibly reverses) — keeping the dot on the line and
  closer to live. With **no route drawn** we show the **raw GPS fix** (on the
  road) rather than guessing off-road. Vehicles with no heading (KTMB reports
  bearing 0) snap to the line without forward projection. Markers glide between
  updates; jumps >3 km (glitches/feed resets) snap. Bounded ≤60s / ≤1 km.
- **Direction of travel** is shown as **arrows along the drawn route line** (a
  symbol layer following the GTFS shape order), not on the vehicle icon.
- **Approximate ETAs are route-projected**: vehicle + stop are snapped onto the
  route shape and the remaining distance **along** the line is used (÷ speed).
  Loop/terminal stops appear on the shape more than once, so the stop is matched
  at **every** occurrence and the next one ahead of the vehicle is used.
- **Route inference (`/api/vehicles/next-stop`)** resolves, in order: the
  vehicle's trip → its route → else **infer** from routes serving nearby stops.
  When a route has no shape (KTMB), its **ordered stops are used as the polyline**
  with a looser proximity tolerance. Inferred routes are flagged so the UI can
  label them **"(likely)"**.
- **Route code display**: lists show `route_short_name ?? route_long_name ??
  route_id` so feeds that put the human code in `long_name` don't show internal IDs.

## Deployment (free tier)

### 1. Database — Neon or Supabase
Create a free Postgres project, copy the **pooled** connection string into
`DATABASE_URL`, then run `npm run db:push` (locally, pointed at it).

### 2. Cache — Upstash Redis
Create a free Redis database; copy `UPSTASH_REDIS_REST_URL` and
`UPSTASH_REDIS_REST_TOKEN`.

### 3. App — Vercel
Import the repo, set the env vars above. The app + all API routes deploy as one
project. `vercel.json` registers a daily cron at 04:00 MYT.

### 4. Daily ETL — GitHub Actions (recommended)
Loading **all** feeds exceeds Vercel's serverless time limit and the 4 req/min
static limit, so the full ETL runs from GitHub Actions (no timeout). Add a repo
secret `DATABASE_URL`; the workflow in
[`.github/workflows/etl.yml`](.github/workflows/etl.yml) runs `npm run etl`
daily and can be triggered manually.

> The Vercel cron (`/api/cron/etl`) is a light trigger/health hook; the heavy
> lifting is intentionally delegated to GitHub Actions.

## Testing

End-to-end UI tests use [Playwright](https://playwright.dev) (specs in `e2e/`).

```bash
npx playwright install chromium   # once
npm run test:e2e
```

The tests **mock every `/api/*` response and the MapLibre style** (`e2e/mocks.ts`),
so they are deterministic and need neither the database, the rate-limited
data.gov.my API, nor external map tiles. Playwright starts the dev server
automatically. Coverage includes layout, realtime markers/popups (incl. speed &
next stop), search + route preview from a stop (incl. per-direction shapes and
departure dedupe), the first-run guide, traffic chip, loading states, the search
clear button, geolocation, AR view, and responsive layout.

> Note: server-side logic that depends on the live DB/feeds (the ETA projection,
> KTMB route inference, cache timing) is **not** exercised by the mocked e2e
> suite — validate those against a populated database / live feed.

## API reference

| Endpoint | Description |
|---|---|
| `GET /api/agencies` | List all feeds (for UI filters) |
| `GET /api/search?q=&feed=` | Search routes + stops |
| `GET /api/routes/:feed/:routeId?shape=` | Route metadata, shape polyline, ordered stops, and approximate live **`flow`**. Optional `shape` selects a specific direction. |
| `GET /api/stops/:feed/:stopId` | Stop metadata, serving routes, scheduled departures (today's service) |
| `GET /api/stops/:feed/:stopId/eta` | Approximate live ETAs, projected **along the route shape** (`method: "route" \| "line"`, with `shapeId`) |
| `GET /api/stops/nearby?lat=&lon=&radius=&feed=` | Stops closest to a point, sorted by distance (bounding-box prefilter + exact haversine; each row carries `distM`). Powers "Stops near me". |
| `GET /api/journey?feed=&from=&to=` | Direct (no-transfer) trips serving both stops in order, with departure/arrival times and `durationMin` (today's service applied). Powers the journey planner. |
| `GET /api/community?feed=&vehicle=` · `POST /api/community {feed,vehicle,status}` | Read / add a vote for a crowd-sourced vehicle condition (tallies in Redis with a TTL). |
| `GET /api/vehicles?feed=` | Cached, decoded realtime positions (`vehicles`, `fetchedAt`, `serverNow`, `stale`) |
| `GET /api/vehicles/next-stop?feed=&lat=&lon=&routeId=&tripId=&bearing=&spd=` | Next stop + (possibly inferred) `route` `{ label, kind, inferred }` for one vehicle |

## Limitations

- data.gov.my currently exposes **vehicle positions only** — no trip updates or
  service alerts (promised for 2026) — so true live ETAs aren't available.
  Everything ETA/next-stop/traffic-related is an **approximation** computed from
  positions + the static shapes/stops, ignoring traffic and signalling.
- **KTMB** route/next-stop/type are **inferred** (its feed has no route/trip/shape
  linkage). Without a usable bearing the inferred **direction** can occasionally
  be wrong, distances/ETAs are slightly underestimated (straight lines between
  stations), and the route **line** can't be drawn (no shape).
- **Traffic status** is a rough flow estimate from live vehicle speeds, not a
  traffic provider.
- Stop departures are filtered to **today's service** via the GTFS `calendar`,
  with `calendar_dates` exceptions (public holidays / special days) applied on
  top — so holiday timetables are reflected when the feed provides them.
- **Headway (frequency) schedules** — metro/LRT feeds (e.g. Rapid Rail
  KL: LRT/MRT/Monorail) don't enumerate every trip in `stop_times`; they ship a
  `frequencies.txt` (a template trip + a headway per time window). The ETL loads
  it and the stop API expands it on the fly into concrete upcoming "next train"
  times, labelled as headway estimates. (Run `npm run db:push` after pulling, to
  create the new `frequencies` table, then re-run `npm run etl <feed>`.)
- Free Postgres storage is finite; `stop_times` (especially RapidKL) is the main
  consumer. Prune to active services if you hit limits.

## License / data attribution

Transport data © data.gov.my under the
[Public Sector Open Data terms](https://developer.data.gov.my/). Map tiles ©
OpenFreeMap / OpenStreetMap contributors.
