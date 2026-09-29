export const dynamic = "force-dynamic";

import { getTramTrackerStopNos } from "@/app/api/tramtracker/ws3";

// The TramTracker StopNo(s) bridged to a GTFS stop_id (>1 for a 2:1 mapping, empty
// when unmapped). Debug aid.
export async function GET(request: Request) {
  const stopId = new URL(request.url).searchParams.get("stop_id");
  if (!stopId) return Response.json({ stopNos: [] });
  return Response.json({ stopNos: await getTramTrackerStopNos(stopId) });
}
