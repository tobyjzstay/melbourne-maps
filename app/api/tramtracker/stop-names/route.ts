export const dynamic = "force-dynamic";

import { getTramStopNames } from "@/app/api/tramtracker/ws3";

// GTFS stop_id → TramTracker stop name for every mapped tram stop, so tram stops are labelled like
// "St Georges Rd & Miller St" instead of GTFS's "A/B #n". Static, from the offline bridge +
// stop-info blob.
export async function GET() {
  return Response.json(await getTramStopNames());
}
