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
import { fleetClassTokens, lower, T, Term } from "@/app/lib/search/terms";
import { variantSuffix } from "@/app/lib/variants";

/**
 * The vehicles running right now — ONE list, from the MERGED SNAPSHOT.
 *
 * GTFS-R and the TramTracker sweep are not alternatives: the tram feed is patchy enough that much of
 * the running fleet only ever appears through the sweep. A caller asking "what is running" should not
 * have to know that.
 *
 * It used to walk the raw feed, which quietly made that promise false: a tram only the sweep can name
 * is drawn on the map and reachable from every board, and searching its fleet number found nothing
 * (measured: 0 of 8 sweep-named trams were hits, against 8 of 8 feed-reported ones). Reading the
 * snapshot instead means search enumerates exactly what the map draws, by construction rather than by
 * two code paths agreeing — which is the same reason the status dots were moved onto one rule.
 *
 * What is NOT here is the fleet roster. Those 1,660 vehicles are static, compiled into the client
 * already, and a question about them is a question about liveness — which only the merged view can
 * answer. See app/lib/search/fleet.ts.
 *
 * A hit is a REFERENCE. It names the vehicle and states only what is static about the run; the client
 * resolves the dot, the position and the follow-target from the snapshot it is already polling, which
 * is keyed the same way (fleet number, else the trip id).
 */

/** One live vehicle: what it matches on, what it sorts by, and the hit to return. */
export type VehicleEntry = {
  className: string;
  hit: Extract<SearchHit, { kind: "vehicle" }>;
  number: number;
  routeType: RouteType;
  terms: Term[];
  units: string[];
};

/** Melbourne's weekday (0=Mon … 6=Sun) right now — the day a run is judged scheduled against. */
const melbWeekday = () => melbNow(Date.now()).weekday;

/** The match terms and sort keys every live vehicle shares, whichever source placed it. */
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
  if (code) terms.push(T(lower(code), "routeCode"));
  if (headsign) terms.push(T(lower(headsign), "name"));
  if (label) terms.push(T(lower(label), "vehicleClass"));
  if (fleet)
    for (const token of fleetClassTokens(fleet))
      terms.push(T(token, "vehicleClass"));
  const carIds = fleet?.ids?.map((car) => car.id) ?? [];
  terms.push(...idTerms([fleetNumber, ...carIds], /-/));
  for (const car of fleet?.ids ?? [])
    if (car.unit) terms.push(T(lower(car.unit), "vehicleClass"));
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

export async function liveVehicleEntries(
  routeMap: Map<string, Route>,
): Promise<VehicleEntry[]> {
  // Awaited rather than warmed into a module-level cache: it is itself cached for the day, so this
  // resolves instantly after the first call, and nothing has to remember to warm it.
  const attributes = await shapeVehicleAttributes();
  const weekday = melbWeekday();
  const entries = new Map<string, VehicleEntry>();

  // THE LABEL is the one thing only the raw feed carries — VehicleIdentity has no room for it — so it
  // is looked up rather than iterated. Everything else comes from the snapshot, which has already done
  // the route attribution this used to redo through tripShapeId.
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
      // A GHOST is a trip with no rolling stock on it — its id IS the trip id — so there is no fleet
      // number to match on, and passing the trip id as one would mint fleet terms for a tram that does
      // not exist. It still matches on its route and destination.
      record.placement.source === "trip" ? "" : id,
      attribute?.headsign ? getName(route.type, attribute.headsign) : "",
      // `attribute?.isMain`, not `?? false`: an unknown shape has not been judged, and `false` is an
      // assertion that it is NOT the main path (see variantSuffix).
      variantSuffix(attribute?.kind, route.type, attribute?.isMain),
      // No pattern at all (a live-only trip the static feed has never heard of) is not evidence of an
      // unscheduled run, so it counts as scheduled — there is nothing to call off-schedule.
      attribute?.days == null || (attribute.days & (1 << weekday)) !== 0,
      labels.get(id),
    );
    if (entry) entries.set(id, entry);
  }
  return [...entries.values()];
}
