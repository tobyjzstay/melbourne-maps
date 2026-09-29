export const dynamic = "force-dynamic";

import {
  getRouteVariants,
  getShapeTrips,
  getStopNames,
  getTramRouteIdByNumber,
  stopTimesForTrip,
} from "@/app/api/util";
import { sweepLiveTrams } from "@/app/api/tram-sweep";
import { emptySweep, sweepFromArchive } from "@/app/api/history-sweep";
import { getLatestFeed } from "@/app/api/gtfs/vehiclepositions/feed";
import { gtfsStopIdsForStopNos } from "@/app/api/tramtracker/ws3";
import { hasTramHistory, type TramHistory } from "@/app/api/tram-history";
import { readTramHistoryAsAt } from "@/app/api/tram-index";
import {
  mainPatternPositions,
  matchRecordedRun,
  splitRecordedRuns,
  type StopPositions,
} from "@/app/api/tram-runs";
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
  agrees: boolean | null; // null when there is nothing to compare
  fixAgeSec: number | null;
  present: boolean;
  tripId: string | null;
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

const WINDOW_BEFORE_DEFAULT_MIN = 20;
const WINDOW_AFTER_MS = 60 * 60_000;
/** How far back `?before=` may reach: a whole service day, which is the point of archiving one. */
const WINDOW_BEFORE_MAX_MIN = 24 * 60;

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
  // Debug time travel: with `at` the page is asking what we HAD at that instant, so the clock and the
  // sweep both come from the archive instead of the wire. Everything else — the recorded runs, the
  // schedule — is already historical and unaffected. See app/hooks/useHistory.ts.
  const atRaw = Number(params.get("at"));
  const at = Number.isFinite(atRaw) && atRaw > 0 ? atRaw : null;
  const routeNo = params.get("route");
  const directionRaw = params.get("direction");
  // How far back to look. The default keeps the live chart tight; a longer one is for reviewing what was
  // RECORDED, which is only bounded by how much has been archived.
  const beforeMin = Math.min(
    WINDOW_BEFORE_MAX_MIN,
    Math.max(1, Number(params.get("before")) || WINDOW_BEFORE_DEFAULT_MIN),
  );
  const WINDOW_BEFORE_MS = beforeMin * 60_000;
  const sweep =
    at == null
      ? await sweepLiveTrams()
      : ((await sweepFromArchive(at)) ?? emptySweep(at));
  const now = at ?? Date.now();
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
    pattern: number;
    pts: Point[];
    tripId: string;
  }[] = [];
  let offAxis = 0;
  // Gathered at BOTH ends of the window, because getShapeTrips answers "this service day" and a window
  // reaching back over midnight straddles two of them. Read at `now` alone the chart had no scheduled
  // line anywhere left of the marker after midnight: at 00:06 with a three-hour lookback the 21:06–23:59
  // trips belong to the PREVIOUS service day, and that frame contributes only its ≥24:00 tail — so all
  // six trips returned started after now and the recorded half of the chart had nothing to be read
  // against. One anchor per end, unioned by trip and service date; the window clip below discards
  // whatever neither end needed. Two is enough for any window: each anchor covers a whole service day,
  // and `before` is capped at one.
  const anchors = [now - WINDOW_BEFORE_MS, now];
  for (const variant of variants) {
    const variantDirection = variant.dir;
    const seen = new Set<string>();
    for (const anchor of anchors)
      for (const trip of getShapeTrips(variant.shapeId, {
        now: new Date(anchor),
        limit: 400,
      })) {
        // Keyed by service date as well as trip: the same trip_id runs again tomorrow, and after midnight
        // both instances are in range.
        const key = `${trip.serviceDate}|${trip.tripId}`;
        if (seen.has(key)) continue;
        seen.add(key);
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
  // What the ARCHIVE saw before now. The sweep's own estimates only reach back to the current run and the
  // process's uptime; the archive holds every board and plan as received, so the part of the window that
  // has already happened can be drawn from what was actually recorded rather than from what a live
  // process happens to remember. Read once for the whole chart — it is keyed by tram, not by route.
  // The archive AS IT STOOD at `now` — every call heard by then, including the predictions about what was
  // still ahead. The same accessor the replayed sweep reads, so the chart and the map cannot describe one
  // moment differently: reading it by PREDICTED time instead dropped the forward half of every run.
  const history = readTramHistoryAsAt(now, WINDOW_BEFORE_MS);
  const positions = new Map<string, StopPositions>();
  const positionsOf = (route: string) => {
    if (!positions.has(route))
      positions.set(route, mainPatternPositions(route));
    return positions.get(route)!;
  };
  // Recorded RUNS for one tram, on THIS route only, each matched against the timetable.
  //
  // Split before filtering by route, not after: a route change is the clearest run boundary there is, and
  // dropping the other routes first would hide it — a tram that ran 58, then 59, then 58 again would come
  // back as one 58 run with a gap in the middle.
  //
  // The match is the point of drawing history at all. A live tram is judged on a partial pattern; a
  // finished run is the whole one, so what the matcher makes of it is what the logic is actually worth.
  // Each run therefore carries its own trip — read against the scheduled lines the window now includes —
  // rather than inheriting whatever the tram is assigned right now, which is a different run.
  //
  // `skip` drops stops the live list already carries, so the two lines don't draw over each other. Only
  // the DRAWING is skipped: the match still sees the whole run, since a partial pattern matches worse.
  const recordedRunsFor = (
    tram: TramHistory | undefined,
    skip: Set<string>,
    currentTripId?: string | null,
  ) =>
    splitRecordedRuns(tram?.stops ?? [], positionsOf)
      .filter((run) => run.routeNo === routeNo)
      .map((run) => {
        const match = matchRecordedRun(run);
        // The direction the match earned, defaulting to outbound only for drawing — rowOf shares one row
        // per place, so this changes nothing about where the points land.
        const dir = match?.up ? 1 : 0;
        const pts: Point[] = [];
        // A stop the live line already carries is skipped, so the two don't draw over each other — except
        // at the JOIN. Dropping every shared stop left the recorded stroke ending one segment short of
        // where the live one begins: tram 2075's recorded run stopped at row 8 (19:54:54) and its live
        // line started at row 7 (19:55:42), consecutive stops 48 seconds apart, with nothing drawn
        // between them. One run, and it read as two. So the first stop after a kept one is kept as well:
        // the strokes share a point and meet, and nothing longer is drawn twice.
        let keptPrevious = false;
        for (const stop of run.stops) {
          const shared = skip.has(stop.stopId);
          if (shared && !keptPrevious) continue;
          const index = rowOf(stop.stopId, dir);
          if (index != null) pts.push([stop.at, index]);
          keptPrevious = !shared;
        }
        // Ordered along the run for stops sharing a time, not by row — the same rule the stop list itself
        // is ordered by (see orderRunStops), since a tie sorted by row draws a spike here too.
        pts.sort((a, b) => a[0] - b[0] || (a[1] - b[1]) * (dir === 1 ? -1 : 1));
        return {
          from: run.from,
          to: run.to,
          stops: run.stops.length,
          up: match?.up ?? null,
          via: match?.via ?? null,
          tripId: match?.tripId ?? null,
          shapeId: match?.shapeId ?? null,
          tier: match?.tier ?? null,
          score: match?.score ?? null,
          scoreAhead: match?.scoreAhead ?? null,
          scoreBehind: match?.scoreBehind ?? null,
          planStops: match?.planStops ?? null,
          deltaMs: match?.deltaMs ?? null,
          pts,
        };
      })
      // A recorded run the tram is still ON is not history — the thick live line IS that run, drawn from
      // the same calls. It used to be worth drawing because the two came from different places and the
      // live half held only what was ahead; now both read the archive as at the instant, so drawing it
      // again would be the same stops twice, and the skip rule would leave a stub of whichever few the
      // live list happened not to carry.
      .filter(
        (run) =>
          run.pts.length > 0 &&
          !(currentTripId != null && run.tripId === currentTripId),
      );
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
      // The same tram, as recorded. Only stops the live list doesn't already carry, so the two don't draw
      // over each other: the live estimates are the current run, the archive is everything before it.
      const live = new Set(tram.estimates.map((estimate) => estimate.stopId));
      const recordedRuns = recordedRunsFor(
        history.get(tram.vehicleNo),
        live,
        tram.tripId,
      );
      return {
        ...tramMatch(tram, feed),
        pattern: tram.tripId ? (patternOfTrip.get(tram.tripId) ?? null) : null,
        pts,
        recordedRuns,
        upcoming,
      };
    })
    .filter((tram) => tram.pts.length > 0 || tram.recordedRuns.length > 0);

  // Trams the ARCHIVE saw on this route that the live sweep has no row for — a run that has since
  // finished, or one from before this process started. Measured at one instant, 75 of 269 archived trams
  // (28%) were in that state, and building the chart from the sweep alone dropped every one of them: a
  // day's history is unusable for scoring if the trams disappear the moment they stop running.
  //
  // These rows carry recorded runs and nothing else: no live line, and no CURRENT trip, because the tram
  // isn't running one. Their runs are matched like everyone else's — that match is about a finished run
  // and stands on its own — but the row-level fields stay null, since the sweep has no opinion to report.
  // `sightings: 0` and a null trip are what the page reads to draw them as history.
  const known = new Set(onChart.map((tram) => tram.vehicleNo));
  for (const [vehicleNo, tram] of history) {
    if (known.has(vehicleNo)) continue;
    const recordedRuns = recordedRunsFor(tram, new Set());
    if (recordedRuns.length === 0) continue;
    trams.push({
      feed: { present: false, tripId: null, agrees: null, fixAgeSec: null },
      vehicleNo,
      routeNo,
      headBoardRouteNo: "",
      destination: "",
      up: null,
      tripId: null,
      shapeId: null,
      atLayover: false,
      planKnown: false,
      feedTripReplaced: false,
      sightings: 0,
      estimates: 0,
      via: null,
      tier: null,
      rank: null,
      candidates: null,
      marginMs: null,
      deltaMs: null,
      planStops: null,
      score: null,
      scoreAhead: null,
      scoreBehind: null,
      pattern: null,
      pts: [],
      recordedRuns,
      upcoming: [],
    });
  }
  trams.sort(
    (a, b) =>
      (a.pts[0]?.[0] ?? a.recordedRuns[0].from) -
      (b.pts[0]?.[0] ?? b.recordedRuns[0].from),
  );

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
      // Whether anything is archived at all, so the chart can say "no history" rather than "no trams".
      archived: hasTramHistory(),
      variants,
      trips,
      trams,
      windowFrom: now - WINDOW_BEFORE_MS,
      windowTo: now + WINDOW_AFTER_MS,
    },
  });
}
