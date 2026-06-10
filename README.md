# MY Transit Live

**Live: https://mytransport-live.vercel.app**

Search Malaysia's public transport (KTMB rail, Prasarana LRT/MRT/Monorail/Bus,
BAS.MY stage buses) and track buses and trains in **real time** on a map — tap a
vehicle to see its route — plus an **AR camera view** that overlays nearby
vehicles by compass bearing and distance within a selectable radius.

Powered entirely by the free [data.gov.my Open API](https://developer.data.gov.my/)
GTFS (static schedules) and GTFS-Realtime (live vehicle positions) feeds.
Designed to deploy on **free tiers** (Vercel + Neon/Supabase + Upstash).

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
  it ~30s. A global token bucket guarantees we never exceed 4 req/min upstream;
  if we're throttled we serve a slightly stale snapshot. On-demand polling means
  we only ever fetch the feed the user is currently viewing.
- **GTFS static** (a ZIP of CSVs, large for RapidKL) is pre-loaded into Postgres
  once a day by an ETL job. Search, route shapes, stops, and schedules are all
  served from Postgres.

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

## Feeds

All data.gov.my feeds are registered in [`src/lib/agencies.ts`](src/lib/agencies.ts):
KTMB, Prasarana (rapid-rail-kl, rapid-bus-kl, rapid-bus-mrtfeeder,
rapid-bus-penang, rapid-bus-kuantan) and BAS.MY (Kangar, Alor Setar, Kota Bharu,
Kuala Terengganu, Ipoh, Seremban A/B, Melaka, Johor Bahru, Kuching).

Notes baked into the registry:
- `prasarana-rapid-rail-kl` has schedules but **no stable realtime feed** yet —
  the UI shows it as "schedule only".
- Penang realtime trip IDs are prefixed; Penang/Kuantan may have unmatched
  trip/route IDs (legacy operator systems). Treated as best-effort.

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
automatically. Coverage includes:

- **Layout** — header, search input, map init (zoom + geolocate controls),
  feed dropdown grouped by operator, default active feed.
- **Realtime** — one marker per vehicle, bus vs rail icon styling, live count,
  feed switching, marker popups, "schedule only" feeds, and the "cached" badge
  only appearing when data is genuinely >60s old.
- **Search** — min-length debounce, route/stop results, clicking a result sets
  the active feed and requests detail, clicking a stop shows its upcoming
  scheduled departures, clearing the query.
- **Geolocation** — locate-me control present and auto-snap on load.
- **AR view** — opens a camera dialog, lists nearby vehicles within the chosen
  radius (compass-fallback path), and closes again.
- **Responsive** — across mobile/tablet/desktop viewports: no horizontal
  overflow in any state, and the map stays visibly sized (on mobile the map sits
  on top with the scrollable panel below; side-by-side on desktop).

## API reference

| Endpoint | Description |
|---|---|
| `GET /api/agencies` | List all feeds (for UI filters) |
| `GET /api/search?q=&feed=` | Search routes + stops |
| `GET /api/routes/:feed/:routeId` | Route metadata, shape polyline, ordered stops |
| `GET /api/stops/:feed/:stopId` | Stop metadata, serving routes, scheduled departures |
| `GET /api/stops/:feed/:stopId/eta` | Approximate live ETAs from nearby vehicle positions |
| `GET /api/vehicles?feed=` | Cached, decoded realtime vehicle positions |

## Limitations

- data.gov.my currently exposes **vehicle positions only** — no trip updates or
  service alerts (promised by them for 2026), so true live ETAs aren't
  available. Clicking a stop shows scheduled arrivals (with a live countdown)
  plus an **approximate** live ETA estimated from nearby approaching vehicles
  by distance **along the route shape** (vehicle snapped to the polyline, then
  remaining distance ÷ speed — ignores traffic; straight-line fallback when a
  route has no shape data).
- Stop departures are filtered to **today's service** via the GTFS `calendar`
  (weekday + date range, Malaysia time). GTFS `calendar_dates` exceptions
  (public holidays / special days) are **not yet loaded**, so holiday
  adjustments aren't reflected; feeds with no/expired calendar fall back to
  showing all scheduled times.
- Free Postgres storage is finite; `stop_times` (especially RapidKL) is the main
  consumer. Prune to active services if you hit limits.

## License / data attribution

Transport data © data.gov.my under the
[Public Sector Open Data terms](https://developer.data.gov.my/). Map tiles ©
OpenFreeMap / OpenStreetMap contributors.
