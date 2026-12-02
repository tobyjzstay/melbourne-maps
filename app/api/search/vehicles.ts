import type { RouteId } from "@/generated/route-ids";
import type { Route } from "@/types/route";
import type { SearchHit } from "@/types/search";
import { RouteType } from "@/types/gtfs";
import { getLatestFeed } from "@/app/api/gtfs/vehiclepositions/feed";
import { shapeVehicleAttributes } from "@/app/api/util";
import { vehicleSnapshot } from "@/app/api/vehicles/snapshot";
import { getName } from "@/app/filters/format";
import { melbNow } from "@/app/filters/status";
import { getFleet } from "@/app/lib/fleet";
import { getRouteCode } from "@/app/lib/routes";
import { idTerms, leadNum } from "@/app/lib/search/fleet";
import {
  fleetClassTokens,
  lower,
  makeTerm,
  Term,
} from "@/app/lib/search/terms";
import { variantSuffix } from "@/app/lib/variants";

export type VehicleEntry = {
  className: string;
  hit: Extract<SearchHit, { kind: "vehicle" }>;
  number: number;
  routeType: RouteType;
  terms: Term[];
  units: string[];
};

/** Melbourne's weekday (0=Mon … 6=Sun), the day a run is judged scheduled against. */
const melbWeekday = () => melbNow(Date.now()).weekday;

function entryFor(
  id: string,
  route: Route,
  fleetNumber: string,
  headsign: string,
  suffix: string,
  scheduled: boolean,
  label?: string | null,
): VehicleEntry | null {
  const code = getRouteCode(route) ?? "";
  const fleet = fleetNumber ? getFleet(route.type, fleetNumber) : null;
  const terms: Term[] = [];
  if (code) terms.push(makeTerm(lower(code), "routeCode"));
  if (headsign) terms.push(makeTerm(lower(headsign), "name"));
  if (label) terms.push(makeTerm(lower(label), "vehicleClass"));
  if (fleet)
    for (const token of fleetClassTokens(fleet))
      terms.push(makeTerm(token, "vehicleClass"));
  const carIds = fleet?.ids?.map((car) => car.id) ?? [];
  terms.push(...idTerms([fleetNumber, ...carIds], /-/));
  for (const car of fleet?.ids ?? [])
    if (car.unit) terms.push(makeTerm(lower(car.unit), "vehicleClass"));
  if (terms.length === 0) return null;
  return {
    terms,
    hit: {
      kind: "vehicle",
      id,
      routeId: route.id as RouteId,
      headsign,
      suffix,
      scheduled,
    },
    className: lower(fleet?.name ?? fleet?.label ?? ""),
    number: leadNum(fleetNumber),
    units: (fleet?.ids ?? []).map((car) => lower(car.unit)).filter(Boolean),
    routeType: route.type,
  };
}

/**
 * The vehicles running right now, from the merged snapshot, so search enumerates exactly what the map
 * draws. Walking the raw feed found 0 of 8 sweep-only trams (the tram feed is patchy enough that much
 * of the fleet only appears through the sweep).
 *
 * The static fleet roster is not here: it's compiled into the client (app/lib/search/fleet.ts). A hit
 * is a reference: the client resolves the dot, position and follow-target from the snapshot it already
 * polls, keyed the same way (fleet number, else trip id).
 */
export async function liveVehicleEntries(
  routeMap: Map<string, Route>,
): Promise<VehicleEntry[]> {
  // Itself cached for the day, so no module-level warm cache is needed.
  const attributes = await shapeVehicleAttributes();
  const weekday = melbWeekday();
  const entries = new Map<string, VehicleEntry>();

  // The label is the one thing only the raw feed carries (VehicleIdentity has no room for it).
  const labels = new Map<string, string>();
  for (const { vehicle } of getLatestFeed()?.entity ?? []) {
    const id = vehicle?.vehicle?.id;
    if (id && vehicle?.vehicle?.label) labels.set(id, vehicle.vehicle.label);
  }

  for (const [id, record] of (await vehicleSnapshot()).byId) {
    if (entries.has(id)) continue;
    const routeId = record.meta.routeId;
    const route = routeId ? routeMap.get(routeId) : undefined;
    if (!route) continue; // need a route for the badge and the route-based fields
    const attribute = record.meta.shapeId
      ? attributes.get(record.meta.shapeId)
      : undefined;
    const entry = entryFor(
      id,
      route,
      // A ghost's id is its trip id; as a fleet number it would mint terms for a nonexistent tram.
      record.placement.source === "trip" ? "" : id,
      attribute?.headsign ? getName(route.type, attribute.headsign) : "",
      // Not `?? false`: an unknown shape is unjudged, and `false` asserts it is not the main path.
      variantSuffix(attribute?.kind, route.type, attribute?.isMain),
      // No pattern at all (a live-only trip) is no evidence of an unscheduled run.
      attribute?.days == null || (attribute.days & (1 << weekday)) !== 0,
      labels.get(id),
    );
    if (entry) entries.set(id, entry);
  }
  return [...entries.values()];
}
