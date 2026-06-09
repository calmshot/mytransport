import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { routes, stops } from "@/lib/db/schema";
import { getFeed } from "@/lib/agencies";
import { and, eq, ilike, or } from "drizzle-orm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/search?q=<text>&feed=<optionalFeedKey>&limit=20
 * Searches routes (short/long name) and stops (name) across all feeds, or one
 * feed if `feed` is provided.
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const q = (sp.get("q") ?? "").trim();
  const feedKey = sp.get("feed");
  const limit = Math.min(Number(sp.get("limit") ?? 20) || 20, 50);

  if (q.length < 2) {
    return NextResponse.json({ routes: [], stops: [] });
  }
  if (feedKey && !getFeed(feedKey)) {
    return NextResponse.json({ error: "unknown feed" }, { status: 404 });
  }

  const like = `%${q}%`;
  const feedFilter = feedKey ? eq(routes.feedKey, feedKey) : undefined;
  const stopFeedFilter = feedKey ? eq(stops.feedKey, feedKey) : undefined;

  const routeRows = await db
    .select({
      feedKey: routes.feedKey,
      routeId: routes.routeId,
      shortName: routes.shortName,
      longName: routes.longName,
      type: routes.type,
    })
    .from(routes)
    .where(
      and(
        or(ilike(routes.shortName, like), ilike(routes.longName, like)),
        feedFilter,
      ),
    )
    .limit(limit);

  const stopRows = await db
    .select({
      feedKey: stops.feedKey,
      stopId: stops.stopId,
      name: stops.name,
      lat: stops.lat,
      lon: stops.lon,
    })
    .from(stops)
    .where(and(ilike(stops.name, like), stopFeedFilter))
    .limit(limit);

  return NextResponse.json({
    routes: routeRows.map((r) => ({
      ...r,
      feedName: getFeed(r.feedKey)?.name ?? r.feedKey,
    })),
    stops: stopRows.map((s) => ({
      ...s,
      feedName: getFeed(s.feedKey)?.name ?? s.feedKey,
    })),
  });
}
