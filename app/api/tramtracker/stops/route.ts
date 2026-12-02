export const dynamic = "force-dynamic";

import { getTramTrackerStopDirectory } from "@/app/api/tramtracker/ws3";

// Every TramTracker stop at its own coordinates, from the offline bridge blob (build-tram-stops.ts),
// for the debug overlay that shows where TramTracker and GTFS disagree on a stop.
export async function GET() {
  return Response.json(await getTramTrackerStopDirectory());
}
