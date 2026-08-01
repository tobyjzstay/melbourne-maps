export const dynamic = "force-dynamic";

import { getTripStopDelays } from "./feed";

// Real-time per-stop delays for a live trip (GTFS-R TripUpdates). The client
// overlays these onto the selected vehicle's stop timeline as estimated times.
export async function GET(request: Request) {
  const tripId = new URL(request.url).searchParams.get("trip_id");
  if (!tripId) return Response.json({ updates: [] });
  const updates = await getTripStopDelays(tripId);
  return Response.json({ updates });
}
