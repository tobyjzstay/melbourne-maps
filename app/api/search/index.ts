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
import cache from "memory-cache";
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
 * The server's half of search — routes, rail stations and stops.
 *
 * It exists because the client's half can no longer answer. The shape detail a route's variants are
 * built from is fetched on demand now, and the stop map only covers the modes switched on, so an
 * in-memory index over "the already-loaded base data" has almost nothing in it at first paint.
 *
 * Matching and scoring are NOT reimplemented here: they come from app/lib/search, the same two modules
 * the client's index uses, so the two cannot drift — a stop is indexed by the same terms under the same
 * rules wherever the index is built. What is local to this file is reading the store and shaping the
 * hit; see types/search.ts for why a route travels as an id and a stop as a whole record.
 *
 * Vehicles are not here at all. They come from the realtime poll and the static fleet roster, neither
 * of which got lazier, and they are never ranked against a route or a stop (see RESULT_GROUPS).
 */

const ONE_DAY = 86_400_000;

// Mode priority for sorting — MODES order (Tram, Metro Train, Regional Train, Bus, …), matching the
// client's modeRank so results come back in the order the list already expects.
const MODE_RANK = new Map<string, number>(MODES.map((m, i) => [m.feed, i]));
const modeRankOf = (feed: string | undefined) =>
  MODE_RANK.get(feed ?? "") ?? MODES.length;

/** Which list a hit belongs to, and the order the groups render in (see RESULT_GROUPS). */
const GROUPS = ["route", "vehicle", "station", "stop"] as const;
type Group = (typeof GROUPS)[number];

/** One indexed thing: what it matches on, what it sorts by, and how to answer with it. */
type Entry = {
  group: Group;
  /** The id within the group — a stop_id, a parent-station id, or a route group key. */
  id: string;
  /** MODES order — the tie-break within a relevance band. */
  mode: number;
  /** A matched route's answer, minus the one part that depends on the query (see hitFor). */
  route?: {
    code: string;
    longName: string;
    routeIds: RouteId[];
    shortName: string;
    variants: SearchVariant[];
  };
  /** A-Z tie-break within a group. */
  sortName: string;
  /** What a stop sorts by on a numeric query: its stop_code, else its TramTracker StopNo. */
  sortNum: number;
  /** A matched station's answer, which does not depend on the query at all. */
  station?: Extract<SearchHit, { kind: "station" }>;
  terms: Term[];
  /** A live vehicle or a roster fleet number. Both share one group, so a class query interleaves them
   *  into a single id-sorted list rather than listing the running ones first. */
  vehicle?: VehicleEntry;
};

/**
 * The wire hit for an entry. A free function taking plain data, deliberately — this used to be a
 * `toHit` closure built inside the per-route loop, and closing over that scope pinned the loop's
 * locals for every one of the 810 route groups: the route's ShapeDetails, and through them the shared
 * geometry map the variants were merged from. The index cost 176 MB instead of 5.
 *
 * Stops have no case here: their record is read from the store for the handful a page returns, rather
 * than 28,884 being held in memory against the chance of being asked.
 */
function hitFor(entry: Entry, q: string): SearchHit | null {
  if (entry.station) return entry.station;
  if (entry.vehicle) return entry.vehicle.hit;
  const route = entry.route;
  if (!route) return null;
  const { code, routeIds, variants } = route;
  // A query that named the route itself names no variants, so the row stays collapsed; one that named
  // only a destination names the ones it matched, and the row opens on them. The client's
  // routeIdentityMatch, deciding the same two things.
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

/** The stable key a result is finally tie-broken by, and the React key the client renders it with. */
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

  // Collapse the route_ids GTFS splits one service across, exactly as the filter list does, and pool
  // their shapes: a partition carries only its own, so the group's variants are built from the union.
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
    // The group's name is the one most of its partitions agree on, so search and the filter list can
    // never disagree about what a merged route is called.
    const representative = pickRepresentative(
      group,
      (member) => member.longName ?? "",
    );
    const code = getRouteCode(representative) ?? "";
    const long = representative.longName ?? "";
    const byId = new Map(shapes.map((shape) => [shape.id, shape]));
    // The main shape per (route, direction) — what decides a variant's "a"/"d" suffix. Computed from
    // this route's own shapes, which is every shape it has.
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
    // The SAME buildVariants the filter list runs, over the same inputs — so a route's destinations
    // are the same list wherever they are shown.
    const variants: SearchVariant[] = buildVariants(shapes, paths, byId)
      .map((variant) => {
        const shapeId = variant.trip.shape_id;
        return {
          key: `variant:${shapeId}`,
          // The DISPLAYED headsign — getName strips the tram "- Stop Dn" suffix, so a route isn't
          // surfaced by a short-working's "… Stop 19" on a bare "19".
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
          archived: variant.archived,
          days: variant.days,
          hasSchedule: variant.hasSchedule,
          schedules: variant.schedules,
          shapeIds: variant.shapeIds,
          tripCount: variant.tripCount,
        };
      })
      .filter((variant) => !!variant.trip.shape_id);
    // A route with no variant has nothing to select, so the filter list shows nothing for it either.
    if (variants.length === 0) continue;
    // Order: variant kind via icon text (main "19" → alternative "19a" → depot "19d"), then Outbound
    // before Inbound, then headsign A-Z, then trip count desc, then trip id as a stable final
    // tie-break so ties never re-order between renders. The client's order, applied once here.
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
      // Distinct destinations only: several variants can run to the same place, and indexing the
      // same term twice can never change a score.
      terms: routeTerms(
        representative,
        new Set(variants.map((variant) => variant.headsign)),
      ),
      mode: modeRankOf(representative.feed ?? String(representative.type)),
      sortName: code,
      sortNum: 0,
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

  // Stations first, and remember their platform ids so those stops don't also list individually.
  const stationStopIds = new Set<string>();
  for (const station of buildRailStations(stopMap)) {
    for (const platform of station.stops) stationStopIds.add(platform.id);
    entries.push({
      group: "station",
      id: station.id,
      terms: stationTerms(station.id, station.name),
      mode: modeRankOf(Feed.Train),
      sortName: station.name,
      sortNum: 0,
      station: {
        kind: "station",
        id: station.id,
        name: station.name,
        stops: station.stops,
      },
    });
  }

  // Individual stops (tram/bus/single-platform rail).
  for (const stop of stops) {
    if (stationStopIds.has(stop.id)) continue;
    if (!isSearchableStop(stop)) continue;
    const modes = stop.modes;
    entries.push({
      group: "stop",
      id: stop.id,
      terms: stopTerms(stop),
      // A stop with no mode at all sorts last, as it does on the client.
      mode: modes?.length ? Math.min(...modes.map(modeRankOf)) : MODES.length,
      sortName: formatStopName(stop.name ?? ""),
      sortNum: stop.stopCode
        ? Number(stop.stopCode) || 0
        : (tramStopNos(stop.id)?.[0] ?? 0),
    });
  }
  return entries;
}

// ─── the indexes, built once a day ─────────────────────────────────────────────

/** Entries for a vehicle query: the vehicles running right now, from both sources, unified.
 *
 *  Not cached — it is only true for one snapshot. Still less work than it was, because every client
 *  used to rebuild the equivalent on every poll of its own, where this is once per query, shared.
 *
 *  The fleet roster is NOT here. Those are static, the client has them compiled in, and whether one
 *  is "running" is a question about this list — so the client answers it against the merged view it
 *  already holds, which includes trams the feed never reports. See app/lib/search/fleet.ts.
 */
async function vehicleEntries(): Promise<Entry[]> {
  const routeMap = new Map(getAppRoutes().map((route) => [route.id, route]));
  return (await liveVehicleEntries(routeMap)).map((entry) => ({
    group: "vehicle",
    id: entry.hit.id,
    mode: modeRankOf(String(entry.routeType)),
    sortName: getRouteCode(routeMap.get(entry.hit.routeId)!) ?? "",
    sortNum: entry.number,
    terms: entry.terms,
    vehicle: entry,
  }));
}

/**
 * Built per KIND, because the search bar is scoped to one category at a time: a route search then
 * never pays to index 28,884 stops, and a deployment that only ever sees route queries never builds
 * the stop index at all.
 */
async function indexFor(kind: SearchKind): Promise<Entry[]> {
  // v2: a station hit carries its platform STOPS rather than {stopId, platformCode} references. The
  // version is part of the key because an entry closes over the hit it will return, so a cached v1
  // keeps answering in the old shape until its day is out — which is a crash on the client, not a
  // stale field.
  const key = `search:index:v2:${kind}`;
  const hit = cache.get(key) as Entry[] | null;
  if (hit) return hit;
  const built =
    kind === "route" ? await buildRouteEntries() : buildStopEntries();
  cache.put(key, built, ONE_DAY);
  return built;
}

/** Build an index ahead of being asked for it — see instrumentation.ts. */
export async function warmSearchIndex(kind: SearchKind): Promise<void> {
  await indexFor(kind);
}

// ─── querying ──────────────────────────────────────────────────────────────────

/** Tie-break within a group: routes by icon order, stops by number (numeric query) or name, else A-Z. */
function tiebreak(a: Entry, b: Entry, numeric: boolean): number {
  if (a.group === "route" && b.group === "route")
    return compareIconText(a.sortName, b.sortName);
  if (a.group === "stop" && b.group === "stop")
    return numeric
      ? b.sortNum - a.sortNum // highest first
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
  // A class or unit query flattens the live vehicles and the roster into one list ordered by class,
  // then unit, then id — band and score ignored, so a not-running vehicle sits at its natural position
  // among the running ones rather than after all of them.
  const unitSort = parsed.unitSort;
  const scored: { band: number; entry: Entry; score: number }[] = [];
  // Vehicles are not cached: the live half is only true for one snapshot, and the roster half has to
  // be judged against it. It is still less work than it was — every client used to rebuild the
  // equivalent on every poll of its own, where this is once per query, shared.
  const index =
    kind === "vehicle" ? await vehicleEntries() : await indexFor(kind);
  for (const entry of index) {
    const hit = scoreTerms(entry.terms, parsed);
    if (!hit) continue;
    // On a class query the vehicle list IS that class's vehicles — drop incidental matches that hit
    // only a headsign or route substring ("hill" in "Swan Hill"), keeping the true class matches.
    if (parsed.classQuery && entry.vehicle && hit.matchKind !== "vehicleClass")
      continue;
    scored.push({ band: hit.band, score: hit.score, entry });
  }
  // Group order first (the list renders stations above stops), then the relevance BAND, then mode
  // within it (Tram, Metro Train, …), then the fine score, then the group's own order, then a stable
  // key.
  //
  // Mode above the fine score is what groups the list by mode rather than interleaving it, and the
  // band above mode is what stops that grouping repeating for every shade of relevance: two bands
  // means the modes are walked once for the matches that start a word and once for the rest.
  scored.sort((a, b) => {
    if (unitSort && a.entry.vehicle && b.entry.vehicle)
      return (
        a.entry.mode - b.entry.mode ||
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
      a.entry.mode - b.entry.mode ||
      a.score - b.score ||
      tiebreak(a.entry, b.entry, parsed.numeric) ||
      keyOf(a.entry).localeCompare(keyOf(b.entry))
    );
  });

  // Offset paging is sound because the order is TOTAL: the sort ends on the entry's key, so a given
  // query ranks the same set the same way every time and page 2 cannot repeat or skip a row from
  // page 1. (Vehicles are the exception — their set changes per snapshot — which is why they are
  // never paged; see LIMITS in the route handler.)
  const page = scored.slice(offset, offset + limit).map(({ entry }) => entry);
  // The stop records for this page only — one indexed lookup, not a table held in memory.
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
    // Absent only if the store changed under a cached index — skip rather than serve a hollow row.
    if (stop) hits.push({ kind: "stop", stop });
  }
  return { hits, total: scored.length };
}
