import { NextRequest, NextResponse } from "next/server";
import { getVehicles } from "@/lib/realtime";
import { getFeed } from "@/lib/agencies";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/vehicles?feed=<feedKey>
 * Returns decoded, cached realtime vehicle positions for one feed.
 */
export async function GET(req: NextRequest) {
  const feedKey = req.nextUrl.searchParams.get("feed");
  if (!feedKey) {
    return NextResponse.json({ error: "missing ?feed" }, { status: 400 });
  }
  if (!getFeed(feedKey)) {
    return NextResponse.json({ error: "unknown feed" }, { status: 404 });
  }

  try {
    const result = await getVehicles(feedKey);
    // Include the server's "now" so the client can show the snapshot's true age
    // without being thrown off by client/server clock skew.
    return NextResponse.json(
      { ...result, serverNow: Date.now() },
      {
        headers: {
          // A tiny shared cache collapses simultaneous requests, but NO
          // stale-while-revalidate: swr would let the browser/CDN show an
          // already-expired (older) snapshot while revalidating, adding a
          // visible cycle of lag. The server-side Redis cache + global rate
          // limiter are the real defence against the upstream rate limit, so
          // each poll can safely fetch the freshest server snapshot.
          "Cache-Control": "public, max-age=5",
        },
      },
    );
  } catch (err) {
    return NextResponse.json(
      { error: (err as Error).message },
      { status: 502 },
    );
  }
}
