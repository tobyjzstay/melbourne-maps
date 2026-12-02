import type { RouteId } from "@/generated/route-ids";
import type { Direction, Trip } from "@/types/gtfs";
import type { Stop } from "@/types/stop";

/** The index a query is scoped to: the search bar's category dropdown, one group per request. */
export type SearchKind = "route" | "stop" | "vehicle";

/**
 * One selectable variant of a route, with everything its row needs. Merged on the server by the same
 * buildVariants as the filter list (so the two can't disagree), and only the result travels: ~0.5 KB a
 * route, against 76 KB gzipped of shapes and geometry for Alamein. Selecting it fetches the geometry.
 */
export type SearchVariant = {
  /** Weekday bitmask (bit0=Mon … bit6=Sun). The status dot's fallback when `hasSchedule` is false. */
  days: number;
  direction: Direction;
  /** A real stopping pattern and a date-accurate timetable. False means the dot falls back to `days`
   *  rather than reading an empty `schedules` as "not running". */
  hasSchedule: boolean;
  /** Already stripped of the tram "- Stop Dn" suffix (see getName). */
  headsign: string;
  key: string;
  /** One per merged stopping pattern, not unioned: see VariantSchedule for why. */
  schedules: { departures: number[][]; duration: number }[];
  /** So the dot can tell whether a vehicle is on one of them. */
  shapeIds: string[];
  /** "a"/"d" for non-main trams (see variantSuffix). */
  suffix: string;
  /** The representative trip. Selecting the row selects this, and fetches its shape. */
  trip: Trip;
  /** A tie-break in the row order. */
  tripCount: number;
};

/**
 * One search result: a reference to anything the client already holds, the record itself where it
 * doesn't. Routes are references (/api/routes isn't lazy); stops are records, since the stop map covers
 * only the modes switched on and a result the client can't render or fly to is not a result.
 */
export type SearchHit =
  | {
      kind: "route";
      /** The keys of the variants the query named, set only when it matched a destination rather than
       *  the route's own code or name; the row then expands (see routeIdentityMatch). */
      matched?: string[];
      /** Every route_id collapsed into this row, grouped as the filter list does. */
      routeIds: RouteId[];
      /** In display order, whether or not the row is expanded: expanding is a toggle, not a fetch. */
      variants: SearchVariant[];
    }
  | {
      /** The parent-station id; the badge code ("MCE") derives from it (stationCode). */
      id: string;
      kind: "station";
      name: string;
      /** Every rail platform of the station, as records: selecting a station fits the map to them, so a
       *  reference would put a round trip before every station selection to save about a kilobyte. Which
       *  are the coded platforms the rows show is the client's call (platformStops). */
      stops: Stop[];
    }
  | {
      /** Already stripped (getName). Empty when nothing states one, and the row reads N/A. */
      headsign: string;
      /** `vehicle.vehicle.id`, else the trip id: the client's vehicle-map key. */
      id: string;
      /** A vehicle running now, as a reference: the client resolves what changes faster than a search
       *  response stays true (status dot, position, follow-target) from the snapshot it already polls.
       *  Only the static parts of the run travel; the identity line comes from the same getFleet the
       *  server matched on. */
      kind: "vehicle";
      routeId: RouteId;
      /** This run's stopping pattern is scheduled on today's weekday, the other half of the status dot:
       *  an off-schedule extra reads amber. Resolved here because it needs the shape's timetable. */
      scheduled: boolean;
      /** "a"/"d" for non-main trams (see variantSuffix). */
      suffix: string;
    }
  | {
      kind: "stop";
      /** The whole list record: the row needs the name, modes and flag numbers anyway, and the rest are
       *  the coordinates the click flies to. Merge it into the stop map on arrival. */
      stop: Stop;
    };

export type SearchResponse = {
  hits: SearchHit[];
  /** How many matched in total, not always how many came back. Vehicles are never capped (the whole
   *  fleet is 1,832). Routes and stops are: "st" matches 15,434 stops (537 KB) and 598 routes (312 KB).
   *  Ranking keeps the exact and prefix hits, but the user is still owed the fact there are more. */
  total: number;
};
