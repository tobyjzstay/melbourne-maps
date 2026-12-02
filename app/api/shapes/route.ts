export const dynamic = "force-dynamic";

import { statSync } from "node:fs";
import { DB_PATH } from "@/app/api/gtfs-data";
import { getShapeDetailData, getShapesData } from "@/app/api/util";

//   GET /api/shapes?feeds=0,2,400   → Shape[] — geometry and what it takes to draw it, per mode
//   GET /api/shapes?shape_id=a,b,c  → ShapeDetail[] — those shapes and their whole merged variant
//   GET /api/shapes?route_id=X      → ShapeDetail[] — every shape of that route
//
// The detail half is fetched by id: a few hundred bytes per shape, instead of whole-network payloads
// (4.66 MB for the old `?meta=1`) downloaded on every load.
//
// The whole-network half is revalidatable (`no-cache` + ETag), so a phone keeps it and each load costs
// a 304. Without a validator it was re-sent every load: 20–56 s over a VPN on mobile data, long enough
// that the map rendered with no lines. The validator covers what moves the payload:
//  · the GTFS store's size and mtime, so a re-ingest (pnpm bootstrap) invalidates every copy;
//  · the Melbourne date, since a shape's `schedule` is rebuilt daily for the week's active services;
//  · PAYLOAD_VERSION, the response format. Bump it when serialisation changes (coordinate precision,
//    a new field), or old clients get a 304 forever; keep it in step with getShapesData's
//    `shapes:split:vN`. History in git log.
// Weak (`W/`) because gzip output can vary; only semantic equivalence is needed.
const PAYLOAD_VERSION = "v3";

function shapesTag(scope: string): string | null {
  try {
    const { size, mtimeMs } = statSync(DB_PATH);
    const melbourneDate = new Date().toLocaleDateString("en-CA", {
      timeZone: "Australia/Melbourne",
    });
    return `W/"shapes-${PAYLOAD_VERSION}-${scope}-${size}-${Math.floor(mtimeMs)}-${melbourneDate}"`;
  } catch {
    // No store to stat means no honest validator, so serve unconditionally.
    return null;
  }
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  if (searchParams.has("shape_id") || searchParams.has("route_id"))
    return getShapeDetailData(request);
  // The scope is part of the validator, or a client could get a 304 against another feed set's copy.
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
    // If-None-Match is a comma-separated list, so a client sending several candidates still matches.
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
  // Re-wrap rather than mutate, so the body streams straight through without buffering here.
  const revalidatable = new Response(response.body, response);
  revalidatable.headers.set("ETag", tag);
  revalidatable.headers.set("Cache-Control", "no-cache");
  return revalidatable;
}
