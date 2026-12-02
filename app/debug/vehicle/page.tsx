"use client";

import { DateTimePicker } from "@/app/components/DateTimePicker";
import { useArchiveCoverage } from "@/app/hooks/useHistory";
import React from "react";

// One tram's day: every trip the archive recorded it running, in order, with the stops and times
// TramTracker stated. The tagging counterpart to /debug/matching: each row is a claim to judge (route,
// trip, stops, order). The stops are exactly what TramTracker said; only the grouping into trips is the
// matcher's, and what the live sweep believes is shown separately at the top.

type Stop = {
  at: number;
  name: string;
  position: number | null;
  /** See HistoryStop.source. */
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
  /** The GTFS route the match was made against: always the base number, since GTFS has no suffixed tram
   *  routes. */
  gtfsHeadboard: string;
  lastStop: string;
  /** Stops that land before one the run already passed, counted against the run's own direction. */
  outOfOrder: number;
  routeNo: string;
  score: number | null;
  /** Recorded runs joined into this row; more than one means the reading was cut and put back. */
  segments: number;
  /** The variant the match scored. On a catalogue-tier match it is deliberately not the pattern the
   *  times came from. */
  shapeId: string | null;
  startAt: number;
  /** The stops themselves are detail, fetched when a row is opened. */
  stops: number;
  tier: string | null;
  /** Null when nothing fit. */
  tripId: string | null;
  ttHeadboard: string;
  ttHeadsign: string;
  up: boolean | null;
  via: string | null;
};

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
/** A route the tram was seen on, from the sightings, which exist whether or not a trip was built. `runs`
 *  is how many built runs cover it, so 0 means "seen, no trip to show". */
type RouteSeen = {
  /** Stop calls: the tram placed at a stop, which needs a prediction. */
  calls: number;
  day: string;
  firstAt: number;
  lastAt: number;
  routeNo: string;
  runs: number;
  /** Fleet scans: TramTracker answering for the number at all, prediction or not. */
  scans: number;
  /** Scans that also produced a call; scans > 0 with withStops 0 is a tram never once placeable (see
   *  sighting_row). */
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

/** m:ss, for an offset small enough that whole minutes hide the difference. */
const offset = (ms: number | null) =>
  ms == null
    ? "—"
    : `${Math.floor(ms / 60_000)}:${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}`;

/** Defined once so the header and the cells can't drift apart across seventeen columns. */
type Column = {
  cell: (run: Run) => React.ReactNode;
  className?: string;
  label: string;
  /** Null sorts last in either direction. */
  sort: (run: Run) => number | string | null;
};

const COLUMNS: Column[] = [
  {
    label: "Route",
    className: "font-medium",
    sort: (run) => Number(run.routeNo) || run.routeNo,
    cell: (run) => run.routeNo,
  },
  // TramTracker's account first, then the matcher's, to read against each other. Headboards disagree on
  // suffixed services (6a, 58a), which GTFS has no route for.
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
  // The variant, not just the destination: a short working and the full pattern can share a headsign.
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
  // A stop landing before one already passed: the run doubles back (it can't) or two runs were read as one.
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

/** Keeps the expanded chart with its trip across a re-sort. */
const rowKey = (run: Run) => `${run.startAt}-${run.tripId ?? "none"}`;

const THEMED_ROUTES = new Set([
  1, 3, 5, 6, 11, 12, 16, 19, 30, 35, 48, 57, 58, 59, 64, 67, 70, 72, 75, 78,
  82, 86, 96, 109,
]);
/** The route's theme colour, so a trip is drawn in its map colour. Suffixed routes ("3a", "58a") take
 *  the base route's; anything unthemed is grey. */
function routeColor(routeNo: string): string {
  const base = Number(/^\d+/.exec(routeNo)?.[0]);
  return THEMED_ROUTES.has(base)
    ? `var(--color-tram-${base})`
    : "var(--color-ptv-mid-grey)";
}

/** Signed m:ss, as a deviation reads: +1:20 late, −0:30 early. */
const deviation = (ms: number) => {
  const sign = ms < 0 ? "−" : "+";
  const total = Math.round(Math.abs(ms) / 1000);
  return `${sign}${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

// Stops across the bottom, minutes late or early up the side. The schedule is the zero line, so all the ink
// is the difference being judged.
const CHART = { pad: { left: 46, right: 16, top: 16 } };
// One scale for both axes: a minute of running time across is the same length as a minute of lateness up,
// so 45° means losing a minute per minute. The caps scale both axes together, so the equality survives
// them; the floor is for pathological rows (a run matched two hours away spans 140 minutes).
const PX_PER_MIN = { base: 24, min: 5 };
const MAX_PLOT = { width: 838, height: 280 };
/** Two stops can share a scheduled minute (2.5% of legs), so the second label is dropped rather than
 *  drawn over the first; both dots stay. */
const LABEL_MIN_PX = 7;
const LABEL_FONT = 8;
/** Rough advance width of one character at LABEL_FONT, for sizing the vertical-name gutter. */
const LABEL_CHAR_PX = 4.6;
// Whole minutes only: the axis ends are rounded to a minute, so a half-minute step never divides them.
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

/** How finely the curve is walked to find where it crosses the on-time line; 2px is below what the eye
 *  resolves, so fill and stroke can't visibly disagree. */
const SAMPLE_PX = 2;

/**
 * A monotone cubic through the points (Fritsch–Carlson tangents): it passes through every measurement and
 * never overshoots. A loose spline between +0:20 and +0:10 either side of a big late stop dips under the
 * on-time line and gets shaded as running early.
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
    // A turning point gets a flat tangent, so the curve doesn't round past the peak.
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

/** The curve walked at SAMPLE_PX, so the fill can be cut exactly where the drawn line crosses. */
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
 * The area between the curve and the on-time line, cut at every crossing so each patch is entirely late or
 * entirely early (shading a leg by its endpoints painted an early stretch amber). Crossings are
 * interpolated between the two samples straddling the line, so patch edges sit where the ink does.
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
    // A sample on the line belongs to the side the curve is already on: a touch, not a crossing.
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
 * One trip against its timetable: its stops across the bottom, lateness up the side. Stops are spaced by
 * scheduled time, so a deviation's slope is a real rate, with a minimum width since GTFS schedules to the
 * minute (route 19 has consecutive stops with no gap).
 *
 * An even band at +7 is a trip seven minutes late; a band that opens out, pinches or crosses over is a run
 * matched to the wrong trip.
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

  // No trip matched: show only what was recorded.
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
  // The trip's own range rounded out to the minute, always including zero since the fill is drawn to the
  // on-time line. No minimum range or step-multiple rounding: those gave a trip 8:56 late an axis to
  // +10:00.
  const from = Math.floor(Math.min(0, ...offsets) / 60_000) * 60_000;
  const highest = Math.ceil(Math.max(0, ...offsets) / 60_000) * 60_000;
  // A trip that hit every stop within one minute would otherwise have no range.
  const to = highest === from ? from + 60_000 : highest;
  const step =
    TICK_STEPS_MS.find((candidate) => (to - from) / candidate <= 6) ??
    TICK_STEPS_MS[TICK_STEPS_MS.length - 1];

  // Past this it's a misassignment, not a punctuality profile: at the floor scale a wider range draws
  // thousands of pixels tall (a route 57 fragment matched 13.8 hours away wanted 4150), and equal scales
  // can't shrink it, so the numbers are reported instead.
  const OFF_SCALE_MS = (MAX_PLOT.height / PX_PER_MIN.min) * 60_000;

  // One scale in px per minute, held under the caps and above the floor.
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
  // Late is up.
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

  // Gridlines on round values plus both ends; with whole-minute ends and a step of 2+ minutes, an end tick
  // is never within a minute of its neighbour.
  const ticks = [from, to];
  for (let at = Math.ceil(from / step) * step; at < to; at += step)
    if (at > from) ticks.push(at);
  ticks.sort((a, b) => a - b);

  const drawn = points.flatMap((point, index) =>
    point.off == null ? [] : [{ x: xs[index], y: y(point.off) }],
  );
  const segments = monotoneSegments(drawn);
  const bands = bandsOf(sampleCurve(segments), y(0));

  // Draw a label only once its x clears the last one drawn: stops on the same scheduled minute share an x.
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
        {drift == null ? "" : ` · drift ${deviation(drift)}`} ·{" "}
        {hhmm(points[0].scheduled)}–{hhmm(points[points.length - 1].scheduled)}{" "}
        scheduled
        {offPattern.length
          ? ` · ${offPattern.length} recorded stop(s) not on this trip: ${offPattern
              .map((stop) => stop.name)
              .join(", ")}`
          : ""}
      </div>
      {/* Intrinsic width with max-width, not w-full: a narrower container then scales both axes uniformly,
          keeping a minute across equal to a minute up. */}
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
            {/* Solid: the tram's own prediction; hollow: a stop board's. A hollow dot is usually the
                sharper time, not a gap in the plan (see HistoryStop.source). */}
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
            {/* The scheduled time in its own band nearest the axis, names under it, both vertical so long
                names stay readable however close the stops. */}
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
  // The instant the live section is asked about (null is now). The recorded runs below are historical
  // either way.
  const [at, setAt] = React.useState<number | null>(null);
  const coverage = useArchiveCoverage();

  // The instant is a parameter rather than read from state, so the picker's handler can load the new one in
  // the same tick it sets it.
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

  // A row's stops and schedule are fetched the first time it is opened, then kept.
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

  // Moving the picker re-asks for the tram on screen, from the handler with the new instant: a stale answer
  // under a new instant is the "two moments at once" this page exists to diagnose.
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
              {/* Separate counts: a tram can be seen for a week and still have no trips (see the
                  routes-seen table). */}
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

          {/* Nothing recorded: say so, so it isn't ambiguous whether the tram did nothing or the page
              failed. */}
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
                        {/* Only where the two numbers disagree. */}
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
