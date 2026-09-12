export const dynamic = "force-dynamic";

import { frameAt } from "@/app/api/archive-store";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";

// Per-stop delays for a trip as the GTFS-R TripUpdates feed had them at `?at=`, standing in for
// /api/gtfs/tripupdates. Same `{ updates }` shape, so the client's overlay is unchanged.
//
// The tram feed is archived whole (see scripts/archive-trams.ts), so this is a decode and a lookup. As
// with the positions endpoint it is TRAMS only: no trip updates are stored for trains or buses, and a
// trip of theirs simply comes back with no delays rather than with today's.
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
  // Reduced exactly as the live index reduces it (see gtfs/tripupdates/feed.ts): prefer the arrival
  // delay, fall back to departure, and keep an entry with no sequence as 0 rather than dropping it.
  const updates = (entity?.tripUpdate?.stopTimeUpdate ?? []).map((stop) => ({
    stopSequence: Number(stop.stopSequence ?? 0),
    delay: stop.arrival?.delay ?? stop.departure?.delay ?? null,
  }));
  return Response.json({ updates });
}
