export const dynamic = "force-dynamic";

import { getTramStopNames } from "@/app/api/tramtracker/ws3";

// GTFS stop_id → TramTracker stop name for every mapped tram stop, so the map can label tram stops
// with their TramTracker name (e.g. "St Georges Rd & Miller St") by default instead of the GTFS
// "A/B #n" form. Static (built from the offline bridge + stop-info blob), served as a plain object.
export async function GET() {
  return Response.json(await getTramStopNames());
}
