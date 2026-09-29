export const dynamic = "force-dynamic";

import { getTramTrackerStopDirectory } from "@/app/api/tramtracker/ws3";

// Every stop in the TramTracker directory at ITS OWN coordinates, from the offline bridge blob
// (scripts/build-tram-stops.ts). The app otherwise only ever draws GTFS stops, so this is the one way to
// SEE where TramTracker thinks a stop is — which is the whole point of the debug overlay that consumes
// it: the offset between the two, and which pairs the matcher was unsure about.
export async function GET() {
  return Response.json(await getTramTrackerStopDirectory());
}
