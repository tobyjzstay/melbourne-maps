import type { RouteId } from "@/generated/route-ids";
import { Feed } from "@/types/feed";
import type { Direction } from "@/types/gtfs";
import type { Route } from "@/types/route";
import type {
  SearchDestination,
  SearchHit,
  SearchKind,
  SearchResponse,
} from "@/types/search";
import cache from "memory-cache";
import {
  getAllStopListRecords,
  getAppRoutes,
  getRouteDestinations,
  getStopListRecords,
} from "@/app/api/util";
import { compareIconText, getName } from "@/app/filters/format";
import { MODES } from "@/app/lib/modes";
import { buildRailStations } from "@/app/lib/rail-stations";
import { pickRepresentative, routeGroupKeys } from "@/app/lib/route-group";
import { getRouteCode } from "@/app/lib/routes";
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
const GROUPS = ["route", "station", "stop"] as const;
type Group = (typeof GROUPS)[number];

/** One indexed thing: what it matches on, what it sorts by, and how to answer with it. */
type Entry = {
  group: Group;
  /** The id within the group — a stop_id, a parent-station id, or a route group key. */
  id: string;
  /** MODES order — the tie-break within a relevance band. */
  mode: number;
  /** A-Z tie-break within a group. */
  sortName: string;
  /** What a stop sorts by on a numeric query: its stop_code, else its TramTracker StopNo. */
  sortNum: number;
  terms: Term[];
  /** Builds the wire hit for a route or a station. Stops have none — their record is read from the
   *  store for the handful of them a page actually returns, rather than 28,884 being held in memory. */
  toHit?: (q: string) => SearchHit;
};

/** The stable key a result is finally tie-broken by, and the React key the client renders it with. */
const keyOf = (entry: Entry) => `${entry.group}:${entry.id}`;

// ─── routes ────────────────────────────────────────────────────────────────────

/** A destination plus the ordering that picks its representative shape. Not part of the wire shape. */
type RankedDestination = SearchDestination & { rank: [number, number, string] };

/**
 * Whether the query matches a route's OWN identity — its code (exact) or long/short name (substring,
 * 2+ chars) — rather than only one of its destinations.
 *
 * The client's routeIdentityMatch, and it decides the same two things here: whether the hit carries
 * `matched` destinations, and therefore whether the row expands to reveal them.
 */
function identityMatch(route: Route, code: string, q: string): boolean {
  const lowerCode = code.toLowerCase();
  const long = (route.longName ?? "").toLowerCase();
  const short = (route.shortName ?? "").toLowerCase();
  return (
    lowerCode === q ||
    (q.length >= 2 &&
      (long.includes(q) || (short !== lowerCode && short.includes(q))))
  );
}

/** Is `a` the better shape to name for a destination? Main first, then busiest, then lowest id. */
const better = (a: RankedDestination["rank"], b: RankedDestination["rank"]) =>
  a[0] !== b[0] ? a[0] < b[0] : a[1] !== b[1] ? a[1] < b[1] : a[2] < b[2];

function buildRouteEntries(): Entry[] {
  const routes = getAppRoutes();
  const groupKeys = routeGroupKeys(
    routes.map((route) => ({
      routeId: route.id,
      feed: route.feed ?? String(route.type),
      shortName: route.shortName ?? "",
      longName: route.longName ?? "",
    })),
  );
  const destinationsByRoute = getRouteDestinations();

  // Collapse the route_ids GTFS splits one service across, exactly as the filter list does, and pool
  // their destinations: a partition carries only its own shapes, so the group's are the union.
  const members = new Map<string, Route[]>();
  const pooled = new Map<string, Map<string, RankedDestination>>();
  for (const route of routes) {
    const gkey = groupKeys.get(route.id) ?? route.id;
    const list = members.get(gkey);
    if (list) list.push(route);
    else members.set(gkey, [route]);
    for (const d of destinationsByRoute.get(route.id) ?? []) {
      // The DISPLAYED headsign — getName strips the tram "- Stop Dn" suffix, and the client matches
      // that (not the raw), so a route isn't surfaced by a short-working's "… Stop 19" on a bare "19".
      const headsign = getName(route.type, d.headsign);
      if (!headsign) continue;
      let slot = pooled.get(gkey);
      if (!slot) pooled.set(gkey, (slot = new Map()));
      // One shape per (direction, stopping pattern, destination), picked deterministically so the
      // same query always names the same variant to reveal. The pattern is in the key because a
      // destination is NOT a variant: route 705 runs two different paths to Springvale Station in
      // the same direction, and keying on the destination alone named a shape from the wrong one.
      // Reissues of one path share a pattern, so they still collapse.
      const dedupeKey = `${d.direction}\u001f${d.pattern}\u001f${headsign}`;
      const rank: RankedDestination["rank"] = [
        d.isMain ? 0 : 1,
        -d.trips,
        d.shapeId,
      ];
      const seen = slot.get(dedupeKey);
      if (!seen || better(rank, seen.rank))
        slot.set(dedupeKey, {
          rank,
          headsign,
          shapeId: d.shapeId,
          direction: d.direction as Direction,
        });
    }
  }

  const entries: Entry[] = [];
  for (const [gkey, group] of members) {
    const slot = pooled.get(gkey);
    // A route with no destination has no variants to select, so the filter list shows nothing for it
    // either — the same `if (variants.length === 0) continue` the client's index applies.
    if (!slot?.size) continue;
    // The group's name is the one most of its partitions agree on, so search and the filter list can
    // never disagree about what a merged route is called.
    const representative = pickRepresentative(
      group,
      (member) => member.longName ?? "",
    );
    const code = getRouteCode(representative) ?? "";
    const destinations: SearchDestination[] = [...slot.values()]
      .map(({ direction, headsign, shapeId }) => ({
        direction,
        headsign,
        shapeId,
      }))
      .sort(
        (a, b) =>
          a.direction - b.direction ||
          a.headsign.localeCompare(b.headsign, undefined, { numeric: true }),
      );
    const routeIds = group.map((member) => member.id) as RouteId[];
    entries.push({
      group: "route",
      id: gkey,
      // Distinct destinations only: several patterns can run to the same place, and indexing the
      // same term twice can never change a score.
      terms: routeTerms(
        representative,
        new Set(destinations.map((d) => d.headsign)),
      ),
      mode: modeRankOf(representative.feed ?? String(representative.type)),
      sortName: code,
      sortNum: 0,
      toHit: (q) => {
        // A query that named the route itself carries no `matched`, so the row stays collapsed; one
        // that named only a destination carries the ones it named, and the row opens on them.
        if (identityMatch(representative, code, q) || q.length < 2)
          return { kind: "route", routeIds };
        const matched = destinations.filter((d) =>
          d.headsign.toLowerCase().includes(q),
        );
        return matched.length
          ? { kind: "route", routeIds, matched }
          : { kind: "route", routeIds };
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
    const hit: SearchHit = {
      kind: "station",
      id: station.id,
      name: station.name,
      stops: station.stops,
    };
    entries.push({
      group: "station",
      id: station.id,
      terms: stationTerms(station.id, station.name),
      mode: modeRankOf(Feed.Train),
      sortName: station.name,
      sortNum: 0,
      toHit: () => hit,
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

/**
 * Built per KIND, because the search bar is scoped to one category at a time: a route search then
 * never pays to index 28,884 stops, and a deployment that only ever sees route queries never builds
 * the stop index at all.
 */
function indexFor(kind: SearchKind): Entry[] {
  // v2: a station hit carries its platform STOPS rather than {stopId, platformCode} references. The
  // version is part of the key because an entry closes over the hit it will return, so a cached v1
  // keeps answering in the old shape until its day is out — which is a crash on the client, not a
  // stale field.
  const key = `search:index:v2:${kind}`;
  const hit = cache.get(key) as Entry[] | null;
  if (hit) return hit;
  const built = kind === "route" ? buildRouteEntries() : buildStopEntries();
  cache.put(key, built, ONE_DAY);
  return built;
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

export function search(
  query: string,
  kind: SearchKind,
  limit: number,
): SearchResponse {
  const parsed = parseQuery(query);
  if (!parsed.q) return { hits: [], truncated: false };
  const scored: { band: number; entry: Entry; score: number }[] = [];
  for (const entry of indexFor(kind)) {
    const hit = scoreTerms(entry.terms, parsed);
    if (hit) scored.push({ band: hit.band, score: hit.score, entry });
  }
  // Group order first (the list renders stations above stops), then relevance, then mode WITHIN a band
  // (Tram, Metro Train, …), then the fine score, then the group's own order, then a stable key. The
  // client's rule, minus the vehicle/fleet branches there are no results for here.
  scored.sort(
    (a, b) =>
      GROUPS.indexOf(a.entry.group) - GROUPS.indexOf(b.entry.group) ||
      a.band - b.band ||
      a.entry.mode - b.entry.mode ||
      a.score - b.score ||
      tiebreak(a.entry, b.entry, parsed.numeric) ||
      keyOf(a.entry).localeCompare(keyOf(b.entry)),
  );
  const truncated = scored.length > limit;

  const page = scored.slice(0, limit).map(({ entry }) => entry);
  // The stop records for this page only — one indexed lookup, not a table held in memory.
  const records = new Map(
    getStopListRecords(
      page.filter((entry) => entry.group === "stop").map((entry) => entry.id),
    ).map((stop) => [stop.id, stop]),
  );
  const hits: SearchHit[] = [];
  for (const entry of page) {
    if (entry.toHit) {
      hits.push(entry.toHit(parsed.q));
      continue;
    }
    const stop = records.get(entry.id);
    // Absent only if the store changed under a cached index — skip rather than serve a hollow row.
    if (stop) hits.push({ kind: "stop", stop });
  }
  return { hits, truncated };
}
