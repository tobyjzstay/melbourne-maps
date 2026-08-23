export const dynamic = "force-dynamic";

import { getPlatformDirections } from "@/app/api/util";

// Dominant travel direction (GTFS direction_id 0/1, or null when ambiguous) per platform stop — for the
// station Platforms list's Inbound/Outbound chip. `stop_ids` is a comma-separated list of platform ids.
export async function GET(request: Request) {
  const ids = (new URL(request.url).searchParams.get("stop_ids") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return Response.json(getPlatformDirections(ids));
}
