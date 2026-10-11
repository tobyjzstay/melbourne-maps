import type { Route } from "@/types/route";
import type { SearchHit, SearchVariant } from "@/types/search";
import type { FleetEntry } from "../lib/search/fleet";
import { Direction, RouteType, Trip } from "@/types/gtfs";
import { Stop } from "@/types/stop";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import { Status } from "../components/StatusDot";
import { VEHICLES } from "../constants";
import { appNow } from "../hooks/useClock";
import { Fleet, getFleet } from "../lib/fleet";
import { vehicleEvidence } from "../lib/live-evidence";
import { getRouteCode } from "../lib/routes";
import { statusOf } from "../lib/status";
import { Variant } from "./types";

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
      /** The keys of the variants the QUERY named, when it named a destination rather than the route
       *  itself. Both the reason the row is here and the instruction to open it — see `matched` in
       *  /api/search. */
      matched?: string[];
      name: string | null; // route_long_name — the wrapper header's line (not itself selectable)
      route: Route; // the representative of the group, for the icon and the header line
      /** The route's variants, rendered nested under it. They arrive WITH the hit — expanding a row
       *  is a UI toggle, not a fetch. */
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

// A vehicle's identity subtext: class · unit · id, dropping any part that's absent (and de-duping identical
// parts, e.g. an unknown fleet whose class label equals its id).
const joinIdentity = (...parts: (string | undefined)[]) =>
  [...new Set(parts.filter((p): p is string => !!p))].join(" · ");

/**
 * The wire variants of a route hit, as the rows this list renders.
 *
 * A straight mapping, not a build: the merge that turns a route's shapes into its variants runs on the
 * server now (the same buildVariants the filter list uses), because doing it here meant downloading
 * every shape of the route — geometry included — to render a few lines of text. See SearchVariant.
 */
export function routeVariantHits(
  variants: readonly SearchVariant[],
): RouteVariantHit[] {
  return variants.map((variant) => ({
    key: variant.key,
    headsign: variant.headsign,
    direction: variant.direction === Direction.Inbound ? "Inbound" : "Outbound",
    suffix: variant.suffix,
    trip: variant.trip,
    variant: {
      archived: variant.archived,
      days: variant.days,
      direction: variant.direction,
      hasSchedule: variant.hasSchedule,
      schedules: variant.schedules,
      shapeIds: variant.shapeIds,
      trip: variant.trip,
      tripCount: variant.tripCount,
    },
  }));
}

/**
 * A live vehicle's row, built from the search hit and the snapshot the client is already polling.
 *
 * The hit is a REFERENCE: it names the vehicle and states only what is static about its run (route,
 * destination, variant). Everything that changes faster than a search response can stay true is
 * resolved here, from the client's own poll — the status dot, and the position the row follows when
 * it is selected. The whole index used to be built here, from a whole-network shape metadata download
 * that no longer exists; see app/api/search/vehicles.ts.
 */
export function vehicleResult(
  hit: Extract<SearchHit, { kind: "vehicle" }>,
  context: {
    approximateIds?: Set<string>;
    at?: number | null;
    ghostIds?: Set<string>;
    layoverIds?: Set<string>;
    observedIds?: Set<string>;
    predictedIds?: Set<string>;
    routeMap: Map<string, Route> | null;
    /** What the sweep says each tram is running — the headboard, which states what the tram is
     *  DISPLAYING. Still consulted for a tram the feed gives no destination for. */
    tramRuns?: Map<string, { destination: string; suffix: string }>;
    vehicleMap: Map<string, transit_realtime.IVehiclePosition>;
  },
): Extract<SearchResult, { kind: "vehicle" }> | null {
  const vehicle = context.vehicleMap.get(hit.id);
  const route = context.routeMap?.get(hit.routeId);
  // Gone from the snapshot since the search answered, or a route this client has not heard of.
  if (!vehicle || !route) return null;
  const vehicleId = vehicle.vehicle?.id ?? "";
  const now = context.at ?? appNow();
  const seen = vehicleEvidence(
    {
      vehicleId: hit.id,
      tripId: vehicle.trip?.tripId,
      startDate: vehicle.trip?.startDate,
      startTime: vehicle.trip?.startTime,
      timestampSec:
        vehicle.timestamp != null ? Number(vehicle.timestamp) : null,
      sweptLive: !!context.tramRuns?.get(vehicleId),
      atLayover: context.layoverIds?.has(vehicleId) ?? false,
      approximate: context.approximateIds?.has(hit.id) ?? false,
      // See the note in DeparturesBoard: approximateIds alone cannot tell a prediction from a sighting.
      predicted: context.predictedIds?.has(hit.id) ?? false,
      ghost: context.ghostIds?.has(hit.id) ?? false,
      observed: context.observedIds?.has(hit.id) ?? false,
    },
    Math.floor(now / 1000),
    VEHICLES.staleSeconds,
  );
  const fleet = vehicleId ? getFleet(route.type, vehicleId) : undefined;
  const name = fleet?.name || "";
  const label = fleet?.label || vehicle.vehicle?.label || "";
  const carIds = fleet?.ids?.map((car) => car.id) ?? [];
  const cls = name && label ? `${name} (${label})` : label || name;
  const identity = joinIdentity(
    cls,
    (fleet?.ids ?? [])
      .map((car) => car.unit)
      .filter(Boolean)
      .join(", "),
    carIds.join(", ") || vehicleId,
  );
  return {
    kind: "vehicle",
    key: `vehicle:${hit.id}`,
    label: getRouteCode(route) ?? "",
    route,
    suffix: hit.suffix,
    status: seen ? statusOf({ ...seen, scheduled: hit.scheduled }) : null,
    primary: hit.headsign,
    secondary: identity || null,
    vehicle,
  };
}

/** A fleet number that is not running — matched locally against the roster, which the client has
 *  compiled in and the server deliberately does not list. See app/lib/search/fleet.ts. */
export function fleetResult(
  entry: Pick<FleetEntry, "routeType" | "vehicleId">,
): Extract<SearchResult, { kind: "fleet" }> | null {
  const hit = entry;
  const fleet = getFleet(hit.routeType, hit.vehicleId);
  if (!fleet) return null;
  const name = fleet.name || "";
  const label = fleet.label || "";
  const cls = name && label ? `${name} (${label})` : label || name;
  const number = fleet.ids?.map((car) => car.id).join(", ") || hit.vehicleId;
  return {
    kind: "fleet",
    key: `fleet:${hit.routeType}:${hit.vehicleId}`,
    label: number,
    routeType: hit.routeType,
    vehicleId: hit.vehicleId,
    fleet,
    // Rendered in the live-vehicle format: no live headsign (the row shows N/A), the fleet class ·
    // number as its secondary identity line — exactly a live vehicle's secondary.
    primary: "",
    secondary: joinIdentity(
      cls,
      (fleet.ids ?? [])
        .map((car) => car.unit)
        .filter(Boolean)
        .join(", "),
      number,
    ),
  };
}
