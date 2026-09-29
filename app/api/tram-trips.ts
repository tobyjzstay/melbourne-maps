import {
  getRouteVariants,
  getShapeTrips,
  getStopNames,
  getTramRouteIdByNumber,
  stopTimesForTrip,
} from "@/app/api/util";
import { gtfsLocalToUtcIso } from "@/app/lib/gtfs";
import { getTramStopNames } from "@/app/api/tramtracker/ws3";
import type { HistoryStop } from "@/app/api/tram-history";
import {
  mainPatternPositions,
  matchRecordedRun,
  runDirection,
  splitRecordedRuns,
  type StopPositions,
} from "@/app/api/tram-runs";

// One tram's day, as TRIPS: the archive's stops cut into runs, each run matched, and consecutive runs on
// the same trip joined into one row.
//
// Lives here rather than in a route because two views need exactly these rows and must not drift — the
// per-vehicle page shows one tram's, the fleet-wide table indexes every tram's. It is also where the
// expensive lookups are cached: stop names, a route's headsigns, a shape's trips. Building a whole day in
// one pass is only affordable because those caches are shared across the trams, not rebuilt per tram.

export type TripRow = {
  deltaMs: number | null;
  destination: string;
  endAt: number;
  /** The GTFS route the match was made against. Always the base number, because GTFS has 24 tram
   *  routes and no suffixed variants — which is exactly what makes it worth showing beside
   *  TramTracker's headboard. */
  gtfsHeadboard: string;
  /** Stops that land before one the run already passed, counted against the run's OWN direction. */
  outOfOrder: number;
  routeNo: string;
  /** The matched trip's scheduled calls, for drawing the row against what it was meant to do. */
  scheduled: { at: number; name: string; stopId: string }[];
  score: number | null;
  /** How many recorded runs this row was assembled from. More than one means the reading was cut. */
  segments: number;
  /** The GTFS service day the matched trip belongs to, as YYYYMMDD. Not the same as the wall-clock day:
   *  a service day runs past midnight, and on the night the next one has already started they overlap —
   *  5 Sep's last trip arrived 04:32 while 6 Sep's first departed 01:56. This is the only honest key for
   *  "the 5 Sep dataset". */
  serviceDay: string;
  /** The variant the match scored. Can name a different pattern from `tripId` on a catalogue-tier
   *  match — the shape is what the tram is driving, the trip is where the times come from. */
  shapeId: string | null;
  startAt: number;
  stops: {
    at: number;
    heardAt: number;
    name: string;
    position: number | null;
    /** Which TramTracker endpoint the shown time came from — see HistoryStop.source. */
    source: "plan" | "board";
    stopId: string;
  }[];
  tier: string | null;
  tripId: string | null;
  /** What TramTracker said the tram was displaying and where it said it was going. Carries the
   *  suffixed services (6a, 58a) that GTFS models as no route at all. */
  ttHeadboard: string;
  ttHeadsign: string;
  up: boolean | null;
  via: string | null;
};

function commonest<T extends string | boolean | null>(values: T[]): T | null {
  const counts = new Map<T, number>();
  for (const value of values) {
    if (value === "" || value == null) continue;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  let best: T | null = null;
  let most = 0;
  for (const [value, count] of counts)
    if (count > most) {
      best = value;
      most = count;
    }
  return best;
}

/**
 * A builder for a run of work, holding the lookups every row needs.
 *
 * Async only because TramTracker's stop names come from an offline blob that is loaded once; everything
 * after that is synchronous, so a caller can build thousands of rows in a loop.
 */
export async function tripRowBuilder(): Promise<
  (stops: HistoryStop[]) => TripRow[]
> {
  // TramTracker's own stop names, not GTFS's. Same offline blob the map labels tram stops from (see
  // getTramStopNames), bridged to GTFS ids: "Bakers Rd & Sydney Rd" rather than "North Coburg
  // Terminus/Sydney Rd #40". Shorter, which matters when 35 of them are set vertically under a chart, and
  // it is the name TramTracker itself would show you for the prediction being drawn.
  const gtfsNames = getStopNames();
  const ttNames = await getTramStopNames();
  const nameOf = (stopId: string) =>
    ttNames[stopId] ?? gtfsNames.get(stopId) ?? stopId;
  const positions = new Map<string, StopPositions>();
  const positionsOf = (routeNo: string) => {
    if (!positions.has(routeNo))
      positions.set(routeNo, mainPatternPositions(routeNo));
    return positions.get(routeNo)!;
  };

  // A route's shape_id → the headsign its trips carry, so a matched trip can say where it was going
  // rather than only which id it was. Both directions, since a recorded run's own direction is whatever
  // the match earned.
  //
  // Only ever a partial map: getRouteVariants returns ONE representative shape per (route, direction,
  // pattern), while PTV reissues the geometry per service period, so a match can land on a sibling the
  // map has never heard of. Route 57's Melrose St short working matched 3-57-vpt-88.4.R against a
  // representative of 3-57-vpt-74.4.R and came back with a blank destination. The caller falls back to
  // the trip's own last stop, which is where it was going by definition.
  const headsigns = new Map<string, Map<string, string>>();
  const headsignOf = (routeNo: string, shapeId: string | null) => {
    if (!shapeId) return "";
    let byShape = headsigns.get(routeNo);
    if (!byShape) {
      byShape = new Map();
      headsigns.set(routeNo, byShape);
      const routeId = getTramRouteIdByNumber().get(routeNo);
      if (routeId)
        for (const direction of [0, 1])
          for (const variant of getRouteVariants(routeId, direction))
            byShape.set(variant.shapeId, variant.headsign);
    }
    return byShape.get(shapeId) ?? "";
  };

  // The matched trip's own schedule, as real instants, so a row can be drawn against what it was meant
  // to do.
  //
  // The service DATE has to be worked out rather than looked up: the matcher answers with a trip id, and
  // a trip id is reused every service day it runs. Both candidate days are resolved and the one whose
  // first stop lands nearest the run is taken — a whole day apart, so there is nothing marginal about the
  // choice, and it is the same test the matcher itself uses to pick between reissues.
  const scheduleFor = (tripId: string | null, near: number) => {
    if (!tripId) return { day: "", calls: [] };
    const times = stopTimesForTrip(tripId);
    if (times.length === 0) return { day: "", calls: [] };
    const melbourne = new Date(near).toLocaleDateString("en-CA", {
      timeZone: "Australia/Melbourne",
    });
    const yesterday = new Date(near - 24 * 3_600_000).toLocaleDateString(
      "en-CA",
      {
        timeZone: "Australia/Melbourne",
      },
    );
    const resolve = (dateStr: string) => ({
      day: dateStr.replace(/-/g, ""),
      calls: times.flatMap((stop) => {
        const iso = gtfsLocalToUtcIso(dateStr.replace(/-/g, ""), stop.time);
        return iso
          ? [
              {
                stopId: stop.stopId,
                name: nameOf(stop.stopId),
                at: Date.parse(iso),
              },
            ]
          : [];
      }),
    });
    const candidates = [resolve(melbourne), resolve(yesterday)].filter(
      (option) => option.calls.length > 0,
    );
    return (
      candidates.sort(
        (a, b) =>
          Math.abs(a.calls[0].at - near) - Math.abs(b.calls[0].at - near),
      )[0] ?? { day: "", calls: [] }
    );
  };

  /** Stops that land behind one the run has already passed, counted against the run's own direction.
   *  Positions come from the OUTBOUND pattern, so an inbound run descends them, and reading that as
   *  disorder called every inbound run dozens of stops out of order. The direction comes from the shared
   *  rule (see runDirection) rather than this function's own first-pair guess, which a single early
   *  anomaly could flip — and did, on tram 2075's 05:49 run. */
  const outOfOrderCount = (
    stops: { at: number; position: number | null }[],
  ) => {
    const direction = runDirection(stops);
    if (direction === 0) return 0;
    let count = 0;
    let furthest: number | null = null;
    for (const stop of stops) {
      if (stop.position == null) continue;
      if (furthest != null && (stop.position - furthest) * direction < 0)
        count++;
      else furthest = stop.position;
    }
    return count;
  };

  // The matched TRIP's own headsign, which is the one GTFS attaches to the service being claimed — not
  // the pattern's representative headsign. getShapeTrips expands a shape to every reissue of its pattern,
  // so this also covers the sibling shapes the variant list has no row for. One query per distinct shape,
  // which is two or three across a tram's day.
  const tripHeadsigns = new Map<string, Map<string, string>>();
  const tripHeadsign = (shapeId: string | null, tripId: string | null) => {
    if (!shapeId || !tripId) return "";
    let byTrip = tripHeadsigns.get(shapeId);
    if (!byTrip) {
      byTrip = new Map(
        getShapeTrips(shapeId, { limit: 5000 }).map((trip) => [
          trip.tripId,
          trip.destination,
        ]),
      );
      tripHeadsigns.set(shapeId, byTrip);
    }
    return byTrip.get(tripId) ?? "";
  };

  return (stops: HistoryStop[]): TripRow[] => {
    const runs: TripRow[] = [];
    for (const run of splitRecordedRuns(stops, positionsOf)) {
      const match = matchRecordedRun(run);
      const stops = run.stops.map((stop) => ({
        stopId: stop.stopId,
        name: nameOf(stop.stopId),
        at: stop.at,
        heardAt: stop.heardAt,
        position: stop.position,
        source: stop.source,
      }));
      const previous = runs[runs.length - 1];
      // Only CONSECUTIVE pieces join. Two runs hours apart resolving to one trip is the matcher being
      // wrong, and folding them together would hide exactly the mistake this page exists to show.
      if (
        previous &&
        match?.tripId &&
        previous.tripId === match.tripId &&
        previous.routeNo === run.routeNo
      ) {
        previous.stops.push(...stops);
        previous.stops.sort((a, b) => a.at - b.at || a.heardAt - b.heardAt);
        previous.startAt = previous.stops[0].at;
        previous.endAt = previous.stops[previous.stops.length - 1].at;
        previous.segments++;
        previous.outOfOrder = outOfOrderCount(previous.stops);
        continue;
      }
      const schedule = scheduleFor(match?.tripId ?? null, run.from);
      // TramTracker's own labels for the run: the value it gave MOST OFTEN across the run's stops.
      //
      // Not the last, and not the first. TramTracker flips a tram's destination and direction while it is
      // still finishing the previous run, so both ends of a run carry the neighbour's label — reading the
      // last one gave tram 176 the opposite destination on every leg of route 57. The disagreement is tiny
      // and always at a boundary: measured across those legs, 36–37 stops agreed and 1–2 dissented, so the
      // mode is unambiguous.
      // And from the BOARDS where they said anything, because the per-tram endpoint mangles a suffixed
      // headboard into a number: every route 57 run of tram 2088 came back as "50" from the plan and "57a"
      // from the boards — the same corruption already recorded for "69" against 6a. Direction is the other
      // way round: only the per-tram endpoint states it, so that one is taken over every stop.
      const seenOnBoards = run.stops.filter((stop) => stop.source === "board");
      const stated = {
        headboard:
          commonest(seenOnBoards.map((stop) => stop.headboard)) ??
          commonest(run.stops.map((stop) => stop.headboard)) ??
          "",
        headsign:
          commonest(seenOnBoards.map((stop) => stop.headsign)) ??
          commonest(run.stops.map((stop) => stop.headsign)) ??
          "",
        up: commonest(run.stops.map((stop) => stop.up)),
      };
      runs.push({
        scheduled: schedule.calls,
        serviceDay: schedule.day,
        outOfOrder: outOfOrderCount(stops),
        routeNo: run.routeNo,
        ttHeadboard: stated.headboard,
        ttHeadsign: stated.headsign,
        tripId: match?.tripId ?? null,
        shapeId: match?.shapeId ?? null,
        gtfsHeadboard: match?.tripId ? run.routeNo : "",
        destination:
          tripHeadsign(match?.shapeId ?? null, match?.tripId ?? null) ||
          headsignOf(run.routeNo, match?.shapeId ?? null) ||
          schedule.calls[schedule.calls.length - 1]?.name ||
          "",
        // TramTracker's own direction where it gave one, else the direction the match earned.
        up: stated.up ?? match?.up ?? null,
        via: match?.via ?? null,
        tier: match?.tier ?? null,
        score: match?.score ?? null,
        deltaMs: match?.deltaMs ?? null,
        startAt: run.from,
        endAt: run.to,
        segments: 1,
        stops,
      });
    }
    return runs;
  };
}
