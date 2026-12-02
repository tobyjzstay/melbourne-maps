import type { Route } from "@/types/route";
import type { SearchHit, SearchVariant } from "@/types/search";
import type { FleetEntry } from "../lib/search/fleet";
import { Direction, RouteType, Trip } from "@/types/gtfs";
import { Stop } from "@/types/stop";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import { Status } from "../lib/status";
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

// One of a route's variants, nested under its route wrapper.
export type RouteVariantHit = {
  direction: string;
  headsign: string;
  key: string;
  suffix: string; // a/d for non-main trams; see variantSuffix
  trip: Trip;
  variant: Variant; // schedule + shapeIds for the live status dot (variantStatus)
};

export type PlatformHit = {
  key: string;
  label: string; // "Platform 9"
  stop: Stop;
};

// Stops/stations are single rows (`sub` is the muted second line). A route is a wrapper whose
// `variants` are its distinct destinations, nested under it.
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
      label: string;
      platforms: PlatformHit[];
      station: StationSel;
    }
  | {
      key: string;
      kind: "route";
      label: string; // the route code: drives the icon and the ranking sort key
      /** Keys of the variants the query named, when it named a destination rather than the route
       *  itself: both why the row is here and which variants to open. See `matched` in /api/search. */
      matched?: string[];
      name: string | null; // route_long_name, the wrapper's header line (not itself selectable)
      route: Route; // the group's representative
      /** Arrive with the hit: expanding a row is a UI toggle, not a fetch. */
      variants: RouteVariantHit[];
    }
  | {
      key: string;
      kind: "vehicle";
      label: string;
      primary: string; // headsign
      route: Route;
      secondary: string | null; // fleet class + fleet/unit number
      status: Status | null;
      suffix: string; // a/d for non-main trams; see variantSuffix
      vehicle: transit_realtime.IVehiclePosition;
    }
  | {
      fleet: Fleet;
      key: string;
      // A fleet number that isn't live right now, built from fleet.ts alone (no GTFS-R). Selecting it opens
      // the fleet panel, which for trams locates the physical tram via TramTracker.
      kind: "fleet";
      label: string; // the ranking sort key
      primary: string; // empty, so the row renders N/A like a live vehicle
      routeType: RouteType; // drives getFleet and whether a TramTracker locate is possible
      secondary: string | null; // e.g. "Z3 · 213"
      vehicleId: string;
    };

// De-duped, e.g. an unknown fleet whose class label equals its id.
const joinIdentity = (...parts: (string | undefined)[]) =>
  [...new Set(parts.filter((p): p is string => !!p))].join(" · ");

/**
 * A straight mapping: the variant merge runs on the server (the same buildVariants the filter list uses),
 * because doing it here meant downloading every shape of the route, geometry included.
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
 * The hit names the vehicle and states only what is static about its run (route, destination, variant).
 * Whatever can't stay true for the life of a search response is resolved here from the client's own poll:
 * the status dot, and the position a selected row follows.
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
    /** Trams the sweep saw live; only membership is read. */
    sweptTrams?: Map<string, { destination: string; suffix: string }>;
    vehicleMap: Map<string, transit_realtime.IVehiclePosition>;
  },
): Extract<SearchResult, { kind: "vehicle" }> | null {
  const vehicle = context.vehicleMap.get(hit.id);
  const route = context.routeMap?.get(hit.routeId);
  // Gone from the snapshot since the search answered, or a route this client hasn't heard of.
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
      sweptLive: !!context.sweptTrams?.get(vehicleId),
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

/** A fleet number that is not running, matched locally against the roster, which the client has compiled in
 *  and the server deliberately does not list. See app/lib/search/fleet.ts. */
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
    // The live-vehicle format: no headsign (the row shows N/A), fleet class · number as the secondary line.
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
