"use client";

import { DateTimePicker } from "@/app/components/DateTimePicker";
import { DEBUG_DEFAULT_AT, useArchiveCoverage } from "@/app/hooks/useHistory";
import React from "react";

// Trip-assignment debug view: a time–space (Marey) chart of one route, BOTH directions, with every tram the
// sweep placed drawn from TramTracker's own predicted stop times against the trips scheduled today.
//
// The point of the layout is that a bad match LOOKS wrong. Each TRAM gets its own colour and its assigned
// trip is drawn dashed in that same colour, so the pair is unambiguous: the thick line should sit along
// its own dashed line. Parallel-but-offset is a suspect match, and a run of trams each sitting on their
// neighbour's dashed line is the displacement chain the fleet-wide greedy settlement can produce (see
// assignTramTrips).
//
// Colouring by variant instead was the first attempt and it failed on the first route tried: all seven
// route 58 trams were assigned the same variant, so every line and every dashed line came out the same
// teal and nothing could be paired. The variants are still drawn — every trip of every variant of the
// direction, faintly, in a per-variant colour — because their SHAPE is what shows a short working
// terminating early, which is the other thing worth seeing here.
//
// The table is the other half: every matched tram, weakest first, so the route worth plotting is obvious
// before anything is drawn. Click a row to plot that tram's route.

type Point = [number, number];

type FeedView = {
  agrees: boolean | null;
  fixAgeSec: number | null;
  present: boolean;
  tripId: string | null;
};

type FleetRow = {
  atLayover: boolean;
  candidates: number | null;
  deltaMs: number | null;
  destination: string;
  estimates: number;
  feed: FeedView;
  feedTripReplaced: boolean;
  headBoardRouteNo: string;
  marginMs: number | null;
  planKnown: boolean;
  planStops: number | null;
  rank: number | null;
  routeNo: string;
  score: number | null;
  scoreAhead: number | null;
  scoreBehind: number | null;
  sightings: number;
  tier: string | null;
  tripId: string | null;
  up: boolean | null;
  vehicleNo: number;
  via: string | null;
};

/** One run the archive recorded, with the trip the matcher makes of it — see app/api/tram-runs.ts. */
type RecordedRun = {
  deltaMs: number | null;
  from: number;
  planStops: number | null;
  pts: Point[];
  score: number | null;
  scoreAhead: number | null;
  scoreBehind: number | null;
  shapeId: string | null;
  /** Stops in the run, including any the drawing skips — the evidence the match rests on. */
  stops: number;
  tier: string | null;
  to: number;
  tripId: string | null;
  /** The direction the match earned, null when nothing matched or the match didn't turn on direction. */
  up: boolean | null;
  /** Which matcher answered — the live vocabulary: "stop pattern" or "stop + time". */
  via: string | null;
};

type Variant = {
  headsign: string;
  isMain: boolean;
  kind: string;
  pattern: number;
  patTrips: number;
  shapeId: string;
  tripId: string;
};

type Chart = {
  /** Whether any archived data exists (see app/api/tram-history.ts). */
  archived: boolean;
  axisLength: number;
  axisNames: string[];
  axisSplit: number;
  bothDirections: boolean;
  offAxis: number;
  routeNo: string;
  trams: (FleetRow & {
    pattern: number | null;
    pts: Point[];
    /** What the ARCHIVE recorded for this tram before now — its earlier runs, which the live sweep has
     *  no memory of, each matched against the timetable in its own right. Drawn thinner than the live
     *  line, and only ever left of the now marker. */
    recordedRuns: RecordedRun[];
    /** Runs this tram is about to pick up, on this axis — see the API. Each is one observed point (where
     *  and when a board first named that run) plus the trip resolved for it. */
    upcoming: {
      at: number;
      destination: string;
      directionId: number | null;
      headBoardRouteNo: string;
      /** Its place on this axis, or null when not even the stop name lands on it — see the API. */
      index: number | null;
      /** The matched trip's own schedule, on this axis. A return leg descends it. */
      pts: Point[];
      sameDirection: boolean;
      tripId: string | null;
    }[];
  })[];
  trips: { pattern: number; pts: Point[]; tripId: string }[];
  variants: Variant[];
  windowFrom: number;
  windowTo: number;
};

type Payload = {
  chart: Chart | null;
  error?: string;
  fleet: FleetRow[];
  now: number;
  sweptAt: string;
};

// Two scales that must not be confused: trams are the subject and get strong colours, variants are the
// backdrop and get faint ones.
// The network's own colours, taken straight from the theme rather than restated as hex here — the same
// --color-tram-N a route is drawn in on the map. The chart is one route at a time, so these can't be keyed
// BY route (every tram would come out the same colour); they're used as a palette, one entry per tram.
//
// Ordered dark and saturated first, pale last, because that is the order they get handed out: a 2px line
// on white in route 16's pale yellow is nearly invisible, so it only appears once a route has twenty-odd
// trams on the chart and every legible colour is already taken.
const TRAM_COLORS = [
  5, 6, 86, 96, 59, 75, 19, 109, 30, 12, 35, 48, 64, 57, 67, 1, 70, 78, 82, 11,
  72, 3, 58, 16,
].map((route) => `var(--color-tram-${route})`);
// The scheduled trips behind the trams. --color-tram-pattern-* is the theme's set for exactly this — one
// route's patterns told apart from each other — and being all greens it reads as one family, which is what
// these lines are: the timetable, not a vehicle.
const VARIANT_COLORS = [1, 2, 3, 4, 5, 6, 7].map(
  (pattern) => `var(--color-tram-pattern-${pattern})`,
);
const UNASSIGNED = "var(--color-ptv-mid-grey)";

const W = 1000;
// Room down both sides for stop names — outbound on the left, inbound on the right — and a row pitch that
// keeps them legible. The plot grows with the axis instead of squeezing 80 rows into a fixed height.
const PAD = { left: 210, right: 210, top: 16, bottom: 28 };
const ROW_PITCH = 11;
const MIN_PLOT_H = 420;
/** Time-axis steps to choose between, in minutes, and the narrowest gap two labels may sit at (viewBox
 *  units — an hh:mm label is about 26 of them). A fixed 10-minute step was fine for the 20-minute live
 *  window it was written for and unreadable at anything longer: a three-hour lookback drew 19 labels into
 *  580 units, so "21:50 22:00 22:10" ran together into one grey smear. The step is chosen from the window
 *  instead, which is what makes a whole recorded day legible. */
const TICK_STEPS_MIN = [5, 10, 15, 30, 60, 120, 180, 360, 720];
const MIN_TICK_GAP = 44;

/** A tram's points, split into the runs they belong to.
 *
 *  A run progresses ONE WAY along the axis — down it outbound, up it inbound, since both directions share
 *  one row per place — so a run ends where a step goes against the direction that run established. The
 *  earlier rule split on "the row decreased", which assumed every tram travels down the axis and so
 *  shredded every inbound line into two-point fragments: tram 6007's recorded run came out as rows 62→63,
 *  56→57, 54→55, each drawn as its own vertical stroke a minute wide. Measured on route 86, five inbound
 *  trams' 208 live points drew as 18 segments where six outbound trams' 344 points drew as 6.
 *
 *  Only a step where TIME ADVANCES decides anything. TramTracker quantises to the minute, so adjacent
 *  stops routinely share one, and the points are then ordered by row ascending — which for a tram running
 *  UP the axis is backwards, and turned every inbound line into an alternating sawtooth. Ignoring
 *  same-minute steps is the honest reading anyway: TramTracker states no order between them. Measured on
 *  route 86: 24 live segments under the old rule, 29 when direction was respected but ties still counted,
 *  and 11 once ties were ignored — with the tiny two-point strokes falling from 48 to 5.
 */
function splitRuns(pts: Point[]): Point[][] {
  const runs: Point[][] = [];
  let current: Point[] = [];
  let direction = 0;
  for (const point of pts) {
    const previous = current[current.length - 1];
    if (previous && point[0] > previous[0]) {
      const step = Math.sign(point[1] - previous[1]);
      if (step !== 0) {
        if (direction === 0) direction = step;
        else if (step !== direction) {
          runs.push(current);
          current = [];
          direction = 0;
        }
      }
    }
    current.push(point);
  }
  if (current.length) runs.push(current);
  return runs;
}

const hhmm = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-AU", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Australia/Melbourne",
  });

const secs = (ms: number | null) =>
  ms == null ? "—" : `${Math.round(ms / 1000)}s`;

/** How GTFS-R corroborates the match. Both feeds key a tram by its fleet number, so the same id in each
 *  can be compared directly — the one provenance question the sighting alone can't answer, because
 *  `feedTripReplaced` records only a disagreement the merge acted on and can't tell a feed that AGREES
 *  from one that isn't reporting the tram at all. */
function feedVerdict(row: FleetRow) {
  if (!row.feed.present)
    return { short: "absent", long: "not reported by GTFS-R", notable: true };
  if (row.feed.tripId == null)
    return {
      short: "no trip",
      long: "reported by GTFS-R with no trip",
      notable: true,
    };
  // The sweep matched nothing while the feed names a trip. Not a disagreement — an unused answer, and the
  // most actionable row on the page: something to check the sweep's own candidates against.
  if (row.tripId == null)
    return {
      short: "feed only",
      long: `only GTFS-R has a trip (${row.feed.tripId})`,
      notable: true,
    };
  if (row.feed.agrees)
    return {
      short: "same trip",
      long: "GTFS-R names the same trip",
      notable: false,
    };
  return {
    short: "other trip",
    long: `GTFS-R names a different trip (${row.feed.tripId})`,
    notable: true,
  };
}

export default function TripAssignmentDebug() {
  const [routeNo, setRouteNo] = React.useState("58");
  // Minutes of history to show left of the now marker. Small for a live look, hours for reviewing what
  // the archive recorded.
  const [before, setBefore] = React.useState("20");
  const [data, setData] = React.useState<Payload | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // The instant the sweep is asked about. The chart's RECORDED rows come from the archive either way;
  // this decides which sweep the live overlay and the triage list describe. Starts on the shared debug
  // default so this page and the map open on the same moment.
  const [at, setAt] = React.useState<number | null>(DEBUG_DEFAULT_AT);
  const coverage = useArchiveCoverage();

  // The instant is a PARAMETER rather than read from state, so the picker's handler can load the new
  // one in the same tick it sets it — a render-old value here would answer the previous question.
  const load = React.useCallback(
    async (route: string, lookback: string, instant: number | null) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/debug/trip-assignment?route=${encodeURIComponent(route)}&before=${encodeURIComponent(lookback)}` +
            (instant == null ? "" : `&at=${instant}`),
        );
        const json = (await res.json()) as Payload;
        setData(json);
        if (json.error) setError(json.error);
      } catch (e) {
        setError(String(e));
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  // One fetch on mount so the page opens with something plotted; the form drives every load after that.
  // The state it sets lands from an async response, not synchronously during the effect, so it can't
  // cascade — hence the suppression.
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(routeNo, before, at);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Moving the picker re-plots the route already on screen — the instant is part of the question.
  const onInstantChange = (next: number | null) => {
    setAt(next);
    void load(routeNo.trim(), before, next);
  };

  const chart = data?.chart ?? null;
  const colorOf = React.useMemo(() => {
    const map = new Map<number, string>();
    chart?.variants.forEach((v, i) =>
      map.set(v.pattern, VARIANT_COLORS[i % VARIANT_COLORS.length]),
    );
    return map;
  }, [chart]);
  // A tram whose stops run BACKWARDS along the axis at some point. Worth naming, because it looks like a
  // bad match and usually isn't: TramTracker and GTFS disagree about the order of a handful of adjacent
  // stop pairs (see the crossed pairs the tram stop audit tracks), so the line crosses back up the route
  // while the tram is doing nothing unusual. Flagged rather than smoothed away — it's a real
  // disagreement, just not the one this view is hunting.
  const orderConflict = React.useMemo(() => {
    const out = new Map<number, number>();
    for (const tram of chart?.trams ?? []) {
      let worst = 0;
      tram.pts.forEach((p, i) => {
        if (i > 0) worst = Math.max(worst, tram.pts[i - 1][1] - p[1]);
      });
      // The SIZE of the step back is what separates a shrug from a problem: one or two stops is the two
      // estimate sources disagreeing by seconds where the route's stop numbering runs backwards, which is
      // cosmetic. A long jump means the stops themselves are in the wrong order.
      if (worst > 0) out.set(tram.vehicleNo, worst);
    }
    return out;
  }, [chart]);
  const tramColor = React.useMemo(() => {
    const map = new Map<number, string>();
    chart?.trams.forEach((t, i) =>
      map.set(t.vehicleNo, TRAM_COLORS[i % TRAM_COLORS.length]),
    );
    return map;
  }, [chart]);

  // A trip's schedule on the axis, as the instance NEAREST a given time. Nearest because after midnight
  // the same trip_id is on the chart twice — yesterday's run and today's — and a recorded run has to be
  // paired with the one it could actually have been.
  const tripNear = React.useMemo(() => {
    const byId = new Map<string, Point[][]>();
    for (const trip of chart?.trips ?? []) {
      const list = byId.get(trip.tripId);
      if (list) list.push(trip.pts);
      else byId.set(trip.tripId, [trip.pts]);
    }
    return (tripId: string, at: number): Point[] | null => {
      const list = byId.get(tripId);
      if (!list) return null;
      return list.reduce((best, pts) =>
        Math.abs(pts[0][0] - at) < Math.abs(best[0][0] - at) ? pts : best,
      );
    };
  }, [chart]);

  const geom = React.useMemo(() => {
    if (!chart || chart.axisLength < 2) return null;
    const { windowFrom: t0, windowTo: t1, axisLength } = chart;
    const plotH = Math.max(MIN_PLOT_H, (axisLength - 1) * ROW_PITCH);
    const x = (ms: number) =>
      PAD.left + ((ms - t0) / (t1 - t0)) * (W - PAD.left - PAD.right);
    const y = (index: number) => PAD.top + (index / (axisLength - 1)) * plotH;
    const inWindow = (p: Point) => p[0] >= t0 && p[0] <= t1;
    // Every point, not just the in-window ones: dropping them made a line that began before the window
    // start at the first point INSIDE it, which is why tram 959's City Circle trip looked like it was
    // missing its first stops — the trip runs 04:39 to 05:34 against a window opening at 04:50. The plot
    // is clipped instead, so a line crosses the edge the way a Marey chart expects.
    const poly = (pts: Point[]) =>
      pts.map((p) => `${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(" ");
    const ticks: number[] = [];
    // The narrowest step that still leaves the labels apart. Melbourne's offset is a whole number of
    // hours, so aligning to the step in UTC lands the ticks on round local times.
    const narrowest = ((t1 - t0) * MIN_TICK_GAP) / (W - PAD.left - PAD.right);
    const step =
      TICK_STEPS_MIN.map((minutes) => minutes * 60_000).find(
        (candidate) => candidate >= narrowest,
      ) ?? 24 * 3_600_000;
    for (let ms = Math.ceil(t0 / step) * step; ms <= t1; ms += step)
      ticks.push(ms);
    return { x, y, poly, ticks, inWindow, plotH };
  }, [chart]);

  return (
    <main className="min-h-full bg-white p-6 font-sans text-sm text-black">
      <h1 className="text-lg font-semibold">Trip assignment</h1>
      <p className="mt-1 max-w-3xl text-xs text-gray-600">
        Faint lines are every trip of every variant scheduled today in this
        direction. Each tram has its own colour, drawn from TramTracker&apos;s
        predicted stop times, and the dashed line of the same colour is the trip
        it was assigned — so a tram should run along its own dashed line.
        Parallel but offset means it is running early or late; sitting on
        someone else&apos;s line, or crossing back up the route, is a suspect
        match.
      </p>
      <p className="mt-1 max-w-3xl text-xs text-gray-600">
        The marker at the head of each tram says how the trip was found: a
        filled circle for a stop-pattern match (its whole TramTracker plan
        against the route&apos;s variants), a diamond for stop + time (one stop
        and one minute, used when TramTracker publishes no plan), and a hollow
        circle when nothing matched. Weaker provenance is spelled out on the
        line label — catalogue tier, the rank it settled at, and how GTFS-R
        corroborates it. Both feeds key a tram by its fleet number, so the same
        id in each can be compared: same trip is the strongest confirmation
        available, while other trip, no trip and absent all mean the match rests
        on TramTracker alone.
      </p>
      <p className="mt-1 max-w-3xl text-xs text-gray-600">
        A tram finishing a run appears TWICE: the thick line is what it is
        driving, and its next run is marked hollow, with that trip&apos;s own
        schedule finely dotted in the tram&apos;s colour. Nothing joins the two
        — the gap between where the thick line ends and where the marker sits IS
        the turnaround, and a marker that lands before the line ends is two
        accounts that don&apos;t meet. A hollow SQUARE is a next run going the
        same way, a hollow DIAMOND the return leg.
      </p>
      <p className="mt-1 max-w-3xl text-xs text-gray-600">
        Left of the now marker, thin pale lines are what was RECORDED — read
        back from the archive (`pnpm archive:trams`), not from the running
        process, which only remembers the current run. Each recorded run is
        MATCHED in its own right, by the same matcher the sweep uses, and paired
        with its trip the same way: a thin dashed line in the tram&apos;s
        colour. That is what makes a whole day inspectable — a finished run was
        watched from end to end, so the match had every stop to work with, and
        whatever it concluded is what the logic is actually worth. The scheduled
        trips behind the marker are drawn for the same reason: without them
        there is nothing for a recorded run to be read against. The line label
        says which matcher answered, because it differs from the live half: a
        recorded run usually matches on stop + time rather than on its stop
        pattern, since the archive keeps the last word said about each stop and
        that loses TramTracker&apos;s own ordering — two adjacent stops land
        inverted and containment rejects every variant. Stop + time doesn&apos;t
        need an order, and every stop of the run votes, so a thirty-stop run
        agreeing on one trip is far stronger evidence than the single stop the
        live tier uses. A tram with ONLY pale lines is archive-only — it
        isn&apos;t running now, so there is no live line and no current trip,
        though its finished runs are still matched. Recorded points are placed
        on the route they were running at the time, not on whatever route the
        tram is on now.
      </p>

      <form
        className="mt-4 flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void load(routeNo.trim(), before, at);
        }}
      >
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-600">Route</span>
          <input
            aria-label="Route number"
            className="w-24 rounded border border-gray-300 px-2 py-1"
            onChange={(e) => setRouteNo(e.target.value)}
            value={routeNo}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-600">Look back (min)</span>
          <input
            aria-label="Look back minutes"
            className="w-24 rounded border border-gray-300 px-2 py-1"
            onChange={(e) => setBefore(e.target.value)}
            value={before}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-600">As at</span>
          <DateTimePicker
            at={at}
            className="w-64"
            coverage={coverage}
            label="Plot what the sweep had at a past instant"
            setAt={onInstantChange}
          />
        </label>
        <button
          className="rounded bg-black px-3 py-1.5 text-white disabled:opacity-50"
          disabled={loading}
          type="submit"
        >
          {loading ? "Loading…" : "Plot"}
        </button>
        {data && (
          <span className="text-xs text-gray-600">
            swept{" "}
            {new Date(data.sweptAt).toLocaleTimeString("en-AU", {
              hour12: false,
            })}
            {chart
              ? ` · ${chart.variants.length} variants · ${chart.trips.length} trips · ${chart.trams.length} trams · axis ${chart.axisLength} stops${chart.offAxis ? ` · ${chart.offAxis} off-axis stop calls` : ""}${
                  chart.archived
                    ? ` · ${chart.trams.reduce((n, t) => n + t.recordedRuns.length, 0)} recorded runs (${chart.trams.reduce(
                        (n, t) =>
                          n + t.recordedRuns.filter((r) => r.tripId).length,
                        0,
                      )} matched), ${
                        chart.trams.filter((t) => t.pts.length === 0).length
                      } archive-only trams`
                    : " · nothing archived yet"
                }`
              : ""}
          </span>
        )}
        {error && <span className="text-xs text-red-700">{error}</span>}
      </form>

      {chart && geom && (
        <>
          <svg
            aria-label={`Route ${chart.routeNo}: trams against scheduled trips, both directions`}
            className="mt-4 w-full"
            role="img"
            viewBox={`0 0 ${W} ${geom.plotH + PAD.top + PAD.bottom}`}
          >
            <defs>
              {/* The plot area. Lines carry their whole trip and are clipped to it rather than having
                  their out-of-window points dropped — see poly. */}
              <clipPath id="plot-area">
                <rect
                  height={geom.plotH + 8}
                  width={W - PAD.left - PAD.right}
                  x={PAD.left}
                  y={PAD.top - 4}
                />
              </clipPath>
            </defs>
            <line
              stroke="#d1d5db"
              x1={PAD.left}
              x2={PAD.left}
              y1={PAD.top}
              y2={PAD.top + geom.plotH}
            />
            <line
              stroke="#d1d5db"
              x1={PAD.left}
              x2={W - PAD.right}
              y1={PAD.top + geom.plotH}
              y2={PAD.top + geom.plotH}
            />
            {geom.ticks.map((ms) => (
              <g key={ms}>
                <line
                  stroke="#f3f4f6"
                  x1={geom.x(ms)}
                  x2={geom.x(ms)}
                  y1={PAD.top}
                  y2={PAD.top + geom.plotH}
                />
                <text
                  className="fill-gray-500 text-[10px]"
                  textAnchor="middle"
                  x={geom.x(ms)}
                  y={PAD.top + geom.plotH + 16}
                >
                  {hhmm(ms)}
                </text>
              </g>
            ))}
            {/* Where the inbound block starts on a merged axis — everything above it is outbound. */}
            {chart.axisSplit > 0 && (
              <line
                className="text-gray-400"
                stroke="currentColor"
                strokeDasharray="4 3"
                strokeWidth={1}
                x1={PAD.left}
                x2={W - PAD.right}
                y1={geom.y(chart.axisSplit - 0.5)}
                y2={geom.y(chart.axisSplit - 0.5)}
              />
            )}
            {/* The axis is one list of PLACES, shared by both directions: a tram running outbound goes
                down it and one running inbound comes back up, so the names are mirrored on both sides
                rather than split between them. A row IS a stop, so a short working reads as a run of
                main-route rows. */}
            {chart.axisNames.map((name, i) => {
              const label = name.length > 38 ? `${name.slice(0, 37)}…` : name;
              return (
                <g key={i}>
                  <text
                    className="fill-gray-500 text-[7px]"
                    textAnchor="end"
                    x={PAD.left - 6}
                    y={geom.y(i) + 2.5}
                  >
                    {label}
                  </text>
                  {/* Mirrored only when the route runs both ways: with one direction — the City Circle
                      — the second column is the same list twice. */}
                  {chart.bothDirections && (
                    <text
                      className="fill-gray-500 text-[7px]"
                      x={W - PAD.right + 6}
                      y={geom.y(i) + 2.5}
                    >
                      {label}
                    </text>
                  )}
                </g>
              );
            })}
            <g clipPath="url(#plot-area)">
              {chart.trips.map((trip) => (
                <polyline
                  fill="none"
                  key={trip.tripId}
                  opacity={0.3}
                  points={geom.poly(trip.pts)}
                  stroke={colorOf.get(trip.pattern) ?? UNASSIGNED}
                  strokeWidth={1}
                />
              ))}
              {chart.trams.map((tram, index) => {
                const color = tramColor.get(tram.vehicleNo) ?? UNASSIGNED;
                const assigned = chart.trips.find(
                  (t) => t.tripId === tram.tripId,
                );
                // A tram with no live line is archive-only: label it at the END of what was recorded,
                // since there is no current position to point at.
                const head =
                  tram.pts.filter(geom.inWindow)[0] ??
                  tram.recordedRuns
                    .flatMap((run) => run.pts)
                    .filter(geom.inWindow)
                    .at(-1);
                // Labels alternate above and below the head so neighbouring trams don't overwrite them.
                const labelDy = index % 2 === 0 ? -6 : 13;
                return (
                  <g key={tram.vehicleNo}>
                    {assigned && (
                      <polyline
                        fill="none"
                        points={geom.poly(assigned.pts)}
                        stroke={color}
                        strokeDasharray="6 4"
                        strokeWidth={2}
                      />
                    )}
                    {/* What was RECORDED before now: the tram's earlier runs, read back from the archive,
                      each with the trip the matcher makes of it dashed alongside — the same pairing the
                      live line has, so a finished run can be judged the same way. Thinner and paler than
                      the line it is driving, because it is history rather than a claim about what the
                      tram is doing. The runs are cut by the API (see splitRecordedRuns); splitRuns is
                      still applied inside each one, which only ever breaks a stroke where the recorded
                      stops double back on themselves. */}
                    {tram.recordedRuns.map((run, runIndex) => {
                      const scheduled = run.tripId
                        ? tripNear(run.tripId, run.from)
                        : null;
                      return (
                        <g key={`recorded-${runIndex}`}>
                          {scheduled && (
                            <polyline
                              fill="none"
                              opacity={0.55}
                              points={geom.poly(scheduled)}
                              stroke={color}
                              strokeDasharray="6 4"
                              strokeWidth={1.25}
                            />
                          )}
                          {splitRuns(run.pts)
                            .filter((segment) => segment.length > 1)
                            .map((segment, i) => (
                              <polyline
                                fill="none"
                                key={i}
                                opacity={0.55}
                                points={geom.poly(segment)}
                                stroke={color}
                                strokeWidth={1.5}
                              />
                            ))}
                        </g>
                      );
                    })}
                    {/* Split wherever the row goes BACKWARDS. A tram cannot run back up its own trip, so a
                      backward step means the points either side belong to different runs — a City Circle
                      lap boundary, most visibly: tram 1010's estimates step from row 26 to row 1, and one
                      polyline drew a vertical line joining the two laps. Each run gets its own line. */}
                    {(() => {
                      return splitRuns(tram.pts)
                        .filter((run) => run.length > 1)
                        .map((run, i) => (
                          <polyline
                            fill="none"
                            key={i}
                            points={geom.poly(run)}
                            stroke={color}
                            strokeWidth={2.75}
                          />
                        ));
                    })()}
                    {/* The SAME tram again, as the run it is about to take: the trip's own schedule line in
                      the tram's colour and a hollow marker where a board first named it on that run.
                      Nothing is drawn BETWEEN the two — a connector from one to the other crossed the
                      whole chart and read as movement the tram doesn't make. The turnaround is the gap. */}
                    {tram.upcoming.map((next) => {
                      const tail = tram.pts[tram.pts.length - 1];
                      // A return-leg run has no place on this axis, so it's pinned to the row the tram's own
                      // line ends on: the y is where it finishes, the x is when the next run is claimed to
                      // start, and the gap between them is the turnaround.
                      const row = next.index ?? tail?.[1];
                      if (row == null) return null;
                      return (
                        <g key={`${tram.vehicleNo}-${next.tripId ?? next.at}`}>
                          {next.pts.length > 1 && (
                            <polyline
                              fill="none"
                              points={geom.poly(next.pts)}
                              stroke={color}
                              strokeDasharray="2 3"
                              strokeWidth={1.75}
                            />
                          )}
                          <rect
                            fill="none"
                            height={6}
                            stroke={color}
                            strokeWidth={1.5}
                            transform={
                              next.sameDirection
                                ? undefined
                                : `rotate(45 ${geom.x(next.at)} ${geom.y(row)})`
                            }
                            width={6}
                            x={geom.x(next.at) - 3}
                            // Rotated into a diamond when the run goes the other way, so a marker that
                            // can't be placed on the axis doesn't read as one that can.
                            y={geom.y(row) - 3}
                          />
                          {/* The number alone. Everything else the label used to carry — the headboard,
                            the destination, whether a trip resolved — is on the row in the table, and the
                            glyph already says which kind of run this is. */}
                          <text
                            className="text-[10px]"
                            fill={color}
                            x={geom.x(next.at) + 6}
                            y={geom.y(row) + 3}
                          >
                            {tram.vehicleNo}
                          </text>
                        </g>
                      );
                    })}
                    {head && (
                      <>
                        {tram.tripId == null ? (
                          <circle
                            cx={geom.x(head[0])}
                            cy={geom.y(head[1])}
                            fill="none"
                            r={4}
                            stroke={color}
                            strokeDasharray="2 2"
                            strokeWidth={1.5}
                          />
                        ) : tram.via === "stop pattern" ? (
                          <circle
                            cx={geom.x(head[0])}
                            cy={geom.y(head[1])}
                            fill={color}
                            r={3.5}
                          />
                        ) : (
                          <rect
                            fill={color}
                            height={7}
                            transform={`rotate(45 ${geom.x(head[0])} ${geom.y(head[1])})`}
                            width={7}
                            x={geom.x(head[0]) - 3.5}
                            y={geom.y(head[1]) - 3.5}
                          />
                        )}
                        <text
                          className="text-[10px]"
                          fill={color}
                          x={geom.x(head[0]) + 6}
                          y={geom.y(head[1]) + labelDy}
                        >
                          {tram.vehicleNo}
                        </text>
                      </>
                    )}
                  </g>
                );
              })}
            </g>
            <line
              stroke="#b91c1c"
              strokeDasharray="3 3"
              strokeWidth={1.5}
              x1={geom.x(data!.now)}
              x2={geom.x(data!.now)}
              y1={PAD.top}
              y2={PAD.top + geom.plotH}
            />
          </svg>

          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs">
            {chart.trams.map((t) => (
              <span className="flex items-center gap-1.5" key={t.vehicleNo}>
                <span
                  className="inline-block h-1 w-5"
                  style={{ backgroundColor: tramColor.get(t.vehicleNo) }}
                />
                <span>
                  {t.vehicleNo} · {t.headBoardRouteNo} ·{" "}
                  {t.tripId == null
                    ? "no trip matched"
                    : `matched on ${t.via ?? "?"}${t.via === "stop pattern" && t.planStops != null ? ` (${t.planStops} plan stops)` : ""}${t.tier ? `, ${t.tier}` : ""}`}
                  {" · rank "}
                  {t.rank == null ? "—" : `${t.rank}/${t.candidates ?? "?"}`} ·
                  margin {secs(t.marginMs)} · offset {secs(t.deltaMs)}
                  {t.pattern != null ? ` · variant ${t.pattern}` : ""}
                  {" · "}
                  {feedVerdict(t).long}
                  {t.feed.fixAgeSec != null
                    ? ` (fix ${t.feed.fixAgeSec}s old)`
                    : ""}
                  {t.feedTripReplaced
                    ? " · the sweep's trip was used instead"
                    : ""}
                  {t.atLayover ? " · at layover" : ""}
                  {orderConflict.has(t.vehicleNo)
                    ? ` · stops run ${orderConflict.get(t.vehicleNo)} back along the axis`
                    : ""}
                  {/* The recorded half, judged separately: these are finished runs, matched on their
                      whole stop list, so they say more about the logic than the live row does. */}
                  {t.recordedRuns.length > 0
                    ? ` · archive ${
                        t.recordedRuns.filter((run) => run.tripId).length
                      }/${t.recordedRuns.length} runs matched (${
                        t.recordedRuns.filter(
                          (run) => run.via === "stop pattern",
                        ).length
                      } on the stop pattern, ${
                        t.recordedRuns.filter(
                          (run) => run.via === "stop + time",
                        ).length
                      } on stop + time)`
                    : ""}
                </span>
              </span>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-gray-600">
            {chart.variants.map((v) => (
              <span className="flex items-center gap-1.5" key={v.pattern}>
                <span
                  className="inline-block h-0.5 w-5"
                  style={{ backgroundColor: colorOf.get(v.pattern) }}
                />
                <span>
                  {v.pattern} · {v.kind}
                  {v.isMain ? " (main)" : ""} · {v.patTrips} trips ·{" "}
                  {v.headsign || "—"}
                </span>
              </span>
            ))}
          </div>
        </>
      )}

      <h2 className="mt-8 text-base font-semibold">
        Fleet matches{data ? ` (${data.fleet.length})` : ""}
      </h2>
      <p className="mt-1 text-xs text-gray-600">
        Weakest first: pushed off its first choice, then the narrowest margin
        over the runner-up, then the largest gap between the trip&apos;s
        schedule and TramTracker&apos;s own time. Click a row to plot it.
      </p>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="border-b border-gray-300 text-left">
              {[
                "Tram",
                "Head",
                "Destination",
                "Dir",
                "Via",
                "Tier",
                "Rank",
                "Margin",
                "Offset",
                "Plan",
                "Score",
                "Est",
                "GTFS-R",
                "Trip",
                "Flags",
              ].map((h) => (
                <th className="py-1 pr-3 font-medium text-gray-600" key={h}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(data?.fleet ?? []).map((row) => {
              const weak =
                (row.rank ?? 1) > 1 ||
                (row.marginMs != null && row.marginMs < 60_000);
              return (
                <tr
                  className={`cursor-pointer border-b border-gray-100 hover:bg-gray-50 ${weak ? "bg-amber-50" : ""}`}
                  key={row.vehicleNo}
                  onClick={() => {
                    setRouteNo(row.routeNo);
                    void load(row.routeNo, before, at);
                  }}
                >
                  <td className="py-1 pr-3 font-medium">{row.vehicleNo}</td>
                  <td className="py-1 pr-3">{row.headBoardRouteNo}</td>
                  <td className="py-1 pr-3">{row.destination}</td>
                  <td className="py-1 pr-3">
                    {row.up == null ? "—" : row.up ? "1" : "0"}
                  </td>
                  <td className="py-1 pr-3">{row.via ?? "—"}</td>
                  <td className="py-1 pr-3">{row.tier ?? "—"}</td>
                  <td className="py-1 pr-3">
                    {row.rank == null
                      ? "—"
                      : `${row.rank}/${row.candidates ?? "?"}`}
                  </td>
                  <td className="py-1 pr-3">{secs(row.marginMs)}</td>
                  <td className="py-1 pr-3">{secs(row.deltaMs)}</td>
                  <td className="py-1 pr-3">{row.planStops ?? "—"}</td>
                  {/* total, then the two halves it's made of: ahead of the tram (complete, so a
                      negative disqualifies the pattern) and behind it (only as complete as our watching).
                      No score at all means every pattern was disqualified and the line under this tram is
                      its GTFS trip's or the route's main — flagged, because the shape then disagrees with
                      the pattern the row's trip belongs to. */}
                  <td
                    className={`py-1 pr-3 ${row.via === "stop pattern" && row.score == null ? "text-amber-800" : ""}`}
                  >
                    {row.via !== "stop pattern"
                      ? "—"
                      : row.score == null
                        ? "none · fell back"
                        : `${row.score} (${row.scoreAhead} ahead / ${row.scoreBehind} behind)`}
                  </td>
                  <td className="py-1 pr-3">{row.estimates}</td>
                  <td
                    className={`py-1 pr-3 ${feedVerdict(row).notable ? "text-amber-800" : "text-gray-600"}`}
                  >
                    {feedVerdict(row).short}
                  </td>
                  <td className="py-1 pr-3 font-mono text-[10px]">
                    {row.tripId ?? "none"}
                  </td>
                  <td className="py-1 pr-3">
                    {/* "boards only" = TramTracker publishes no plan for this tram, so its stops are a
                        sample and may only time the pattern, never shape it (see TramSighting.planKnown).
                        The City Circle is permanently in this state. */}
                    {[
                      row.feedTripReplaced ? "feed trip replaced" : null,
                      row.atLayover ? "layover" : null,
                      row.planKnown ? null : "boards only",
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </main>
  );
}
