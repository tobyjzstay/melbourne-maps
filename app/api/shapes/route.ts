export const dynamic = "force-dynamic";

import { statSync } from "node:fs";
import { DB_PATH } from "@/app/api/gtfs-data";
import { getShapeDetailData, getShapesData } from "@/app/api/util";

// The app's own shapes endpoint, split the way /api/stops is.
//
//   GET /api/shapes?feeds=0,2,400   → Shape[] — geometry and what it takes to draw it, per mode
//   GET /api/shapes?shape_id=a,b,c  → ShapeDetail[] — those shapes and their whole merged variant
//   GET /api/shapes?route_id=X      → ShapeDetail[] — every shape of that route
//
// The detail half is fetched BY ID. It used to be three whole-network payloads — `?meta=1` (4.66 MB
// decoded), `?reps=1`, and a /api/variants endpoint — all downloaded on every load so that the filter
// list and the first selection would be ready. Asked per shape, the same answers are a few hundred
// bytes, and a session that never selects anything pays nothing at all.
//
// Both halves are made REVALIDATABLE rather than cached outright. `no-cache` is not "don't cache" — it
// means "cache it, but ask me before reusing it", so a phone keeps the payload and each subsequent load
// costs one conditional request and a 304 with no body. It stays correct across a re-ingest because the
// validator changes whenever the data does.
//
// It mattered off-LAN: before the payload carried a validator at all it was re-sent in full on every
// load, measured at 20–56 seconds over a VPN on mobile data — long enough that the phone gives up and
// the map renders with no lines on it. The split halved what the first paint waits for; it did not
// change how often the bytes are re-fetched, which is what this does.
//
// Three things go into the validator, because three things move the payload:
//  · the GTFS store's size and mtime — the geometry and metadata are a pure function of it, so a
//    re-ingest (pnpm bootstrap) invalidates every cached copy;
//  · the Melbourne date — the per-pattern timetable behind a shape's `schedule` is built for the
//    current week's active services and re-derived daily, so leaving the date out would serve
//    yesterday's answer to anything holding a cached copy.
//  · PAYLOAD_VERSION — the shape of the response, which changes with our code rather than with the data.
//    Without it, a client holding a copy from before a serialisation change (coordinate precision, a new
//    field) revalidates against an unchanged store and gets a 304, so it keeps the old payload forever.
//    Server-side caching has the same hazard and solves it the same way, with the version in the cache
//    key — keep this in step with getShapesData's `shapes:split:vN`.
//
// Weak (`W/`) because the bytes are not guaranteed octet-identical for a given validator — gzip output
// can vary — and we only need semantic equivalence.
// v2: the payload keys are words (geometries / shapeIndex / metadata / schedules / validity).
// v3: `?meta=1` and `?reps=1` are gone; the detail half is fetched by shape_id / route_id.
const PAYLOAD_VERSION = "v3";

function shapesTag(scope: string): string | null {
  try {
    const { size, mtimeMs } = statSync(DB_PATH);
    const melbourneDate = new Date().toLocaleDateString("en-CA", {
      timeZone: "Australia/Melbourne",
    });
    return `W/"shapes-${PAYLOAD_VERSION}-${scope}-${size}-${Math.floor(mtimeMs)}-${melbourneDate}"`;
  } catch {
    // No store to stat means no honest validator, so serve unconditionally rather than risk a client
    // holding a stale copy against a tag we invented.
    return null;
  }
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  // By id or by route: a bounded answer about named shapes, not a validator-worth of the whole network.
  if (searchParams.has("shape_id") || searchParams.has("route_id"))
    return getShapeDetailData(request);
  // The scope is part of the validator, or a client that asked for one half — or one set of feeds —
  // could be handed a 304 against its cached copy of the other.
  const feeds =
    searchParams
      .get("feeds")
      ?.split(",")
      .map((feed) => feed.trim())
      .filter(Boolean)
      .sort()
      .join(".") ?? "all";
  const tag = shapesTag(feeds);
  if (tag) {
    // If-None-Match is a comma-separated list and may carry the tag verbatim; compare against each
    // entry rather than the raw header, so a client sending more than one candidate still matches.
    const offered = (request.headers.get("if-none-match") ?? "")
      .split(",")
      .map((candidate) => candidate.trim());
    if (offered.includes(tag))
      return new Response(null, {
        status: 304,
        headers: { ETag: tag, "Cache-Control": "no-cache" },
      });
  }
  const response = await getShapesData(request);
  if (!tag) return response;
  // Re-wrap rather than mutate: the body streams straight through, so adding the headers costs nothing
  // and never buffers the payload here.
  const revalidatable = new Response(response.body, response);
  revalidatable.headers.set("ETag", tag);
  revalidatable.headers.set("Cache-Control", "no-cache");
  return revalidatable;
}
