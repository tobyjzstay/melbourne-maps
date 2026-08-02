export const dynamic = "force-dynamic";

import { getTramTrackerStopNo } from "@/app/api/tramtracker";

// The TramTracker StopNo bridged to a GTFS stop_id (null when unmapped). Debug aid.
export async function GET(request: Request) {
  const stopId = new URL(request.url).searchParams.get("stop_id");
  if (!stopId) return Response.json({ stopNo: null });
  return Response.json({ stopNo: await getTramTrackerStopNo(stopId) });
}
