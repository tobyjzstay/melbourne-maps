import type { Fleet } from "../fleet";
import { RouteType } from "@/types/gtfs";
import { getFleet, getFleetRoster } from "../fleet";
import { once } from "../once";
import { classBoundary } from "./rank";
import { fleetClassTokens, lower, T, Term } from "./terms";

/**
 * Fleet numbers that are NOT running — matched against the roster in app/lib/fleet.ts alone.
 *
 * Client-side on purpose. The roster is 1,660 hand-maintained vehicles that change when the fleet
 * does, not when the network moves, and the client already has every byte of it compiled in. Asking a
 * server to list them would have sent 100 rows for "g1" that the client could produce for free, and
 * the server cannot even decide which of them are running: a third of the tram fleet reaches the map
 * through the TramTracker sweep rather than GTFS-R, so liveness is a question only the merged view
 * can answer.
 */

/** Key for the "is this fleet number already live?" set.
 *
 *  Scoped BY MODE, because a bare fleet number means different vehicles in different ones: metro car
 *  "959M" indexes the core "959", which is also W8 tram 959 — and an unscoped set let that live train
 *  suppress the tram entirely, so searching 959 returned nothing while 6018 (a number no live car
 *  happens to share) worked. Only a live vehicle of the SAME mode can stand in for a fleet entry. */
export const liveFleetKey = (routeType: RouteType, id: string) =>
  `${routeType}|${id}`;

/**
 * Modes whose fleet numbers are enumerable from fleet.ts (getFleet validates an id against the
 * roster's ranges/maps). Ordered so a number that could belong to more than one mode resolves to the
 * likelier one. RegionalCoach is deliberately excluded: it has no roster (getFleet returns a generic
 * coach for ANY id), so it cannot distinguish a real number from a typo — every query would otherwise
 * yield a coach dummy.
 */
const FLEET_MODES: RouteType[] = [
  RouteType.Tram,
  RouteType.Rail,
  RouteType.UrbanRail,
];

/** One roster vehicle: what it matches on, and the keys it sorts by. */
export type FleetEntry = {
  /** The class NAME, not the label: a sub-config shares its class's name but carries a distinct label
   *  (E1.5 trams have name "E2"/"E1" + label "E1.5"), so keying off the label would split "E2" into
   *  "E1.5" then "E2" instead of one id-ordered list. */
  className: string;
  /** The id its row sorts by within a class — a metro set's first car, or a tram's number. */
  number: number;
  routeType: RouteType;
  terms: Term[];
  /** Unit ids, so a unit query sorts by the unit that actually matched. */
  units: string[];
  vehicleId: string;
};

/** A vehicle/fleet id's leading number — parseInt, not Number, so a metro set ("9027M-9127M-…") still
 *  yields its first car's number instead of NaN. */
export const leadNum = (s: string | null | undefined) =>
  parseInt(String(s ?? ""), 10) || 0;

/**
 * Every id a vehicle answers to, as match terms.
 *
 * Split on `separator` so a metro set "9027M-9927M" (or a long run-id) is matchable per car. Each
 * fleet-number-shaped token indexes its full form (exact: "213"/"v2227"/"9027m") and, when it has
 * letters, its digits-only core (exact, one rank lower — so "2000" puts id 2000 above V2000). The
 * alpha is thus optional but the number is whole.
 *
 * NOTE: unit ids are deliberately NOT split — "HILL-01" would yield the bare "01", a number that
 * collides across every prefix (IRS-01, EIRS-01, …). Units are indexed whole as class terms.
 */
export function idTerms(ids: Iterable<string>, separator: RegExp): Term[] {
  const terms: Term[] = [];
  for (const raw of ids) {
    if (!raw) continue;
    for (const part of raw.split(separator)) {
      if (!/^[a-z]*\d+[a-z]*$/i.test(part)) continue;
      const full = lower(part);
      terms.push(T(full, "vehicleId"));
      const core = part.replace(/\D/g, "");
      if (core !== full) terms.push(T(core, "vehicleIdNum"));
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
    terms.push(T(token, "vehicleClass"));
  const ids = new Set<string>([vehicleId]);
  for (const car of fleet.ids ?? []) ids.add(car.id);
  terms.push(...idTerms(ids, /[-,\s]+/));
  // The whole unit id as a class-style prefix term, so a full or partial unit id is searchable — the
  // split above only yields its parts.
  for (const car of fleet.ids ?? [])
    if (car.unit) terms.push(T(lower(car.unit), "vehicleClass"));
  return {
    terms,
    routeType,
    vehicleId,
    className: lower(fleet.name ?? fleet.label ?? ""),
    number: leadNum(fleet.ids?.map((car) => car.id).join(", ") || vehicleId),
    units: (fleet.ids ?? []).map((car) => lower(car.unit)).filter(Boolean),
  };
}

/** The whole roster, pre-built into match-ready entries. Static, so built once. */
const rosterIndex = once(
  (): {
    entry: FleetEntry;
    /** The full car ids to check for liveness — NOT the digits-only core, which collides across modes. */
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
 * The roster rows a query names, minus any whose vehicle is live — the live row is richer.
 *
 * A fleet-number-shaped query resolves to the vehicles carrying that number, in EVERY mode that claims
 * it: a bare number is genuinely ambiguous (7001-7022 is both a G-class tram and a V/Line Sprinter),
 * and returning the first match made the Sprinter unreachable. A number that names a vehicle never
 * falls through to the class branch, including when every mode's is live and the result is empty.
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

/** The unit a row sorts by for a unit query — the one that STARTS WITH it. A live vehicle is often a
 *  coupled consist spanning several units, sometimes across classes, so this must be the unit that
 *  actually matched rather than the alphabetically first. */
export const matchedUnit = (units: readonly string[], q: string): string =>
  units.filter((unit) => classBoundary(unit, q)).sort()[0] ?? "";
