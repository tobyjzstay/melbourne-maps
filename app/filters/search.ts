import type { Route } from "@/types/route";
import type { ShapePath } from "@/types/shape";
import type { SearchDestination } from "@/types/search";
import { Direction, RouteType, Trip } from "@/types/gtfs";
import { Stop } from "@/types/stop";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import { Status } from "../components/StatusDot";
import { VEHICLES } from "../constants";
import { appNow } from "../hooks/useClock";
import { Fleet, getFleet, getFleetRoster } from "../lib/fleet";
import { vehicleEvidence } from "../lib/live-evidence";
import { MODES } from "../lib/modes";
import { once } from "../lib/once";
import { getRouteCode } from "../lib/routes";
import { statusOf } from "../lib/status";
import { variantSuffix } from "../lib/variants";
import {
  classBoundary,
  classMatches,
  parseQuery,
  scoreTerms,
} from "../lib/search/rank";
import {
  fleetClassTokens,
  lower,
  T,
  Term,
  TermKind,
} from "../lib/search/terms";
import type { ShapeDetail } from "@/types/shape";
import { compareIconText, getName } from "./format";
import { melbNow } from "./status";
import { Variant } from "./types";
import { buildVariants } from "./variants";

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
      stop: Stop;
      sub: string | null;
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
      /** The destinations the QUERY named, when it named one rather than the route itself. Both the
       *  reason the row is here and the instruction to open it — see /api/search's `matched`. */
      matched?: SearchDestination[];
      name: string | null; // route_long_name — the wrapper header's line (not itself selectable)
      route: Route; // the representative of the group, for the icon and the header line
      /** Every route_id collapsed into this row — what the row asks for when it is opened. */
      routeIds: string[];
      /** The route's variants, rendered nested under it. Empty until its shapes are fetched: the
       *  server matched the route, the client builds what hangs off it. */
      variants: RouteVariantHit[];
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

// An index entry: the tagged terms we match a query against, plus the result to return on a hit.
type Entry = { result: SearchResult; terms: Term[] };

// A vehicle's identity subtext: class · unit · id, dropping any part that's absent (and de-duping identical
// parts, e.g. an unknown fleet whose class label equals its id).
const joinIdentity = (...parts: (string | undefined)[]) =>
  [...new Set(parts.filter((p): p is string => !!p))].join(" · ");

/**
 * A route's selectable destinations, as the rows nested under it.
 *
 * All that survives of the client's own route index: the ROUTES are matched on the server now (see
 * /api/search), but their variants still have to be built here, from the shapes the client fetched
 * when the row was opened — exactly as the filter list builds its own. Same buildVariants, so the two
 * lists cannot show a route as having different destinations.
 *
 * `details` is the shape detail for this route group ALONE, so the caller narrows the store first.
 */
export function routeVariantHits(
  route: Route,
  details: Map<string, ShapeDetail>,
  shapesMap: Map<string, ShapePath> | null,
  mainShapeIds: Set<string>,
): RouteVariantHit[] {
  if (!shapesMap || details.size === 0) return [];
  const code = getRouteCode(route) ?? "";
  const long = route.longName ?? "";
  const variants: RouteVariantHit[] = [];
  for (const variant of buildVariants(
    [...details.values()],
    shapesMap,
    details,
  )) {
    const { trip } = variant;
    const shapeId = trip.shape_id;
    if (!shapeId) continue;
    // The literal displayed headsign — getName strips the tram "- Stop Dn" suffix.
    const headsign =
      getName(route.type, trip.trip_headsign ?? "") || long || code;
    variants.push({
      key: `variant:${shapeId}`,
      headsign,
      direction:
        variant.direction === Direction.Inbound ? "Inbound" : "Outbound",
      suffix: variantSuffix(
        details.get(shapeId)?.kind,
        route.type,
        mainShapeIds.has(shapeId),
      ),
      trip,
      variant,
    });
  }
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
  return variants;
}

// Build the index over the LIVE vehicles (vehicleMap). Unlike the base index this is dynamic — the caller
// rebuilds it each poll (~hundreds of entries, cheap). Each vehicle resolves its route + destination from
// the already-loaded maps (trip → shape via tripShapeMap → shapeDetails) and its physical identity from the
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
  meta: ShapeDetail | undefined,
  weekday: number,
  evidence: { gtfsr: boolean; tracker: boolean },
): Status | null {
  // No shape or metadata: the vehicle is real but its variant is unresolvable, so there is nothing to
  // call off-schedule. Treated as scheduled rather than accusing it of running an unscheduled trip.
  if (!meta) return statusOf({ ...evidence, scheduled: true });
  // The week comes off the shape now, not a whole-network pattern map.
  const week = meta.schedule;
  const ranToday =
    week && meta.pattern >= 0
      ? (week[weekday]?.length ?? 0) > 0 ||
        (week[(weekday + 6) % 7] ?? []).some((departure) => departure >= 1440)
      : (meta.days & (1 << weekday)) !== 0;
  return statusOf({ ...evidence, scheduled: ranToday });
}

export function buildVehicleIndex({
  vehicleMap,
  routeMap,
  shapeDetails,
  tripShapeMap,
  mainShapeIds,
  shapelessTripIds,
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
  routeMap: Map<string, Route> | null;
  shapeDetails: Map<string, ShapeDetail> | null;
  // trip_ids resolved to NO shape, as opposed to not resolved yet — see the suffix below.
  shapelessTripIds: Set<string>;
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
    const meta = shapeId ? shapeDetails?.get(shapeId) : undefined;
    const routeId = v.trip?.routeId ?? meta?.routeId;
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
            route.type,
            !!shapeId && mainShapeIds.has(shapeId),
          )
        : "";
    const rawHeadsign = tramRun?.destination || (meta?.headsign ?? "");
    const headsign = rawHeadsign ? getName(route.type, rawHeadsign) : "";
    const fleet = vehicleId ? getFleet(route.type, vehicleId) : undefined;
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
        status: seen ? liveStatus(meta, weekday, seen) : null,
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

// Live vehicles and their not-live "dummy" counterparts share ONE group, so a class query interleaves
// them into a single id-sorted list. Every match is shown — the dropdown scrolls (see SearchBar's
// max-h) rather than dropping.
//
// It used to be four groups, in the order the dropdown renders them: route, vehicle+fleet, station,
// stop. Only this one is left here. Routes, stations and stops are matched and ranked by /api/search
// now, which holds the whole network rather than the slice this client happens to have fetched — so
// they never reach this function and the other three groups were ranking an empty list.
const VEHICLE_GROUP: SearchResult["kind"][] = ["vehicle", "fleet"];

// The mode a result sorts by (MODES order) — the mode of its route, or of its fleet.
function modeRank(r: SearchResult): number {
  if (r.kind === "vehicle")
    return modeRankOf(r.route.feed ?? String(r.route.type));
  if (r.kind === "fleet") return modeRankOf(String(r.routeType));
  return MODES.length;
}

// A vehicle/fleet id's leading number — parseInt, not Number, so a metro set ("9027M-9127M-…") still yields
// its first car's number instead of NaN.
const leadNum = (s: string | null | undefined) =>
  parseInt(String(s ?? ""), 10) || 0;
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
        ? getFleet(r.route.type, r.vehicle.vehicle?.id ?? "")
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
        ? getFleet(r.route.type, r.vehicle.vehicle?.id ?? "")
        : undefined;
  // Sort by the class NAME, not the label: a sub-config shares its class's name but carries a distinct
  // label (E1.5 trams have name "E2"/"E1" + label "E1.5"), so keying off the label would split "E2"
  // into "E1.5" then "E2" instead of one id-ordered list. The name unifies them; classes with only a
  // label (most trams) fall back to it, and metro classes still separate by their distinct names.
  return fleet ? lower(fleet.name ?? fleet.label ?? "") : "";
};

// Tie-break within the merged vehicle+fleet group: by route then variant then id for a live vehicle,
// by fleet number for a dummy, by label A-Z for a pairing of the two.
function kindTiebreak(a: SearchResult, b: SearchResult): number {
  if (a.kind === "vehicle" && b.kind === "vehicle")
    return (
      compareIconText(a.label, b.label) || // route
      a.primary.localeCompare(b.primary) || // then variant (destination/headsign)
      leadNum(a.vehicle.vehicle?.id) - leadNum(b.vehicle.vehicle?.id) // same variant → by vehicle id
    );
  if (a.kind === "fleet" && b.kind === "fleet")
    return leadNum(a.label) - leadNum(b.label); // by fleet number, ascending
  return a.label.localeCompare(b.label); // a live/dummy pairing → label A-Z
}

// Scan the entry lists (live vehicles + the fleet dummies a query conjured), and rank them: match band
// (strong first) → mode (Tram, Metro Train, …) → fine score → kind tie-break → a stable key, so equal
// rows never re-order between renders/polls.
export function searchIndex(
  entryLists: Entry[][],
  query: string,
): SearchResult[] {
  const parsed = parseQuery(query);
  const { q, classQuery, unitSort } = parsed;
  if (!q) return [];
  const scored: {
    band: number;
    mk: TermKind | null;
    r: SearchResult;
    score: number;
  }[] = [];
  for (const entries of entryLists)
    for (const e of entries) {
      const hit = scoreTerms(e.terms, parsed);
      if (!hit) continue;
      scored.push({
        band: hit.band,
        score: hit.score,
        mk: hit.matchKind,
        r: e.result,
      });
    }
  const out: SearchResult[] = [];
  {
    let group = scored.filter((s) => VEHICLE_GROUP.includes(s.r.kind));
    // On a class query, the vehicle/fleet group is that class's vehicles — drop incidental matches that hit
    // only a headsign/route substring ("hill" in "Swan Hill"), keeping the true vehicleClass matches.
    if (classQuery) group = group.filter((s) => s.mk === "vehicleClass");
    // Each vehicle/fleet's class label + unit id, resolved once (getFleet re-derivation) so the class/unit
    // sort below doesn't call getFleet per comparison.
    const unitBy = new Map<SearchResult, string>();
    const classBy = new Map<SearchResult, string>();
    if (unitSort)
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
        kindTiebreak(a.r, b.r) ||
        a.r.key.localeCompare(b.r.key)
      );
    });
    for (const s of group) out.push(s.r);
  }
  return out;
}
