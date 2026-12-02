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

// One tram's day as trips: the archive's stops cut into runs, each matched, and consecutive runs on the
// same trip joined into one row. One builder so every view's rows agree; the lookup caches (stop names,
// headsigns, shape trips) are shared across trams, which is what makes a whole-day build affordable.

export type TripRow = {
  deltaMs: number | null;
  destination: string;
  endAt: number;
  /** The GTFS route the match was made against: always the base number, since GTFS has no suffixed tram
   *  routes. */
  gtfsHeadboard: string;
  /** Stops that land behind one the run already passed, against the run's own direction. */
  outOfOrder: number;
  routeNo: string;
  scheduled: { at: number; name: string; stopId: string }[];
  score: number | null;
  /** How many recorded runs this row was assembled from; more than one means the reading was cut. */
  segments: number;
  /** The GTFS service day of the matched trip, YYYYMMDD. Not the wall-clock day: service days overlap
   *  past midnight (5 Sep's last trip arrived 04:32, 6 Sep's first departed 01:56). */
  serviceDay: string;
  /** The variant the match scored. On a catalogue-tier match it can be a different pattern from
   *  `tripId`: the shape is what the tram drives, the trip is where the times come from. */
  shapeId: string | null;
  startAt: number;
  stops: {
    at: number;
    heardAt: number;
    name: string;
    position: number | null;
    /** See HistoryStop.source. */
    source: "plan" | "board";
    stopId: string;
  }[];
  tier: string | null;
  tripId: string | null;
  /** What TramTracker said the tram was displaying, including the suffixed services (6a, 58a) GTFS has
   *  no route for. */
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

/** Async only to load TramTracker's stop names once; the returned builder is synchronous, so a caller
 *  can build thousands of rows in a loop. */
export async function tripRowBuilder(): Promise<
  (stops: HistoryStop[]) => TripRow[]
> {
  // TramTracker's stop names, bridged to GTFS ids: "Bakers Rd & Sydney Rd" rather than "North Coburg
  // Terminus/Sydney Rd #40". Shorter under a chart, and what TramTracker itself shows for the prediction.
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

  // shape_id → headsign per route, both directions. Only partial: getRouteVariants returns one
  // representative shape per pattern while PTV reissues geometry per service period (route 57's
  // 3-57-vpt-88.4.R matched against a representative of 3-57-vpt-74.4.R came back blank). The caller falls
  // back to the trip's last stop.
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

  // The matched trip's schedule as instants. A trip id recurs every service day it runs, so today's and
  // yesterday's dates are both resolved and the one whose first stop lands nearest the run wins.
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

  /** Uses the shared runDirection rather than a first-pair guess, which a single early anomaly flipped
   *  on tram 2075's 05:49 run. */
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

  // The matched trip's own headsign, not the pattern's representative one. getShapeTrips covers every
  // reissue of the shape; one query per distinct shape, two or three a tram-day.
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
      // Only consecutive pieces join: two runs hours apart on one trip is a matcher error this page exists
      // to show.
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
      // TramTracker's labels for the run, as the mode across its stops: both ends of a run carry the
      // neighbour's label (the last one gave tram 176 the opposite destination on every route 57 leg; 1–2
      // of 37 stops dissent). From the boards where they spoke, since the per-tram endpoint mangles
      // suffixed headboards (tram 2088's 57a read "50"). Direction only comes from the per-tram endpoint.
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
