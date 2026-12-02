import type { Fleet } from "../fleet";
import { RouteType } from "@/types/gtfs";
import { getFleet, getFleetRoster } from "../fleet";
import { once } from "../once";
import { classBoundary } from "./rank";
import { fleetClassTokens, lower, makeTerm, Term } from "./terms";

/**
 * Fleet numbers that are not running, matched against the roster in app/lib/fleet.ts alone. Client-side:
 * the 1,660-vehicle roster is compiled in, and only the merged view can say what is running (a third of
 * the tram fleet arrives via the TramTracker sweep, not GTFS-R).
 */

/** Key for the "is this fleet number already live?" set. Scoped by mode: metro car "959M" indexes the
 *  core "959", also W8 tram 959, and an unscoped set let that live train hide the tram from a search for
 *  959. */
export const liveFleetKey = (routeType: RouteType, id: string) =>
  `${routeType}|${id}`;

/**
 * Modes whose fleet numbers getFleet can validate against the roster, ordered so an ambiguous number
 * resolves to the likelier mode. Not RegionalCoach: with no roster, getFleet returns a coach for any id,
 * so every query would yield a coach.
 */
const FLEET_MODES: RouteType[] = [
  RouteType.Tram,
  RouteType.Rail,
  RouteType.UrbanRail,
];

export type FleetEntry = {
  /** The class name, not the label: E1.5 trams have name "E2"/"E1" + label "E1.5", and keying off the
   *  label would split "E2" into two lists. */
  className: string;
  /** Sorts the row within a class: a metro set's first car, or a tram's number. */
  number: number;
  routeType: RouteType;
  terms: Term[];
  /** So a unit query sorts by the unit that matched. */
  units: string[];
  vehicleId: string;
};

/** parseInt, not Number, so a metro set ("9027M-9127M-…") yields its first car's number, not NaN. */
export const leadNum = (s: string | null | undefined) =>
  parseInt(String(s ?? ""), 10) || 0;

/**
 * Every id a vehicle answers to, as match terms. Split on `separator` so a metro set "9027M-9927M"
 * matches per car. Each fleet-number token indexes its full form ("213"/"v2227"/"9027m") and, with
 * letters, its digits-only core one rank lower ("2000" puts id 2000 above V2000).
 *
 * Unit ids are not split: "HILL-01" would yield a bare "01" colliding across every prefix (IRS-01,
 * EIRS-01, …). Units are indexed whole as class terms.
 */
export function idTerms(ids: Iterable<string>, separator: RegExp): Term[] {
  const terms: Term[] = [];
  for (const raw of ids) {
    if (!raw) continue;
    for (const part of raw.split(separator)) {
      if (!/^[a-z]*\d+[a-z]*$/i.test(part)) continue;
      const full = lower(part);
      terms.push(makeTerm(full, "vehicleId"));
      const core = part.replace(/\D/g, "");
      if (core !== full) terms.push(makeTerm(core, "vehicleIdNum"));
    }
  }
  return terms;
}

function fleetEntry(
  routeType: RouteType,
  vehicleId: string,
  fleet: Fleet,
): FleetEntry {
  const terms: Term[] = [];
  for (const token of fleetClassTokens(fleet))
    terms.push(makeTerm(token, "vehicleClass"));
  const ids = new Set<string>([vehicleId]);
  for (const car of fleet.ids ?? []) ids.add(car.id);
  terms.push(...idTerms(ids, /[-,\s]+/));
  // The whole unit id as a prefix term, so a full or partial unit id is searchable.
  for (const car of fleet.ids ?? [])
    if (car.unit) terms.push(makeTerm(lower(car.unit), "vehicleClass"));
  return {
    terms,
    routeType,
    vehicleId,
    className: lower(fleet.name ?? fleet.label ?? ""),
    number: leadNum(fleet.ids?.map((car) => car.id).join(", ") || vehicleId),
    units: (fleet.ids ?? []).map((car) => lower(car.unit)).filter(Boolean),
  };
}

/** Static, so built once. */
const rosterIndex = once(
  (): {
    entry: FleetEntry;
    /** Full car ids, not the digits-only core, which collides across modes. */
    liveKeys: string[];
  }[] =>
    getFleetRoster().map(({ routeType, id, fleet }) => {
      const entry = fleetEntry(routeType, id, fleet);
      return {
        entry,
        liveKeys: entry.terms
          .filter((term) => term.k === "vehicleId")
          .map((term) => term.t),
      };
    }),
);

/**
 * The roster rows a query names, minus live vehicles (the live row is richer). A fleet number resolves in
 * every mode that claims it (7001-7022 is a G-class tram and a V/Line Sprinter), and never falls through
 * to the class branch, even when every match is live and the result is empty.
 */
export function dummyFleetEntries(
  query: string,
  liveIds: Set<string>,
): FleetEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  if (/^[a-z]*\d+[mt]?$/.test(q)) {
    const out: FleetEntry[] = [];
    let named = false;
    for (const routeType of FLEET_MODES) {
      const fleet = getFleet(routeType, q);
      if (!fleet) continue;
      named = true;
      if (liveIds.has(liveFleetKey(routeType, q))) continue;
      out.push(fleetEntry(routeType, q, fleet));
    }
    if (named) return out;
  }
  const out: FleetEntry[] = [];
  for (const { entry, liveKeys } of rosterIndex()) {
    if (
      !entry.terms.some(
        (term) => term.k === "vehicleClass" && classBoundary(term.t, q),
      )
    )
      continue;
    if (liveKeys.some((key) => liveIds.has(liveFleetKey(entry.routeType, key))))
      continue;
    out.push(entry);
  }
  return out;
}

/** The unit that starts with `q`: a live consist can span several units, even across classes, so not the
 *  alphabetically first. */
export const matchedUnit = (units: readonly string[], q: string): string =>
  units.filter((unit) => classBoundary(unit, q)).sort()[0] ?? "";
