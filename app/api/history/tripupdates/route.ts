export const dynamic = "force-dynamic";

import { frameAt } from "@/app/api/archive-store";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";

// Per-stop delays for a trip as the GTFS-R TripUpdates feed had them at `?at=`, standing in for
// /api/gtfs/tripupdates. Trams only: no trip updates are archived for trains or buses, so their trips
// come back with no delays rather than today's.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const at = Number(params.get("at"));
  const tripId = params.get("trip_id");
  if (!Number.isFinite(at) || !tripId) return Response.json({ updates: [] });

  const frame = frameAt("tram-tu", at);
  if (!frame) return Response.json({ updates: [] });
  let feed: transit_realtime.IFeedMessage;
  try {
    feed = transit_realtime.FeedMessage.decode(frame.body);
  } catch {
    return Response.json({ updates: [] });
  }
  const entity = (feed.entity ?? []).find(
    (candidate) => candidate.tripUpdate?.trip?.tripId === tripId,
  );
  // Reduced as the live index does (gtfs/tripupdates/feed.ts): arrival delay, else departure; a
  // missing sequence becomes 0 rather than dropping the entry.
  const updates = (entity?.tripUpdate?.stopTimeUpdate ?? []).map((stop) => ({
    stopSequence: Number(stop.stopSequence ?? 0),
    delay: stop.arrival?.delay ?? stop.departure?.delay ?? null,
  }));
  return Response.json({ updates });
}
