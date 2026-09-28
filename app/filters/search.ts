import { Feed } from "@/types/feed";
import {
  Direction,
  LocationType,
  Route,
  RouteType,
  Shape,
  Stop,
  Trip,
} from "@/types/gtfs";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import { Status } from "../components/StatusDot";
import { platformStops } from "../information/Platforms";
import { Fleet, getFleet, getFleetRoster } from "../lib/fleet";
import { MODES } from "../lib/modes";
import { once } from "../lib/once";
import { buildRailStations, stationCode } from "../lib/rail-stations";
import { getRouteCode } from "../lib/routes";
import { busStopNumber, formatStopName } from "../lib/stop-name";
import { TRAM_STOP_MAP } from "../lib/tram-stops";
import { UnmappedTramStop } from "@/types/tramtracker";
import { pickRepresentative } from "../lib/route-group";
import { VEHICLES } from "../constants";
import { vehicleEvidence } from "../lib/live-evidence";
import { statusOf } from "../lib/status";
import { variantSuffix } from "../lib/variants";
import { PatternSchedule, ShapeMeta } from "../util";
import { compareIconText, getName } from "./format";
import { groupKey } from "./groups";
import { melbNow } from "./status";
import { Variant } from "./types";
import { buildVariants } from "./variants";
import { appNow } from "../hooks/useClock";

// Mode priority for sorting within a kind — MODES order (Tram, Metro Train, Regional Train, Bus, …).
const MODE_RANK = new Map<string, number>(MODES.map((m, i) => [m.feed, i]));
const modeRankOf = (feed: string | undefined) =>
  MODE_RANK.get(feed ?? "") ?? MODES.length;

// A rail station in the shape the SelectedContext expects (see Selected.station in app/map/maps.tsx).
export type StationSel = {
  id: string;
  name: string;
  stopIds: string[];
  stops: Stop[];
};

// One of a route's variants, rendered nested under its route wrapper (see SearchResult "route").
export type RouteVariantHit = {
  direction: string; // "Inbound" / "Outbound" — the subtext
  headsign: string; // the variant's destination — its primary line
  key: string;
  suffix: string; // route-icon variant indicator (a/d for non-main trams) — see variantSuffix
  trip: Trip; // selecting the variant selects/highlights this trip
  variant: Variant; // schedule + shapeIds for the live status dot (variantStatus)
};

// One of a station's coded platforms, rendered nested under its station wrapper.
export type PlatformHit = {
  key: string;
  label: string; // "Platform 9"
  stop: Stop; // selecting it flies to that platform (like the map / StationInformation)
};

// One typed hit. Stops/stations are single rows (`label` primary, `sub` muted second line). A route is a
// wrapper: its `label` (code) drives the icon + ranking, `name` is the header line, and `variants` are its
// distinct destinations rendered nested under it.
export type SearchResult =
  | {
      key: string;
      kind: "stop";
      label: string;
      // Absent for a stop TramTracker serves that the bridge has no GTFS id for — `ttStop` carries it
      // instead. See /api/tramtracker/unmapped-stops.
      stop?: Stop;
      sub: string | null;
      ttStop?: { lat: number; lon: number; name: string; stopNo: number };
    }
  | {
      key: string;
      kind: "station";
      label: string; // the station name — the wrapper header's line (selectable → merged station board)
      platforms: PlatformHit[]; // the station's coded platforms, rendered nested under it
      station: StationSel;
    }
  | {
      key: string;
      kind: "route";
      label: string; // the route code — drives the icon and the ranking sort key
      name: string | null; // route_long_name — the wrapper header's line (not itself selectable)
      route: Route;
      variants: RouteVariantHit[]; // the route's variants, rendered nested under it
    }
  | {
      key: string;
      kind: "vehicle";
      label: string; // route code — the icon + the ranking sort key
      primary: string; // destination (headsign)
      route: Route; // for the route badge
      secondary: string | null; // the physical vehicle — fleet class + fleet/unit number
      status: Status | null; // see liveStatus, which routes through the shared statusOf rule
      suffix: string; // route-icon variant indicator (a/d for non-main trams) — see variantSuffix
      vehicle: transit_realtime.IVehiclePosition; // selecting it follows the live vehicle
    }
  | {
      fleet: Fleet; // class / image / accessibility to display
      key: string;
      // A fleet number the user typed that isn't live right now — a "dummy" built from fleet.ts alone (no
      // GTFS-RT). Shows the vehicle's class/image; selecting it opens the fleet panel, which for trams
      // locates the physical tram via TramTracker. See dummyFleetEntry / Selected.fleet.
      kind: "fleet";
      label: string; // the fleet number — the ranking sort key
      primary: string; // the (absent) live headsign — empty, so the row renders N/A like a live vehicle
      routeType: RouteType; // drives getFleet + whether a TramTracker locate is possible
      secondary: string | null; // fleet identity: class · number, e.g. "Z3 · 213"
      vehicleId: string; // the typed fleet number
    };

// A searchable term is tagged by field so matching can apply per-field rules — a minimum query length and a
// match mode (substring / prefix / exact). Reduces noise: a code or id is only a hit when you type it (near)
// in full, while names still match on any fragment.
type TermKind =
  | "name"
  | "routeCode"
  | "stationCode"
  | "stopId"
  | "vehicleId"
  | "vehicleIdNum"
  | "vehicleClass"
  | "stopDesignation"; // the tram stop number ("#45"/"D2") — matched only as "#45" / "Stop 45" (see below)
type MatchMode = "substring" | "prefix" | "exact";
type Term = { k: TermKind; t: string };
const TERM_RULES: Record<
  Exclude<TermKind, "stopDesignation">,
  { minLen: number; mode: MatchMode }
> = {
  name: { minLen: 2, mode: "substring" }, // stop/route names + (literal) headsigns
  routeCode: { minLen: 1, mode: "exact" }, // "19" is route 19, not 190/191/G19
  stationCode: { minLen: 2, mode: "exact" }, // rail station code, exact: "MCE" → Melbourne Central
  stopId: { minLen: 1, mode: "exact" }, // stop_code / TramTracker StopNo — the whole number
  vehicleId: { minLen: 3, mode: "exact" }, // full fleet/car id ("213", "V2227", "9027M")
  vehicleIdNum: { minLen: 3, mode: "exact" }, // its digits-only core — matches a notch below a full id
  vehicleClass: { minLen: 1, mode: "prefix" }, // class prefix to an alpha→digit boundary: "C"→C1/C2 not CE
};

// An index entry: the tagged terms we match a query against, plus the result to return on a hit.
type Entry = { result: SearchResult; terms: Term[] };

const lower = (s: string) => s.toLowerCase();
const T = (t: string, k: TermKind): Term => ({ t, k });

// A vehicle's identity subtext: class · unit · id, dropping any part that's absent (and de-duping identical
// parts, e.g. an unknown fleet whose class label equals its id).
const joinIdentity = (...parts: (string | undefined)[]) =>
  [...new Set(parts.filter((p): p is string => !!p))].join(" · ");

// stop_id → TramTracker StopNo(s), inverted once from the StopNo→stop_id bridge. Trams carry no GTFS
// stop_code, so this is the only way to search a tram stop by the number on its physical flag. An "A & B"
// stop can be reached by more than one StopNo, so the values are arrays.
const STOP_NOS_BY_STOP_ID: Map<string, number[]> = (() => {
  const m = new Map<string, number[]>();
  for (const [no, stopId] of Object.entries(TRAM_STOP_MAP)) {
    if (!stopId) continue;
    const list = m.get(stopId);
    if (list) list.push(Number(no));
    else m.set(stopId, [Number(no)]);
  }
  return m;
})();

// Build the in-memory search index from the already-loaded base data (no fetch). Rail platforms are folded
// into their parent station (so a station shows once, not one row per platform); every other stop is its
// own entry. Routes index their displayed code (getRouteCode) plus their long/short names and each
// variant's headsign, and expand to one entry per variant (via buildVariants, exactly like the filter) so
// every distinct destination/direction is searchable and selecting one highlights + fits that path. Cheap
// enough to rebuild, but the inputs are stable post-load so the caller memoises it.
export function buildSearchIndex({
  stopMap,
  unmappedTramStops,
  routeMap,
  shapeMetaMap,
  shapesMap,
  patternSchedule,
  mainShapeIds,
}: {
  mainShapeIds: Set<string>;
  patternSchedule: PatternSchedule | null;
  routeMap: Map<string, Route> | null;
  shapeMetaMap: Map<string, ShapeMeta> | null;
  shapesMap: Map<string, Shape[]> | null;
  stopMap: Map<string, Stop> | null;
  unmappedTramStops: UnmappedTramStop[];
}): Entry[] {
  const entries: Entry[] = [];

  const stationStopIds = new Set<string>();
  if (stopMap) {
    // Stations first, and remember their platform ids so those stops don't also list individually.
    for (const st of buildRailStations(stopMap)) {
      for (const s of st.stops) stationStopIds.add(s.stop_id);
      const platforms: PlatformHit[] = platformStops(st.stops).map((s) => ({
        key: `platform:${s.stop_id}`,
        label: `Platform ${s.platform_code}`,
        stop: s,
      }));
      const terms: Term[] = [T(lower(st.name), "name")];
      const code = stationCode(st.id); // the badge code — "MCE", "RMD" — searchable
      if (code) terms.push(T(lower(code), "stationCode"));
      entries.push({
        terms,
        result: {
          kind: "station",
          key: `station:${st.id}`,
          label: st.name,
          station: {
            id: st.id,
            name: st.name,
            stopIds: st.stops.map((s) => s.stop_id),
            stops: st.stops,
          },
          platforms,
        },
      });
    }
    // Individual stops (tram/bus/single-platform rail) — skip unmappable ones, station platforms, and
    // non-boardable nodes (a parent Station/Entrance/Node often shares the station's name, so it would
    // show as a bare duplicate row).
    for (const s of stopMap.values()) {
      if (stationStopIds.has(s.stop_id)) continue;
      if (s.location_type != null && s.location_type !== LocationType.Stop)
        continue;
      if (s.stop_lat == null || s.stop_lon == null) continue;
      const clean = formatStopName(s.stop_name ?? "");
      const terms: Term[] = [T(lower(clean), "name")];
      const raw = lower(s.stop_name ?? "");
      if (raw && raw !== lower(clean)) terms.push(T(raw, "name")); // raw keeps the "#45"/"n-" stop numbers
      // TramTracker's name for a tram stop is the one the row SHOWS (see stopDisplayName), and it is a
      // different string — "Melrose St & Flemington Rd" against the feed's "Melrose St/Flemington Rd" —
      // so it has to be searchable too, or typing what is on screen finds nothing.
      const ttClean = formatStopName(s.tt_name ?? "");
      if (ttClean && lower(ttClean) !== lower(clean))
        terms.push(T(lower(ttClean), "name"));
      // stop_code is a copy of stop_id in this feed (never a real passenger number), but indexing it keeps
      // a stop findable by typing its internal id.
      if (s.stop_code) terms.push(T(lower(String(s.stop_code)), "stopId"));
      // Tram stops: make their TramTracker StopNo(s) searchable, and show them as the stop number.
      const ttNos = STOP_NOS_BY_STOP_ID.get(s.stop_id);
      if (ttNos) for (const n of ttNos) terms.push(T(String(n), "stopId"));
      // Tram stop number (from the "#45"/"#D2" name suffix) — searched only as "#45"/"Stop 45".
      if (s.designation) terms.push(T(lower(s.designation), "stopDesignation"));
      // Bus/coach PTV flag "Stop ID" — searchable by that number, like a tram's.
      const busNo = busStopNumber(s);
      if (busNo) terms.push(T(busNo, "stopId"));
      // Sub-line stop number: the tram's "#45" route number (stop.designation), else a bus/coach stop's
      // PTV flag "Stop ID" (busNo) — NOT stop_code, which is just the stop_id here. It takes the "Stop N"
      // label; the TramTracker StopNo follows after " · ". A stop with only a TramTracker StopNo shows it
      // bare (it isn't a "Stop N"): "Stop 45 · 4145", "Stop 45", or "4145".
      const stopNo = s.designation ?? busNo;
      const tt = ttNos?.length ? ttNos.join(", ") : null;
      const stopNumber = stopNo ? `Stop ${stopNo}${tt ? ` · ${tt}` : ""}` : tt;
      entries.push({
        terms,
        result: {
          kind: "stop",
          key: `stop:${s.stop_id}`,
          label: clean,
          sub: stopNumber,
          stop: s,
        },
      });
    }

    // Stops TramTracker serves that the bridge has no GTFS id for (/api/tramtracker/unmapped-stops).
    // They have no GTFS stop to index, so they are added here from TramTracker's own record — findable
    // by StopNo, like any tram stop, and by name. Selecting one opens the ordinary stop panel, which
    // reads them by StopNo rather than by id. See app/map/tt-stops.tsx.
    for (const stop of unmappedTramStops) {
      // The whole name first, as a GTFS stop indexes its own — a multi-word query ("salisbury st &
      // pascoe") is matched against a term, not assembled from them. The words follow so a single one
      // still finds it.
      const terms: Term[] = [
        T(String(stop.stopNo), "stopId"),
        T(lower(stop.name), "name"),
      ];
      for (const word of lower(stop.name)
        .split(/[^a-z0-9]+/)
        .filter(Boolean))
        terms.push(T(word, "name"));
      // Searchable as "#36"/"Stop 36" like a bridged stop's "#45" — theirs comes off the GTFS name, this
      // one off TramTracker's flag number (see /api/tramtracker/unmapped-stops).
      if (stop.flagStopNo)
        terms.push(T(lower(stop.flagStopNo), "stopDesignation"));
      entries.push({
        terms,
        result: {
          kind: "stop",
          key: `tt-stop:${stop.stopNo}`,
          label: stop.name,
          // Same sub-line as every other stop: "Stop 36 · 1297" — flag number, then the TramTracker
          // StopNo. Falls back to the bare StopNo where TramTracker states no flag number.
          sub: stop.flagStopNo
            ? `Stop ${stop.flagStopNo} · ${stop.stopNo}`
            : String(stop.stopNo),
          ttStop: {
            lat: stop.lat,
            lon: stop.lon,
            name: stop.name,
            stopNo: stop.stopNo,
          },
        },
      });
    }
  }

  if (routeMap && shapeMetaMap && shapesMap) {
    // Mirror the filter's route model: collapse the route_ids GTFS splits one service across (same
    // groupKey = feed + short + long name) into one route, then build its variants with the same
    // buildVariants (stop-pattern grouping via mergeGroup + schedule). So search shows exactly the routes
    // and variants the filter does — every distinct destination/direction, each once, with a live status
    // dot. This is grouping the SAME route's ids, not de-duping distinct entries.
    const tripsByGroup = new Map<string, Trip[]>();
    const routeByGroup = new Map<string, Route>();
    const routeGroupMembers = new Map<string, Route[]>();
    for (const [shapeId, meta] of shapeMetaMap) {
      const route = routeMap.get(meta.route_id);
      if (!route) continue;
      const gkey = groupKey(route, routeMap);
      // Same rule as the filter list: the group's name is the one most of its partitions agree on, so
      // the two never disagree about what a merged route is called.
      const known = routeByGroup.get(gkey);
      const members = routeGroupMembers.get(gkey) ?? [];
      if (!known || !members.includes(route)) {
        members.push(route);
        routeGroupMembers.set(gkey, members);
        routeByGroup.set(
          gkey,
          pickRepresentative(members, (member) => member.route_long_name ?? ""),
        );
      }
      const trip: Trip = {
        trip_id: meta.trip_id,
        route_id: meta.route_id as Trip["route_id"],
        shape_id: shapeId,
        trip_headsign: meta.headsign,
        direction_id: meta.direction as Direction,
        service_id: "",
      };
      const list = tripsByGroup.get(gkey);
      if (list) list.push(trip);
      else tripsByGroup.set(gkey, [trip]);
    }
    for (const [gkey, trips] of tripsByGroup) {
      const route = routeByGroup.get(gkey)!;
      const code = getRouteCode(route) ?? "";
      const long = route.route_long_name ?? "";
      const short = route.route_short_name ?? "";
      // Route-level terms (code + names); each variant's headsign is added below so a destination search
      // still finds the route. One wrapper entry per route carries all its variants.
      const terms: Term[] = [T(lower(code), "routeCode")];
      if (long) terms.push(T(lower(long), "name"));
      if (short && lower(short) !== lower(code))
        terms.push(T(lower(short), "name"));
      const variants: RouteVariantHit[] = [];
      for (const variant of buildVariants(
        trips,
        shapesMap,
        shapeMetaMap,
        patternSchedule,
      )) {
        const { trip } = variant;
        const shapeId = trip.shape_id;
        if (!shapeId) continue;
        // The literal displayed headsign — getName strips the tram "- Stop Dn" suffix, and we match that
        // (not the raw), so a route isn't surfaced by a short-working's "… Stop 19" on a bare "19".
        const headsign =
          getName(route.route_type, trip.trip_headsign ?? "") || long || code;
        if (trip.trip_headsign) terms.push(T(lower(headsign), "name"));
        variants.push({
          key: `variant:${shapeId}`,
          headsign,
          direction:
            variant.direction === Direction.Inbound ? "Inbound" : "Outbound",
          suffix: variantSuffix(
            shapeMetaMap.get(shapeId)?.kind,
            route.route_type,
            mainShapeIds.has(shapeId),
          ),
          trip,
          variant,
        });
      }
      if (variants.length === 0) continue;
      // Order variants: variant kind via icon text (main "19" → alternative "19a" → depot "19d"), then
      // Outbound before Inbound, then headsign A-Z, then trip count desc, then trip id as a stable final
      // tie-break so ties never re-order between renders.
      variants.sort(
        (a, b) =>
          compareIconText(code + a.suffix, code + b.suffix) ||
          a.variant.direction - b.variant.direction ||
          a.headsign.localeCompare(b.headsign, undefined, { numeric: true }) ||
          b.variant.tripCount - a.variant.tripCount ||
          a.trip.trip_id.localeCompare(b.trip.trip_id),
      );
      entries.push({
        terms,
        result: {
          kind: "route",
          key: `route:${gkey}`,
          label: code,
          // Header name formatted like the filter's RouteRow (getName).
          name: long ? getName(route.route_type, long) : null,
          route,
          variants,
        },
      });
    }
  }

  return entries;
}

// Build the index over the LIVE vehicles (vehicleMap). Unlike the base index this is dynamic — the caller
// rebuilds it each poll (~hundreds of entries, cheap). Each vehicle resolves its route + destination from
// the already-loaded maps (trip → shape via tripShapeMap → shapeMetaMap) and its physical identity from the
// pure getFleet(), so it's searchable by route, destination, fleet class, and fleet/unit number — no fetch.
/**
 * The dot for one live vehicle row in the search results.
 *
 * Same rule as everywhere else (statusOf) — this only decides whether the sighting is scheduled. What
 * KIND of sighting it is comes from vehicleEvidence, the same classifier the map's own dots use, so a
 * vehicle row and its route's row cannot disagree about a stale fix or a tram parked at a layover.
 *
 * "Scheduled" is the date-accurate timetable when there is a real pattern AND the schedule has loaded —
 * an empty week then means the pattern isn't running this week, so the run is an off-schedule extra.
 * Otherwise it falls back to the all-time weekday mask. A trip on today's service day counts, and so
 * does yesterday's after-midnight tail (a 24:00+ service physically running this morning), so a
 * late-running scheduled trip stays LIVE rather than being called unscheduled.
 */
function liveStatus(
  meta: ShapeMeta | undefined,
  patternSchedule: PatternSchedule | null,
  weekday: number,
  evidence: { gtfsr: boolean; tracker: boolean },
): Status | null {
  // No shape or metadata: the vehicle is real but its variant is unresolvable, so there is nothing to
  // call off-schedule. Treated as scheduled rather than accusing it of running an unscheduled trip.
  if (!meta) return statusOf({ ...evidence, scheduled: true });
  const week = patternSchedule?.get(meta.pattern);
  const hasSchedule = patternSchedule != null && meta.pattern >= 0;
  const ranToday = hasSchedule
    ? (week?.[weekday]?.length ?? 0) > 0 ||
      (week?.[(weekday + 6) % 7] ?? []).some((dep) => dep >= 1440)
    : (meta.days & (1 << weekday)) !== 0;
  return statusOf({ ...evidence, scheduled: ranToday });
}

export function buildVehicleIndex({
  vehicleMap,
  routeMap,
  shapeMetaMap,
  tripShapeMap,
  mainShapeIds,
  shapelessTripIds,
  patternSchedule,
  tramRuns,
  approximateIds,
  layoverIds,
  at,
}: {
  // Fleet numbers the sweep placed rather than the feed — their position is interpolated, so they get the
  // running ring instead of the live dot. See vehicleEvidence.
  approximateIds?: Set<string>;
  /** The instant to judge staleness and "ran today" against. Defaults to the app clock (see
   *  app/hooks/useClock.ts), which the debug time-travel picker freezes — so a search result's dot agrees
   *  with the map beside it. Passed explicitly only by tests. */
  at?: number | null;
  // Fleet numbers parked at a layover. Their markers are hidden, so their rows carry no live dot either.
  layoverIds?: Set<string>;
  // The main shape per (route, direction) — so a vehicle on a non-main pattern gets the variant suffix
  // (tram "a"/"d") on its icon, matching the route-variant rows.
  mainShapeIds: Set<string>;
  // Per-pattern weekly timetable — decides whether a live vehicle's variant is scheduled today (LIVE) or
  // an off-schedule extra (UNSCHEDULED). See liveStatus.
  patternSchedule: PatternSchedule | null;
  routeMap: Map<string, Route> | null;
  // trip_ids resolved to NO shape, as opposed to not resolved yet — see the suffix below.
  shapelessTripIds: Set<string>;
  shapeMetaMap: Map<string, ShapeMeta> | null;
  // What TramTracker says each running tram is doing, by fleet number (see the sweep). A tram it supplies
  // has no GTFS trip, so the headsign and variant derived below come out empty and guessed respectively —
  // its headboard states both. Also makes the destination SEARCHABLE, which a render-time patch couldn't:
  // the terms are built here.
  tramRuns?: Map<
    string,
    {
      destination: string;
      routeId: string | null;
      routeNo: string;
      suffix: string;
    }
  >;
  tripShapeMap: Map<string, string> | null;
  vehicleMap: Map<string, transit_realtime.IVehiclePosition>;
}): Entry[] {
  const entries: Entry[] = [];
  if (!routeMap) return entries;
  const now = at ?? appNow();
  const nowSeconds = Math.floor(now / 1000);
  const { weekday } = melbNow(now);
  for (const [mapKey, v] of vehicleMap) {
    const tripId = v.trip?.tripId ?? v.vehicle?.id ?? "";
    const shapeId = tripId ? tripShapeMap?.get(tripId) : undefined;
    const meta = shapeId ? shapeMetaMap?.get(shapeId) : undefined;
    const routeId = v.trip?.routeId ?? meta?.route_id;
    const feedRoute = routeId ? routeMap.get(routeId) : undefined;
    if (!feedRoute) continue; // need a route for the badge + route-based fields

    const vehicleId = v.vehicle?.id ?? "";
    const swept = tramRuns?.get(vehicleId);
    // What this vehicle is evidence OF, by the same rule the map's dots use — so a vehicle row cannot
    // claim a live fix the route rows have already discounted as stale, parked or duplicated.
    const seen = vehicleEvidence(
      {
        vehicleId: mapKey,
        tripId: v.trip?.tripId,
        startDate: v.trip?.startDate,
        startTime: v.trip?.startTime,
        timestampSec: v.timestamp != null ? Number(v.timestamp) : null,
        // TramTracker describing it at all. Coarser than the map's test, which can tell a remembered
        // sighting from a live one; here a row with no route is already skipped above, which covers the
        // same ground.
        sweptLive: !!swept,
        atLayover: layoverIds?.has(vehicleId) ?? false,
        approximate: approximateIds?.has(mapKey) ?? false,
      },
      nowSeconds,
      VEHICLES.staleSeconds,
    );
    // TramTracker wins on WHAT THIS TRAM IS RUNNING, exactly as the map marker does: on a disagreement
    // the row becomes the headboard's route outright — badge, destination and variant together — rather
    // than staying wholly on a feed still describing the run the tram has finished. Only when that route
    // resolves; otherwise there's nothing to rebuild the row as and the feed's route stands.
    const sweptRoute =
      swept && swept.routeId && swept.routeNo !== getRouteCode(feedRoute)
        ? routeMap.get(swept.routeId)
        : undefined;
    const route = sweptRoute ?? feedRoute;

    const code = getRouteCode(route) ?? "";
    // TramTracker's view of this physical tram. It WINS over the trip's, for both the variant and the
    // destination: the headboard states what the tram is displaying, which is what a rider reads and what
    // the map marker, the panel header and the Services rows all show. A tram running a 6a to Holmes &
    // Moreland Rds on a trip whose GTFS shape is the main one otherwise listed here as plain "6 Moreland"
    // — the one surface still reading from GTFS. It's a fallback now, and still the source for every
    // other mode, and for a tram the sweep hasn't seen.
    //
    // An EMPTY suffix from the sweep is an ANSWER ("main route"), not a gap, so it isn't fallen through —
    // same rule the panel's knownTramVariant applies. Without a shape AND without a sweep entry the
    // variant is genuinely unknown, and variantSuffix defaults a tram to "a": right for a GTFS-R tram
    // whose trip merely failed to resolve.
    // ...but only while it's describing THIS route. GTFS-R can still have a tram on the run it just
    // finished while the boards already show the next one, and taking the badge from one source and the
    // suffix from the other produced a route that doesn't exist: tram 5002, feed-tagged route 6 and
    // headboarded "1d", rendered as "6d". Same guard the panel applies (see onSelectedTrip) — on a
    // mismatch the row stays wholly on GTFS, stale but coherent, until the feed catches up.
    // `route` is now whichever source won above, so this only rejects a headboard we couldn't rebuild the
    // row as (an unresolvable route number) — never one that simply disagreed with the feed.
    const tramRun = swept && swept.routeNo === code ? swept : undefined;
    // Without a shape AND without a sweep entry the variant is unknown, and variantSuffix defaults a
    // tram to "a" — right for a trip that RESOLVED to no shape, wrong for one still resolving, which is
    // every vehicle for a moment at startup. `shapelessTripIds` separates the two; anything still in
    // flight gets no suffix rather than a guessed one.
    const shapeResolved = !!shapeId || shapelessTripIds.has(tripId);
    const suffix = tramRun
      ? tramRun.suffix
      : shapeResolved
        ? variantSuffix(
            meta?.kind,
            route.route_type,
            !!shapeId && mainShapeIds.has(shapeId),
          )
        : "";
    const rawHeadsign = tramRun?.destination || (meta?.headsign ?? "");
    const headsign = rawHeadsign ? getName(route.route_type, rawHeadsign) : "";
    const fleet = vehicleId ? getFleet(route.route_type, vehicleId) : undefined;
    const name = fleet?.name || "";
    const label = fleet?.label || v.vehicle?.label || "";
    const carIds = fleet?.ids?.map((f) => f.id) ?? [];
    const units = fleet?.ids?.map((f) => f.unit) ?? [];
    const idDisplay = carIds.join(", ") || vehicleId;
    const unitDisplay = units.filter(Boolean).join(", ");
    // Identity subtext: class · unit · id — e.g. "Z3 · 213" (tram, no unit) or "X'Trapolis 100 (XT1) ·
    // HILL-02 · 869M-1635T-870M" (rail). Missing parts are dropped.
    const cls = name && label ? `${name} (${label})` : label || name;
    const identity = joinIdentity(cls, unitDisplay, idDisplay);

    const terms: Term[] = [];
    if (code) terms.push(T(lower(code), "routeCode"));
    if (headsign) terms.push(T(lower(headsign), "name")); // literal (stripped) destination
    if (v.vehicle?.label) terms.push(T(lower(v.vehicle.label), "vehicleClass"));
    if (fleet)
      for (const c of fleetClassTokens(fleet)) terms.push(T(c, "vehicleClass"));
    // Every id we know for this vehicle — the feed id + fleet CAR ids — split on "-" so a metro set
    // "9027M-9927M" (or a long run-id) is matchable per car. Each fleet-number-shaped token indexes its
    // full form (exact: "213"/"v2227"/"9027m") and, when it has letters, its digits-only core (exact, one
    // rank lower — so "2000" puts id 2000 above V2000). The alpha is thus optional but the number is whole.
    // NOTE: unit ids are deliberately NOT split here — "HILL-01" would yield the bare "01", a number that
    // collides across every prefix (IRS-01, EIRS-01, …). Units are indexed whole as class terms below.
    for (const raw of [vehicleId, ...carIds]) {
      if (!raw) continue;
      for (const part of raw.split("-")) {
        if (!/^[a-z]*\d+[a-z]*$/i.test(part)) continue;
        const full = lower(part);
        terms.push(T(full, "vehicleId"));
        const core = part.replace(/\D/g, "");
        if (core !== full) terms.push(T(core, "vehicleIdNum"));
      }
    }
    // The whole unit id ("eirs-10", "xt2017-11") as a class-style prefix term. The "-"-split above only
    // indexes the parts ("eirs", "10"), so a full or partial unit id ("eirs-10", "eirs-1") would never
    // match. The alpha-boundary prefix rule (shared with class tokens) keeps "eirs" on the class token.
    for (const unit of units)
      if (unit) terms.push(T(lower(unit), "vehicleClass"));
    if (terms.length === 0) continue;

    entries.push({
      terms,
      result: {
        kind: "vehicle",
        key: `vehicle:${mapKey}`,
        label: code,
        route,
        suffix,
        status: seen ? liveStatus(meta, patternSchedule, weekday, seen) : null,
        // Destination line = the live headsign; empty when the trip carries none, so the row renders
        // "N/A" (like a not-live dummy) rather than substituting the route name.
        primary: headsign,
        secondary: identity || null,
        vehicle: v,
      },
    });
  }
  return entries;
}

// Modes whose fleet numbers are enumerable from fleet.ts (getFleet validates an id against the roster's
// ranges/maps). Ordered so a number that could belong to more than one mode resolves to the likelier one.
// RegionalCoach is deliberately excluded: it has no roster (getFleet returns a generic coach for ANY id),
// so it can't distinguish a real number from a typo — every query would otherwise yield a coach dummy.
const FLEET_MODES: RouteType[] = [
  RouteType.Tram,
  RouteType.Rail,
  RouteType.UrbanRail,
];

// The class-like tokens a fleet is searchable by (as vehicleClass, so the alpha-boundary prefix rule
// applies): its label, its name, each unit's type prefix (leading letters of a unit id, 2+ chars — so
// "HILL"/"IRS"/"NIRS" from "HILL-02"), and the fleet designator letter of its id ("V1201" → "V" VLocity,
// "S7001" → "S" Sprinter; metro/tram ids start with a digit, so none). Deduped.
function fleetClassTokens(fleet: Fleet): string[] {
  const out = new Set<string>();
  if (fleet.label) out.add(lower(fleet.label));
  if (fleet.name) out.add(lower(fleet.name));
  for (const f of fleet.ids ?? []) {
    const unitPrefix = f.unit.match(/^[a-z]{2,}/i)?.[0];
    if (unitPrefix) out.add(lower(unitPrefix));
    // The whole unit-id prefix (segment before the first "-"), generically — so a batch prefix that
    // carries digits is searchable too: "XT2017" from "XT2017-01" (the letter-only match above yields
    // just "XT"), alongside "HILL"/"FIRS"/"IRS" from their units.
    const segPrefix = f.unit.split("-")[0];
    if (segPrefix) out.add(lower(segPrefix));
    const idPrefix = f.id.match(/^[a-z]+/i)?.[0];
    if (idPrefix) out.add(lower(idPrefix));
  }
  return [...out];
}

// Build a fleet SearchResult + its match terms (class + every id/car it carries), shared by the typed-number
// dummy and the class-roster enumeration below. `vehicleId` is what selecting the row looks up — a tram
// number, or a metro car that getFleet re-expands to the whole set. Matched like a live vehicle: by class
// (label/name/unit-prefix) and by any id, full or digits-only core.
function fleetEntry(
  routeType: RouteType,
  vehicleId: string,
  fleet: Fleet,
): Entry {
  const name = fleet.name || "";
  const label = fleet.label || "";
  const cls = name && label ? `${name} (${label})` : label || name;
  const number = fleet.ids?.map((f) => f.id).join(", ") || vehicleId;
  const unitDisplay = fleet.ids
    ?.map((f) => f.unit)
    .filter(Boolean)
    .join(", ");
  const identity = joinIdentity(cls, unitDisplay, number); // class · unit · id

  const terms: Term[] = [];
  for (const c of fleetClassTokens(fleet)) terms.push(T(c, "vehicleClass"));
  // Only the feed id + car ids feed the per-car number split — NOT the unit id, whose bare number
  // ("01" from "HILL-01") collides across every prefix. Units are indexed whole as class terms below.
  const ids = new Set<string>([vehicleId]);
  for (const f of fleet.ids ?? []) ids.add(f.id);
  for (const raw of ids)
    for (const part of raw.split(/[-,\s]+/)) {
      if (!/^[a-z]*\d+[a-z]*$/i.test(part)) continue;
      const full = lower(part);
      terms.push(T(full, "vehicleId"));
      const core = part.replace(/\D/g, "");
      if (core !== full) terms.push(T(core, "vehicleIdNum"));
    }
  // The whole unit id as a class-style prefix term, so an exact/partial unit id is searchable — the split
  // above only yields its parts. Mirrors buildVehicleIndex (see the note there).
  for (const f of fleet.ids ?? [])
    if (f.unit) terms.push(T(lower(f.unit), "vehicleClass"));

  return {
    terms,
    result: {
      kind: "fleet",
      key: `fleet:${routeType}:${vehicleId}`,
      label: number, // ranking sort key (a fleet-number tie-break)
      routeType,
      vehicleId,
      fleet,
      // Rendered in the live-vehicle format: no live headsign (the row shows N/A), the fleet class · number
      // as its secondary identity line — exactly a live vehicle's secondary.
      primary: "",
      secondary: identity,
    },
  };
}

// The whole fleet roster (fleet.ts) pre-built into match-ready entries, with each vehicle's class strings and
// the ids to check for liveness pulled out. Built once, lazily on the first class search.
type RosterItem = {
  classes: string[];
  entry: Entry;
  liveKeys: string[];
  routeType: RouteType;
};
const fleetRosterIndex = once((): RosterItem[] =>
  getFleetRoster().map(({ routeType, id, fleet }) => {
    const entry = fleetEntry(routeType, id, fleet);
    const classes = fleetClassTokens(fleet);
    // A dummy is "already live" only when one of its actual CARS is live — match full car ids, not the
    // digits-only core (vehicleIdNum). The core collides across modes (a live W-class tram "867" shares
    // the core of metro car "867M"), which was wrongly dropping non-live units of a searched class.
    // The mode is carried alongside because liveKey() scopes the lookup to it — see there.
    const liveKeys = entry.terms
      .filter((t) => t.k === "vehicleId")
      .map((t) => t.t);
    return { entry, routeType, classes, liveKeys };
  }),
);

// The "dummy" fleet vehicles a query matches (from fleet.ts, no live feed). A fleet-number query resolves to
// the single vehicle carrying it (getFleet validates it — "21" isn't a real number, so nothing); a class
// name/label (e.g. "z3", "comeng", or exact "s") enumerates that class's roster so a dummy is searchable by
// class exactly like a live vehicle. Either way we drop any that are currently live — the live result (with
// route + position) is richer. Called per keystroke with the set of live fleet ids.
// Key for the "is this id already live?" set. Scoped BY MODE, because a bare fleet number means different
// vehicles in different ones: metro car "959M" indexes the core "959", which is also W8 tram 959 — and an
// unscoped set let that live train suppress the tram entirely, so searching 959 returned nothing while
// 6018 (a number no live car happens to share) worked. Only a live vehicle of the SAME mode can stand in
// for a fleet entry.
export const liveFleetKey = (routeType: RouteType, id: string) =>
  `${routeType}|${id}`;

export function dummyFleetEntries(
  query: string,
  liveIds: Set<string>,
): Entry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  // A fleet-number-shaped query → the vehicles it names, minus any already live. The trailing suffix is
  // only the metro car marker M/T (a typo like "858X" isn't a fleet number and must not resolve to tram
  // 858); an optional leading letter covers V/Line designators ("V1201", "S7001").
  //
  // EVERY mode that claims the number, not just the first. A bare number is genuinely ambiguous across
  // modes — 7001-7022 is both a G-class tram and a V/Line Sprinter — and returning on the first match
  // made the Sprinter unreachable without its "S" prefix, since trams are checked first. The bug hid
  // behind liveness: "7002" looked fine because its Sprinter happened to be running, so the live index
  // supplied it, while "7006" (not running) offered only the tram.
  //
  // Liveness is checked per mode, for the same reason liveFleetKey is scoped by one: a live G-class tram
  // should suppress the tram entry and leave the Sprinter's alone.
  if (/^[a-z]*\d+[mt]?$/.test(q)) {
    const out: Entry[] = [];
    let named = false;
    for (const routeType of FLEET_MODES) {
      const fleet = getFleet(routeType, q);
      if (!fleet) continue;
      named = true;
      if (liveIds.has(liveFleetKey(routeType, q))) continue;
      out.push(fleetEntry(routeType, q, fleet));
    }
    // A number that names a vehicle never falls through to the class branch below — including when every
    // mode's is live and `out` is empty.
    if (named) return out;
  }
  // Otherwise a class query (label/name) → every roster vehicle of that class, minus the live ones.
  const out: Entry[] = [];
  for (const item of fleetRosterIndex()) {
    if (!item.classes.some((c) => classMatches(c, q))) continue;
    if (item.liveKeys.some((k) => liveIds.has(liveFleetKey(item.routeType, k))))
      continue;
    out.push(item.entry);
  }
  return out;
}

// Results are grouped in a fixed order (the dropdown renders a separator between groups). Live vehicles and
// their not-live "dummy" counterparts share ONE group, so a class query interleaves them into a single
// id-sorted list. Every match is shown — the dropdown scrolls (see SearchBar's max-h) rather than dropping.
const RESULT_GROUPS: SearchResult["kind"][][] = [
  ["route"],
  ["vehicle", "fleet"],
  ["station"],
  ["stop"],
];

// The mode a result sorts by (MODES order) — its route's mode, the metro mode for a station, or the
// highest-priority mode a stop serves.
function modeRank(r: SearchResult): number {
  if (r.kind === "station") return modeRankOf(Feed.Train);
  if (r.kind === "route" || r.kind === "vehicle")
    return modeRankOf(r.route.feed ?? String(r.route.route_type));
  if (r.kind === "fleet") return modeRankOf(String(r.routeType));
  // A TramTracker-only stop has no GTFS modes, but it is a tram stop by definition.
  if (!r.stop) return modeRankOf(Feed.Tram);
  const modes = r.stop.modes;
  return modes?.length ? Math.min(...modes.map(modeRankOf)) : MODES.length;
}

const num = (s: string | null | undefined) => Number(s) || 0;
// A vehicle/fleet id's leading number — parseInt, not Number, so a metro set ("9027M-9127M-…") still yields
// its first car's number instead of NaN.
const leadNum = (s: string | null | undefined) =>
  parseInt(String(s ?? ""), 10) || 0;
// The number a stop sorts by on a numeric query — its GTFS stop_code, else its TramTracker StopNo. A
// TramTracker-only stop sorts by the StopNo it is identified as.
const stopNum = (r: SearchResult & { kind: "stop" }) => {
  if (!r.stop) return r.ttStop?.stopNo ?? 0;
  return r.stop.stop_code
    ? num(r.stop.stop_code)
    : (STOP_NOS_BY_STOP_ID.get(r.stop.stop_id)?.[0] ?? 0);
};

// Every distinct fleet class token — label/name (Z3, B2, Comeng, HCMT, …) and unit-type prefix (HILL, IRS,
// NIRS, …) — lower-cased, from the roster. Built once. Drives the class-query detection below.
const FLEET_CLASSES = once((): string[] => {
  const s = new Set<string>();
  for (const { fleet } of getFleetRoster())
    for (const c of fleetClassTokens(fleet)) s.add(c);
  return [...s];
});
// Does query `q` prefix-match token `t` on a valid boundary? The prefix must land on an alpha→digit (or
// end) boundary — so "c" → "c1"/"c2", "e" → "e1"/"e2", but NOT "ce" (Comeng) — AND it must never stop in
// the middle of a number: "xt2" must not match "xt2016" (its number is 2016, not 2), and "e1" must not
// match "e1.5" (its number is 1.5, not 1). A class label ends its own number ("xt2", "c1", "e1") and a
// unit prefix carries the whole batch number ("xt2016"), so reaching either is fine; a query that splits
// a number — a bare digit run OR a decimal — is neither, and must be typed out in full.
const classBoundary = (t: string, q: string): boolean => {
  if (!t.startsWith(q)) return false;
  const next = t.charAt(q.length);
  if (next === "") return true; // exact / full prefix
  if (/[a-z]/i.test(next)) return false; // stopped mid-word (a letter follows)
  // A query ending in a digit must not be followed by more of the same number — another digit
  // ("xt2"→"xt2016") or a decimal point that extends it ("e1"→"e1.5").
  const endsInDigit = /\d/.test(q.charAt(q.length - 1));
  const continuesNumber =
    /\d/.test(next) || (next === "." && /\d/.test(t.charAt(q.length + 1)));
  if (endsInDigit && continuesNumber) return false;
  return true;
};
// Whether a query names a fleet class: a prefix of a class label/name on a valid boundary — so "c" →
// "c1"/"c2" and "e" → "e1"/"e2", but NOT "ce" (Comeng) or "comeng". A named class is reached by its full
// label ("ce", "sm", "xt1", "xt2") or full name ("comeng"). Mirrors vehicleClass matching in searchIndex.
const classMatches = (c: string, q: string) => classBoundary(c, q);
// A class query — the text names a fleet class, so vehicles/dummies match by their vehicleClass term and
// live + dummy vehicles merge into one id-sorted list (see searchIndex).
const isClassQuery = (q: string) =>
  FLEET_CLASSES().some((c) => classMatches(c, q));

// Every distinct fleet unit id (lower-cased) — "xt2017-11", "hill-28", "irs-05", … Built once. Drives the
// unit-query detection below.
const FLEET_UNITS = once((): string[] => {
  const s = new Set<string>();
  for (const { fleet } of getFleetRoster())
    for (const f of fleet.ids ?? []) if (f.unit) s.add(lower(f.unit));
  return [...s];
});
// A unit query — the text is a prefix of a real unit id landing on an alpha→digit (or end) boundary, so
// "xt2017" → "xt2017-11" and "hill" → "hill-28". Unlike a class query this catches a partial/full unit id
// typed past the class prefix (which isClassQuery misses, since "xt2017" isn't the class token "xt"). Both
// class and unit queries drive the by-unit sort in searchIndex. Mirrors unitOf's per-result filter.
const isUnitQuery = (q: string) =>
  FLEET_UNITS().some((u) => classMatches(u, q));

// A vehicle/fleet result and its sorting id — live vehicles and dummies share this so a class query can
// interleave them into one id-ordered list.
const isVehicleish = (r: SearchResult) =>
  r.kind === "vehicle" || r.kind === "fleet";
const fleetIdOf = (r: SearchResult) =>
  r.kind === "vehicle"
    ? leadNum(r.vehicle.vehicle?.id)
    : r.kind === "fleet"
      ? leadNum(r.label)
      : 0;
// The unit id a vehicle/fleet result sorts by for a unit query — the set's unit that STARTS WITH the query
// ("irs" → "irs-05"). This matters because a live vehicle is often a coupled consist whose getFleet spans
// several units, sometimes across classes ("XT2017-11" + "HILL-28"): we must sort by the unit that actually
// matched, not the alphabetically-first one. A metro set's unit number also orders more sensibly than its
// car ids (they aren't monotonic — HCMT HILL-03's cars are lower than HILL-01's). No unit matches for a
// class-label query (e.g. "z3") or a unit-less tram, so it returns "" and the result falls through to
// vehicle-id order. getFleet is pure, so a live vehicle re-derives its set(s) the same way its entry did.
const unitOf = (r: SearchResult, q: string): string => {
  const fleet =
    r.kind === "fleet"
      ? r.fleet
      : r.kind === "vehicle"
        ? getFleet(r.route.route_type, r.vehicle.vehicle?.id ?? "")
        : undefined;
  const matching = (fleet?.ids ?? [])
    .map((f) => lower(f.unit))
    .filter((u) => classBoundary(u, q));
  return matching.sort()[0] ?? "";
};

// The class label a vehicle/fleet result sorts by — so a query spanning classes (e.g. "XT" → X'Trapolis
// 100 + X'Trapolis 2) groups every unit of one class together before the next, rather than interleaving
// them by unit id. Empty for a classless result (it then falls through to the unit/id order below).
const classOf = (r: SearchResult): string => {
  const fleet =
    r.kind === "fleet"
      ? r.fleet
      : r.kind === "vehicle"
        ? getFleet(r.route.route_type, r.vehicle.vehicle?.id ?? "")
        : undefined;
  // Sort by the class NAME, not the label: a sub-config shares its class's name but carries a distinct
  // label (E1.5 trams have name "E2"/"E1" + label "E1.5"), so keying off the label would split "E2"
  // into "E1.5" then "E2" instead of one id-ordered list. The name unifies them; classes with only a
  // label (most trams) fall back to it, and metro classes still separate by their distinct names.
  return fleet ? lower(fleet.name ?? fleet.label ?? "") : "";
};

// Tie-break within a group (a and b are the same kind, unless it's the merged vehicle+fleet group): by name
// A-Z, by route order (numeric code), by stop/fleet number.
function kindTiebreak(
  a: SearchResult,
  b: SearchResult,
  numeric: boolean,
): number {
  if (a.kind === "route" && b.kind === "route")
    return compareIconText(a.label, b.label);
  if (a.kind === "vehicle" && b.kind === "vehicle")
    return (
      compareIconText(a.label, b.label) || // route
      a.primary.localeCompare(b.primary) || // then variant (destination/headsign)
      leadNum(a.vehicle.vehicle?.id) - leadNum(b.vehicle.vehicle?.id) // same variant → by vehicle id
    );
  if (a.kind === "stop" && b.kind === "stop")
    return numeric
      ? stopNum(b) - stopNum(a) // highest first
      : a.label.localeCompare(b.label);
  if (a.kind === "fleet" && b.kind === "fleet")
    return leadNum(a.label) - leadNum(b.label); // by fleet number, ascending
  return a.label.localeCompare(b.label); // stations (and any fallback) → name A-Z
}

// Which variants to nest under a matched route. If the match hit the route ITSELF — its code (exact) or
// name (substring) — keep them all; only when the match was purely a variant's headsign (a destination
// search that didn't also name the route) do we trim to the matching variants.
// Whether the (already lower-cased, trimmed) query matches the route's OWN identity — its code (exact) or
// long/short name (substring, 2+ chars) — rather than only a variant's headsign. Drives variant filtering
// below and the results UI's auto-expand: a child-only match expands the route to reveal the matching
// variant, while an identity match keeps it collapsed.
export function routeIdentityMatch(
  r: Extract<SearchResult, { kind: "route" }>,
  q: string,
): boolean {
  const code = r.label.toLowerCase();
  const long = (r.route.route_long_name ?? "").toLowerCase();
  const short = (r.route.route_short_name ?? "").toLowerCase();
  return (
    code === q ||
    (q.length >= 2 &&
      (long.includes(q) || (short !== code && short.includes(q))))
  );
}

function nestedVariants(
  r: Extract<SearchResult, { kind: "route" }>,
  q: string,
): RouteVariantHit[] {
  if (routeIdentityMatch(r, q) || q.length < 2) return r.variants;
  const matched = r.variants.filter((v) =>
    v.headsign.toLowerCase().includes(q),
  );
  return matched.length ? matched : r.variants;
}

// Scan the entry lists (static base + live vehicles), then group by kind in the fixed order above. Within a
// kind: mode (Tram, Metro Train, …) → match band (strong first) → fine score → kind tie-break → a stable
// key (so equal rows never re-order between renders/polls). Each group is capped.
export function searchIndex(
  entryLists: Entry[][],
  query: string,
): SearchResult[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const numeric = /\d/.test(q);
  const classQuery = isClassQuery(q); // naming a fleet class → vehicles/fleet sort by id
  // A class OR unit query sorts the vehicle/fleet group by unit (then id). A unit query — e.g. "xt2017"
  // or "hill-03" — isn't a class token, so it needs its own detection or it falls back to relevance order.
  const unitSort = classQuery || isUnitQuery(q);
  // A "stop designation" query — "#45", "#d2", "stop 45", "stop d2". When set, ONLY tram stop-number terms
  // match (exact), so the designation is reachable but a bare "45" never triggers it.
  const desig =
    q.match(/^#\s*([a-z]?\d+[a-z]?)$/)?.[1] ??
    q.match(/^stop\s+([a-z]?\d+[a-z]?)$/)?.[1] ??
    null;
  const scored: {
    band: number;
    mk: TermKind | null;
    r: SearchResult;
    score: number;
  }[] = [];
  for (const entries of entryLists)
    for (const e of entries) {
      let best = Infinity;
      let bestLen = Infinity;
      let bestKind: TermKind | null = null;
      for (const { t, k } of e.terms) {
        if (k === "stopDesignation") {
          if (desig !== null && t === desig && best > 0) {
            best = 0;
            bestLen = t.length;
            bestKind = k;
          }
          continue;
        }
        if (desig !== null) continue; // a designation query matches nothing but designations
        const rule = TERM_RULES[k];
        if (q.length < rule.minLen) continue; // too short to match this field
        let s: number;
        if (rule.mode === "exact") {
          if (t !== q) continue;
          s = k === "vehicleIdNum" ? 1 : 0; // a digits-only id match ranks below a full-id match
        } else {
          const i = t.indexOf(q);
          if (i === -1) continue;
          if (rule.mode === "prefix") {
            if (i !== 0) continue; // must match from the start
            // A class prefix must land on a valid boundary: "c" matches "c1"/"c2" but not "ce"/"comeng",
            // and "xt2" (the class) must not bleed into "xt2016" (a unit prefix — its number is 2016, not
            // 2). A named class/unit is reached by its full label/prefix. (Station codes prefix freely.)
            if (k === "vehicleClass" && !classBoundary(t, q)) continue;
          }
          s = t === q ? 0 : i === 0 ? 1 : t[i - 1] === " " ? 2 : 3;
        }
        if (s < best || (s === best && t.length < bestLen)) {
          best = s;
          bestLen = t.length;
          bestKind = k;
        }
      }
      if (best === Infinity) continue;
      // Coarse band: exact/prefix (strong) > word-start > substring.
      scored.push({
        band: best <= 1 ? 0 : best === 2 ? 1 : 2,
        score: best,
        mk: bestKind,
        r: e.result,
      });
    }
  const out: SearchResult[] = [];
  for (const kinds of RESULT_GROUPS) {
    let group = scored.filter((s) => kinds.includes(s.r.kind));
    // On a class query, the vehicle/fleet group is that class's vehicles — drop incidental matches that hit
    // only a headsign/route substring ("hill" in "Swan Hill"), keeping the true vehicleClass matches.
    if (classQuery && kinds.includes("vehicle"))
      group = group.filter((s) => s.mk === "vehicleClass");
    // Each vehicle/fleet's class label + unit id, resolved once (getFleet re-derivation) so the class/unit
    // sort below doesn't call getFleet per comparison.
    const unitBy = new Map<SearchResult, string>();
    const classBy = new Map<SearchResult, string>();
    if (unitSort && kinds.includes("vehicle"))
      for (const s of group) {
        unitBy.set(s.r, unitOf(s.r, q));
        classBy.set(s.r, classOf(s.r));
      }
    group.sort((a, b) => {
      // A class/unit query flattens the live vehicles + dummies of that class into one list (band/score
      // ignored, so a dummy sits at its natural position among the live ones): mode first (keep the mode
      // grouping), then CLASS (so a query spanning classes — "XT" → XT1 then XT2 — groups each class's
      // units together rather than interleaving by unit), then the set's unit (HILL-01 < HILL-02 — a metro
      // unit orders more sensibly than its non-monotonic car ids), then vehicle id. Trams have no unit, so
      // they fall straight to id order.
      if (unitSort && isVehicleish(a.r) && isVehicleish(b.r))
        return (
          modeRank(a.r) - modeRank(b.r) ||
          (classBy.get(a.r) ?? "").localeCompare(classBy.get(b.r) ?? "") ||
          (unitBy.get(a.r) ?? "").localeCompare(
            unitBy.get(b.r) ?? "",
            undefined,
            {
              numeric: true,
            },
          ) ||
          fleetIdOf(a.r) - fleetIdOf(b.r) ||
          a.r.key.localeCompare(b.r.key)
        );
      // Otherwise: relevance first (strong matches lead), then mode is the tie-break WITHIN a band (Tram,
      // Metro Train, …), then fine score, then the kind's own order, then a stable key.
      return (
        a.band - b.band ||
        modeRank(a.r) - modeRank(b.r) ||
        a.score - b.score ||
        kindTiebreak(a.r, b.r, numeric) ||
        a.r.key.localeCompare(b.r.key)
      );
    });
    for (const s of group) {
      const r = s.r;
      if (r.kind === "route") {
        const vs = nestedVariants(r, q);
        out.push(vs === r.variants ? r : { ...r, variants: vs });
      } else out.push(r);
    }
  }
  return out;
}
