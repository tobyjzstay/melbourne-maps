import type { RouteId } from "@/generated/route-ids";
import type { Direction } from "@/types/gtfs";
import type { Stop } from "@/types/stop";

/** Which index a query is scoped to — the search bar's category dropdown, one group per request.
 *
 *  `vehicle` is deliberately absent: live vehicles come from the realtime poll and the not-live "fleet"
 *  rows from the static roster in app/lib/fleet.ts, so both are matched on the client with no data the
 *  server holds. They are also never ranked against routes or stops (see RESULT_GROUPS), so nothing is
 *  lost by splitting the two halves across the wire. */
export type SearchKind = "route" | "stop";

/** One destination of a matched route: enough to show the row before its variants are fetched. */
export type SearchDestination = {
  direction: Direction;
  /** The displayed headsign — already stripped of the tram "- Stop Dn" suffix (see getName). */
  headsign: string;
  /** A shape running this destination. The client resolves it to a variant once it has the route's
   *  shapes, which is robust to the merge: a reissued shape_id still lands in the right group. */
  shapeId: string;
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
      /** Set ONLY when the query matched a destination rather than the route's own code or name. It is
       *  both the reason the row is here and the instruction to expand it (see routeIdentityMatch);
       *  absent means the route itself matched, and its variants stay collapsed. */
      matched?: SearchDestination[];
      /** Every route_id collapsed into this row — the same grouping the filter list applies, so search
       *  and the filter cannot disagree about what one route is. The client picks the representative. */
      routeIds: RouteId[];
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
      kind: "stop";
      /** The whole list-shape record, not a reference: the row needs the name, the modes (for its icon)
       *  and the flag numbers anyway, which is most of it, and the two remaining fields are the
       *  coordinates the click flies to. Merge it into the stop map on arrival. */
      stop: Stop;
    };

/** What GET /api/search answers with. */
export type SearchResponse = {
  hits: SearchHit[];
  /** True when the cap was reached and there were more — the UI can say so rather than implying the
   *  list is everything. */
  truncated: boolean;
};
