export const dynamic = "force-dynamic";

import {
  getRouteVariants,
  getShapeTrips,
  getStopNames,
  getTramRouteIdByNumber,
  stopTimesForTrip,
} from "@/app/api/util";
import { sweepLiveTrams } from "@/app/api/tram-sweep";
import { getLatestFeed } from "@/app/api/gtfs/vehiclepositions/feed";
import { gtfsStopIdsForStopNos } from "@/app/api/tramtracker";
import { gtfsLocalToUtcIso } from "@/app/lib/gtfs";
import { TramSighting } from "@/types/tram-sweep";

// Data behind the trip-assignment debug view: every tram on one route + direction plotted against the
// trips scheduled for it today, so a mismatch (a tram running along a trip it wasn't given) and a
// displacement chain (trams each sitting on their neighbour's trip) are visible rather than inferred.
//
// Two halves, because they answer different questions. `fleet` is every matched tram with the strength of
// its match — the triage list, which route to look at. `chart` is one route + direction in detail, and is
// only built when both are given.
//
// The vertical axis is a stop ORDER, shared by every variant of the direction so their trips can be drawn
// together: the pattern with the most stops supplies it, and any stop a shorter variant has that the axis
// lacks is reported in `offAxis` rather than silently dropped.

type Point = [number, number]; // [epoch ms, axis index]

/** What GTFS-R says about the same physical tram, by fleet number.
 *
 *  Both sources key a tram by its fleet number, so the two can be compared directly — which is the one
 *  provenance question the sighting alone can't answer. `feedTripReplaced` only records a disagreement the
 *  merge acted on; it can't distinguish a feed that AGREES from one that isn't reporting the tram at all,
 *  and those mean very different things about how much a match is corroborated. */
type FeedView = {
  present: boolean;
  tripId: string | null;
  agrees: boolean | null; // null when there is nothing to compare
  fixAgeSec: number | null;
};

function feedViews(now: number): Map<string, FeedView> {
  const out = new Map<string, FeedView>();
  for (const entity of getLatestFeed()?.entity ?? []) {
    const vehicle = entity.vehicle;
    const id = vehicle?.vehicle?.id;
    if (!id) continue;
    out.set(String(id), {
      present: true,
      tripId: vehicle?.trip?.tripId ?? null,
      agrees: null,
      fixAgeSec:
        vehicle?.timestamp == null
          ? null
          : Math.round(now / 1000 - Number(vehicle.timestamp)),
    });
  }
  return out;
}

const WINDOW_BEFORE_MS = 20 * 60_000;
const WINDOW_AFTER_MS = 60 * 60_000;

function tramMatch(tram: TramSighting, feed: Map<string, FeedView>) {
  const view = feed.get(String(tram.vehicleNo));
  return {
    feed: view
      ? {
          ...view,
          agrees: view.tripId == null ? null : view.tripId === tram.tripId,
        }
      : { present: false, tripId: null, agrees: null, fixAgeSec: null },
    vehicleNo: tram.vehicleNo,
    routeNo: tram.routeNo,
    headBoardRouteNo: tram.headBoardRouteNo,
    destination: tram.destination,
    up: tram.up,
    tripId: tram.tripId,
    shapeId: tram.shapeId,
    atLayover: tram.atLayover,
    planKnown: tram.planKnown,
    feedTripReplaced: tram.feedTripReplaced,
    sightings: tram.sightings,
    estimates: tram.estimates.length,
    via: tram.tripMatch?.via ?? null,
    tier: tram.tripMatch?.tier ?? null,
    rank: tram.tripMatch?.rank ?? null,
    candidates: tram.tripMatch?.candidates ?? null,
    marginMs: tram.tripMatch?.marginMs ?? null,
    deltaMs: tram.tripMatch?.deltaMs ?? null,
    planStops: tram.tripMatch?.planStops ?? null,
    score: tram.tripMatch?.score ?? null,
    scoreAhead: tram.tripMatch?.scoreAhead ?? null,
    scoreBehind: tram.tripMatch?.scoreBehind ?? null,
  };
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const routeNo = params.get("route");
  const directionRaw = params.get("direction");
  const sweep = await sweepLiveTrams();
  const now = Date.now();
  const feed = feedViews(now);

  // The triage list: every tram the sweep placed, weakest match first, so the interesting route is
  // obvious before anything is plotted.
  const fleet = sweep.trams
    .map((tram) => tramMatch(tram, feed))
    .sort(
      (a, b) =>
        (b.rank ?? 1) - (a.rank ?? 1) ||
        (a.marginMs ?? Infinity) - (b.marginMs ?? Infinity) ||
        Math.abs(b.deltaMs ?? 0) - Math.abs(a.deltaMs ?? 0),
    );

  if (!routeNo)
    return Response.json({ now, sweptAt: sweep.sweptAt, fleet, chart: null });

  // Always both directions, on one axis: outbound rows first, then inbound. There is no single-direction
  // chart any more — a route's two directions are one service, a turnaround belongs on the picture, and
  // folding a return leg onto the outbound rows (the only thing a one-direction axis could do with it)
  // is what drew route 30's near-vertical spike.
  void directionRaw;
  const routeId = getTramRouteIdByNumber().get(routeNo);
  if (!routeId)
    return Response.json({
      now,
      sweptAt: sweep.sweptAt,
      fleet,
      chart: null,
      error: `No tram route ${routeNo}`,
    });

  // The axis is the MAIN route's stop timeline — the `is_main` pattern's own stops, in its own order.
  //
  // Not the merged order of every variant, which is what made route 30 unreadable: its outbound patterns
  // include a loop, so the merge produced an axis with "Central Pier/Harbour Esp #D2" at both ends, and a
  // stop matched by name landed on whichever end came first. The main pattern is a plain there-to-here
  // list with no repeats, so a row is unambiguously one place.
  //
  // The cost is deliberate: a stop no main pattern serves has no row and its calls are DROPPED, counted
  // as off-axis rather than bent onto a row that doesn't mean them. Route 30's main is the 10-stop
  // shuttle, so the loop workings lose their Bourke St leg here.
  const spineOf = (dir: number): string[] => {
    const variants = getRouteVariants(routeId, dir);
    const main = variants.find((variant) => variant.isMain) ?? variants[0];
    return main ? stopTimesForTrip(main.tripId).map((stop) => stop.stopId) : [];
  };
  const tagged = (dir: number) =>
    getRouteVariants(routeId, dir).map((variant) => ({ ...variant, dir }));
  const variants = [...tagged(0), ...tagged(1)];
  // ONE axis of places, shared by both directions: the main OUTBOUND timeline sets the order, and an
  // inbound stop takes the row of the same place. So an outbound tram runs down the chart, an inbound one
  // comes back up it, and a turnaround is the V between them.
  const outSpine = spineOf(0);
  const inSpine = spineOf(1);
  const axisStops: string[] = outSpine.length > 0 ? outSpine : inSpine;
  const nameOfStop = getStopNames();
  // No block split any more: the directions share every row.
  const axisSplit = 0;
  // The same axis keyed by stop NAME, which is how a RETURN leg gets drawn on it. The two directions of a
  // route use different stop records for the same places — route 30's inbound patterns share 0 to 2 stop
  // ids with its outbound axis — so an upcoming trip placed by id alone is two points and no line. By name
  // the twins collapse onto one row and the return trip descends the axis, which is what a Marey chart
  // wants. First occurrence wins; a name appearing twice on the axis is a loop, and this is a debug view.
  const stopNames = nameOfStop;
  // One lookup for the shared axis, by id and by name. By NAME because the two directions carry
  // different stop records for the same place — route 30's inbound patterns share 0 to 2 stop ids with
  // its outbound spine — so without it the return leg has nothing to plot against.
  const blockRows = (stops: string[], offset: number) => {
    const byId = new Map<string, number>();
    const byName = new Map<string, number>();
    stops.forEach((stopId, index) => {
      if (!byId.has(stopId)) byId.set(stopId, offset + index);
      const name = stopNames.get(stopId);
      if (name && !byName.has(name)) byName.set(name, offset + index);
    });
    return { byId, byName };
  };
  const rows = blockRows(axisStops, 0);
  // A stop's row, in the block belonging to the direction of the thing being drawn — and ONLY that block.
  //
  // Never across blocks: folding one direction's stops onto the other's rows is what drew the spike. On a
  // merged axis each direction has its own rows, so there is nothing to fold; on a single-direction chart
  // the other direction simply has no rows, and a return leg is left to its marker rather than being
  // plotted along a spine it doesn't run. Within a block the name lookup still applies, because the two
  // directions carry different stop RECORDS for the same place and a block's own spine may name a stop
  // under the twin the trip doesn't use.
  // Its own record first, then the same place under another record — which is how the inbound direction
  // lands on the outbound spine at all, since the two carry different stop ids for one physical stop.
  const rowOf = (stopId: string, dir: number | null): number | null => {
    void dir;
    const name = stopNames.get(stopId);
    return (
      rows.byId.get(stopId) ??
      (name ? rows.byName.get(name) : undefined) ??
      null
    );
  };

  // Today's trips per variant, clipped to the window, as polylines on that axis.
  const trips: {
    tripId: string;
    pattern: number;
    pts: Point[];
  }[] = [];
  let offAxis = 0;
  for (const variant of variants) {
    const variantDirection = variant.dir;
    for (const trip of getShapeTrips(variant.shapeId, { limit: 400 })) {
      const times = stopTimesForTrip(trip.tripId);
      const pts: Point[] = [];
      for (const stop of times) {
        const index = rowOf(stop.stopId, variantDirection);
        if (index == null) {
          offAxis++;
          continue;
        }
        const iso = gtfsLocalToUtcIso(trip.serviceDate, stop.time);
        if (iso) pts.push([Date.parse(iso), index]);
      }
      if (pts.length < 2) continue;
      if (
        pts[pts.length - 1][0] < now - WINDOW_BEFORE_MS ||
        pts[0][0] > now + WINDOW_AFTER_MS
      )
        continue;
      trips.push({ tripId: trip.tripId, pattern: variant.pattern, pts });
    }
  }

  // The trams, on the same axis, from TramTracker's own predicted times.
  const patternOfTrip = new Map(trips.map((t) => [t.tripId, t.pattern]));
  const onChart = sweep.trams.filter(
    (tram) => tram.routeNo === routeNo && tram.up != null,
  );
  // A tram finishing a run has its NEXT one identified too (see TramSighting.upcoming), and that run is a
  // separate trip on this same axis — so the tram belongs on the chart twice: once as the line it is
  // driving and once as the trip it is about to pick up. Bridged in one go because `upcoming` carries
  // TramTracker StopNos while the axis is GTFS stop ids.
  const upcomingStopNos = onChart.flatMap((tram) =>
    tram.upcoming.map((run) => run.stopNo),
  );
  const upcomingGtfs = await gtfsStopIdsForStopNos(upcomingStopNos);
  const gtfsOfStopNo = new Map<number, string>();
  upcomingStopNos.forEach((stopNo, index) => {
    const gtfsStopId = upcomingGtfs[index];
    if (gtfsStopId) gtfsOfStopNo.set(stopNo, gtfsStopId);
  });
  const trams = onChart
    .map((tram) => {
      const tramDirection = tram.up ? 1 : 0;
      const pts: Point[] = [];
      for (const estimate of tram.estimates) {
        const index = rowOf(estimate.stopId, tramDirection);
        if (index == null) {
          // A stop the main timeline has no row for. Dropped on purpose (see the axis above) and counted,
          // because a tram whose calls mostly land off-axis is running something the main route isn't.
          offAxis++;
          continue;
        }
        pts.push([Date.parse(estimate.estimated), index]);
      }
      // Time first, then position: TramTracker quantises to the minute, so consecutive stops routinely
      // share an ETA and an unstable tie order drew the line zig-zagging back up the route.
      pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      // Every later run this tram has. `index` places it on the axis when the run goes the same way as
      // this chart — the second lap of a loop, or a repeated working — and is null when it doesn't, which
      // is nearly always: a tram finishing a run turns around, so its next trip is the return leg and its
      // stops are not on this axis in this order. Those are still worth drawing, because the useful fact
      // is WHEN the handover is claimed to happen and whether that meets the end of the current line; the
      // page pins them to the row the tram's own line ends on.
      const upcoming = tram.upcoming.map((run) => {
        const gtfsStopId = gtfsOfStopNo.get(run.stopNo);
        const index = gtfsStopId ? rowOf(gtfsStopId, run.directionId) : null;
        // The trip this run was matched to, as a line on the axis. Its own scheduled times, so the tram's
        // next appearance can be read against the one it is finishing — a turnaround is the horizontal
        // gap between where this line starts and where the thick one ends.
        const pts: Point[] = [];
        if (run.tripId && run.serviceDate)
          for (const stop of stopTimesForTrip(run.tripId)) {
            const row = rowOf(stop.stopId, run.directionId);
            if (row == null) continue;
            const iso = gtfsLocalToUtcIso(run.serviceDate, stop.time);
            if (iso) pts.push([Date.parse(iso), row]);
          }
        return {
          tripId: run.tripId,
          destination: run.destination,
          headBoardRouteNo: run.headBoardRouteNo,
          directionId: run.directionId,
          at: Date.parse(run.at),
          index,
          sameDirection: run.directionId === tramDirection,
          pts,
        };
      });
      return {
        ...tramMatch(tram, feed),
        pattern: tram.tripId ? (patternOfTrip.get(tram.tripId) ?? null) : null,
        pts,
        upcoming,
      };
    })
    .filter((tram) => tram.pts.length > 0)
    .sort((a, b) => a.pts[0][0] - b.pts[0][0]);

  return Response.json({
    now,
    sweptAt: sweep.sweptAt,
    fleet,
    chart: {
      routeNo,
      axisLength: axisStops.length,
      // Where the inbound block starts.
      axisSplit,
      // Whether the route HAS a second direction. The City Circle doesn't — one loop, one direction — so
      // there is nothing to read on a second axis and the names go down one side only.
      bothDirections: outSpine.length > 0 && inSpine.length > 0,
      // One name per row, so the chart can label its own axis: outbound names down the left, inbound
      // down the right.
      axisNames: axisStops.map((stopId) => stopNames.get(stopId) ?? stopId),
      offAxis,
      variants,
      trips,
      trams,
      windowFrom: now - WINDOW_BEFORE_MS,
      windowTo: now + WINDOW_AFTER_MS,
    },
  });
}
