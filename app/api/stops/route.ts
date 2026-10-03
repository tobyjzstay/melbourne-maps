export const dynamic = "force-dynamic";

import { getStopRecords, getStopsData } from "@/app/api/util";
import {
  resolveConnections,
  ttStopForGtfsStopId,
} from "@/app/api/tramtracker/ws3";

// The app's own stops endpoint.
//
//   GET /api/stops                → every stop the map draws and search matches on (see getStopsData)
//   GET /api/stops?stop_id=11215  → everything about those stops, TramTracker's record included
//
// The detail half is assembled HERE rather than in util: TramTracker's client imports util, so util
// cannot import it back. Comma-separated ids are accepted; unknown ids are simply absent.
export async function GET(request: Request) {
  const idParam = new URL(request.url).searchParams.get("stop_id");
  if (idParam == null) return getStopsData(request);

  const ids = idParam
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  const records = getStopRecords(ids);
  // TramTracker's own record of the stop — facilities, fare zone, connections — merged across the
  // StopNo(s) behind it. Null for every stop no tram serves, which is most of them.
  const detailed = await Promise.all(
    records.map(async (stop) => {
      const tramTracker = await ttStopForGtfsStopId(stop.id);
      // Resolved here rather than left to the client: turning "109,11,12,48" into route_ids needs the
      // route tables, which the server already holds. The raw strings travel on `tramTracker` for
      // anything that wants TramTracker's own words.
      return {
        ...stop,
        tramTracker,
        connections: resolveConnections(tramTracker),
      };
    }),
  );
  return Response.json(detailed);
}
