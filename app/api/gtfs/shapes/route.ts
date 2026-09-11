export const dynamic = "force-dynamic";

import { statSync } from "node:fs";
import { DB_PATH } from "@/app/api/gtfs-data";
import {
  getAllShapesData,
  getMainShapesData,
  getShapeByIdData,
  getShapesByIdsData,
} from "@/app/api/util";

// The main-shapes payload is 8 MB gzipped (33 MB of JSON, 2.17 million coordinates), and it was being
// re-sent in full on every page load because nothing here set a validator. On a LAN that costs
// milliseconds and goes unnoticed; over a VPN on mobile data it was measured at 20–56 seconds, which is
// long enough that the phone gives up and the map renders with no lines on it.
//
// So the response is made REVALIDATABLE rather than cached outright. `no-cache` is not "don't cache" —
// it means "cache it, but ask me before reusing it", so the phone keeps the 8 MB and each subsequent load
// costs one conditional request and a 304 with no body. It stays correct across a re-ingest because the
// validator changes whenever the data does.
//
// Three things go into that validator, because three things move the payload:
//  · the GTFS store's size and mtime — the geometry and metadata are a pure function of it, so a
//    re-ingest (pnpm bootstrap) invalidates every cached copy;
//  · the Melbourne date — `p`, the per-pattern timetable, is built for the current week's active
//    services, so getMainShapesData already re-derives it daily under a date-keyed cache key. Leaving
//    the date out would serve yesterday's timetable to anything holding a cached copy.
//  · PAYLOAD_VERSION — the shape of the response, which changes with our code rather than with the data.
//    Without it, a client holding a copy from before a serialisation change (coordinate precision, a new
//    field) revalidates against an unchanged store and gets a 304, so it keeps the old payload forever.
//    Server-side caching has the same hazard and solves it the same way, with the version in the cache
//    key — keep this in step with getMainShapesData's `shapes:main:vN`.
//
// Weak (`W/`) because the bytes are not guaranteed octet-identical for a given validator — gzip output
// can vary — and we only need semantic equivalence.
const PAYLOAD_VERSION = "v17";

function mainShapesTag(scope: string): string | null {
  try {
    const { size, mtimeMs } = statSync(DB_PATH);
    const melbourneDate = new Date().toLocaleDateString("en-CA", {
      timeZone: "Australia/Melbourne",
    });
    return `W/"main-${PAYLOAD_VERSION}-${scope}-${size}-${Math.floor(mtimeMs)}-${melbourneDate}"`;
  } catch {
    // No store to stat means no honest validator, so serve unconditionally rather than risk a client
    // holding a stale copy against a tag we invented.
    return null;
  }
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  if (searchParams.get("main_only") === "true") {
    // Which feeds' geometry to include, and whether the metadata is wanted with it. Absent `feeds` means
    // every feed, which is what any other consumer still gets.
    const feedsParam = searchParams.get("feeds");
    const feeds = feedsParam
      ? feedsParam
          .split(",")
          .map((feed) => feed.trim())
          .filter(Boolean)
      : undefined;
    const geometryOnly = searchParams.get("geometry") === "1";
    // The scope is part of the validator, or a client that asked for one set of feeds could be handed a
    // 304 against a cached response for another.
    const scope = `${feeds ? [...feeds].sort().join(".") : "all"}-${geometryOnly ? "geom" : "full"}`;
    const tag = mainShapesTag(scope);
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
    const response = await getMainShapesData({ feeds, geometryOnly });
    if (!tag) return response;
    // Re-wrap rather than mutate: the body streams straight through, so adding the headers costs
    // nothing and never buffers the 8 MB here.
    const revalidatable = new Response(response.body, response);
    revalidatable.headers.set("ETag", tag);
    revalidatable.headers.set("Cache-Control", "no-cache");
    return revalidatable;
  }
  const shapeId = searchParams.get("shape_id");
  if (shapeId) return getShapeByIdData(decodeURIComponent(shapeId));
  return getAllShapesData();
}

// Batch geometry lookup for many shape_ids (live vehicles' variants). POST so a
// few hundred ids don't blow past URL-length limits as a GET.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    shape_ids?: unknown;
  } | null;
  const ids = Array.isArray(body?.shape_ids)
    ? body.shape_ids.filter(
        (x): x is string => typeof x === "string" && x.length > 0,
      )
    : [];
  return getShapesByIdsData(ids);
}
