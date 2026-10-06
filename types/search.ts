import type { RouteId } from "@/generated/route-ids";
import type { Direction, Trip } from "@/types/gtfs";
import type { Stop } from "@/types/stop";

/** Which index a query is scoped to — the search bar's category dropdown, one group per request. */
export type SearchKind = "route" | "stop" | "vehicle";

/**
 * One selectable variant of a route — a destination, and everything the row for it needs.
 *
 * This is the whole reason a route hit is not just an id. The rows nested under a route used to be
 * built on the client from /api/shapes?route_id=, which answers with every shape of the route AND its
 * geometry: 76 KB gzipped for Alamein, 93% of it coordinates that are never drawn, to render seven
 * lines of text and a status dot. The merge that turns shapes into variants happens on the server now
 * (same buildVariants, so the filter list and search cannot disagree), and only its RESULT travels —
 * about 0.5 KB for a typical route.
 *
 * Nothing here is fetched. Selecting a variant is what asks for geometry.
 */
export type SearchVariant = {
  /** Every shape of this variant is archived — the route still runs the path, the feed has merely
   *  reissued the id. Drives the greyed-out archive styling. */
  archived: boolean;
  /** Weekday bitmask (bit0=Mon … bit6=Sun). The status dot's fallback when `hasSchedule` is false. */
  days: number;
  direction: Direction;
  /** True when this variant has a real stopping pattern AND a date-accurate timetable. False means
   *  the dot falls back to `days` rather than reading an empty `schedules` as "not running". */
  hasSchedule: boolean;
  /** The displayed headsign — already stripped of the tram "- Stop Dn" suffix (see getName). */
  headsign: string;
  key: string;
  /** One per merged stopping pattern: its own weekly departures and its own run length. Not unioned —
   *  see VariantSchedule for the service this got wrong when it was. */
  schedules: { departures: number[][]; duration: number }[];
  /** Every shape_id this variant covers, so the dot can tell whether a vehicle is on one of them. */
  shapeIds: string[];
  /** The route-icon variant indicator ("a"/"d" for non-main trams) — see variantSuffix. */
  suffix: string;
  /** The representative trip. Selecting the row selects this; its shape is fetched at that point. */
  trip: Trip;
  /** How many trips run this variant — a tie-break in the row order. */
  tripCount: number;
};

/**
 * One search result.
 *
 * The rule throughout is to return a REFERENCE to anything the client already holds and the record
 * itself only where it does not. Routes are the former — /api/routes is not lazy, so every colour,
 * name and type is already in the client's route map and sending them again would be waste. Stops are
 * the latter: the stop map now only covers the modes switched on, and a result the client cannot render
 * (or fly to, on click) is not a result.
 */
export type SearchHit =
  | {
      kind: "route";
      /** The keys of the variants the query NAMED, set only when it matched a destination rather than
       *  the route's own code or name. Both the reason the row is here and the instruction to expand
       *  it (see routeIdentityMatch); absent means the route itself matched and the row stays
       *  collapsed. */
      matched?: string[];
      /** Every route_id collapsed into this row — the same grouping the filter list applies, so search
       *  and the filter cannot disagree about what one route is. The client picks the representative. */
      routeIds: RouteId[];
      /** Every selectable variant, in display order. Present whether or not the row is expanded —
       *  expanding is a UI toggle, not a fetch. */
      variants: SearchVariant[];
    }
  | {
      /** The parent-station id. The badge code ("MCE") is derived from it — see stationCode. */
      id: string;
      kind: "station";
      name: string;
      /** Every rail platform of the station, as records rather than ids.
       *
       *  Selecting a station fits the map to its platforms, and selecting one of the rows nested
       *  under it selects that stop — so the records are wanted the moment the user clicks. A
       *  reference would put a round-trip in front of every station selection to save about a
       *  kilobyte on the few queries that return one. Which of them are the CODED platforms the rows
       *  show is the client's call, through the same platformStops both sides share. */
      stops: Stop[];
    }
  | {
      /** The displayed destination, already stripped (getName). Empty when nothing states one, and
       *  the row then reads N/A exactly as a not-live fleet row does. */
      headsign: string;
      /** `vehicle.vehicle.id`, else the trip id — how the client keys its vehicle map. */
      id: string;
      /** A vehicle running right now.
       *
       *  A REFERENCE to the live one, not a description of it. `id` is the key the client's own
       *  vehicle map uses, and the client resolves the things that change faster than a search
       *  response can stay true — the status dot, the position, the follow-target — from the snapshot
       *  it is already polling. What travels is only what is static about the run: where it is going,
       *  which route, which variant. The identity line (class · unit · car ids) is derived client-side
       *  from the same pure getFleet the server matched on. */
      kind: "vehicle";
      routeId: RouteId;
      /** Whether this run's stopping pattern is scheduled on today's weekday. The other half of the
       *  status dot: the client knows whether the vehicle is REPORTING, this says whether it is
       *  supposed to be — an off-schedule extra reads amber rather than live. Resolved here because
       *  it needs the shape's timetable, which the client no longer downloads. */
      scheduled: boolean;
      /** Route-icon variant indicator ("a"/"d" for non-main trams) — see variantSuffix. */
      suffix: string;
    }
  | {
      kind: "stop";
      /** The whole list-shape record, not a reference: the row needs the name, the modes (for its icon)
       *  and the flag numbers anyway, which is most of it, and the two remaining fields are the
       *  coordinates the click flies to. Merge it into the stop map on arrival. */
      stop: Stop;
    };

/** What GET /api/search answers with. */
export type SearchResponse = {
  hits: SearchHit[];
  /** How many matched in total, which is not always how many came back.
   *
   *  Vehicles are never capped — the whole live fleet is 1,832 and the heaviest query returns 129
   *  rows in under a kilobyte. Routes and stops are, because a two-character name fragment is not the
   *  narrow thing it sounds like: "st" is inside most Melbourne street names, so it matches 15,434
   *  stops (537 KB) and 598 routes (312 KB, each carrying its variants). The ranking means the cap
   *  keeps the GOOD matches — exact and prefix hits band above mid-word ones — but the user is still
   *  owed the fact that there are more. */
  total: number;
};
