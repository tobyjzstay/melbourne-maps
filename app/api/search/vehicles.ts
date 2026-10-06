import type { RouteId } from "@/generated/route-ids";
import type { Route } from "@/types/route";
import type { SearchHit } from "@/types/search";
import { RouteType } from "@/types/gtfs";
import { getLatestFeed } from "@/app/api/gtfs/vehiclepositions/feed";
import { sweepLiveTrams } from "@/app/api/tram-sweep";
import { shapeVehicleAttributes, tripShapeId } from "@/app/api/util";
import { getName } from "@/app/filters/format";
import { melbNow } from "@/app/filters/status";
import { getFleet } from "@/app/lib/fleet";
import { getRouteCode } from "@/app/lib/routes";
import { idTerms, leadNum } from "@/app/lib/search/fleet";
import { fleetClassTokens, lower, T, Term } from "@/app/lib/search/terms";
import { variantSuffix } from "@/app/lib/variants";

/**
 * The vehicles running right now — ONE list, from both sources.
 *
 * GTFS-R and the TramTracker sweep are not alternatives: the tram feed is patchy enough that a third
 * of the running fleet only ever appears in the sweep (measured live: 174 trams in GTFS-R against 363
 * swept, with no G-class tram in the feed at all). A caller asking "what is running" should not have
 * to know that, so this unifies them and the split stops at this file.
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

  // ── TramTracker first, because it wins where the two disagree: the headboard states what the tram
  // is DISPLAYING, which is what a rider reads and what the map marker already shows.
  const sweep = await sweepLiveTrams().catch(() => null);
  for (const tram of sweep?.trams ?? []) {
    const route = tram.routeId ? routeMap.get(tram.routeId) : undefined;
    if (!route) continue; // a route number with no GTFS route — nothing to attribute it to
    const fleetNumber = String(tram.vehicleNo);
    const entry = entryFor(
      fleetNumber,
      route,
      fleetNumber,
      tram.destination ? getName(route.type, tram.destination) : "",
      String(tram.headBoardRouteNo ?? "").replace(/^\d+/, ""),
      // The sweep describes a tram that IS running; it says nothing about a timetable, and a tram on
      // the road is not evidence of an off-schedule one.
      true,
      null,
    );
    if (entry) entries.set(fleetNumber, entry);
  }

  // ── then the feed, for everything it has that the sweep did not place (every mode but trams, and
  // the trams the sweep missed).
  for (const { vehicle } of getLatestFeed()?.entity ?? []) {
    if (!vehicle) continue;
    const id = vehicle.vehicle?.id ?? vehicle.trip?.tripId ?? null;
    if (!id || entries.has(id)) continue;
    const tripId = vehicle.trip?.tripId;
    const shapeId = tripId ? tripShapeId(tripId) : null;
    const attribute = shapeId ? attributes.get(shapeId) : undefined;
    const routeId = attribute?.routeId ?? vehicle.trip?.routeId ?? undefined;
    const route = routeId ? routeMap.get(routeId) : undefined;
    if (!route) continue; // need a route for the badge and the route-based fields
    const entry = entryFor(
      id,
      route,
      vehicle.vehicle?.id ?? "",
      attribute?.headsign ? getName(route.type, attribute.headsign) : "",
      variantSuffix(attribute?.kind, route.type, attribute?.isMain ?? false),
      // No pattern at all (a live-only trip the static feed has never heard of) is not evidence of an
      // unscheduled run, so it counts as scheduled — there is nothing to call off-schedule.
      attribute?.days == null || (attribute.days & (1 << weekday)) !== 0,
      vehicle.vehicle?.label,
    );
    if (entry) entries.set(id, entry);
  }
  return [...entries.values()];
}
