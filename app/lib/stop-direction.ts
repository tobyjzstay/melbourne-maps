import { RouteType } from "@/types/gtfs";

/** Where a trip meets a stop: 'T' through (it passes), 'O' origin (it starts), 'D' destination. */
export type StopPosition = "T" | "O" | "D";

export type StopDirectionRow = {
  dir: number;
  pos: StopPosition;
  route_id: string;
  route_type: number;
};

// Loop routes return to where they started, so direction_id says nothing about travel direction: the
// tram City Circle (35) and the metro City Circle Line (aus:vic:vic-02-CCL), excluded ahead of its
// first trips.
export const DIRECTION_LOOP_ROUTES = ["35", "City Circle"];

// Per-stop route exclusions from the direction vote. Moonee Ponds Junction #32 (its two stop records) is
// a junction, not a terminus: route 82 runs opposite to the through route (59) there and would deadlock
// an otherwise-unanimous vote, so drop route 82's vote at those stops.
export const DIRECTION_ROUTE_EXCLUSIONS: Record<string, string> = {
  "19269": "82",
  "19608": "82",
};

// Mode priority for a multimodal stop's "primary" mode — the vote uses only that mode's routes, because
// direction_id conventions aren't comparable across modes (a tram and a bus sharing a stop can label the
// same physical direction oppositely). Lower rank wins; rail/tram outrank road modes.
export const DIRECTION_MODE_PRIORITY: Record<number, number> = {
  [RouteType.Tram]: 0,
  [RouteType.UrbanRail]: 1,
  [RouteType.Rail]: 2,
  [RouteType.LongDistanceRail]: 3,
  [RouteType.RegionalCoach]: 4,
  [RouteType.RegionalBus]: 5,
  [RouteType.Bus]: 6,
  [RouteType.ReplacementBus]: 7,
};

/** A stop's single travel direction (GTFS direction_id 0 Outbound / 1 Inbound), or null. Each
 *  primary-mode route votes once: from trips passing through, or, if it only starts/ends here, from
 *  trips originating here. A route running both ways or routes disagreeing gives null rather than a
 *  coin toss.
 *
 *  Computed once per ingest (scripts/build-stop-directions.ts); per request it cost ~15 ms a stop
 *  against 15.7M stop_times rows. */
export function voteDirection(rows: readonly StopDirectionRow[]): 0 | 1 | null {
  if (rows.length === 0) return null;

  let primaryRank = Infinity;
  for (const row of rows)
    primaryRank = Math.min(
      primaryRank,
      DIRECTION_MODE_PRIORITY[row.route_type] ?? 99,
    );

  const perRoute = new Map<
    string,
    { origin: Set<0 | 1>; through: Set<0 | 1> }
  >();
  for (const row of rows) {
    if ((DIRECTION_MODE_PRIORITY[row.route_type] ?? 99) !== primaryRank)
      continue;
    let entry = perRoute.get(row.route_id);
    if (!entry) {
      entry = { through: new Set(), origin: new Set() };
      perRoute.set(row.route_id, entry);
    }
    if (row.pos === "T") entry.through.add(row.dir as 0 | 1);
    else if (row.pos === "O") entry.origin.add(row.dir as 0 | 1);
  }

  const votes = new Set<0 | 1>();
  for (const { through, origin } of perRoute.values()) {
    // Through trips define the stop's physical direction; with none, the route terminates here, so its
    // departures do. A route running both ways (either set holding both) makes the stop ambiguous.
    const source = through.size ? through : origin;
    if (source.size === 2) return null;
    if (source.size === 1) votes.add([...source][0]);
    // source.size === 0 → this route only ever terminates here (never departs) → abstain
  }
  return votes.size === 1 ? [...votes][0] : null;
}
