export const dynamic = "force-dynamic";

import { droppedShapeStops, droppedTripStops } from "@/app/api/gtfs-layers";
import { getStopTimeData, getVariantStops } from "@/app/api/util";

export async function GET(request: Request) {
  // `shapes` (comma-separated) → the union of a merged variant's stops; else one trip's stop_times.
  const shapes = new URL(request.url).searchParams.get("shapes");
  if (shapes) {
    const ids = shapes.split(",").filter(Boolean);
    const live = getVariantStops(ids);
    // A shape the CURRENT feed no longer draws has no stop_times here, so the timeline would lay out
    // nothing. The layered store keeps the journey behind every trip of every kept feed, so its stops
    // come from there instead — the one reason an archived variant can show a timeline at all.
    //
    // All or nothing per request, deliberately: a variant's shapes are either the live feed's or an
    // archived layer's, never a mixture, and merging two stores' sequences into one timeline would
    // interleave two versions of the same route.
    const stops = live.length > 0 ? live : droppedShapeStops(ids);
    return new Response(JSON.stringify(stops), {
      headers: { "Content-Type": "application/json" },
    });
  }
  // A single trip. The live store answers for anything the current feed still runs; an archived trip has
  // no stop_times there, so its journey is read from the layered store instead. Checked by result rather
  // than by asking twice: an empty answer IS the signal that this feed has never heard of the trip.
  const live = await getStopTimeData(request);
  const body = await live.clone().text();
  if (body !== "[]") return live;
  const tripId = new URL(request.url).searchParams.get("trip_id");
  return new Response(JSON.stringify(tripId ? droppedTripStops(tripId) : []), {
    headers: { "Content-Type": "application/json" },
  });
}
