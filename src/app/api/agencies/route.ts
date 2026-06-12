import { NextResponse } from "next/server";
import { FEEDS } from "@/lib/agencies";

export const runtime = "nodejs";

/** GET /api/agencies — list all feeds (for UI filters). */
export async function GET() {
  return NextResponse.json({
    feeds: FEEDS.map((f) => ({
      feedKey: f.feedKey,
      name: f.name,
      operator: f.operator,
      region: f.region,
      type: f.type,
      hasRealtime: !!f.realtimeUrl,
      partialSchedule: !!f.partialSchedule,
    })),
  });
}
