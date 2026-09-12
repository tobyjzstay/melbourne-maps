export const dynamic = "force-dynamic";

import { frameAt } from "@/app/api/archive-store";
import { serializeForClient } from "@/app/api/gtfs/vehiclepositions/feed";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";

// The GTFS-R vehicle positions as they were at `?at=<epoch ms>`, from the archive.
//
// Stands in for /api/gtfs/vehiclepositions while the picker holds an instant, and answers in exactly the
// same shape — same serialiser, so the client's parse, its Long-unwrapping and its bearing handling are
// the ones it already uses. The poll swaps its URL and nothing else changes.
//
// TRAMS ONLY. archive-trams.ts captures the tram feeds; there is no stored history for the train or bus
// ones, so a historical map has no trains or buses on it. Not a failure to report — an empty entity list
// would be indistinguishable from a moment when nothing was running, which is why this says so here.
export async function GET(request: Request) {
  const at = Number(new URL(request.url).searchParams.get("at"));
  if (!Number.isFinite(at))
    return Response.json({ error: "at must be epoch ms" }, { status: 400 });

  const frame = frameAt("tram-vp", at);
  if (!frame)
    // An instant the archive doesn't cover, or one where the feed itself was down (PTV's tram-vp
    // returns 500 for long stretches). Either way we hold no positions for it — an empty feed, not an
    // error, so the map simply draws nothing from this source and the sweep still supplies its trams.
    return new Response(JSON.stringify({ header: {}, entity: [] }), {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    });

  let feed: transit_realtime.IFeedMessage;
  try {
    feed = transit_realtime.FeedMessage.decode(frame.body);
  } catch {
    return new Response(JSON.stringify({ header: {}, entity: [] }), {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    });
  }
  return new Response(serializeForClient(feed), {
    headers: {
      "Content-Type": "application/json",
      // The archive never changes, so a snapshot for a given instant is permanently valid.
      "Cache-Control": "private, max-age=3600",
    },
  });
}
