import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { stops } from "@/lib/db/schema";
import { getFeed } from "@/lib/agencies";
import { and, eq, gte, isNotNull, lte } from "drizzle-orm";
import { haversine, toRad } from "@/lib/geo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/stops/nearby?lat=<n>&lon=<n>&radius=<m>&feed=<optionalFeedKey>&limit=12
 *
 * Returns stops closest to a point, sorted by distance. Uses a lat/lon bounding
 * box prefilter (leveraging the stops_geo_idx) then refines + sorts with an
 * exact haversine distance. Result shape mirrors /api/search stop rows, with an
 * added `distM`, so the client can feed them straight into openStop().
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const lat = Number(sp.get("lat"));
  const lon = Number(sp.get("lon"));
  const feedKey = sp.get("feed");
  const radius = Math.min(Math.max(Number(sp.get("radius")) || 1500, 100), 5000);
  const limit = Math.min(Number(sp.get("limit") ?? 12) || 12, 30);

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return NextResponse.json(
      { error: "lat and lon are required" },
      { status: 400 },
    );
  }
  if (feedKey && !getFeed(feedKey)) {
    return NextResponse.json({ error: "unknown feed" }, { status: 404 });
  }

  // Bounding box ~radius metres around the point. Widen latitude a touch so the
  // box never clips stops just inside the circle near its corners.
  const dLat = radius / 111_320;
  const dLon = radius / (111_320 * Math.cos(toRad(lat)) || 1);

  const rows = await db
    .select({
      feedKey: stops.feedKey,
      stopId: stops.stopId,
      name: stops.name,
      lat: stops.lat,
      lon: stops.lon,
    })
    .from(stops)
    .where(
      and(
        feedKey ? eq(stops.feedKey, feedKey) : undefined,
        isNotNull(stops.lat),
        isNotNull(stops.lon),
        gte(stops.lat, lat - dLat),
        lte(stops.lat, lat + dLat),
        gte(stops.lon, lon - dLon),
        lte(stops.lon, lon + dLon),
      ),
    )
    .limit(400);

  const nearby = rows
    .map((s) => ({
      ...s,
      feedName: getFeed(s.feedKey)?.name ?? s.feedKey,
      distM: Math.round(haversine(lat, lon, s.lat!, s.lon!)),
    }))
    .filter((s) => s.distM <= radius)
    .sort((a, b) => a.distM - b.distM)
    .slice(0, limit);

  return NextResponse.json({ stops: nearby });
}
