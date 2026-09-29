export const dynamic = "force-dynamic";

import { getUnmappedTramStops } from "@/app/api/tramtracker/ws3";

// The stops TramTracker serves that the bridge has no GTFS id for, with the detail needed to find and
// draw one: StopNo, flag number, name and TramTracker's own coordinate. Static (built from the offline
// bridge + stop-info blob). Small — a handful of stops — and fetched once at startup by the search index.
export async function GET() {
  return Response.json(await getUnmappedTramStops());
}
