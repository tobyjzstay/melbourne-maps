export const dynamic = "force-dynamic";

import { getTramTrackerStopConnections } from "@/app/api/tramtracker";

// Connecting services (tram/bus route numbers + interchange station names) at a GTFS
// stop, from the offline TramTracker stop-info blob. Empty arrays when unmapped.
export async function GET(request: Request) {
  const stopId = new URL(request.url).searchParams.get("stop_id");
  if (!stopId) return Response.json({ trams: [], trains: [], buses: [] });
  return Response.json(await getTramTrackerStopConnections(stopId));
}
