import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Static GTFS loading is slow; allow up to the platform max.
export const maxDuration = 60;

/**
 * GET /api/cron/etl
 *
 * Lightweight trigger meant to be called by a scheduler (Vercel Cron / GitHub
 * Actions). Because loading ALL feeds far exceeds serverless time limits and
 * the 4 req/min static rate limit, the recommended production setup is to run
 * the full ETL from GitHub Actions (`npm run etl`) which has no timeout.
 *
 * This endpoint exists so a single feed can be refreshed on demand, and to
 * document the intended cron contract. Protect it with CRON_SECRET.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get("authorization");
  const provided = req.nextUrl.searchParams.get("secret");
  if (secret && auth !== `Bearer ${secret}` && provided !== secret) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  return NextResponse.json({
    ok: true,
    message:
      "Run the full ETL via GitHub Actions (`npm run etl`). See README. " +
      "Per-feed on-demand loading inside serverless functions is discouraged " +
      "due to the 60s limit and the 4 req/min static rate limit.",
  });
}
