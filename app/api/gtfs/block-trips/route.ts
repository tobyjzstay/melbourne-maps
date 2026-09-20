export const dynamic = "force-dynamic";

import { getBlockTrips } from "@/app/api/util";
import { requestedAt } from "@/app/api/debug-time";

export async function GET(request: Request) {
  // `trip_id` identifies the selected vehicle's current trip; its GTFS block (block_id) chains the
  // other services that vehicle runs today. Non-train / live-only trips have no block → [].
  const tripId = new URL(request.url).searchParams.get("trip_id");
  const json = (v: unknown) =>
    new Response(JSON.stringify(v), {
      headers: { "Content-Type": "application/json" },
    });
  if (!tripId) return json([]);
  return json(getBlockTrips(tripId, { now: requestedAt(request) }));
}
