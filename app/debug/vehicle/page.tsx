"use client";

import { DateTimePicker } from "@/app/components/DateTimePicker";
import { DEBUG_DEFAULT_AT, useArchiveCoverage } from "@/app/hooks/useHistory";
import React from "react";

// One tram's day. Enter a fleet number and see every TRIP the archive recorded it running, in order, with
// the stops and times TramTracker stated at the time.
//
// Companion to /debug/matching, which asks "how is this route doing". This asks "what did this tram do",
// which is the question tagging asks: a row here is a claim to judge — right route, right trip, right
// stops, right order. The stops are exactly what TramTracker said; only the grouping into trips is the
// matcher's doing, and what the live sweep BELIEVES is kept separately at the top.

type Stop = {
  at: number;
  name: string;
  position: number | null;
  /** Which TramTracker endpoint the time came from: the tram's own stop predictions, or a stop's board. */
  source: "plan" | "board";
  stopId: string;
};
type Scheduled = { at: number; name: string; stopId: string };
type Run = {
  /** How far the matched trip's schedule sits from what was recorded. */
  deltaMs: number | null;
  destination: string;
  endAt: number;
  firstStop: string;
  /** The GTFS route the match was made against — always the base number, since GTFS has no suffixed
   *  tram routes at all, which is the point of showing it beside TramTracker's headboard. */
  gtfsHeadboard: string;
  lastStop: string;
  /** Stops that land before one the run already passed, counted against the run's own direction. */
  outOfOrder: number;
  routeNo: string;
  score: number | null;
  /** Recorded runs joined into this row. More than one means the reading was cut and put back. */
  segments: number;
  /** The variant the match scored — the pattern the tram was driving, which on a catalogue-tier match is
   *  deliberately not the same pattern the times came from. */
  shapeId: string | null;
  startAt: number;
  /** How many stops the run holds. The stops themselves are detail, fetched when a row is opened. */
  stops: number;
  tier: string | null;
  /** The trip the run was matched to, by the same matcher the live sweep uses. Null when nothing fit. */
  tripId: string | null;
  /** What TramTracker said the tram was displaying and where it said it was going. */
  ttHeadboard: string;
  ttHeadsign: string;
  up: boolean | null;
  via: string | null;
};

/** What a row's chart needs, fetched only when it is opened. */
type RunDetail = { scheduled: Scheduled[]; stops: Stop[] };

type Block = {
  endAt: number;
  routeNo: string;
  runs: Run[];
  startAt: number;
};

type Day = {
  blocks: Block[];
  day: string;
  endAt: number;
  label: string;
  matched: number;
  routes: string[];
  startAt: number;
  trips: number;
};
/** A route the tram was SEEN on, from the sightings — which exist whether or not a trip was built from
 *  them. `runs` is how many built runs cover this group, so 0 means "seen here, no trip to show". */
type RouteSeen = {
  /** Stop calls: the tram placed at a stop, which needs a prediction to exist. */
  calls: number;
  day: string;
  firstAt: number;
  lastAt: number;
  routeNo: string;
  runs: number;
  /** Fleet scans: TramTracker answering for the number at all, prediction or not. */
  scans: number;
  /** How many of those scans also produced a call. scans > 0 with withStops 0 is a tram seen all day
   *  and never once placeable — see sighting_row. */
  withStops: number;
};

type Payload = {
  builtAt?: number | null;
  days?: Day[];
  error?: string;
  fleet?: number;
  fleetClass?: string | null;
  live?: {
    atLayover: boolean;
    deltaMs: number | null;
    destination: string;
    estimates: number;
    headBoardRouteNo: string;
    nextStopName: string;
    planKnown: boolean;
    prevStopName: string;
    routeNo: string;
    runStartKnown: boolean;
    score: number | null;
    shapeId: string | null;
    sightings: number;
    tier: string | null;
    tripId: string | null;
    up: boolean | null;
    via: string | null;
  } | null;
  now: number;
  routesSeen?: RouteSeen[];
  sweptAt?: string;
  trips?: number;
};

const hhmm = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-AU", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Australia/Melbourne",
  });

const mins = (ms: number) => `${Math.round(ms / 60_000)} min`;

/** Minutes and seconds, for an offset small enough that whole minutes hide the difference. */
const offset = (ms: number | null) =>
  ms == null
    ? "—"
    : `${Math.floor(ms / 60_000)}:${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}`;

/** The route's own colour from the theme, so a trip is drawn in the colour it runs in on the map. Route
 *  suffixes ("3a", "58a") take the base route's colour; anything the theme doesn't name falls back to
 *  grey rather than inventing one. */
/** A column: its heading, what it sorts on, and what it draws. Defined once so the header and the cells
 *  cannot drift apart — with seventeen columns, two parallel lists would. */
type Column = {
  cell: (run: Run) => React.ReactNode;
  className?: string;
  label: string;
  /** The value this column sorts on. Null sorts last whichever way the column points, so the rows with
   *  nothing to say don't crowd the top of the one you just clicked. */
  sort: (run: Run) => number | string | null;
};

const COLUMNS: Column[] = [
  {
    label: "Route",
    className: "font-medium",
    sort: (run) => Number(run.routeNo) || run.routeNo,
    cell: (run) => run.routeNo,
  },
  // TramTracker's account first, then the matcher's, so the two can be read against each other. The
  // headboards are the pair worth watching: TramTracker carries the suffixed services (6a, 58a) and GTFS
  // has no route for them at all, so a disagreement there is the data model's, not the tram's.
  {
    label: "Headboard (TT)",
    sort: (run) => run.ttHeadboard || null,
    cell: (run) => run.ttHeadboard,
  },
  {
    label: "Headsign (TT)",
    sort: (run) => run.ttHeadsign || null,
    cell: (run) => run.ttHeadsign,
  },
  {
    label: "Direction",
    sort: (run) => (run.up == null ? null : run.up ? "inbound" : "outbound"),
    cell: (run) => (run.up == null ? "" : run.up ? "inbound" : "outbound"),
  },
  // The variant, not just where it was going: a short working and the full-length pattern to the same
  // terminus share a headsign, and only the shape tells them apart.
  {
    label: "Shape",
    className: "whitespace-nowrap text-gray-500",
    sort: (run) => run.shapeId,
    cell: (run) => run.shapeId ?? "",
  },
  {
    label: "Headboard (GTFS)",
    className: "text-gray-500",
    sort: (run) => run.gtfsHeadboard || null,
    cell: (run) => run.gtfsHeadboard,
  },
  {
    label: "Headsign (GTFS)",
    sort: (run) => run.destination || null,
    cell: (run) => run.destination,
  },
  {
    label: "Trip",
    className: "whitespace-nowrap tabular-nums",
    sort: (run) => run.tripId,
    cell: (run) =>
      run.tripId ?? <span className="text-amber-800">no trip matched</span>,
  },
  {
    label: "Via",
    className: "text-gray-500",
    sort: (run) => run.via,
    cell: (run) =>
      `${run.via ?? ""}${run.tier === "catalogue" ? " · catalogue" : ""}`,
  },
  {
    label: "From",
    sort: (run) => run.startAt,
    cell: (run) => hhmm(run.startAt),
  },
  { label: "To", sort: (run) => run.endAt, cell: (run) => hhmm(run.endAt) },
  {
    label: "Duration",
    sort: (run) => run.endAt - run.startAt,
    cell: (run) => mins(run.endAt - run.startAt),
  },
  {
    label: "Stops",
    sort: (run) => run.stops,
    cell: (run) => (
      <>
        {run.stops}
        {/* Pieces the reading was cut into and the trip put back together. */}
        {run.segments > 1 ? (
          <span className="text-gray-500"> ({run.segments} pieces)</span>
        ) : null}
      </>
    ),
  },
  {
    label: "Off sched",
    className: "tabular-nums",
    sort: (run) => run.deltaMs,
    cell: (run) => offset(run.deltaMs),
  },
  // A stop landing before one already passed: the run either doubles back, which it can't, or two runs
  // have been read as one. Sortable because "worst first" is how you'd go looking for them.
  {
    label: "Out of order",
    sort: (run) => run.outOfOrder,
    cell: (run) =>
      run.outOfOrder ? (
        <span className="text-amber-800">{run.outOfOrder}</span>
      ) : (
        ""
      ),
  },
  {
    label: "First stop",
    sort: (run) => run.firstStop || null,
    cell: (run) => run.firstStop,
  },
  {
    label: "Last stop",
    sort: (run) => run.lastStop || null,
    cell: (run) => run.lastStop,
  },
];

/** Identifies a row across a re-sort, so the expanded chart stays with the trip it was opened on. */
const rowKey = (run: Run) => `${run.startAt}-${run.tripId ?? "none"}`;

const THEMED_ROUTES = new Set([
  1, 3, 5, 6, 11, 12, 16, 19, 30, 35, 48, 57, 58, 59, 64, 67, 70, 72, 75, 78,
  82, 86, 96, 109,
]);
function routeColor(routeNo: string): string {
  const base = Number(/^\d+/.exec(routeNo)?.[0]);
  return THEMED_ROUTES.has(base)
    ? `var(--color-tram-${base})`
    : "var(--color-ptv-mid-grey)";
}

/** Signed minutes and seconds, the way a deviation is read: +1:20 late, −0:30 early. */
const deviation = (ms: number) => {
  const sign = ms < 0 ? "−" : "+";
  const total = Math.round(Math.abs(ms) / 1000);
  return `${sign}${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

// Stops across the bottom, minutes late or early up the side, and the area between the tram and the
// timetable shaded in. The schedule isn't drawn as a line any more — it IS the zero line, so every pixel
// of ink is the difference, which is the thing being judged.
const CHART = { pad: { left: 46, right: 16, top: 16 } };
// ONE scale for both axes: a minute of running time across is the same length as a minute of lateness up,
// so the curve's slope means what it looks like — 45° is losing a minute per minute. Everything else about
// the plot's size follows from it, which is why neither dimension is a constant any more.
//
// The base rate is what a comfortable chart wants; the caps stop a long trip or a wild deviation range
// from running off the page, and because they scale BOTH axes together the equality survives them. The
// floor is for the pathological rows — a run matched to a trip two hours away has a range of 140 minutes,
// and without it the x axis collapses to nothing.
const PX_PER_MIN = { base: 24, min: 5 };
const MAX_PLOT = { width: 838, height: 280 };
/** Two stops can share a scheduled minute (2.5% of legs do), which puts their labels in the same place.
 *  The second is dropped rather than drawn over the first; both dots are still there. */
const LABEL_MIN_PX = 7;
const LABEL_FONT = 8;
/** Rough advance width of one character at LABEL_FONT, for sizing the gutter the vertical names need. */
const LABEL_CHAR_PX = 4.6;
// Whole minutes only: the axis ends are rounded out to a minute (see below), so a half-minute step would
// never divide them evenly and never gets picked anyway.
const TICK_STEPS_MS = [
  60_000,
  2 * 60_000,
  5 * 60_000,
  10 * 60_000,
  20 * 60_000,
];
/** Room for the scheduled time above each stop name, both set vertically under the axis. */
const TIME_BAND_PX = 32;

type Pt = { x: number; y: number };
type Segment = { c1: Pt; c2: Pt; from: Pt; to: Pt };

/** How finely the curve is walked when working out where it crosses the on-time line. Two pixels is
 *  below what the eye resolves, so the fill and the stroke can't visibly disagree. */
const SAMPLE_PX = 2;

/**
 * A monotone cubic through the points — Fritsch–Carlson tangents, so the curve passes through every
 * measurement and never overshoots between two of them.
 *
 * The no-overshoot part is the reason it isn't a plain Catmull-Rom. These are measurements, and a curve
 * that swings past its own points would invent lateness the tram never had: two stops at +0:20 and +0:10
 * either side of a big late one is enough to make a loose spline dip under the on-time line, which would
 * then be shaded blue and read as the tram running early. A monotone curve stays inside the values it
 * connects, so every crossing it draws is a crossing the data actually made.
 */
function monotoneSegments(points: Pt[]): Segment[] {
  if (points.length < 2) return [];
  const slopes = points.slice(0, -1).map((point, index) => {
    const run = points[index + 1].x - point.x;
    return run === 0 ? 0 : (points[index + 1].y - point.y) / run;
  });
  const tangents = points.map((_, index) => {
    if (index === 0) return slopes[0];
    if (index === points.length - 1) return slopes[slopes.length - 1];
    const before = slopes[index - 1];
    const after = slopes[index];
    // A turning point gets a flat tangent; that is what stops the curve rounding past the peak.
    if (before * after <= 0) return 0;
    const mean = (before + after) / 2;
    const limit = 3 * Math.min(Math.abs(before), Math.abs(after));
    return Math.sign(mean) * Math.min(Math.abs(mean), limit);
  });
  return points.slice(0, -1).map((point, index) => {
    const third = (points[index + 1].x - point.x) / 3;
    return {
      from: point,
      c1: { x: point.x + third, y: point.y + tangents[index] * third },
      c2: {
        x: points[index + 1].x - third,
        y: points[index + 1].y - tangents[index + 1] * third,
      },
      to: points[index + 1],
    };
  });
}

const pathOf = (segments: Segment[]) =>
  segments.length === 0
    ? ""
    : `M ${segments[0].from.x.toFixed(1)} ${segments[0].from.y.toFixed(1)} ` +
      segments
        .map(
          (segment) =>
            `C ${segment.c1.x.toFixed(1)} ${segment.c1.y.toFixed(1)} ${segment.c2.x.toFixed(1)} ${segment.c2.y.toFixed(1)} ${segment.to.x.toFixed(1)} ${segment.to.y.toFixed(1)}`,
        )
        .join(" ");

/** The curve walked at SAMPLE_PX, so the fill below can be cut exactly where the drawn line crosses. */
function sampleCurve(segments: Segment[]): Pt[] {
  const out: Pt[] = [];
  for (const segment of segments) {
    const steps = Math.max(
      2,
      Math.ceil(Math.abs(segment.to.x - segment.from.x) / SAMPLE_PX),
    );
    for (let step = out.length === 0 ? 0 : 1; step <= steps; step++) {
      const t = step / steps;
      const u = 1 - t;
      out.push({
        x:
          u * u * u * segment.from.x +
          3 * u * u * t * segment.c1.x +
          3 * u * t * t * segment.c2.x +
          t * t * t * segment.to.x,
        y:
          u * u * u * segment.from.y +
          3 * u * u * t * segment.c1.y +
          3 * u * t * t * segment.c2.y +
          t * t * t * segment.to.y,
      });
    }
  }
  return out;
}

/**
 * The area between the curve and the on-time line, cut at every crossing so each patch is entirely late
 * or entirely early.
 *
 * Shading a whole leg by its endpoints was wrong wherever a leg crossed zero: a tram three minutes early
 * at one stop and a minute late at the next painted the entire leg amber, including the stretch where it
 * was still early. The crossing is found by walking the drawn curve and interpolating between the two
 * samples that straddle the line, so the patch boundary sits exactly where the ink does.
 */
function bandsOf(
  samples: Pt[],
  zero: number,
): { late: boolean; points: string }[] {
  const patches: { late: boolean; points: Pt[] }[] = [];
  let current: { late: boolean; points: Pt[] } | null = null;
  samples.forEach((point, index) => {
    const late = point.y < zero;
    if (!current) {
      current = { late, points: [point] };
      return;
    }
    // A sample sitting on the line belongs to whichever side the curve is already on: it is a touch, not
    // a crossing, and starting a new patch there would split the fill for nothing.
    if (Math.abs(point.y - zero) < 0.01 || late === current.late) {
      current.points.push(point);
      return;
    }
    const previous = samples[index - 1];
    const fraction = (zero - previous.y) / (point.y - previous.y);
    const crossing = {
      x: previous.x + fraction * (point.x - previous.x),
      y: zero,
    };
    current.points.push(crossing);
    patches.push(current);
    current = { late, points: [crossing, point] };
  });
  if (current) patches.push(current);
  return patches
    .filter((patch) => patch.points.length > 1)
    .map((patch) => ({
      late: patch.late,
      points: [
        ...patch.points,
        { x: patch.points[patch.points.length - 1].x, y: zero },
        { x: patch.points[0].x, y: zero },
      ]
        .map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`)
        .join(" "),
    }));
}

/**
 * One trip against its timetable: the trip's stops across the bottom, how late the tram was up the side.
 *
 * The stops are spaced by SCHEDULED time, not evenly, so the shape of the timetable is visible — a leg
 * with four minutes of running time draws four times as wide as a one-minute hop, and the deviation line's
 * slope is then a real rate rather than a per-stop step. Every stop still gets a minimum width, because
 * GTFS schedules to the whole minute and route 19 has consecutive stops with no gap at all between them.
 *
 * Zero is the schedule. An even band at +7 is a trip running seven minutes late; a band that opens out,
 * pinches shut or crosses over is a run matched to the wrong trip, and that shape is the reason to look.
 */
function TripChart({ run, detail }: { detail: RunDetail; run: Run }) {
  const recorded = new Map(detail.stops.map((stop) => [stop.stopId, stop]));
  const offPattern = detail.stops.filter(
    (stop) => !detail.scheduled.some((call) => call.stopId === stop.stopId),
  );
  const points = detail.scheduled.map((call) => {
    const seenHere = recorded.get(call.stopId);
    return {
      name: call.name,
      scheduled: call.at,
      off: seenHere ? seenHere.at - call.at : null,
      source: seenHere?.source ?? null,
    };
  });
  const seen = points.filter(
    (point): point is (typeof points)[number] & { off: number } =>
      point.off != null,
  );

  // Nothing to compare against: no trip matched, so the only honest thing to show is what was recorded.
  if (detail.scheduled.length < 2 || seen.length === 0)
    return (
      <div className="text-xs">
        <div className="mb-1 text-gray-600">
          no trip matched — recorded stops in the order they were called
        </div>
        <ol className="grid gap-x-8 gap-y-0.5 md:grid-cols-2">
          {detail.stops.map((stop) => (
            <li key={`${stop.stopId}-${stop.at}`}>
              <span className="tabular-nums">{hhmm(stop.at)}</span> {stop.name}
            </li>
          ))}
        </ol>
      </div>
    );

  const offsets = seen.map((point) => point.off);
  // The scale is the trip's own range rounded out to the nearest minute, and nothing more. Zero is always
  // in it because the fill is drawn to the on-time line and the band's thickness is the whole point —
  // that isn't padding, it's the measurement. What WAS padding, and is now gone: a four-minute minimum
  // range, and rounding the ends out to a multiple of the gridline step. Between them a trip 8:56 late on
  // a two-minute step got an axis reaching +10:00 with nothing in the top minute of it.
  const from = Math.floor(Math.min(0, ...offsets) / 60_000) * 60_000;
  const highest = Math.ceil(Math.max(0, ...offsets) / 60_000) * 60_000;
  // A trip that hit every stop within the same minute would otherwise have no range at all.
  const to = highest === from ? from + 60_000 : highest;
  const step =
    TICK_STEPS_MS.find((candidate) => (to - from) / candidate <= 6) ??
    TICK_STEPS_MS[TICK_STEPS_MS.length - 1];

  // Beyond this the row isn't a punctuality profile, it's a misassignment: at the floor scale the plot
  // can show MAX_PLOT.height / PX_PER_MIN.min minutes of deviation, and a range wider than that would
  // draw thousands of pixels tall (a route 57 fragment matched to a trip 13.8 hours away wanted 4150).
  // Equal scales leave no way to shrink it — that is the point of them — so past this the numbers are
  // reported instead of drawn.
  const OFF_SCALE_MS = (MAX_PLOT.height / PX_PER_MIN.min) * 60_000;

  // The single scale, in pixels per minute, held down to whatever the caps allow and never below the
  // floor. Both axes then measure minutes at the same rate.
  const spanMinutes =
    (points[points.length - 1].scheduled - points[0].scheduled) / 60_000;
  const rangeMinutes = (to - from) / 60_000;
  const scale = Math.max(
    PX_PER_MIN.min,
    Math.min(
      PX_PER_MIN.base,
      spanMinutes > 0 ? MAX_PLOT.width / spanMinutes : PX_PER_MIN.base,
      MAX_PLOT.height / rangeMinutes,
    ),
  );
  const plotW = spanMinutes * scale;
  const plotH = rangeMinutes * scale;
  const width = CHART.pad.left + plotW + CHART.pad.right;
  const xs = points.map(
    (point) =>
      CHART.pad.left +
      ((point.scheduled - points[0].scheduled) / 60_000) * scale,
  );
  // Late is UP: a trip losing time climbs.
  const y = (ms: number) => CHART.pad.top + ((to - ms) / 60_000) * scale;
  const color = routeColor(run.routeNo);

  const median = [...offsets].sort((a, b) => a - b)[
    Math.floor(offsets.length / 2)
  ];
  const drift =
    offsets.length > 1 ? offsets[offsets.length - 1] - offsets[0] : null;

  if (to - from > OFF_SCALE_MS)
    return (
      <div className="text-xs text-amber-800">
        Off scale: this run sits a median {deviation(median)} from the trip it
        was matched to ({run.tripId}), over {seen.length} of {points.length}{" "}
        stops. Too far apart to draw against each other — the match, not the
        tram, is what to look at.
      </div>
    );

  // Gridlines on round values, plus the two ends whether or not they fall on one — so the scale is tight
  // AND both ends carry a label. With whole-minute ends and a step of two minutes or more, an end tick is
  // never closer than a minute to its neighbour, which at this height is well clear.
  const ticks = [from, to];
  for (let at = Math.ceil(from / step) * step; at < to; at += step)
    if (at > from) ticks.push(at);
  ticks.sort((a, b) => a - b);

  const drawn = points.flatMap((point, index) =>
    point.off == null ? [] : [{ x: xs[index], y: y(point.off) }],
  );
  const segments = monotoneSegments(drawn);
  const bands = bandsOf(sampleCurve(segments), y(0));

  // Which labels are drawn: every stop whose x has cleared the last one drawn. Two stops on the same
  // scheduled minute sit at the same x, so the second would be drawn straight over the first.
  const labelled = new Set<number>();
  let lastLabelX = -Infinity;
  xs.forEach((at, index) => {
    if (at - lastLabelX < LABEL_MIN_PX) return;
    labelled.add(index);
    lastLabelX = at;
  });

  const longest = Math.max(
    ...points
      .filter((_, index) => labelled.has(index))
      .map((point) => point.name.length),
  );
  const bottom = TIME_BAND_PX + longest * LABEL_CHAR_PX + 12;
  const height = plotH + CHART.pad.top + bottom;

  return (
    <div>
      <div className="mb-1 text-xs text-gray-600">
        {seen.length} of {points.length} scheduled stops recorded · median{" "}
        {deviation(median)}
        {/* An even band is a trip running late; a widening one is a run on the wrong trip. */}
        {drift == null ? "" : ` · drift ${deviation(drift)}`} ·{" "}
        {hhmm(points[0].scheduled)}–{hhmm(points[points.length - 1].scheduled)}{" "}
        scheduled
        {offPattern.length
          ? ` · ${offPattern.length} recorded stop(s) not on this trip: ${offPattern
              .map((stop) => stop.name)
              .join(", ")}`
          : ""}
      </div>
      {/* An intrinsic width with max-width, not w-full: the chart renders at its true scale when there is
          room, and a container narrower than that scales BOTH axes uniformly, which is the one kind of
          squeeze that keeps a minute across equal to a minute up. */}
      <svg
        aria-label={`Trip ${run.tripId ?? "unmatched"}: minutes late or early against the timetable`}
        className="max-w-full"
        height={height}
        role="img"
        viewBox={`0 0 ${width} ${height}`}
        width={width}
      >
        {ticks.map((at) => (
          <g key={at}>
            <line
              stroke={at === 0 ? "var(--color-ptv-black-20)" : "#f3f4f6"}
              x1={CHART.pad.left}
              x2={CHART.pad.left + plotW}
              y1={y(at)}
              y2={y(at)}
            />
            <text
              className="fill-gray-500"
              fontSize={LABEL_FONT}
              textAnchor="end"
              x={CHART.pad.left - 5}
              y={y(at) + 3}
            >
              {at === 0 ? "on time" : deviation(at)}
            </text>
          </g>
        ))}
        {bands.map((band, index) => (
          <polygon
            fill={
              band.late
                ? "var(--color-alert-disruption)"
                : "var(--color-metro-train)"
            }
            key={index}
            opacity={0.16}
            points={band.points}
          />
        ))}
        <path d={pathOf(segments)} fill="none" stroke={color} strokeWidth={2} />
        {points.map((point, index) => (
          <g key={`${point.name}-${index}`}>
            {/* Solid when the time is the tram's own prediction for that stop, hollow when it is a stop
                board's. Both sources describe most of a run; which one is the last word is settled at the
                moment the tram passes, and the board tends to win because the plan drops a stop as soon
                as the tram is past it. A hollow dot is therefore usually the sharper time, not a gap in
                the plan — see HistoryStop.source. */}
            {point.off != null && (
              <circle
                cx={xs[index]}
                cy={y(point.off)}
                fill={
                  point.source === "plan" ? color : "var(--color-ptv-white)"
                }
                r={2.4}
                stroke={color}
                strokeWidth={1.2}
              />
            )}
            {/* The scheduled time in its own band nearest the axis, so the times read as a row and the
                names sit under them — both vertical, so the whole name is readable however long it is
                and however tight together the stops are. */}
            {labelled.has(index) && (
              <text
                className="fill-gray-400 tabular-nums"
                fontSize={LABEL_FONT}
                textAnchor="end"
                transform={`rotate(-90 ${xs[index]} ${CHART.pad.top + plotH + 5})`}
                x={xs[index]}
                y={CHART.pad.top + plotH + 5}
              >
                {hhmm(point.scheduled)}
              </text>
            )}
            {labelled.has(index) && (
              <text
                className={
                  point.off == null ? "fill-gray-400" : "fill-gray-600"
                }
                fontSize={LABEL_FONT}
                textAnchor="end"
                transform={`rotate(-90 ${xs[index]} ${CHART.pad.top + plotH + 5 + TIME_BAND_PX})`}
                x={xs[index]}
                y={CHART.pad.top + plotH + 5 + TIME_BAND_PX}
              >
                {point.name}
              </text>
            )}
          </g>
        ))}
      </svg>
    </div>
  );
}

export default function VehiclePage() {
  const [fleet, setFleet] = React.useState("");
  const [data, setData] = React.useState<Payload | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState<string | null>(null);
  const [detail, setDetail] = React.useState<Record<string, RunDetail>>({});
  const [sortBy, setSortBy] = React.useState<{
    column: number;
    descending: boolean;
  } | null>(null);
  const [query, setQuery] = React.useState("");
  // The instant the LIVE section is asked about. The recorded runs below are historical either way;
  // this decides whether "what the sweep believes" means now or a moment out of the archive. Starts on
  // the shared debug default so this page and the map open on the same moment.
  const [at, setAt] = React.useState<number | null>(DEBUG_DEFAULT_AT);
  const coverage = useArchiveCoverage();

  // The instant is a PARAMETER rather than read from state, so the picker's handler can load the new
  // one in the same tick it sets it — a render-old value here would answer the previous question.
  const load = React.useCallback(async (id: string, instant: number | null) => {
    if (!id.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/debug/vehicle?fleet=${encodeURIComponent(id.trim())}` +
          (instant == null ? "" : `&at=${instant}`),
      );
      const json = (await res.json()) as Payload;
      setData(json);
      setOpen(null);
      setDetail({});
      setSortBy(null);
      if (json.error) setError(json.error);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  // A row's stops and schedule are fetched the first time it is opened, then kept: reopening is free and
  // listing a month of a tram's work never pays for detail nobody looked at.
  const toggle = React.useCallback(
    async (run: Run) => {
      const key = rowKey(run);
      if (open === key) {
        setOpen(null);
        return;
      }
      setOpen(key);
      if (detail[key] || !data?.fleet) return;
      const res = await fetch(
        `/api/debug/vehicle/run?fleet=${data.fleet}&from=${run.startAt}`,
      );
      if (!res.ok) return;
      const fetched = (await res.json()) as RunDetail;
      setDetail((current) => ({ ...current, [key]: fetched }));
    },
    [open, detail, data],
  );

  // Moving the picker re-asks for the tram already on screen: the instant is part of the question, so
  // leaving a stale answer under a new one would be the same "two moments at once" this page exists to
  // diagnose. Done from the handler rather than an effect — the ref is updated first so the reload
  // carries the new instant rather than the render-old one.
  const onInstantChange = (next: number | null) => {
    setAt(next);
    if (data?.fleet != null) void load(String(data.fleet), next);
  };

  const live = data?.live;
  const needle = query.trim().toLowerCase();
  const matches = React.useCallback(
    (run: Run) =>
      !needle ||
      [
        run.routeNo,
        run.ttHeadboard,
        run.ttHeadsign,
        run.shapeId ?? "",
        run.tripId ?? "no trip matched",
        run.destination,
        run.up == null ? "" : run.up ? "inbound" : "outbound",
        run.via ?? "",
        hhmm(run.startAt),
        run.firstStop,
        run.lastStop,
      ]
        .join(" ")
        .toLowerCase()
        .includes(needle),
    [needle],
  );

  const order = React.useCallback(
    (runs: Run[]) => {
      const shown = runs.filter(matches);
      if (!sortBy) return shown;
      const value = COLUMNS[sortBy.column].sort;
      return [...shown].sort((a, b) => {
        const left = value(a);
        const right = value(b);
        if (left == null || right == null)
          return left == null ? (right == null ? 0 : 1) : -1;
        const result =
          typeof left === "number" && typeof right === "number"
            ? left - right
            : String(left).localeCompare(String(right));
        return sortBy.descending ? -result : result;
      });
    },
    [matches, sortBy],
  );

  return (
    <main className="min-h-full bg-white p-6 font-sans text-sm text-black">
      <h1 className="text-lg font-semibold">Vehicle history</h1>
      <p className="mt-1 max-w-3xl text-xs text-gray-600">
        Everything one tram has done, from the store: each service day, and
        inside it the blocks of consecutive runs on one route — 5 September,
        route 96 for three hours, then 86, then 96 again. There is no lookback
        to choose; the runs are a table, so the answer is all of them.
      </p>
      <p className="mt-1 max-w-3xl text-xs text-gray-600">
        A row is what `pnpm build:tram-runs` concluded, so a day only appears
        once it has been built. The stops are what TramTracker SAID; the trip
        beside them is what the matcher makes of it. Open a row for its chart:
        solid dots are times the tram gave for that stop, hollow ones are times
        a stop board gave — and a hollow dot mid-run isn&apos;t a hole in the
        tram&apos;s own list, it is the board having spoken closer to the moment
        it passed.
      </p>

      <form
        className="mt-4 flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void load(fleet, at);
        }}
      >
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-600">Fleet number</span>
          <input
            aria-label="Fleet number"
            className="w-28 rounded border border-gray-300 px-2 py-1"
            onChange={(e) => setFleet(e.target.value)}
            placeholder="6071"
            value={fleet}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-600">As at</span>
          <DateTimePicker
            at={at}
            className="w-64"
            coverage={coverage}
            label="Show what the sweep had at a past instant"
            setAt={onInstantChange}
          />
        </label>
        <button
          className="rounded bg-black px-3 py-1.5 text-white disabled:opacity-50"
          disabled={loading}
          type="submit"
        >
          {loading ? "Loading…" : "Show"}
        </button>
        {data?.days?.length ? (
          <label className="flex flex-col gap-1">
            <span className="text-xs text-gray-600">Filter runs</span>
            <input
              aria-label="Filter trips"
              className="w-72 rounded border border-gray-300 px-2 py-1 text-xs"
              onChange={(e) => setQuery(e.target.value)}
              placeholder="trip id, destination, stop, direction…"
              value={query}
            />
          </label>
        ) : null}
        {error && <span className="text-xs text-red-700">{error}</span>}
      </form>

      {data?.fleet != null && !data.error && (
        <>
          <h2 className="mt-6 font-semibold">
            {data.fleet}
            {data.fleetClass ? ` · ${data.fleetClass}` : ""}
            <span className="ml-2 text-xs font-normal text-gray-600">
              {data.trips} trip(s) over {data.days?.length ?? 0} day(s)
              {/* Said separately, because they are different counts: a tram can be seen for a week and
                  still have no trips, which is what the routes-seen table below is for. */}
              {data.routesSeen?.length
                ? `, seen on ${data.routesSeen.length} route-day(s)`
                : ""}
              {data.builtAt
                ? ` · built ${new Date(data.builtAt).toLocaleString("en-AU", { timeZone: "Australia/Melbourne" })}`
                : ""}
            </span>
          </h2>

          {/* Derived, and labelled as such: everything below this block is recorded fact. */}
          <div className="mt-2 rounded border border-gray-200 p-3">
            <div className="text-xs font-semibold text-gray-600">
              What the sweep believes now
              {data.sweptAt ? ` (swept ${hhmm(Date.parse(data.sweptAt))})` : ""}
            </div>
            {live ? (
              <div className="mt-1 grid gap-x-6 gap-y-1 text-xs md:grid-cols-2">
                <span>
                  route <b>{live.routeNo}</b>
                  {live.headBoardRouteNo &&
                  live.headBoardRouteNo !== live.routeNo
                    ? ` (headboard ${live.headBoardRouteNo})`
                    : ""}
                  {live.destination ? ` → ${live.destination}` : ""}
                  {live.up == null
                    ? ""
                    : live.up
                      ? " · inbound"
                      : " · outbound"}
                </span>
                <span>
                  {live.prevStopName ? `${live.prevStopName} → ` : ""}
                  {live.nextStopName || "—"}
                </span>
                <span>trip {live.tripId ?? "none"}</span>
                <span>shape {live.shapeId ?? "none"}</span>
                <span>
                  matched via {live.via ?? "nothing"}
                  {live.tier ? ` · ${live.tier}` : ""}
                  {live.score == null ? "" : ` · score ${live.score}`}
                  {live.deltaMs == null
                    ? ""
                    : ` · ${Math.round(live.deltaMs / 1000)}s off`}
                </span>
                <span>
                  {live.estimates} TramTracker stops · {live.sightings}{" "}
                  sightings
                  {live.planKnown ? "" : " · boards only"}
                  {live.runStartKnown ? " · run start known" : ""}
                  {live.atLayover ? " · at layover" : ""}
                </span>
              </div>
            ) : (
              <div className="mt-1 text-xs text-gray-600">
                not in the current sweep — it isn&apos;t running, or the sweep
                hasn&apos;t found it
              </div>
            )}
          </div>

          {/* Nothing recorded at all: say so, rather than ending the page after the sweep block and leaving
              it ambiguous whether the tram did nothing or the page failed to ask. */}
          {!data.routesSeen?.length && !data.days?.length ? (
            <p className="mt-4 text-xs text-gray-600">
              Nothing recorded for this tram: no stop board named it, and the
              fleet endpoint never answered for its number in any archived scan.
            </p>
          ) : null}

          {data.routesSeen?.length ? (
            <div className="mt-4">
              <h3 className="border-b border-gray-300 pb-1 font-semibold">
                Routes seen
                <span className="ml-2 text-xs font-normal text-gray-600">
                  from what was observed, so a route shows here whether or not a
                  trip was built from it — which is everything since the last
                  build, and anything the matcher could not form a run from.
                  Stop calls need a prediction to place; fleet scans are
                  TramTracker answering for the number at all, so a row with
                  scans and no calls is a tram that ran without ever predicting
                  a stop
                </span>
              </h3>
              <table className="mt-1 w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b border-gray-200 text-left">
                    {[
                      "Day",
                      "Route",
                      "Stop calls",
                      "Fleet scans",
                      "First",
                      "Last",
                      "Trips",
                    ].map((heading) => (
                      <th
                        className="py-1 pr-3 font-medium text-gray-600"
                        key={heading}
                      >
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.routesSeen.map((seen) => (
                    <tr
                      className="border-b border-gray-100"
                      key={`${seen.day}-${seen.routeNo}`}
                    >
                      <td className="py-1 pr-3 tabular-nums">{seen.day}</td>
                      <td className="py-1 pr-3 font-medium">
                        <span className="rounded bg-gray-100 px-1.5 py-0.5">
                          {seen.routeNo}
                        </span>
                      </td>
                      <td className="py-1 pr-3 tabular-nums">
                        {seen.calls || <span className="text-gray-500">—</span>}
                      </td>
                      <td className="py-1 pr-3 tabular-nums">
                        {seen.scans || <span className="text-gray-500">—</span>}
                        {/* Silent when every scan was placeable, which is the ordinary case — the note
                            is only worth the width where the two numbers disagree. */}
                        {seen.scans > 0 && seen.withStops < seen.scans ? (
                          <span
                            className={`ml-1.5 ${
                              seen.withStops === 0
                                ? "text-amber-800"
                                : "text-gray-500"
                            }`}
                          >
                            {seen.withStops === 0
                              ? "none placed"
                              : `${seen.withStops} placed`}
                          </span>
                        ) : null}
                      </td>
                      <td className="py-1 pr-3 tabular-nums">
                        {hhmm(seen.firstAt)}
                      </td>
                      <td className="py-1 pr-3 tabular-nums">
                        {hhmm(seen.lastAt)}
                      </td>
                      <td className="py-1 pr-3">
                        {seen.runs > 0 ? (
                          <span className="tabular-nums">{seen.runs}</span>
                        ) : (
                          <span className="text-gray-500">no trip built</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {data.days?.length ? (
            data.days.map((day) => (
              <section className="mt-6" key={`${day.day}-${day.startAt}`}>
                <h3 className="border-b border-gray-300 pb-1 font-semibold">
                  {day.label}
                  <span className="ml-2 text-xs font-normal text-gray-600">
                    {day.trips} trip(s)
                    {day.trips > day.matched
                      ? `, ${day.trips - day.matched} unmatched`
                      : ""}{" "}
                    · {hhmm(day.startAt)}–{hhmm(day.endAt)} · route
                    {day.routes.length > 1 ? "s" : ""} {day.routes.join(", ")}
                  </span>
                </h3>

                {day.blocks.map((block) => {
                  const runs = order(block.runs);
                  if (runs.length === 0) return null;
                  return (
                    <div
                      className="mt-3"
                      key={`${block.routeNo}-${block.startAt}`}
                    >
                      <div className="text-xs font-medium">
                        <span className="rounded bg-gray-100 px-1.5 py-0.5">
                          route {block.routeNo}
                        </span>
                        <span className="ml-2 font-normal text-gray-600">
                          {hhmm(block.startAt)}–{hhmm(block.endAt)} ·{" "}
                          {block.runs.length} trip(s)
                          {mins(block.endAt - block.startAt) !== "0 min"
                            ? ` · ${mins(block.endAt - block.startAt)}`
                            : ""}
                        </span>
                      </div>
                      <table className="mt-1 w-full border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-gray-200 text-left">
                            {COLUMNS.map((column, index) => {
                              const active = sortBy?.column === index;
                              return (
                                <th
                                  aria-sort={
                                    active
                                      ? sortBy.descending
                                        ? "descending"
                                        : "ascending"
                                      : "none"
                                  }
                                  className="py-1 pr-3 font-medium text-gray-600"
                                  key={column.label}
                                >
                                  <button
                                    className="cursor-pointer hover:text-black"
                                    onClick={() =>
                                      setSortBy(
                                        active && sortBy.descending
                                          ? null
                                          : {
                                              column: index,
                                              descending: active,
                                            },
                                      )
                                    }
                                    type="button"
                                  >
                                    {column.label}
                                    <span className="text-gray-400">
                                      {active
                                        ? sortBy.descending
                                          ? " ↓"
                                          : " ↑"
                                        : ""}
                                    </span>
                                  </button>
                                </th>
                              );
                            })}
                          </tr>
                        </thead>
                        <tbody>
                          {runs.map((run) => {
                            const key = rowKey(run);
                            return (
                              <React.Fragment key={key}>
                                <tr
                                  className={`cursor-pointer border-b border-gray-100 hover:bg-gray-50 ${
                                    run.outOfOrder > 0 ? "bg-amber-50" : ""
                                  }`}
                                  onClick={() => void toggle(run)}
                                >
                                  {COLUMNS.map((column) => (
                                    <td
                                      className={`py-1 pr-3 ${column.className ?? ""}`}
                                      key={column.label}
                                    >
                                      {column.cell(run)}
                                    </td>
                                  ))}
                                </tr>
                                {open === key && (
                                  <tr className="border-b border-gray-100">
                                    <td
                                      className="py-2 pl-3"
                                      colSpan={COLUMNS.length}
                                    >
                                      {detail[key] ? (
                                        <TripChart
                                          detail={detail[key]}
                                          run={run}
                                        />
                                      ) : (
                                        <span className="text-xs text-gray-600">
                                          loading the run&apos;s stops…
                                        </span>
                                      )}
                                    </td>
                                  </tr>
                                )}
                              </React.Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  );
                })}
              </section>
            ))
          ) : (
            <div className="mt-4 text-xs text-gray-600">
              {data.routesSeen?.some((seen) => seen.calls > 0)
                ? "no trips stored for this tram — run `pnpm build:tram-runs` if the day hasn't been built"
                : /* A trip is matched from the stops a tram called at, so a tram seen only by the fleet
                     endpoint can never have one however many days it is out. Saying "run the build"
                     here would send you after something that will not appear. */
                  "no trips, and none possible: every sighting above is the fleet endpoint answering, with no stop prediction to match a trip against"}
            </div>
          )}
        </>
      )}
    </main>
  );
}
