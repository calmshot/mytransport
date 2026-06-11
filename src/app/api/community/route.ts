import { NextRequest, NextResponse } from "next/server";
import { getFeed } from "@/lib/agencies";
import { getStatuses, voteStatus } from "@/lib/community";
import { isValidStatus } from "@/lib/communityStatus";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Community vehicle conditions (crowding / traffic / delay).
 *  GET  /api/community?feed=&vehicle=          → current vote tallies
 *  POST /api/community { feed, vehicle, status } → add a vote, returns tallies
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const feedKey = sp.get("feed");
  const vehicle = sp.get("vehicle");
  if (!feedKey || !getFeed(feedKey)) {
    return NextResponse.json({ error: "unknown feed" }, { status: 404 });
  }
  if (!vehicle) {
    return NextResponse.json({ error: "vehicle is required" }, { status: 400 });
  }
  const statuses = await getStatuses(feedKey, vehicle);
  return NextResponse.json(
    { feedKey, vehicleId: vehicle, statuses },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(req: NextRequest) {
  let body: { feed?: string; vehicle?: string; status?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }
  const { feed, vehicle, status } = body;
  if (!feed || !getFeed(feed)) {
    return NextResponse.json({ error: "unknown feed" }, { status: 404 });
  }
  if (!vehicle || !status || !isValidStatus(status)) {
    return NextResponse.json(
      { error: "vehicle and a valid status are required" },
      { status: 400 },
    );
  }
  const statuses = await voteStatus(feed, vehicle, status);
  return NextResponse.json({ feedKey: feed, vehicleId: vehicle, statuses });
}
