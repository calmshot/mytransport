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
          // Allow CDN/browser to reuse for a few seconds; server cache is the
          // primary defence against the upstream rate limit.
          "Cache-Control": "public, max-age=10, stale-while-revalidate=20",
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
