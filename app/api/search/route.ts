export const dynamic = "force-dynamic";

import type { SearchKind } from "@/types/search";
import { gzipJson } from "@/app/api/util";
import { getTimestamp } from "@/app/lib/timestamp";
import { search } from "./index";

/**
 * Page size per kind; the rest is reachable by `offset`. The ordering is total (ends on a stable
 * key), so page 2 can neither repeat nor skip a row from page 1.
 *
 * Per kind because a route hit carries its variants: measured first page, stop 100 → 2.4-8.1 KB,
 * route 50 → ~25 KB (100 was 39-50 KB).
 *
 * Vehicles are not paged: the set changes with every snapshot, so an offset drifts, and the client
 * merges the fleet roster into the same list. The fleet is under two thousand (12.3 KB worst query).
 */
const LIMITS: Record<string, number> = {
  route: 50,
  stop: 100,
  vehicle: Number.POSITIVE_INFINITY,
};
const MAX_LIMIT = 500;

const KINDS = new Set<string>(["route", "stop", "vehicle"]);

//   GET /api/search?q=moreland&kind=route        → routes (with the destinations that matched)
//   GET /api/search?q=flinders&kind=stop         → rail stations, then stops
//   GET /api/search?q=z3&kind=vehicle            → live vehicles, and fleet numbers that are not
//   GET /api/search?q=…&kind=…&offset=100       → the next page (see LIMITS)
//   GET /api/search?q=…&kind=…&limit=50          → a different page size, capped at MAX_LIMIT
//
// One kind per request: the results list never interleaves them.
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
      : (LIMITS[kindParam] ?? MAX_LIMIT);

  const offsetParam = Number(searchParams.get("offset"));
  const offset =
    Number.isFinite(offsetParam) && offsetParam > 0
      ? Math.floor(offsetParam)
      : 0;
  const result = await search(query, kindParam as SearchKind, limit, offset);
  console.info(
    getTimestamp(),
    request.method,
    200,
    request.url,
    `(${result.hits.length} of ${result.total} hits${offset ? ` from ${offset}` : ""})`,
  );
  return gzipJson(result);
}
