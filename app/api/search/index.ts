import { registerCache } from "@/app/api/memory-report";
import { onFeedChange } from "@/app/api/db";
import type { RouteId } from "@/generated/route-ids";
import { Feed } from "@/types/feed";
import type { Route } from "@/types/route";
import type { ShapeDetail } from "@/types/shape";
import type {
  SearchHit,
  SearchKind,
  SearchResponse,
  SearchVariant,
} from "@/types/search";
import { cache } from "@/app/api/shared-cache";
import {
  getAllStopListRecords,
  getAppRoutes,
  getRouteVariantInputs,
  getStopListRecords,
} from "@/app/api/util";
import { compareIconText, getName } from "@/app/filters/format";
import { buildVariants } from "@/app/filters/variants";
import { MODES } from "@/app/lib/modes";
import { buildRailStations } from "@/app/lib/rail-stations";
import { pickRepresentative, routeGroupKeys } from "@/app/lib/route-group";
import { getRouteCode } from "@/app/lib/routes";
import { computeMainShapeIds, variantSuffix } from "@/app/lib/variants";
import { parseQuery, scoreTerms } from "@/app/lib/search/rank";
import {
  isSearchableStop,
  routeTerms,
  stationTerms,
  stopTerms,
  Term,
  tramStopNos,
} from "@/app/lib/search/terms";
import { formatStopName } from "@/app/lib/stop-name";
import { matchedUnit } from "@/app/lib/search/fleet";
import { liveVehicleEntries, type VehicleEntry } from "./vehicles";

/**
 * The server's half of search: routes, rail stations, stops and live vehicles. Server-side because the
 * client's base data is fetched on demand and holds almost nothing at first paint.
 *
 * Matching and scoring come from app/lib/search, the same modules the client's index uses, so the two
 * can't drift. Local to this file is reading the store and shaping the hit; see types/search.ts for why
 * a route travels as an id and a stop as a whole record. The static fleet roster stays on the client.
 */

const ONE_DAY = 86_400_000;

// MODES order, matching the client's modeRank so results come back in the order the list expects.
const MODE_RANK = new Map<string, number>(MODES.map((m, i) => [m.feed, i]));
const modeRankOf = (feed: string | undefined) =>
  MODE_RANK.get(feed ?? "") ?? MODES.length;

/** Which list a hit belongs to, in render order (see RESULT_GROUPS). */
const GROUPS = ["route", "vehicle", "station", "stop"] as const;
type Group = (typeof GROUPS)[number];

type Entry = {
  group: Group;
  /** A stop_id, a parent-station id, or a route group key. */
  id: string;
  /** MODES order: the tie-break within a relevance band. */
  modeRank: number;
  /** What a stop sorts by on a numeric query: its stop_code, else its TramTracker StopNo. */
  numericSortKey: number;
  /** A matched route's answer, minus the one part that depends on the query (see hitFor). */
  route?: {
    code: string;
    longName: string;
    routeIds: RouteId[];
    shortName: string;
    variants: SearchVariant[];
  };
  sortName: string;
  /** Doesn't depend on the query at all. */
  station?: Extract<SearchHit, { kind: "station" }>;
  terms: Term[];
  vehicle?: VehicleEntry;
};

/**
 * A free function taking plain data, deliberately: as a closure inside the per-route loop it pinned
 * every route group's ShapeDetails and the shared geometry map (the index cost 176 MB instead of 5).
 *
 * No stop case: a stop's record is read from the store for the handful a page returns, rather than
 * 28,884 held in memory.
 */
function hitFor(entry: Entry, q: string): SearchHit | null {
  if (entry.station) return entry.station;
  if (entry.vehicle) return entry.vehicle.hit;
  const route = entry.route;
  if (!route) return null;
  const { code, routeIds, variants } = route;
  // A query naming the route itself names no variants, so the row stays collapsed; one naming only a
  // destination opens the row on the ones it matched. Mirrors the client's routeIdentityMatch.
  const lowerCode = code.toLowerCase();
  const identity =
    lowerCode === q ||
    (q.length >= 2 &&
      (route.longName.toLowerCase().includes(q) ||
        (route.shortName.toLowerCase() !== lowerCode &&
          route.shortName.toLowerCase().includes(q))));
  if (identity || q.length < 2) return { kind: "route", routeIds, variants };
  const matched = variants
    .filter((variant) => variant.headsign.toLowerCase().includes(q))
    .map((variant) => variant.key);
  return matched.length
    ? { kind: "route", routeIds, variants, matched }
    : { kind: "route", routeIds, variants };
}

/** The final tie-break, and the React key the client renders the result with. */
const keyOf = (entry: Entry) => `${entry.group}:${entry.id}`;

// ─── routes ───────────────────────────────────────────────────────────────────

async function buildRouteEntries(): Promise<Entry[]> {
  const routes = getAppRoutes();
  const groupKeys = routeGroupKeys(
    routes.map((route) => ({
      routeId: route.id,
      feed: route.feed ?? String(route.type),
      shortName: route.shortName ?? "",
      longName: route.longName ?? "",
    })),
  );
  const { detailsByRoute, paths } = await getRouteVariantInputs();

  // Collapse the route_ids GTFS splits one service across, as the filter list does, and pool their
  // shapes: a partition carries only its own.
  const members = new Map<string, Route[]>();
  const shapesOf = new Map<string, ShapeDetail[]>();
  for (const route of routes) {
    const gkey = groupKeys.get(route.id) ?? route.id;
    const list = members.get(gkey);
    if (list) list.push(route);
    else members.set(gkey, [route]);
    const shapes = detailsByRoute.get(route.id);
    if (shapes) shapesOf.set(gkey, [...(shapesOf.get(gkey) ?? []), ...shapes]);
  }

  const entries: Entry[] = [];
  for (const [gkey, group] of members) {
    const shapes = shapesOf.get(gkey);
    if (!shapes?.length) continue;
    // The name most partitions agree on, so search and the filter list never disagree.
    const representative = pickRepresentative(
      group,
      (member) => member.longName ?? "",
    );
    const code = getRouteCode(representative) ?? "";
    const long = representative.longName ?? "";
    const byId = new Map(shapes.map((shape) => [shape.id, shape]));
    // The main shape per (route, direction) decides a variant's "a"/"d" suffix.
    const mainShapeIds = computeMainShapeIds(
      new Map(
        shapes.map((shape) => [
          shape.id,
          {
            direction: shape.direction,
            isMain: shape.isMain,
            mergeGroup: shape.mergeGroup,
            parentGroup: shape.parentGroup,
            pattern: shape.pattern,
            routeId: shape.routeId,
            trips: shape.trips,
          },
        ]),
      ),
    );
    // The same buildVariants the filter list runs, over the same inputs.
    const variants: SearchVariant[] = buildVariants(shapes, paths, byId)
      .map((variant) => {
        const shapeId = variant.trip.shape_id;
        return {
          key: `variant:${shapeId}`,
          // getName strips the tram "- Stop Dn" suffix, so "19" doesn't surface "… Stop 19".
          headsign:
            getName(representative.type, variant.trip.trip_headsign ?? "") ||
            long ||
            code,
          direction: variant.direction,
          suffix: variantSuffix(
            shapeId ? byId.get(shapeId)?.kind : undefined,
            representative.type,
            !!shapeId && mainShapeIds.has(shapeId),
          ),
          trip: variant.trip,
          days: variant.days,
          hasSchedule: variant.hasSchedule,
          schedules: variant.schedules,
          shapeIds: variant.shapeIds,
          tripCount: variant.tripCount,
        };
      })
      .filter((variant) => !!variant.trip.shape_id);
    // Nothing to select, so the filter list shows nothing for it either.
    if (variants.length === 0) continue;
    // Variant kind via icon text (main "19" → alternative "19a" → depot "19d"), Outbound before Inbound,
    // headsign A-Z, trip count desc, then trip id so ties never re-order between renders.
    variants.sort(
      (a, b) =>
        compareIconText(code + a.suffix, code + b.suffix) ||
        a.direction - b.direction ||
        a.headsign.localeCompare(b.headsign, undefined, { numeric: true }) ||
        b.tripCount - a.tripCount ||
        a.trip.trip_id.localeCompare(b.trip.trip_id),
    );
    const routeIds = group.map((member) => member.id) as RouteId[];
    entries.push({
      group: "route",
      id: gkey,
      // Distinct destinations only: indexing the same term twice can never change a score.
      terms: routeTerms(
        representative,
        new Set(variants.map((variant) => variant.headsign)),
      ),
      modeRank: modeRankOf(representative.feed ?? String(representative.type)),
      sortName: code,
      numericSortKey: 0,
      route: {
        code,
        longName: long,
        shortName: representative.shortName ?? "",
        routeIds,
        variants,
      },
    });
  }
  return entries;
}

// ─── stops and stations ────────────────────────────────────────────────────────

function buildStopEntries(): Entry[] {
  const stops = getAllStopListRecords();
  const stopMap = new Map(stops.map((stop) => [stop.id, stop]));
  const entries: Entry[] = [];

  // Remember station platform ids so those stops don't also list individually.
  const stationStopIds = new Set<string>();
  for (const station of buildRailStations(stopMap)) {
    for (const platform of station.stops) stationStopIds.add(platform.id);
    entries.push({
      group: "station",
      id: station.id,
      terms: stationTerms(station.id, station.name),
      modeRank: modeRankOf(Feed.Train),
      sortName: station.name,
      numericSortKey: 0,
      station: {
        kind: "station",
        id: station.id,
        name: station.name,
        stops: station.stops,
      },
    });
  }

  for (const stop of stops) {
    if (stationStopIds.has(stop.id)) continue;
    if (!isSearchableStop(stop)) continue;
    const modes = stop.modes;
    entries.push({
      group: "stop",
      id: stop.id,
      terms: stopTerms(stop),
      // As on the client, a stop with no mode sorts last.
      modeRank: modes?.length
        ? Math.min(...modes.map(modeRankOf))
        : MODES.length,
      sortName: formatStopName(stop.name ?? ""),
      numericSortKey: stop.stopCode
        ? Number(stop.stopCode) || 0
        : (tramStopNos(stop.id)?.[0] ?? 0),
    });
  }
  return entries;
}

// ─── the indexes, built once a day ─────────────────────────────────────────────

/** Not cached: it is only true for one snapshot. The fleet roster isn't here; the client has it compiled
 *  in and judges "running" against the merged view it already holds (see app/lib/search/fleet.ts). */
async function vehicleEntries(): Promise<Entry[]> {
  const routeMap = new Map(getAppRoutes().map((route) => [route.id, route]));
  return (await liveVehicleEntries(routeMap)).map((entry) => ({
    group: "vehicle",
    id: entry.hit.id,
    modeRank: modeRankOf(String(entry.routeType)),
    numericSortKey: entry.number,
    sortName: getRouteCode(routeMap.get(entry.hit.routeId)!) ?? "",
    terms: entry.terms,
    vehicle: entry,
  }));
}

/**
 * Per kind, because the search bar is scoped to one category: a route search never pays to index 28,884
 * stops.
 */
async function indexFor(kind: SearchKind): Promise<Entry[]> {
  // Bump when a hit's shape changes: an entry closes over the hit it returns, so a cached old version
  // answers in the old shape until its day is out (a client crash, not a stale field). History in git
  // log.
  const key = `search:index:v3:${kind}`;
  const hit = cache.get(key) as Entry[] | null;
  if (hit) return hit;
  const built =
    kind === "route" ? await buildRouteEntries() : buildStopEntries();
  cache.put(key, built, ONE_DAY);
  return built;
}

/** See instrumentation.ts. */
export async function warmSearchIndex(kind: SearchKind): Promise<void> {
  await indexFor(kind);
}

// ─── querying ──────────────────────────────────────────────────────────────────

/** Routes by icon order, stops by number (numeric query) or name, else A-Z. */
function tiebreak(a: Entry, b: Entry, numeric: boolean): number {
  if (a.group === "route" && b.group === "route")
    return compareIconText(a.sortName, b.sortName);
  if (a.group === "stop" && b.group === "stop")
    return numeric
      ? b.numericSortKey - a.numericSortKey // highest first
      : a.sortName.localeCompare(b.sortName);
  return a.sortName.localeCompare(b.sortName);
}

export async function search(
  query: string,
  kind: SearchKind,
  limit: number,
  offset = 0,
): Promise<SearchResponse> {
  const parsed = parseQuery(query);
  if (!parsed.q) return { hits: [], total: 0 };
  // A class or unit query orders vehicles by class, then unit, then id, ignoring band and score, so the
  // client can interleave not-running roster vehicles at their natural position.
  const unitSort = parsed.unitSort;
  const scored: { band: number; entry: Entry; score: number }[] = [];
  const index =
    kind === "vehicle" ? await vehicleEntries() : await indexFor(kind);
  for (const entry of index) {
    const hit = scoreTerms(entry.terms, parsed);
    if (!hit) continue;
    // On a class query, drop incidental headsign or route substring matches ("hill" in "Swan Hill").
    if (parsed.classQuery && entry.vehicle && hit.matchKind !== "vehicleClass")
      continue;
    scored.push({ band: hit.band, score: hit.score, entry });
  }
  // Group order (stations above stops), then relevance band, then mode, then fine score, then the
  // group's own order, then a stable key. Mode above score groups the list by mode; band above mode
  // keeps that grouping from repeating for every shade of relevance.
  scored.sort((a, b) => {
    if (unitSort && a.entry.vehicle && b.entry.vehicle)
      return (
        a.entry.modeRank - b.entry.modeRank ||
        a.entry.vehicle.className.localeCompare(b.entry.vehicle.className) ||
        matchedUnit(a.entry.vehicle.units, parsed.q).localeCompare(
          matchedUnit(b.entry.vehicle.units, parsed.q),
          undefined,
          { numeric: true },
        ) ||
        a.entry.vehicle.number - b.entry.vehicle.number ||
        keyOf(a.entry).localeCompare(keyOf(b.entry))
      );
    return (
      GROUPS.indexOf(a.entry.group) - GROUPS.indexOf(b.entry.group) ||
      a.band - b.band ||
      a.entry.modeRank - b.entry.modeRank ||
      a.score - b.score ||
      tiebreak(a.entry, b.entry, parsed.numeric) ||
      keyOf(a.entry).localeCompare(keyOf(b.entry))
    );
  });

  // Offset paging is sound because the order is total (the sort ends on the entry's key). Vehicles
  // change per snapshot, so they are never paged (see LIMITS in the route handler).
  const page = scored.slice(offset, offset + limit).map(({ entry }) => entry);
  // One indexed lookup for this page's stops, not a table held in memory.
  const records = new Map(
    getStopListRecords(
      page.filter((entry) => entry.group === "stop").map((entry) => entry.id),
    ).map((stop) => [stop.id, stop]),
  );
  const hits: SearchHit[] = [];
  for (const entry of page) {
    const hit = hitFor(entry, parsed.q);
    if (hit) {
      hits.push(hit);
      continue;
    }
    const stop = records.get(entry.id);
    // Absent only if the store changed under a cached index.
    if (stop) hits.push({ kind: "stop", stop });
  }
  return { hits, total: scored.length };
}

// A new feed renumbers trips and shapes, so everything derived from the old one goes; the route index is
// rebuilt at once, as at startup.
onFeedChange(() => {
  cache.clear();
  void warmSearchIndex("route").catch(() => {});
});

// Sizes for /api/debug/memory.
registerCache("search", cache);
