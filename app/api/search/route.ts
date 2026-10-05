export const dynamic = "force-dynamic";

import type { SearchKind } from "@/types/search";
import { gzipJson } from "@/app/api/util";
import { getTimestamp } from "@/app/lib/timestamp";
import { search } from "./index";

// How many hits one query answers with. The dropdown scrolls rather than paginating, so this is a
// safety rail on the response size, not a page size — a two-letter query can match thousands of stops,
// and nobody scrolls past the first screen of them.
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;

const KINDS = new Set<string>(["route", "stop"]);

// The app's own search endpoint.
//
//   GET /api/search?q=moreland&kind=route        → routes (with the destinations that matched)
//   GET /api/search?q=flinders&kind=stop         → rail stations, then stops
//   GET /api/search?q=…&kind=…&limit=50          → a larger page, capped at MAX_LIMIT
//
// `kind` mirrors the search bar's category dropdown — one group per request, because the results list
// never interleaves them. Vehicles have no kind here: they are matched on the client against the
// realtime poll and the static fleet roster (see app/api/search/index.ts).
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const query = searchParams.get("q") ?? "";
  const kindParam = searchParams.get("kind") ?? "route";
  if (!KINDS.has(kindParam)) {
    console.warn(getTimestamp(), request.method, 400, request.url);
    return Response.json(
      { error: `unknown kind "${kindParam}"` },
      { status: 400 },
    );
  }
  const limitParam = Number(searchParams.get("limit"));
  const limit =
    Number.isFinite(limitParam) && limitParam > 0
      ? Math.min(Math.floor(limitParam), MAX_LIMIT)
      : DEFAULT_LIMIT;

  const result = search(query, kindParam as SearchKind, limit);
  console.info(
    getTimestamp(),
    request.method,
    200,
    request.url,
    `(${result.hits.length} hits${result.truncated ? ", truncated" : ""})`,
  );
  return gzipJson(result);
}
