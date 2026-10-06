export const dynamic = "force-dynamic";

import type { SearchKind } from "@/types/search";
import { gzipJson } from "@/app/api/util";
import { getTimestamp } from "@/app/lib/timestamp";
import { search } from "./index";

/**
 * Page size — how many hits one request answers with, the rest reachable by `offset`.
 *
 * A page rather than a cap, because a cap could only ever be a guess at how far someone might
 * scroll. The ordering is total (the sort ends on a stable key), so paging a query is consistent:
 * page 2 can neither repeat nor skip a row from page 1.
 *
 * Per kind, because a hit costs forty times more in one than another — a route carries its variants
 * (which is what makes opening its row free) where a stop is a single record. Measured first page:
 *
 *   stop     100    2.4-8.1 KB
 *   route     50     ~25 KB      (100 was 39-50 KB, and no realistic query returns 50 routes)
 *
 * Either is several screens of a ten-row dropdown, so the smaller route page costs nothing in feel.
 *
 * Vehicles are NOT paged. Their set is live — it changes with every snapshot, so an offset into it
 * means something different a few seconds later — and the client merges the fleet roster into that
 * same list, so paging one half would make the other half's ordering a lie. The whole live fleet is
 * under two thousand and the heaviest query is 12.3 KB, so there is nothing to page for.
 */
const LIMITS: Record<string, number> = {
  route: 50,
  stop: 100,
  vehicle: Number.POSITIVE_INFINITY,
};
const MAX_LIMIT = 500;

const KINDS = new Set<string>(["route", "stop", "vehicle"]);

// The app's own search endpoint.
//
//   GET /api/search?q=moreland&kind=route        → routes (with the destinations that matched)
//   GET /api/search?q=flinders&kind=stop         → rail stations, then stops
//   GET /api/search?q=z3&kind=vehicle            → live vehicles, and fleet numbers that are not
//   GET /api/search?q=…&kind=…&offset=100       → the next page (see LIMITS)
//   GET /api/search?q=…&kind=…&limit=50          → a different page size, capped at MAX_LIMIT
//
// `kind` mirrors the search bar's category dropdown — one group per request, because the results list
// never interleaves them.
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
